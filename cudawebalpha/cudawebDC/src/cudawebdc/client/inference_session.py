"""
cudawebdc.client.inference_session

One conversation, walked across the swarm.

The client holds the parts no worker does: the embedding table, the final norm
and the language-model head. Those are small relative to the transformer stack
and they are what turn token ids into hidden states and hidden states back
into a distribution over tokens. Everything between is somebody else's
machine.

A session exists because generation is stateful. The chain is fixed for its
lifetime and every worker keeps a KV cache keyed by the session id, so step N
sends one token's hidden state rather than the whole prefix. Re-planning the
route mid-conversation would invalidate those caches and force the prefix to
be recomputed from scratch.

Design reference: ../04 section 8, ../05 section 3
"""
from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass
from typing import Any, Iterable, Optional
from urllib import request as urlrequest
from urllib.error import HTTPError, URLError

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_S = 120
"""How long one hop may take for a DECODE step - a single token's hidden state
through one machine's layers. Two minutes is already generous for that."""

PREFILL_TIMEOUT_S = 900
"""How long one hop may take for the FIRST forward of a request.

Prefill runs the whole prompt through the span at once, so it is not the same
size of job as a decode step and must not share its deadline. A vision model
makes the gap enormous: one image at Qwen2.5-VL's resolution is well over a
thousand tokens before a word of the question, and the prefill through a span
that has spilled onto the CPU takes minutes.

That is what produced `TimeoutError: timed out` as an "internal_error" on an
image request - not a broken cluster, a deadline set for a job a hundred times
smaller.
"""


class SwarmError(Exception):
    """A hop failed. Carries which node, because that is the actionable part."""


@dataclass
class Hop:
    """One worker's contribution: a span and where to reach it."""

    node_id: str
    address: str          # host:port of the worker
    start: int
    end: int

    def url(self) -> str:
        base = self.address if self.address.startswith("http") else f"http://{self.address}"
        return f"{base.rstrip('/')}/v1/blocks/forward"


def chain_from_plan(plan: dict, node_addresses: dict) -> list[Hop]:
    """Build an ordered walk from a coordinator placement.

    Raises rather than returning a partial chain: a route with a gap cannot
    produce a token, and discovering that at layer 47 wastes every hop before
    it.
    """
    from ..coordinator.placement import routing_chain

    total = int(plan.get("totalLayers") or 0)
    ordered = routing_chain(plan.get("spans") or [], total)
    if ordered is None:
        raise SwarmError(
            "The placement does not cover every layer, so this model cannot run. "
            "A node holding part of it is probably offline."
        )

    hops = []
    for span in ordered:
        address = node_addresses.get(span["node_id"])
        if not address:
            raise SwarmError(
                f"No address for node {span['node_id']}, which holds layers "
                f"{span['start']}-{span['end']}. It cannot be reached, so the chain is broken."
            )
        hops.append(Hop(node_id=span["node_id"], address=address, start=span["start"], end=span["end"]))
    return hops


