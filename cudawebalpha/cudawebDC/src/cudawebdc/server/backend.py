"""
cudawebdc.server.backend

Holds the layers this machine is responsible for, and nothing else.

The whole point of sharding is that a node never materialises the full model.
This loads the config (small, cheap, needed to build anything) and then only
the transformer blocks in its assigned span, leaving the rest on disk or on
other machines. A node given layers 47-67 of an 80-layer model holds twenty
blocks: that is what makes a 70B model runnable on a laptop that could not
hold a tenth of it.

Loading is lazy and cached. A span is loaded on first use and kept, because
the alternative - loading per request - would dominate every token.

Design reference: ../03 section 4, ../04 section 8
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from typing import Any, Optional

logger = logging.getLogger(__name__)

VRAM_HEADROOM_RATIO = 0.85
"""Share of FREE VRAM a span may take. The rest belongs to the compositor, to
CUDA's own context growth, and to the activations that pass through - claiming
every free byte produces a node that loads and then fails on its first token."""

VRAM_FLOOR_BYTES = 1024**3
"""Bytes left on the card no matter what the ratio works out to.

A ratio alone is the wrong shape for a small card. Fifteen percent of a 24GB
card is 3.6GB of headroom; fifteen percent of the 6GB in a laptop is 900MB,
and out of that has to come the CUDA context, the desktop compositor, the
activations passing through, AND the gateway's embedding table and LM head -
which live on the same card in a DIFFERENT PROCESS, and are allocated after
this measurement is taken. For a 4B model that pair is about 1.5GB.

