"""
cudawebdc.server.block_functions

The actual forward over a span.

    forward(hidden_states, position_ids, session_id, block_range)
        -> hidden_states

Deliberately narrow: a worker is a pure function of hidden states plus its own
KV state. It never sees the prompt, the tokenizer, or the sampled tokens - it
receives a tensor, runs its layers, and returns a tensor. That is what lets a
machine contribute compute to a model it never holds in full, and it is also
why a worker learns nothing about what is being generated through it.

KV cache lives here rather than travelling with the request. During generation
each step sends ONE new token's hidden state; without cached keys and values
every step would have to resend and recompute the entire prefix, turning
linear generation into quadratic. The cache is the difference between a swarm
that generates and one that merely demonstrates a forward pass.

Design reference: ../03 section 4, ../04 section 8
"""
from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Optional

logger = logging.getLogger(__name__)

# A session whose client vanished must not pin memory forever. Ten minutes is
# far longer than any real generation and short enough that an abandoned
# session is reclaimed before it matters.
SESSION_TTL_S = 600


@dataclass
class SessionState:
    """Per-conversation KV cache for one span.

    The cache is a transformers Cache object rather than raw tuples. It is
    indexed by each block's ORIGINAL layer index - a node holding layers 47-67
    stores under 47..66 - so the indices stay meaningful and two spans can
    never collide in the same cache.
    """

    session_id: str
    model_id: str
    start: int
    end: int
    cache: Any = None
    seen_tokens: int = 0
    last_used: float = field(default_factory=time.time)


def _new_cache(config: Any = None):
    """A cache shaped for THIS model, not a bare list of key/value tensors.

    `DynamicCache()` with no config gives every layer the same plain key/value
    store. That is right for an ordinary transformer and wrong for two kinds of
    model that matter:

      * hybrids - Qwen3.5 alternates 48 gated-delta-net layers with 16 full
        attention ones, and a linear-attention layer has no keys and values to
        cache. It carries a convolution state and a recurrent state instead,
        and handed a plain KV store it cannot run at all.
      * sliding-window models, where a layer's cache is supposed to forget.

    Given the config, transformers 5 builds the right per-layer store itself -
    for Qwen3.5 that is 48 LinearAttentionLayer and 16 DynamicLayer - and the
    blocks index into it by their ORIGINAL layer number, which is exactly what
    a span already carries. So the layer type follows the absolute index, and a
    node holding layers 25-36 gets the same per-layer treatment those layers
    would have had inside the whole model.

    Falls back to the plain cache if the config is missing or a version does
    not accept one: a plain KV cache is what this always used, so the fallback
    is the old behaviour rather than a new risk.
    """
    from transformers import DynamicCache

    if config is not None:
        # Hybrids describe their layer types on the TEXT config; on a VLM that
        # is nested one level down and the outer config knows nothing about
        # layer types.
        text_config = getattr(config, "text_config", None) or config
        try:
            return DynamicCache(config=text_config)
        except Exception as exc:  # noqa: BLE001
            logger.info(
                "no per-layer cache for this config (%s); using a plain key/value cache",
                exc.__class__.__name__,
            )
    return DynamicCache()


class SessionStore:
    def __init__(self, ttl_s: int = SESSION_TTL_S):
        self.ttl_s = ttl_s
        self._sessions: dict[tuple, SessionState] = {}
        self._lock = threading.RLock()

    def get(
        self,
        session_id: str,
        model_id: str,
        start: int,
        end: int,
        config: Any = None,
    ) -> SessionState:
        """Cache for one session AND one span.

        Keyed by the span as well as the session, because a machine can hold
        more than one span of the same model - two disjoint ranges, or a
        replica of someone else's layers. Keyed by session alone, the second
        span's lookup evicts the first's cache and every subsequent token is
        computed against a prefix that is no longer there. The output stays
        fluent and quietly stops following the prompt, which is the worst kind
        of wrong: nothing raises, and only a token-for-token comparison against
        a single-process run reveals it.
        """
        key = (session_id, model_id, start, end)
        with self._lock:
            self._reap()
            state = self._sessions.get(key)
            if state is None:
                state = SessionState(
                    session_id=session_id, model_id=model_id, start=start, end=end,
                    cache=_new_cache(config),
                )
                self._sessions[key] = state
            state.last_used = time.time()
            return state

    def drop(self, session_id: str) -> bool:
        """Drop every span this session was using on this machine."""
        with self._lock:
            keys = [k for k in self._sessions if k[0] == session_id]
            for key in keys:
                del self._sessions[key]
            return bool(keys)

    def _reap(self) -> None:
        cutoff = time.time() - self.ttl_s
        for key in [k for k, st in self._sessions.items() if st.last_used < cutoff]:
            logger.info("reclaiming abandoned session %s", key[0])
            del self._sessions[key]

    def count(self) -> int:
        with self._lock:
            return len(self._sessions)


