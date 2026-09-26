"""
cudawebdc.gateway.runtime

What the gateway holds so that a request only has to say what it wants.

Three things, each expensive enough that rebuilding them per request would
dominate the cost of a short completion:

  * the placement, read from the coordinator - which machine holds which layers
  * the head, loaded once per model - embeddings, final norm, lm_head
  * the tokenizer

Everything else is per request: a session id, a chain of hops, and the tokens.

WHY THE PLACEMENT IS FETCHED RATHER THAN CONFIGURED
---------------------------------------------------
The coordinator already knows it: it solved the placement, it knows which node
holds which span, and it knows each node's data-plane address because the nodes
report one on every heartbeat. Copying that into the gateway's own
configuration would be a second source of truth that goes stale exactly when it
matters - a node drops out and the gateway keeps sending activations to it. So
the chain is rebuilt from the coordinator's current answer, cached for a few
seconds because a token loop asks constantly.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Any, Optional
from urllib import request as urlrequest
from urllib.error import HTTPError, URLError

from ..client.inference_session import Hop, InferenceSession, SwarmError, chain_from_plan

logger = logging.getLogger("cudawebdc.gateway")

PLAN_TTL_S = 5.0
"""How long a placement is trusted before asking again. Short, because the
answer changes when a machine leaves; not zero, because a token loop would
otherwise ask the coordinator once per token."""

BLOCK_PATH_PREFIX = os.environ.get("CUDAWEB_BLOCK_PATH_PREFIX", "/api/cudawebdc")
"""Where a node's block server is reachable behind its data-plane address.