class InferenceSession:
    """Runs hidden states through the chain, hop by hop."""

    def __init__(
        self,
        model_id: str,
        hops: list[Hop],
        session_id: Optional[str] = None,
        token: Optional[str] = None,
        timeout_s: int = DEFAULT_TIMEOUT_S,
    ):
        if not hops:
            # Distinguishable from "no cluster": the chain was asked for and
            # came back empty, which means either nothing has been placed or
            # every machine that was given layers has since dropped out.
            raise SwarmError(
                f"No machine is holding any layer of {model_id}, so there is nothing to run. "
                "Either the model has not been loaded across the cluster yet - use Load, or "
                "the Shards panel to place it - or the machines that were holding it have "
                "gone offline since."
            )
        self.model_id = model_id
        self.hops = hops
        self.session_id = session_id or f"sess-{uuid.uuid4().hex}"
        self.token = token
        self.timeout_s = timeout_s
        self._closed = False

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def step(self, hidden_states):
        """Push hidden states through every hop, in order.

        Returns the hidden states after the final layer, ready for the norm
        and lm_head the client holds.
        """
        if self._closed:
            raise SwarmError("This session is closed; its workers have released their caches.")

        from ..server.handler import decode_tensor, encode_tensor

        # The deadline is read off the work, not fixed per session.
        #
        # The first pass carries the entire prompt; every later one carries a
        # single token. Sharing one deadline between them means either a decode
        # step that can hang for a quarter of an hour, or a prefill that is cut
        # off - and it was the second. Nothing needs to tell this method which
        # kind of pass it is: the sequence length says so.
        sequence = int(hidden_states.shape[1]) if hidden_states.ndim >= 2 else 1
        deadline = PREFILL_TIMEOUT_S if sequence > 1 else self.timeout_s

        hidden = hidden_states
        for hop in self.hops:
            body, headers = encode_tensor(hidden)
            request = urlrequest.Request(hop.url(), data=body, method="POST")
            request.add_header("Content-Type", "application/octet-stream")
            request.add_header("X-Model-Id", self.model_id)
            request.add_header("X-Block-Start", str(hop.start))
            request.add_header("X-Block-End", str(hop.end))
            request.add_header("X-Session-Id", self.session_id)
            for key, value in headers.items():
                request.add_header(key, value)
            if self.token:
                request.add_header("Authorization", f"Bearer {self.token}")

            try:
                with urlrequest.urlopen(request, timeout=deadline) as response:
                    payload = response.read()
                    hidden = decode_tensor(
                        payload,
                        json.loads(response.headers.get("X-Tensor-Shape")),
                        response.headers.get("X-Tensor-Dtype") or "float32",
                        response.headers.get("X-Tensor-Wire-Dtype"),
                    )
            except HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:300]
                raise SwarmError(
                    f"Node {hop.node_id} refused layers {hop.start}-{hop.end}: "
                    f"HTTP {exc.code} {detail}"
                ) from exc
            except TimeoutError as exc:
                # A read that runs out of time raises a BARE TimeoutError, not
                # a URLError - urlopen only wraps what happens while it is
                # connecting. So this fell through every handler here, past the
                # gateway's SwarmError branch, into its catch-all, and reached
                # the user as `{"message": "TimeoutError: timed out", "type":
                # "internal_error"}` - which names neither the machine that went
                # quiet nor the layers nobody ran.
                raise SwarmError(
                    f"Node {hop.node_id} did not finish layers {hop.start}-{hop.end} within "
                    f"{deadline}s ({sequence} token(s) in this pass). It is answering, so it "
                    "is working - the span is "
                    "either larger than its card and running partly on its CPU, or the "
                    "prompt is long enough that this pass genuinely takes that long."
                ) from exc
            except URLError as exc:
                # A URLError wrapping a timeout is the same story as above, and
                # arrives this way when the deadline lands during the connect.
                if isinstance(exc.reason, TimeoutError):
                    raise SwarmError(
                        f"Node {hop.node_id} did not finish layers {hop.start}-{hop.end} "
                        f"within {deadline}s."
                    ) from exc
                # Naming the node and its span is the whole value here: the fix
                # is "that machine went offline", and a generic timeout would
                # hide which one.
                raise SwarmError(
                    f"Node {hop.node_id} did not answer for layers {hop.start}-{hop.end} "
                    f"({exc.reason}). The swarm cannot complete this model without it."
                ) from exc

        return hidden

    def close(self) -> None:
        """Let every worker release this session's KV cache."""
        if self._closed:
            return
        self._closed = True
        for hop in self.hops:
            base = hop.address if hop.address.startswith("http") else f"http://{hop.address}"
            request = urlrequest.Request(
                f"{base.rstrip('/')}/v1/blocks/session/close", data=b"", method="POST"
            )
            request.add_header("X-Session-Id", self.session_id)
            if self.token:
                request.add_header("Authorization", f"Bearer {self.token}")
            try:
                urlrequest.urlopen(request, timeout=10).read()
            except Exception:
                # A worker that has already gone away has, by definition,
                # released its cache. Failing to close is not worth surfacing.
                logger.debug("could not close session on %s", hop.node_id)
