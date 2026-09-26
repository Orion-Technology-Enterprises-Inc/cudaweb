"""
cudawebdc.client.remote_generation

Turning a prompt into tokens, with the transformer stack on other machines.

The loop is ordinary autoregressive generation. What is unusual is where the
middle happens: embed locally, walk the swarm, apply the final norm and head
locally, sample, feed the new token back. Each step after the first sends a
single token's hidden state, because every worker is holding a KV cache for
this session - which is what keeps generation linear instead of quadratic.

Design reference: ../04 section 8, ../09
"""
from __future__ import annotations

import logging
from typing import Any, Iterator, Optional

from ..models.checkpoint import _checkpoint_shards, _materialise

logger = logging.getLogger(__name__)


def _walk_or_none(root, dotted: str):
    obj = root
    for part in dotted.split("."):
        if not hasattr(obj, part):
            return None
        obj = getattr(obj, part)
    return obj


class LocalHead:
    """The parts of the model the client keeps.

    Embeddings, the final norm and the lm_head - small next to the transformer
    stack, and impossible to shard usefully because every token touches them.
    Keeping them local also means the swarm never sees token ids: workers
    handle hidden states only.

    Loaded tensor by tensor out of the checkpoint rather than by building the
    whole model and discarding most of it. That is not a micro-optimisation:
    `from_pretrained` in float32 on a 4B model allocates about 16GB before the
    first token, on the machine coordinating the generation - so the gateway
    would run out of memory on exactly the models that most need a swarm.
    Reading three tensors costs the size of the vocabulary matrices, which is
    what the client genuinely has to hold.
    """

    def __init__(
        self,
        model_id: str,
        cache_dir: Optional[str] = None,
        device: str = "cpu",
        dtype: Any = None,
    ):
        import torch
        from transformers import AutoConfig

        from ..models.auto import auto_class_for, get_layers, resolve_arch

        self.model_id = model_id
        self.device = device
        self.config = AutoConfig.from_pretrained(model_id, cache_dir=cache_dir)
        self.spec = resolve_arch(self.config)
        # float32 on CPU - most CPU kernels upcast anyway - and half precision
        # on GPU, where these vocabulary matrices are the largest thing here.
        self.dtype = dtype or (torch.float16 if str(device).startswith("cuda") else torch.float32)

        if self._load_head_only(model_id):
            return

        logger.info("falling back to a whole-model load for the head of %s", model_id)
        # A vision-language checkpoint is not registered under
        # AutoModelForCausalLM and refuses to open with it, which is what every
        # VL model failed on. The head modules inside are in the same places
        # the registry already describes.
        model = auto_class_for(self.config, self.spec).from_pretrained(
            model_id, cache_dir=cache_dir, dtype=self.dtype, low_cpu_mem_usage=True
        )

        # Walked through the registry's paths rather than assumed: a VLM keeps
        # its embedding and norm one level down, on the language stack.
        self.embed = _walk_or_none(model, self.spec.embed_path)
        self.norm = _walk_or_none(model, self.spec.norm_path)
        self.lm_head = _walk_or_none(model, self.spec.lm_head_path)
        if self.embed is not None:
            self.embed = self.embed.to(device).eval()
        if self.norm is not None:
            self.norm = self.norm.to(device).eval()
        if self.lm_head is not None:
            self.lm_head = self.lm_head.to(device).eval()

        # Drop the transformer blocks: they belong to the swarm, and holding
        # them here would mean the client had the whole model anyway.
        layers = get_layers(model, self.spec)
        self.total_layers = len(layers)
        for i in range(len(layers)):
            layers[i] = None
        del model

    def _load_head_only(self, model_path: str) -> bool:
        """Build the skeleton on meta, then fill only the head modules."""
        import torch

        from ..models.auto import auto_class_for, get_layers

        shards = _checkpoint_shards(model_path)
        if not shards:
            return False

        try:
            with torch.device("meta"):
                skeleton = auto_class_for(self.config, self.spec).from_config(self.config)

            self.total_layers = len(get_layers(skeleton, self.spec))

            embed = _walk_or_none(skeleton, self.spec.embed_path)
            norm = _walk_or_none(skeleton, self.spec.norm_path)
            head = _walk_or_none(skeleton, self.spec.lm_head_path)
            if embed is None or head is None:
                return False

            if not _materialise(embed, self.spec.embed_path, shards, self.device, self.dtype):
                return False
            self.embed = embed.eval()

            self.norm = None
            if norm is not None and _materialise(
                norm, self.spec.norm_path, shards, self.device, self.dtype
            ):
                self.norm = norm.eval()

            if _materialise(head, self.spec.lm_head_path, shards, self.device, self.dtype):
                self.lm_head = head.eval()
            else:
                # No lm_head in the checkpoint means it is tied to the embedding
                # matrix, which most small models do. Tying it back is not an
                # optimisation: without it the head is uninitialised memory and
                # every token is noise.
                head.to_empty(device=self.device)
                head.weight = self.embed.weight
                self.lm_head = head.eval()

            del skeleton
            return True
        except Exception:  # noqa: BLE001 - any surprise falls back to the safe path
            logger.exception("head-only load failed for %s", model_path)
            return False

    def embed_tokens(self, input_ids):
        import torch

        with torch.no_grad():
            return self.embed(input_ids.to(self.device))

    def logits_from(self, hidden):
        import torch

        with torch.no_grad():
            # The head's own dtype, not a hardcoded float32: the hidden states
            # arrive from a worker in whatever the span ran in, and a mismatch
            # here is a matmul error rather than a slow path.
            hidden = hidden.to(self.device, dtype=self.dtype)
            if self.norm is not None:
                hidden = self.norm(hidden)
            # Logits in float32 whatever the head ran in. Sampling divides by
            # the temperature and takes a softmax over the whole vocabulary,
            # and doing that in float16 loses the tail of the distribution.
            return self.lm_head(hidden).float()