A node advertises the desktop app's own port, and the app proxies
/api/cudawebdc/v1/blocks/* to the worker on loopback - which is what keeps the
whole data plane inside the one program Windows Firewall already permits. Set
this to "" to talk to workers that are listening directly."""


def _explain_block_failure(detail: str) -> str:
    """Turn a node's refusal into something its owner can act on.

    A node answers with whatever went wrong inside its own worker, and the two
    most common answers are both Python import failures that mean the same
    ordinary thing: that machine's runtime is not finished. Relaying
    "cannot import name \'AutoConfig\' from \'transformers\'" sends people
    looking for a version incompatibility, which is not what it is - the
    package was still being written to disk when the worker imported it.
    """
    text = detail or ""
    if "ImportError" in text or "ModuleNotFoundError" in text:
        return (
            "its Python runtime is incomplete, so the worker could not import what it "
            "needs. That machine is probably still installing it - the app builds the "
            "runtime in the background after an install. Wait for it to finish and load "
            f"again. The worker said: {text.strip()[:200]}"
        )
    return text


class SwarmUnavailable(Exception):
    """No model is placed, or the chain is broken. The message says which."""


class SwarmRuntime:
    def __init__(self, coordinator_url: str, device: Optional[str] = None):
        self.coordinator_url = coordinator_url.rstrip("/")
        self._device = device
        self._heads: dict[str, Any] = {}
        self._tokenizers: dict[str, Any] = {}
        self._plan_cache: tuple[float, dict] = (0.0, {})
        self._preloaded: set[tuple] = set()
        self._lock = threading.RLock()

    def set_coordinator(self, url: str) -> bool:
        """Point at the coordinator the app says this machine belongs to.

        The gateway is started with loopback, which is right on the machine
        hosting the swarm and wrong on every other one: a member's own
        coordinator knows about exactly one node, itself, so a model placed
        across two machines looked to that member's gateway like a model placed
        on one. The app knows which coordinator it enrolled with, so it says so
        rather than leaving this process to guess.
        """
        cleaned = (url or "").rstrip("/")
        if not cleaned or cleaned == self.coordinator_url:
            return False
        logger.info("coordinator changed: %s -> %s", self.coordinator_url, cleaned)
        self.coordinator_url = cleaned
        with self._lock:
            self._plan_cache = (0.0, {})
            # Spans preloaded against the previous cluster mean nothing here.
            self._preloaded = set()
        return True

    # --- hardware --------------------------------------------------------

    def device(self) -> str:
        if self._device is not None:
            return self._device
        try:
            import torch

            self._device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:  # noqa: BLE001
            self._device = "cpu"
        return self._device

    # --- placement -------------------------------------------------------

    def forget_plan(self) -> None:
        """Drop the cached placement, and what we believe is loaded from it.

        PLAN_TTL_S exists because a token loop asks for the chain constantly.
        A preload does not: it happens once, immediately after a placement was
        made, and it is the one moment when a five-second-old answer is
        certainly wrong. Warming a placement against the cache is how a model
        that had just been assigned across two machines came back as "no
        machine is holding any layer" - the coordinator had been told, and the
        gateway was still reading the answer from before it was.

        The preloaded set goes with it. A caller asking to warm a placement is
        asking for the nodes to be holding it NOW, which is not the same as
        having been asked once - a machine that restarted since is not.
        """
        with self._lock:
            self._plan_cache = (0.0, {})
            self._preloaded = set()

    def _coordinator_nodes(self) -> dict:
        now = time.time()
        cached_at, cached = self._plan_cache
        if cached and now - cached_at < PLAN_TTL_S:
            return cached

        try:
            with urlrequest.urlopen(f"{self.coordinator_url}/v1/nodes", timeout=8) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except (HTTPError, URLError, ValueError) as exc:
            raise SwarmUnavailable(
                f"Could not reach the coordinator at {self.coordinator_url}: {exc}. "
                "The machine hosting this organization's swarm is not answering."
            ) from exc

        self._plan_cache = (now, payload)
        return payload

    def loaded_model(self) -> Optional[dict]:
        return self._coordinator_nodes().get("loadedModel") or None

    def chain_for(self, model: Optional[str] = None) -> tuple[str, list[Hop], dict]:
        """The ordered walk for the currently placed model.

        Returns (model_id, hops, plan). Raises SwarmUnavailable with something
        actionable: which model is placed, or that none is, or which node holds
        layers nobody can reach.
        """
        payload = self._coordinator_nodes()
        loaded = payload.get("loadedModel")
        if not loaded:
            raise SwarmUnavailable(
                "No model is placed across this cluster. Load one on the cudawebDC tab, "
                "choosing 'Across the cluster', and every online node is given a share of "
                "its layers."
            )

        placed = str(loaded.get("model") or "")
        if model and model != placed:
            raise SwarmUnavailable(
                f"This cluster is holding {placed}, not {model}. One model is placed at a "
                "time, because the layers of a second would have to displace the first."
            )

        plan = loaded.get("plan") or {}
        addresses = {}
        for node in payload.get("nodes") or []:
            address = str(node.get("dataAddress") or "")
            if address:
                addresses[node["id"]] = f"http://{address}{BLOCK_PATH_PREFIX}"

        try:
            hops = chain_from_plan(plan, addresses)
        except SwarmError as exc:
            raise SwarmUnavailable(str(exc)) from exc

        return placed, hops, plan

    # --- weights ---------------------------------------------------------

    def head(self, model_id: str):
        """Embeddings, final norm and lm_head for this model, loaded once."""
        with self._lock:
            existing = self._heads.get(model_id)
        if existing is not None:
            return existing

        from ..client.remote_generation import LocalHead
        from ..model_store import require_model_path

        path = require_model_path(model_id)
        logger.info("loading head for %s on %s", model_id, self.device())
        head = LocalHead(path, device=self.device())
        with self._lock:
            self._heads[model_id] = head
        return head

    def tokenizer(self, model_id: str):
        with self._lock:
            existing = self._tokenizers.get(model_id)
        if existing is not None:
            return existing

        from transformers import AutoTokenizer

        from ..model_store import require_model_path

        tokenizer = AutoTokenizer.from_pretrained(require_model_path(model_id))
        with self._lock:
            self._tokenizers[model_id] = tokenizer
        return tokenizer

    def release(self, model_id: Optional[str] = None) -> None:
        with self._lock:
            keys = [model_id] if model_id else list(self._heads)
            for key in keys:
                self._heads.pop(key, None)
                self._tokenizers.pop(key, None)
            self._preloaded = {p for p in self._preloaded if model_id and p[0] != model_id}

    # --- warm-up ---------------------------------------------------------

    def preload(self, model_id: str, hops: list[Hop], token: Optional[str] = None) -> list[dict]:
        """Ask every node on the chain to load its span before generating.

        Loading a span takes seconds to minutes. Left to the first forward it
        happens inside the first token, on every hop at once, which reads as a
        hang and often as a timeout. Doing it here also answers the question
        that actually decides whether a placement can run at all: does that
        machine have this model on disk?
        """
        results = []
        for hop in hops:
            key = (model_id, hop.node_id, hop.start, hop.end)
            if key in self._preloaded:
                continue

            body = json.dumps({"model": model_id, "start": hop.start, "end": hop.end}).encode()
            base = hop.address if hop.address.startswith("http") else f"http://{hop.address}"
            request = urlrequest.Request(
                f"{base.rstrip('/')}/v1/blocks/load", data=body, method="POST"
            )
            request.add_header("Content-Type", "application/json")
            if token:
                request.add_header("Authorization", f"Bearer {token}")

            try:
                with urlrequest.urlopen(request, timeout=600) as response:
                    results.append(json.loads(response.read().decode("utf-8")))
                self._preloaded.add(key)
            except HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:300]
                raise SwarmUnavailable(
                    f"Node {hop.node_id} could not take layers {hop.start}-{hop.end}: "
                    f"{_explain_block_failure(detail)}"
                ) from exc
            except URLError as exc:
                raise SwarmUnavailable(
                    f"Node {hop.node_id} did not answer at {base} ({exc.reason}). It holds "
                    f"layers {hop.start}-{hop.end}, so the model cannot run without it."
                ) from exc
        return results

    # --- generation ------------------------------------------------------

    def session(self, model_id: str, hops: list[Hop], token: Optional[str] = None):
        return InferenceSession(model_id=model_id, hops=hops, token=token)

    @staticmethod
    def _flatten(messages: list[dict]) -> list[dict]:
        """OpenAI content parts -> plain text, refusing images explicitly.

        A client may send `content` as a list of parts rather than a string.
        Text parts are joined; an image part is refused by name.

        Refused rather than dropped. A vision model handed a prompt with the
        picture quietly removed answers the question confidently and wrongly,
        and the person asking has no way to tell that the image never arrived.
        Running the vision tower and splicing image embeddings into the hidden
        states before the first hop is a real piece of work and is not done
        yet; saying so is the only honest option in the meantime.
        """
        flattened = []
        for message in messages:
            content = message.get("content")
            if isinstance(content, list):
                texts = []
                for part in content:
                    if not isinstance(part, dict):
                        texts.append(str(part))
                        continue
                    kind = part.get("type")
                    if kind in ("text", "input_text"):
                        texts.append(str(part.get("text") or ""))
                    elif kind in ("image_url", "input_image", "image"):
                        raise ValueError(
                            "This cluster cannot route images yet. The model's layers run on "
                            "other machines and the vision tower has to run here first, which "
                            "is not wired up - so an image would be silently dropped and the "
                            "answer would be about nothing. Load the model on this machine "
                            "alone to use images with it."
                        )
                    else:
                        texts.append(str(part.get("text") or ""))
                message = {**message, "content": "\n".join(t for t in texts if t)}
            flattened.append(message)
        return flattened

    def encode_chat(self, model_id: str, messages: list[dict], template_kwargs: Optional[dict] = None):
        """Messages -> token ids, using the model's own chat template.

        Falling back to a plain transcript rather than failing: a base model
        with no template is still perfectly capable of continuing text, and
        refusing the request would be a worse answer than a slightly plainer
        prompt.

        `template_kwargs` is how a caller reaches the template's own switches -
        `enable_thinking` above all. That one is not a cosmetic preference over
        a network: Qwen3 thinking answers a one-line question with hundreds or
        thousands of reasoning tokens, and at two network hops per token that
        is the difference between a reply in seconds and one in ten minutes.
        The default is left to the model, because silently turning a model's
        reasoning off changes its answers; the interactive chat box chooses for
        itself.
        """
        messages = self._flatten(messages)
        tokenizer = self.tokenizer(model_id)
        extra = {k: v for k, v in (template_kwargs or {}).items() if v is not None}
        text = None
        if getattr(tokenizer, "chat_template", None):
            try:
                text = tokenizer.apply_chat_template(
                    messages, tokenize=False, add_generation_prompt=True, **extra
                )
            except TypeError:
                # This template does not take the switch that was asked for.
                # Rendering without it beats refusing: the caller gets the
                # model's ordinary prompt rather than an error about a keyword.
                if extra:
                    logger.info(
                        "%s's chat template does not accept %s; rendering without them",
                        model_id, ", ".join(sorted(extra)),
                    )
                try:
                    text = tokenizer.apply_chat_template(
                        messages, tokenize=False, add_generation_prompt=True
                    )
                except Exception:  # noqa: BLE001
                    logger.exception("chat template failed for %s; using a plain transcript", model_id)
            except Exception:  # noqa: BLE001
                logger.exception("chat template failed for %s; using a plain transcript", model_id)

        if text is None:
            lines = [f"{m.get('role', 'user')}: {m.get('content', '')}" for m in messages]
            lines.append("assistant:")
            text = "\n".join(lines)

        return tokenizer(text, return_tensors="pt").input_ids, text