Running that close to the edge is how a machine reached VIDEO_TDR_ERROR with
STATUS_INSUFFICIENT_RESOURCES and a display driver that could not reset: not an
out-of-memory error the allocator could report, a hung card and a bugchecked
host. A gigabyte held back costs a few layers that spill to system RAM and run
slower. That is the right side to be wrong on.
"""


def _module_bytes(module, dtype) -> int:
    """What this block will occupy once it is on the card.

    Counted from the parameters themselves at the dtype they will be stored in,
    rather than from a per-layer figure handed down by the placement solver:
    the solver works from the checkpoint's average, and a node has to answer
    for the specific blocks it was actually given.
    """
    try:
        import torch

        size = torch.finfo(dtype).bits // 8 if dtype.is_floating_point else dtype.itemsize
    except Exception:  # noqa: BLE001
        size = 2
    total = 0
    for tensor in list(module.parameters()) + list(module.buffers()):
        total += tensor.numel() * size
    return total


class _NoRotary:
    """This architecture has no top-level rotary module, and that is fine.

    Distinguished from "the rotary could not be built", which is a reason to
    fall back to loading the whole model. Returning None for both would send a
    perfectly loadable model down the expensive path.
    """


_NO_ROTARY = _NoRotary()


def _walk_optional(root: Any, dotted: str) -> Any:
    """Follow a dotted path, or return None. Used where absence is expected."""
    obj = root
    for part in dotted.split("."):
        if not hasattr(obj, part):
            return None
        obj = getattr(obj, part)
    return obj


@dataclass
class LoadedSpan:
    """The blocks for one contiguous run of layers, ready to run."""

    model_id: str
    start: int
    end: int
    blocks: list = field(default_factory=list)
    device: str = "cpu"
    dtype: Any = None
    # Rotary embeddings are computed once per forward by the model, not by the
    # layers, so a node running a span in isolation has to carry its own copy.
    # It is a few KB of buffers - the cost of NOT having it is that every block
    # call fails, because position_embeddings is required.
    rotary: Any = None
    # Qwen-VL and friends index position_ids as (3, batch, seq). Carried on the
    # span because the forward has no config in hand and getting this wrong is
    # silent: the angles come out subtly incorrect and the model produces
    # fluent text with no relationship to the prompt.
    mrope: bool = False
    # Where each block actually ended up: "cuda" while the card has room,
    # "cpu" for the tail that does not fit. Placement counts a machine's system
    # RAM as usable capacity - that is what lets a 6GB card carry a share of a
    # model several times its VRAM - so a span can legitimately be larger than
    # the card. Loading every block to the GPU regardless is how that promise
    # turned into an out-of-memory error on the node with the smallest card.
    block_devices: list = field(default_factory=list)

    def __len__(self) -> int:
        return self.end - self.start

    @property
    def split(self) -> dict:
        """How many blocks are on each device. Reported, not inferred."""
        counts: dict[str, int] = {}
        for device in self.block_devices or [self.device] * len(self.blocks):
            counts[device] = counts.get(device, 0) + 1
        return counts


class BlockBackend:
    """Loads and holds this node's assigned blocks.

    Thread-safe because the HTTP handler serves concurrently and two requests
    for the same span must not both trigger a load - the second would double
    peak memory at exactly the moment the machine is tightest.
    """

    def __init__(self, cache_dir: Optional[str] = None, device: Optional[str] = None):
        self.cache_dir = cache_dir
        self._device = device
        self._spans: dict[tuple[str, int, int], LoadedSpan] = {}
        self._configs: dict[str, Any] = {}
        self._lock = threading.RLock()

    # --- device ----------------------------------------------------------

    def device(self) -> str:
        """CUDA when it is really usable, CPU otherwise.

        Checked once and remembered. torch.cuda.is_available() is not free,
        and a node's hardware does not change between requests.
        """
        if self._device is not None:
            return self._device
        try:
            import torch

            self._device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            self._device = "cpu"
        return self._device

    def device_if_known(self) -> Optional[str]:
        """The device, but only if probing it has already been paid for.

        device() imports torch and initialises CUDA on its first call. Health
        checks must not pay that - a process that is up and warming is a
        different thing from one that is not there, and the whole value of the
        distinction is lost if asking blocks for half a minute.
        """
        return self._device

    def _vram_budget(self) -> int:
        """Bytes of VRAM a span may claim, measured rather than assumed.

        Free memory, not total: this process may already be holding another
        span, and the desktop compositor and every other application on the
        machine are using the same card. A fraction is left behind so the
        machine can still draw its own windows.
        """
        if self.device() != "cuda":
            return 0
        try:
            import torch

            free, _total = torch.cuda.mem_get_info()
            # Whichever leaves MORE on the card: the ratio for big cards, the
            # fixed floor for small ones.
            budget = min(int(free * VRAM_HEADROOM_RATIO), int(free) - VRAM_FLOOR_BYTES)
            return max(0, budget)
        except Exception:  # noqa: BLE001 - no reading means no GPU budget
            return 0

    def _dtype(self):
        import torch

        # float16 on GPU halves the memory a span costs, which directly
        # increases how many layers this node can carry. On CPU it is a
        # pessimisation - most CPU kernels upcast anyway - so float32 there.
        return torch.float16 if self.device() == "cuda" else torch.float32

    # --- config ----------------------------------------------------------

    def resolve(self, model_id: str) -> str:
        """Where these weights are on THIS machine.

        A request carries a model id, which is a name and not a location: the
        gateway's path for a model is meaningless on a worker, and the two
        machines may not even be running the same operating system. Every node
        answers the question locally, against its own download directory.

        Failing to resolve is a hard error rather than a download. A worker
        that quietly pulls eight gigabytes because an id did not resolve turns
        a fast, legible failure into twenty minutes of unexplained disk
        activity on somebody else's computer - once per node. Setting
        CUDAWEB_ALLOW_MODEL_DOWNLOAD=1 opts back in deliberately.
        """
        import os

        from ..model_store import require_model_path, resolve_model_path

        local = resolve_model_path(model_id)
        if local:
            return local
        if os.environ.get("CUDAWEB_ALLOW_MODEL_DOWNLOAD") == "1":
            return model_id
        return require_model_path(model_id)  # raises, naming where it looked

    def config_for(self, model_id: str):
        """The model's config, which is small enough to hold for every model."""
        with self._lock:
            if model_id in self._configs:
                return self._configs[model_id]

        from transformers import AutoConfig

        config = AutoConfig.from_pretrained(self.resolve(model_id), cache_dir=self.cache_dir)
        with self._lock:
            self._configs[model_id] = config
        return config

    def layer_count(self, model_id: str) -> int:
        from ..models.auto import count_layers

        return count_layers(self.config_for(model_id))

    # --- spans -----------------------------------------------------------

    def _materialise_span(
        self, skeleton, spec, config, all_layers, start, end, shards, device, dtype
    ):
        """Fill layers [start, end) of a meta skeleton straight from the checkpoint.

        Returns (blocks, block_devices, rotary), or (None, None, None) when this
        checkpoint cannot be read this way - not safetensors, or tensor names
        that do not match what the architecture's modules ask for. The caller
        falls back to loading the whole model, which is correct and expensive.

        Peak memory here is one tensor plus the span, so a node given eleven
        layers of a 36-layer model pays for eleven layers. That is the entire
        point of sharding, and it is what `from_pretrained` took away.
        """
        import torch

        from ..models.checkpoint import _materialise

        if not shards:
            return None, None, None

        # A QUANTISED CHECKPOINT MUST NOT COME THROUGH HERE.
        #
        # An FP8 checkpoint stores `...weight` in float8_e4m3fn beside a
        # `...weight_scale_inv` that the value is meaningless without. Copying
        # the first into a bfloat16 parameter succeeds - torch will happily
        # cast it - and drops the scale, producing a layer full of numbers that
        # are wrong by a per-tensor factor. Nothing raises. The model loads,
        # generates fluent text, and is simply not the model any more.
        #
        # Reconstructing that correctly means running transformers' own
        # quantiser, which is what from_pretrained does, so quantised weights
        # take the whole-model path. It costs the memory of the entire
        # checkpoint, which is a real limitation and is said out loud in the
        # log rather than discovered as an allocator crash.
        if getattr(config, "quantization_config", None):
            logger.info(
                "%s is quantised (%s), so its layers cannot be read span-by-span - the "
                "scales belong to the quantiser, not to the tensors.",
                getattr(config, "model_type", "this checkpoint"),
                (getattr(config, "quantization_config", {}) or {}).get("quant_method")
                if isinstance(getattr(config, "quantization_config", None), dict)
                else type(config.quantization_config).__name__,
            )
            return None, None, None

        # The rotary module is not in the checkpoint: its buffers are derived
        # from the config, and on the meta device they are derived into
        # nothing. It is rebuilt rather than materialised, and it has to
        # succeed - every block call needs position_embeddings, so a span
        # without one loads and then fails on its first token.
        rotary = self._rebuild_rotary(skeleton, spec, config, device)
        if rotary is None:
            return None, None, None

        budget = self._vram_budget()
        blocks = []
        block_devices = []

        for index in range(start, end):
            block = all_layers[index]
            prefix = f"{spec.layers_path}.{index}"

            # Decided BEFORE the weights are read, so a block bound for system
            # RAM never touches the card at all.
            target = device
            if device == "cuda":
                cost = _module_bytes(block, dtype)
                if cost <= budget:
                    budget -= cost
                else:
                    target = "cpu"
            # float32 on the CPU: half precision there is emulated and slower
            # than the arithmetic it replaces.
            block_dtype = dtype if target == "cuda" else torch.float32

            if not _materialise(block, prefix, shards, target, block_dtype):
                logger.info(
                    "layer %d could not be read from the checkpoint under %r", index, prefix
                )
                return None, None, None

            blocks.append(block.eval())
            block_devices.append(target)

        # The GPU/RAM split is logged by the caller, which reports it for both
        # load paths and knows the model id.
        return blocks, block_devices, rotary

    def _rebuild_rotary(self, skeleton, spec, config, device):
        """A real rotary embedding for this architecture, or None.

        Its inv_freq buffers are computed in __init__ from the config, so the
        one hanging off a meta skeleton holds nothing. Rebuilding the class
        with the config is the same computation the model would have done for
        itself, and costs a few kilobytes.
        """
        base = getattr(skeleton, "model", skeleton)
        rotary = getattr(base, "rotary_emb", None)
        if rotary is None:
            language_path = spec.layers_path.rsplit(".", 1)[0]
            try:
                language = _walk_optional(skeleton, language_path)
                rotary = getattr(language, "rotary_emb", None) if language else None
            except Exception:  # noqa: BLE001
                rotary = None
        if rotary is None:
            # Some architectures compute rope inside the attention module. That
            # is not a failure, and the span forward handles a missing one.
            return _NO_ROTARY

        cls = type(rotary)

        # A vision-language model's rotary belongs to the TEXT stack, and its
        # settings live on `config.text_config`. Handed the top-level config it
        # raises "'Qwen2_5_VLConfig' object has no attribute
        # 'max_position_embeddings'" - so every VL span failed to rebuild one
        # and fell back to loading the entire model, which is the failure the
        # span loader exists to prevent.
        configs = [config]
        text_config = getattr(config, "text_config", None)
        if text_config is not None:
            configs.insert(0, text_config)

        # Built on the CPU and moved, first. The `device` argument is
        # deprecated in transformers 5.15 and removed in 5.18, and the buffers
        # are a few kilobytes - there is nothing to be gained by passing it.
        # The other forms remain for architectures that require it.
        for candidate in configs:
            for build in (
                lambda c=candidate: cls(c).to(device),
                lambda c=candidate: cls(c, device=device),
                lambda c=candidate: cls(config=c, device=device),
            ):
                try:
                    return build()
                except Exception:  # noqa: BLE001 - try the next signature
                    continue

        logger.info("could not rebuild %s from the config", cls.__name__)
        return None

    def load_span(self, model_id: str, start: int, end: int) -> LoadedSpan:
        """Load layers [start, end) - and only those.

        The model is instantiated on the meta device so no weights are
        allocated for layers this node will never run, then the blocks in
        range are materialised. Building the whole model in memory first would
        defeat the entire purpose: the machine would need to hold what it is
        sharding precisely because it cannot.
        """
        key = (model_id, start, end)
        with self._lock:
            existing = self._spans.get(key)
            if existing is not None:
                return existing

        import torch

        from ..models.auto import auto_class_for, get_layers, resolve_arch, uses_mrope
        from ..models.checkpoint import _checkpoint_shards

        config = self.config_for(model_id)
        spec = resolve_arch(config)
        device, dtype = self.device(), self._dtype()

        # Vision-language checkpoints are not registered under
        # AutoModelForCausalLM and refuse to open with it. The language stack
        # inside them is the same decoder layout, so only the class changes.
        model_class = auto_class_for(config, spec)
        logger.info(
            "loading %s layers %d-%d on %s via %s",
            model_id, start, end, device, model_class.__name__,
        )

        with torch.device("meta"):
            skeleton = model_class.from_config(config)
        all_layers = get_layers(skeleton, spec)
        if end > len(all_layers):
            raise ValueError(
                f"{model_id} has {len(all_layers)} layers; this node was assigned "
                f"{start}-{end}, which runs past the end of the model."
            )

        model_path = self.resolve(model_id)

        # READ ONLY THE ASSIGNED LAYERS OFF DISK.
        #
        # This built the meta skeleton above - correctly, and for exactly the
        # stated reason - and then threw it away and called
        # `from_pretrained(...)`, which materialises EVERY layer in system RAM
        # before a single one is moved to the card. The docstring above says
        # what is wrong with that: "the machine would need to hold what it is
        # sharding precisely because it cannot".
        #
        # It survived on small models and big machines. On a laptop with 3.7GB
        # free being asked for eleven layers of a 4B model, python read 8GB of
        # weights into memory it did not have and died in the allocator with
        # 0xC0000005 - which reaches the person placing the model as "the block
        # server on this machine is not answering", because by then it is not.
        # For anything the size of a 27B it cannot work at all: that is 54GB of
        # RAM to hold a share that would have fitted in 6.
        #
        # So the blocks are filled tensor by tensor from the checkpoint, the
        # same way the gateway has always loaded its head. Peak memory becomes
        # the size of the span, which is the promise sharding makes.
        shards = _checkpoint_shards(model_path)
        blocks, block_devices, rotary = self._materialise_span(
            skeleton, spec, config, all_layers, start, end, shards, device, dtype
        )

        full = None
        if blocks is None:
            # Not safetensors, or a layer whose tensors the checkpoint does not
            # name. Rare, and the whole-model path is still correct - just
            # expensive - so it remains as the fallback rather than a refusal.
            logger.info(
                "%s: loading the whole model to reach layers %d-%d - its weights could not be "
                "read span-by-span (not safetensors, or tensor names that do not match the "
                "architecture). This needs enough memory for the entire checkpoint.",
                model_id, start, end,
            )
            full = model_class.from_pretrained(
                model_path, cache_dir=self.cache_dir, dtype=dtype, low_cpu_mem_usage=True
            )
            layers = get_layers(full, spec)
            # Fill the card, then spill to system RAM - the same trade the
            # single-machine path makes, made per node. A block that runs on the
            # CPU is far slower than one on the card, and "slower" beats "will not
            # load", which is the alternative on a small GPU.
            budget = self._vram_budget()
            blocks = []
            block_devices = []
            for index in range(start, end):
                block = layers[index]
                target = device
                if device == "cuda":
                    cost = _module_bytes(block, dtype)
                    if cost <= budget:
                        budget -= cost
                    else:
                        target = "cpu"
                # float32 on the CPU: half precision there is emulated and slower
                # than the arithmetic it replaces.
                block_dtype = dtype if target == "cuda" else torch.float32
                blocks.append(block.to(device=target, dtype=block_dtype).eval())
                block_devices.append(target)
            rotary = None

        on_cpu = sum(1 for d in block_devices if d == "cpu")
        if on_cpu:
            logger.info(
                "%s layers %d-%d: %d on the GPU, %d in system RAM",
                model_id, start, end, len(block_devices) - on_cpu, on_cpu,
            )

        if full is not None:
            # Where the rotary module lives depends on the architecture: a text
            # model hangs it on `model`, a VLM one level further down on the
            # language stack. Looked up through the registry's own layers path so
            # a new architecture is a data change rather than another special
            # case.
            base = full.model if hasattr(full, "model") else full
            rotary = getattr(base, "rotary_emb", None)
            if rotary is None:
                language_path = spec.layers_path.rsplit(".", 1)[0]
                try:
                    language = _walk_optional(full, language_path)
                    rotary = getattr(language, "rotary_emb", None) if language else None
                except Exception:  # noqa: BLE001
                    rotary = None
            if rotary is not None:
                rotary = rotary.to(device)

            # Drop the rest immediately. Holding `full` alive keeps every layer
            # resident, which is the failure this class exists to prevent.
            del full, layers

        del skeleton

        if isinstance(rotary, _NoRotary):
            rotary = None

        span = LoadedSpan(
            model_id=model_id, start=start, end=end, blocks=blocks,
            device=device, dtype=dtype, rotary=rotary, mrope=uses_mrope(config),
            block_devices=block_devices,
        )
        with self._lock:
            self._spans[key] = span
        return span

    def loaded_spans(self) -> list[dict]:
        with self._lock:
            return [
                {
                    "model_id": s.model_id,
                    "start": s.start,
                    "end": s.end,
                    "device": s.device,
                    "split": s.split,
                }
                for s in self._spans.values()
            ]

    def retain_only(self, model_id: str, start: int, end: int) -> int:
        """Drop every other span of this model. Returns how many went.

        A node holds the span it is CURRENTLY assigned, and nothing else. Each
        placement can hand it a different range - eleven layers instead of
        twelve, because another machine joined - and the old span was simply
        left resident: the card accumulated a second copy of most of the model
        with every load, and free VRAM fell until nothing more would fit.

        Called before the new span is loaded rather than after, because the
        memory the old one is holding is exactly the memory the new one needs.
        """
        with self._lock:
            doomed = [
                key
                for key in self._spans
                if key[0] == model_id and (key[1], key[2]) != (start, end)
            ]
            for key in doomed:
                logger.info("dropping superseded span %s %d-%d", key[0], key[1], key[2])
                del self._spans[key]

        if doomed:
            self._reclaim()
        return len(doomed)

    def _reclaim(self) -> None:
        """Give the memory back to the card, not just to Python.

        Dropping the reference is not enough: torch keeps freed blocks in its
        caching allocator, so nvidia-smi - and therefore every memory figure in
        the app - goes on reporting the VRAM as in use.
        """
        try:
            import gc

            import torch

            gc.collect()
            if self.device() == "cuda":
                torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001
            pass

    def unload(self, model_id: Optional[str] = None) -> int:
        """Release blocks. Returns how many spans were dropped."""
        with self._lock:
            keys = [k for k in self._spans if model_id is None or k[0] == model_id]
            for key in keys:
                del self._spans[key]
        self._reclaim()
        return len(keys)