def _sample(logits, temperature: float, top_k: int, top_p: float = 1.0):
    """Pick the next token.

    Greedy at temperature 0 rather than dividing by it - the alternative is a
    division by zero on the most obvious setting anyone tries first.

    top_p is here because callers send it: it is half of what an OpenAI client
    means by "sampling settings", and silently ignoring it would make this
    endpoint quietly disagree with every other one an application talks to.
    """
    import torch

    last = logits[:, -1, :]
    if temperature <= 0:
        return last.argmax(dim=-1, keepdim=True)

    scaled = last / temperature

    if top_k and 0 < top_k < scaled.shape[-1]:
        values, indices = torch.topk(scaled, top_k, dim=-1)
    else:
        values, indices = torch.sort(scaled, descending=True, dim=-1)

    probs = torch.softmax(values, dim=-1)

    if 0 < top_p < 1.0:
        cumulative = probs.cumsum(dim=-1)
        # Keep everything up to and including the token that crosses top_p, so
        # the smallest possible set is one token rather than none - a mask that
        # can empty itself samples from all-zero weights.
        keep = cumulative - probs < top_p
        keep[..., 0] = True
        probs = probs.masked_fill(~keep, 0.0)
        probs = probs / probs.sum(dim=-1, keepdim=True)

    choice = torch.multinomial(probs, num_samples=1)
    return indices.gather(-1, choice)


def generate(
    session,
    head: LocalHead,
    input_ids,
    max_new_tokens: int = 32,
    temperature: float = 0.0,
    top_k: int = 50,
    top_p: float = 1.0,
    eos_token_id: Optional[int] = None,
) -> Any:
    """Generate token ids using the swarm for every transformer layer."""
    import torch

    generated = input_ids
    hidden = head.embed_tokens(input_ids)

    for _ in range(max_new_tokens):
        out = session.step(hidden)
        logits = head.logits_from(out)
        next_token = _sample(logits, temperature, top_k, top_p)
        generated = torch.cat([generated, next_token.to(generated.device)], dim=-1)

        if eos_token_id is not None and int(next_token[0, 0]) == int(eos_token_id):
            break

        # Only the new token from here: the workers hold the rest as KV cache.
        hidden = head.embed_tokens(next_token)

    return generated


def stream(
    session,
    head: LocalHead,
    input_ids,
    max_new_tokens: int = 32,
    temperature: float = 0.0,
    top_k: int = 50,
    top_p: float = 1.0,
    eos_token_id: Optional[int] = None,
) -> Iterator[int]:
    """Yield token ids as they are produced.

    A distributed step costs a network round trip per hop, so waiting for the
    whole completion feels like a hang. Streaming makes the latency visible as
    progress instead.
    """
    import torch

    hidden = head.embed_tokens(input_ids)
    for _ in range(max_new_tokens):
        out = session.step(hidden)
        logits = head.logits_from(out)
        next_token = _sample(logits, temperature, top_k, top_p)
        token_id = int(next_token[0, 0])
        yield token_id
        if eos_token_id is not None and token_id == int(eos_token_id):
            break
        hidden = head.embed_tokens(next_token)
