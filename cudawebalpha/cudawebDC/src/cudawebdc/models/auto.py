"""Generic architecture adapter.

Original to CudaWeb. Replaces Petals' per-architecture block modules
(models/bloom/block.py, models/llama/block.py, ...), each of which
reimplemented a decoder layer against a pinned transformers version.

Why the rewrite rather than a port
----------------------------------
Petals 2.2.0 targets transformers 4.32-4.34. In that era you had to
reimplement each decoder layer to control the KV cache and the attention
call. transformers 5.x made that unnecessary:

  * every decoder layer takes and returns a `Cache` object with a stable
    interface, so we no longer hand-roll `past_key_value` tuples;
  * `model.model.layers` is a plain `nn.ModuleList` on every supported
    causal-LM architecture;
  * VLMs expose the text stack at a predictable place, so the same slicing
    works once you know where to look.

The consequence is that supporting a new architecture is usually a data
change here, not a new module. That is the difference between "the eight
architectures Petals shipped" and "whatever is current on the Hub".

What a block is
---------------
A contiguous run of decoder layers plus the metadata a server needs to
execute it in isolation: hidden size, dtype, rotary parameters, and whether
the layer expects a position-embedding tuple passed in (most 5.x models) or
computes it internally (a few remote-code models).

See ../../docs/plan/04-sharding-and-pipeline-design.txt.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Optional

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# architecture registry
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ArchSpec:
    """How to find the transformer stack inside a given model class.

    `layers_path` and `embed_path` are dotted attribute paths walked from the
    top-level model object. They differ between plain causal LMs and VLMs:
    a VLM wraps the text stack one level deeper and hangs a vision tower
    beside it.
    """

    name: str
    layers_path: str
    embed_path: str
    norm_path: str
    lm_head_path: str = "lm_head"

    # VLM only. When set, the model also carries an image encoder and a
    # projector that must live on the gateway with the embedding layer -
    # sharding a vision tower across machines is not worth the round trips.
    vision_tower_path: Optional[str] = None
    projector_path: Optional[str] = None

    # Some remote-code models compute rotary embeddings inside the layer;
    # most 5.x models expect `position_embeddings=(cos, sin)` passed in.
    layer_takes_position_embeddings: bool = True

    # LoRA target modules that exist on this architecture.
    lora_targets: tuple[str, ...] = (
        "q_proj", "k_proj", "v_proj", "o_proj",
        "gate_proj", "up_proj", "down_proj",
    )

    aliases: tuple[str, ...] = field(default_factory=tuple)

    @property
    def is_vlm(self) -> bool:
        return self.vision_tower_path is not None


_LLAMA_LIKE = dict(
    layers_path="model.layers",
    embed_path="model.embed_tokens",
    norm_path="model.norm",
)

# Keyed by the lowercased `model_type` from config.json. `architectures[0]`
# is used as a fallback when model_type is missing or unknown.
REGISTRY: dict[str, ArchSpec] = {}


def _register(spec: ArchSpec) -> ArchSpec:
    REGISTRY[spec.name] = spec
    for alias in spec.aliases:
        REGISTRY[alias] = spec
    return spec


# --- text-only ------------------------------------------------------------

_register(ArchSpec(name="llama", aliases=("llama4",), **_LLAMA_LIKE))
_register(ArchSpec(name="mistral", **_LLAMA_LIKE))
_register(ArchSpec(name="qwen2", **_LLAMA_LIKE))
_register(ArchSpec(name="qwen3", **_LLAMA_LIKE))
_register(ArchSpec(name="gemma", aliases=("gemma2", "gemma3_text"), **_LLAMA_LIKE))
_register(ArchSpec(name="granite", **_LLAMA_LIKE))
_register(ArchSpec(name="deepseek_v3", aliases=("deepseek_v2",), **_LLAMA_LIKE))
_register(ArchSpec(name="smollm3", **_LLAMA_LIKE))

# MoE variants: same layer layout, but the expert FFN is named differently and
# must NOT be a LoRA target. Adapting a router destroys expert balance.
_register(ArchSpec(
    name="mixtral",
    aliases=("qwen2_moe", "qwen3_moe", "gpt_oss", "granitemoe"),
    lora_targets=("q_proj", "k_proj", "v_proj", "o_proj"),
    **_LLAMA_LIKE,
))

# Phi fuses QKV and gate/up into single projections.
_register(ArchSpec(
    name="phi3",
    aliases=("phi4", "phi3_v", "phimoe"),
    lora_targets=("qkv_proj", "o_proj", "gate_up_proj", "down_proj"),
    **_LLAMA_LIKE,
))

# --- vision-language ------------------------------------------------------

_register(ArchSpec(
    name="qwen2_vl",
    aliases=("qwen2_5_vl", "qwen3_vl", "qwen3_5", "qwen3_6"),
    layers_path="model.language_model.layers",
    embed_path="model.language_model.embed_tokens",
    norm_path="model.language_model.norm",
    vision_tower_path="model.visual",
    projector_path="model.visual.merger",
))

_register(ArchSpec(
    name="gemma3",
    aliases=("gemma4",),
    layers_path="model.language_model.layers",
    embed_path="model.language_model.embed_tokens",
    norm_path="model.language_model.norm",
    vision_tower_path="model.vision_tower",
    projector_path="model.multi_modal_projector",
))

_register(ArchSpec(
    name="mllama",
    layers_path="model.language_model.layers",
    embed_path="model.language_model.embed_tokens",
    norm_path="model.language_model.norm",
    vision_tower_path="model.vision_model",
    projector_path="model.multi_modal_projector",
    # Llama 3.2 Vision interleaves cross-attention layers. LoRA on the MLP
    # stack destabilises them; attention only.
    lora_targets=("q_proj", "k_proj", "v_proj", "o_proj"),
))

_register(ArchSpec(
    name="llava",
    aliases=("llava_next", "pixtral", "llava_onevision"),
    layers_path="model.language_model.layers",
    embed_path="model.language_model.embed_tokens",
    norm_path="model.language_model.norm",
    vision_tower_path="model.vision_tower",
    projector_path="model.multi_modal_projector",
))

_register(ArchSpec(
    name="internvl",
    aliases=("internvl_chat",),
    layers_path="model.language_model.layers",
    embed_path="model.language_model.embed_tokens",
    norm_path="model.language_model.norm",
    vision_tower_path="model.vision_model",
    projector_path="model.mlp1",
    layer_takes_position_embeddings=False,  # ships its own remote code
))


# ---------------------------------------------------------------------------
# resolution
# ---------------------------------------------------------------------------


def resolve_arch(config: Any) -> ArchSpec:
    """Pick an ArchSpec for a loaded HF config.

    Falls back to the llama-like layout rather than raising. Nearly every
    causal LM on the Hub follows it, so guessing is right far more often than
    it is wrong - and a wrong guess fails loudly at `get_layers()` with a
    message naming the attribute we could not find, which is a better error
    than "unsupported architecture".
    """
    model_type = (getattr(config, "model_type", "") or "").lower()
    if model_type in REGISTRY:
        return REGISTRY[model_type]

    # Some VLM configs put the language model type one level down.
    text_config = getattr(config, "text_config", None)
    if text_config is not None:
        sub = (getattr(text_config, "model_type", "") or "").lower()
        if sub in REGISTRY:
            logger.info("resolved %r via text_config.model_type=%r", model_type, sub)
            return REGISTRY[sub]

    for arch in getattr(config, "architectures", None) or []:
        key = arch.lower()
        for name, spec in REGISTRY.items():
            if name.replace("_", "") in key.replace("_", ""):
                logger.info("resolved %r via architectures=%r", model_type, arch)
                return spec

    is_vlm = getattr(config, "vision_config", None) is not None
    logger.warning(
        "unknown model_type %r; assuming a llama-like %s layout",
        model_type, "VLM" if is_vlm else "text",
    )
    if is_vlm:
        return REGISTRY["llava"]
    return REGISTRY["llama"]


def auto_class_for(config: Any, spec: Optional[ArchSpec] = None):
    """The AutoModel class that will actually accept this config.

    AutoModelForCausalLM covers text models and refuses everything else:

        Unrecognized configuration class Qwen2_5_VLConfig for this kind of
        AutoModel: AutoModelForCausalLM

    which is what every vision-language model failed with when a node was asked
    to take its layers. A VLM is registered under AutoModelForImageTextToText
    in transformers 5, and the language stack inside it is the same decoder
    layout this registry already describes - so the only thing that had to
    change is which class opens the checkpoint.

    Falls through to AutoModel rather than raising: a model shipping unusual
    remote code still loads, and the failure that matters comes later at
    get_layers, naming the attribute that could not be found.
    """
    import transformers

    spec = spec or resolve_arch(config)
    is_vlm = bool(spec.is_vlm or getattr(config, "vision_config", None) is not None)

    candidates = []
    if is_vlm:
        candidates.extend(["AutoModelForImageTextToText", "AutoModelForVision2Seq"])
    candidates.extend(["AutoModelForCausalLM", "AutoModel"])

    for name in candidates:
        klass = getattr(transformers, name, None)
        if klass is None:
            continue
        mapping = getattr(klass, "_model_mapping", None)
        # Ask the mapping whether it knows this config rather than attempting
        # the load and catching: a failed from_pretrained can read gigabytes
        # before it gives up.
        if mapping is not None and type(config) not in mapping:
            continue
        return klass

    return transformers.AutoModel


def uses_mrope(config: Any) -> bool:
    """Whether this architecture wants 3D position ids.

    The Qwen VL family runs multimodal rotary embeddings: position_ids are
    (3, batch, seq) - one section each for time, height and width - and the
    rotary module indexes all three. Handing it the (batch, seq) shape every
    text model uses does not always raise; it can silently compute the wrong
    angles, and the model then produces fluent text unrelated to the prompt.

    For text-only input all three sections carry the same positions, which is
    what transformers does internally.
    """
    for cfg in (config, getattr(config, "text_config", None)):
        scaling = getattr(cfg, "rope_scaling", None) or {}
        if isinstance(scaling, dict) and scaling.get("mrope_section"):
            return True
    return False


def _walk(root: Any, dotted: str) -> Any:
    obj = root
    for part in dotted.split("."):
        if not hasattr(obj, part):
            raise AttributeError(
                f"could not resolve {dotted!r} on {type(root).__name__}: "
                f"no attribute {part!r} on {type(obj).__name__}. "
                f"The architecture registry in cudawebdc/models/auto.py needs "
                f"an entry for this model."
            )
        obj = getattr(obj, part)
    return obj


def get_layers(model: Any, spec: ArchSpec):
    """Return the decoder layer ModuleList."""
    return _walk(model, spec.layers_path)


def count_layers(config: Any, spec: ArchSpec | None = None) -> int:
    """Layer count without instantiating the model.

    Used by the placement solver, which has to decide how to cut a model up
    before anything is downloaded.
    """
    for attr in ("num_hidden_layers", "n_layer", "num_layers"):
        n = getattr(config, attr, None)
        if isinstance(n, int) and n > 0:
            return n
    text_config = getattr(config, "text_config", None)
    if text_config is not None:
        return count_layers(text_config)
    raise ValueError(f"cannot determine layer count from {type(config).__name__}")


def hidden_size(config: Any) -> int:
    for attr in ("hidden_size", "n_embd", "d_model"):
        n = getattr(config, attr, None)
        if isinstance(n, int) and n > 0:
            return n
    text_config = getattr(config, "text_config", None)
    if text_config is not None:
        return hidden_size(text_config)
    raise ValueError(f"cannot determine hidden size from {type(config).__name__}")