_SESSIONS = SessionStore()


def _causal_mask(hidden, past_len: int, new_len: int, dtype):
    """Mask so each position attends to itself and everything before it.

    Built here rather than left to the block: with a KV cache the query length
    and key length differ, and a block handed no mask will let a token attend
    to positions after it - which produces fluent output that quietly ignores
    the prompt.
    """
    import torch

    total = past_len + new_len
    mask = torch.full((new_len, total), torch.finfo(dtype).min, dtype=dtype, device=hidden.device)
    for i in range(new_len):
        mask[i, : past_len + i + 1] = 0
    return mask[None, None, :, :]


def forward(
    backend,
    model_id: str,
    hidden_states,
    position_ids=None,
    session_id: Optional[str] = None,
    block_range: Optional[tuple[int, int]] = None,
) -> Any:
    """Run this node's blocks over the incoming hidden states.

    Returns the hidden states after the span, ready for whichever node holds
    the next one.
    """
    import torch

    if block_range is None:
        raise ValueError("block_range is required: a node runs its assigned span, not the model")

    start, end = block_range
    span = backend.load_span(model_id, start, end)

    hidden = hidden_states.to(device=span.device, dtype=span.dtype)
    batch, new_len, _ = hidden.shape

    # The config is what tells the cache which layers are attention and which
    # are recurrent. The backend has already read it to build the span.
    state = (
        _SESSIONS.get(session_id, model_id, start, end, backend.config_for(model_id))
        if session_id
        else None
    )
    past_len = state.seen_tokens if state else 0

    if position_ids is None:
        position_ids = (
            torch.arange(past_len, past_len + new_len, device=span.device)
            .unsqueeze(0)
            .expand(batch, -1)
        )
    else:
        position_ids = position_ids.to(span.device)

    # Rotary embeddings are computed once per forward by the model, not per
    # layer. A span running in isolation has to do it itself or every block
    # call fails on a missing position_embeddings.
    position_embeddings = None
    if span.rotary is not None:
        rotary_positions = position_ids
        if span.mrope and rotary_positions.dim() == 2:
            # The Qwen VL family indexes position_ids as (3, batch, seq) - one
            # section each for time, height and width. For text-only input all
            # three carry the same positions, which is what transformers does
            # internally; handing it the 2D shape every text model uses
            # computes the wrong angles, and often without raising.
            rotary_positions = rotary_positions.unsqueeze(0).expand(3, -1, -1)
        with torch.no_grad():
            position_embeddings = span.rotary(hidden, rotary_positions)

    attention_mask = _causal_mask(hidden, past_len, new_len, span.dtype)

    # Blocks may not all be on the same device: a span larger than the card is
    # filled onto the GPU and then spilled into system RAM, which is what lets a
    # 6GB machine carry a share of a model several times its VRAM. Everything a
    # block is handed has to live where that block lives, so the per-device
    # copies are made once and reused rather than per layer.
    devices = span.block_devices or [span.device] * len(span.blocks)
    staged: dict = {}

    def _for(device: str):
        if device not in staged:
            block_dtype = span.dtype if device == "cuda" else torch.float32
            staged[device] = (
                position_ids.to(device),
                attention_mask.to(device=device, dtype=block_dtype),
                None
                if position_embeddings is None
                else tuple(t.to(device=device, dtype=block_dtype) for t in position_embeddings),
            )
        return staged[device]

    with torch.no_grad():
        for block, block_device in zip(span.blocks, devices):
            positions, mask, embeddings = _for(block_device)
            block_dtype = span.dtype if block_device == "cuda" else torch.float32
            hidden = hidden.to(device=block_device, dtype=block_dtype)
            out = block(
                hidden,
                attention_mask=mask,
                position_ids=positions,
                past_key_values=state.cache if state else None,
                use_cache=bool(state),
                position_embeddings=embeddings,
            )
            # transformers 5 returns a bare Tensor; older versions returned a
            # tuple whose first element is the hidden states.
            hidden = out[0] if isinstance(out, tuple) else out

    # Hand back what the next hop expects, whatever device the last block ran
    # on: the span's own dtype, so a CPU tail does not silently widen every
    # activation crossing the network to float32.
    hidden = hidden.to(dtype=span.dtype)

    if state is not None:
        state.seen_tokens = past_len + new_len

    return hidden


def close_session(session_id: str) -> bool:
    return _SESSIONS.drop(session_id)


def active_sessions() -> int:
    return _SESSIONS.count()
