"""CudaWeb local-HF inference worker (CUDA / PyTorch).

Replaces the Apple-Silicon MLX worker. Same stdio contract, so
lib/llm/core/providers/localhf.js is a near line-for-line port of the old
MLX provider:

  stdin  (JSON Lines)   {"type":"load","id":..,"model":..,"adapter_path":..}
                        {"type":"generate","id":..,"messages":[..],"options":{..}}
                        {"type":"stream","id":..,"messages":[..],"options":{..}}
                        {"type":"cancel","id":..}
  stdout (JSON Lines)   {"type":"loaded","id":..}
                        {"type":"result","id":..,"text":..}
                        {"type":"stream_token","id":..,"token":..}
                        {"type":"stream_end","id":..}
                        {"type":"error","id":..,"code":..,"message":..}

Beyond what the old worker did, this one also handles vision-language
models: a message whose
`content` is a list of parts ({"type":"image","image":<path|url|data-uri>},
{"type":"text","text":..}) routes through AutoProcessor instead of
AutoTokenizer.

Requires transformers 5.x. Notable API differences from the 4.x code this
project used to target:
  - from_pretrained(torch_dtype=) is now dtype=
  - generation cancellation uses a StoppingCriteria, not a sampler hook
"""

import gc
import json
import os
import sys
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

# stdout and stderr must be UTF-8, whatever the console says.
#
# On Windows these default to the ANSI code page (cp1252). A model that
# answers with an emoji - and chat models do this constantly - then killed the
# worker outright:
#
#   'charmap' codec can't encode character '\U0001f60a'
#
# The protocol on stdout is JSON Lines written with ensure_ascii=False, so any
# non-Latin-1 character in a reply hit the same wall: Chinese, curly quotes,
# accented names. errors="replace" on stderr keeps a stray byte in a log line
# from taking the process down with it.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):  # pragma: no cover - very old Python
        pass

# stdout is the wire, so nothing else may be allowed to write to it.
#
# The protocol is one JSON object per line on stdout, and the reader in
# localhf.js parses every line it receives. A library that prints - and they
# do - puts a line on that wire which is not JSON. The reader discards
# unparseable lines silently, so the symptom is not an error message: it is a
# reply that never arrives and a request that hangs until its timeout.
#
# PaddleOCR-VL is a live example. Loading it writes
#
#   [ERROR] `min_pixels` is part of PaddleOCRVLImageProcessorKwargs, but not
#   documented. ...
#
# straight to stdout, in the middle of a load. Remote modeling code, progress
# bars and warnings from any future model can do the same.
#
# So the real stdout is kept privately for `_send`, and `sys.stdout` is
# repointed at stderr. Anything that prints now lands in the log beside our own
# diagnostics, where it is visible and harmless.
_PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr

_cancel_request_id: Optional[str] = None
_cancel_lock = threading.Lock()
_loaded_model_path: str = ""
_is_vlm: bool = False


def _log(msg: str, *args: Any) -> None:
    sys.stderr.write(f"[CUDA worker] {msg % args if args else msg}\n")
    sys.stderr.flush()


def _send(obj: Dict[str, Any]) -> None:
    _PROTOCOL_OUT.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _PROTOCOL_OUT.flush()


def _send_error(req_id: str, code: str, message: str) -> None:
    _send({"type": "error", "id": req_id, "code": code, "message": message})


def _check_cancelled(req_id: str) -> bool:
    with _cancel_lock:
        return _cancel_request_id == req_id


# --------------------------------------------------------------------------
# device / dtype
# --------------------------------------------------------------------------

def _pick_device_and_dtype(options: Dict[str, Any]) -> Tuple[str, Any]:
    import torch

    if not torch.cuda.is_available():
        _log("no CUDA device; falling back to CPU (this will be very slow)")
        return "cpu", torch.float32

    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    requested = (options or {}).get("dtype")
    if requested == "float16":
        dtype = torch.float16
    elif requested == "bfloat16":
        dtype = torch.bfloat16
    elif requested == "float32":
        dtype = torch.float32
    return "cuda", dtype


def _quantization_config(options: Dict[str, Any]):
    """4-bit by default on small cards. A 6 GB laptop GPU cannot hold a 7B
    model in bf16, and silently OOMing at load time is a bad first run."""
    import torch

    bits = (options or {}).get("load_in")
    if bits is None:
        try:
            free, _total = torch.cuda.mem_get_info(0)
            bits = 4 if free < 12 * 1024 ** 3 else None
        except Exception:
            bits = None
    if bits not in (4, 8):
        return None

    from transformers import BitsAndBytesConfig

    # With an offload plan some modules land on the CPU. bitsandbytes refuses
    # to dispatch a quantized model across devices unless this is set, and the
    # failure ("Some modules are dispatched on the CPU or the disk") is the
    # first thing anyone hits when running a model larger than the card.
    cpu_offload = bool((options or {}).get("offload"))

    if bits == 8:
        return BitsAndBytesConfig(
            load_in_8bit=True,
            llm_int8_enable_fp32_cpu_offload=cpu_offload,
        )
    return BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.bfloat16
        if torch.cuda.is_bf16_supported()
        else torch.float16,
        llm_int8_enable_fp32_cpu_offload=cpu_offload,
    )


def _offload_plan(options: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Split the model between VRAM and system RAM.

    This is the "run a model bigger than the card" path. accelerate places
    whole modules, so the budget is expressed as a memory ceiling per device
    rather than as llama.cpp's -ngl layer count; the effect is the same one
    the cudawebDC capacity endpoint advertises - the first modules sit in
    VRAM, the remainder sit in system RAM and execute on the CPU.

    Returns None when the caller did not ask for offload, in which case the
    model must fit in VRAM or fail loudly, which is the right behaviour for
    someone who explicitly chose GPU-only.

    The reserves match /api/cudawebdc/capacity: leaving the GPU completely
    full stalls the desktop compositor, and filling system RAM pushes the
    machine into the pagefile, which is far slower than the CPU layers this
    is trying to enable.
    """
    if not (options or {}).get("offload"):
        return None

    import torch

    if not torch.cuda.is_available():
        return None

    gib = 1024 ** 3
    vram_budget = options.get("vram_budget_gb")
    ram_budget = options.get("ram_budget_gb")

    totals = []
    for idx in range(torch.cuda.device_count()):
        try:
            free, total = torch.cuda.mem_get_info(idx)
        except Exception:
            total = torch.cuda.get_device_properties(idx).total_memory
            free = total
        totals.append((idx, float(free), float(total)))

    if not totals:
        return None

    default_vram = sum(free for _idx, free, _total in totals) * 0.85 / gib
    vram_budget = float(vram_budget) if vram_budget else default_vram

    if ram_budget:
        ram_budget = float(ram_budget)
    else:
        try:
            import psutil

            ram_budget = max(0.0, (psutil.virtual_memory().available - 4 * gib) / gib)
        except Exception:
            ram_budget = 8.0

    # Share the VRAM budget across cards in proportion to what each has free,
    # so a machine with a big card and a small one does not get throttled to
    # the small one's size.
    free_sum = sum(free for _idx, free, _total in totals) or 1.0
    max_memory: Dict[Any, str] = {}
    for idx, free, _total in totals:
        share = vram_budget * (free / free_sum)
        max_memory[idx] = f"{max(0.5, share):.2f}GiB"
    max_memory["cpu"] = f"{max(1.0, ram_budget):.2f}GiB"

    return max_memory


def _weights_bytes(model_path: str) -> int:
    """Total size of the weight files, which is what has to land somewhere."""
    total = 0
    try:
        for name in os.listdir(model_path):
            if name.endswith((".safetensors", ".bin", ".gguf", ".pt", ".pth")):
                try:
                    total += os.path.getsize(os.path.join(model_path, name))
                except OSError:
                    pass
    except OSError:
        pass
    return total


def _dtype_bytes(config: Any) -> int:
    """Bytes per parameter as the checkpoint stores them."""
    text = str(getattr(config, "dtype", None) or getattr(config, "torch_dtype", None) or "").lower()
    if "float32" in text or text.endswith("fp32"):
        return 4
    if "float64" in text:
        return 8
    return 2  # bf16/fp16, and the safe assumption when unstated


def _unquantized_params(config: Any) -> float:
    """Parameters bitsandbytes will leave at full precision.

    It converts `nn.Linear` and nothing else, so the token embedding keeps its
    original dtype, and transformers deliberately holds the output head out of
    the conversion as well. On a model with a large vocabulary that is not a
    rounding error - Phi-4-mini's embedding alone is 1.2 GB in bf16, most of
    what a 4-bit load of it occupies.
    """
    vocab = getattr(config, "vocab_size", 0) or 0
    hidden = getattr(config, "hidden_size", 0) or 0
    if not vocab or not hidden:
        return 0.0
    embedding = float(vocab) * float(hidden)
    # An untied head is a second matrix of the same shape.
    tied = getattr(config, "tie_word_embeddings", True)
    return embedding if tied else embedding * 2


def _projected_bytes(config: Any, weights: int, bits: Optional[int]) -> float:
    """What the weights will occupy once loaded, not what they occupy on disk.

    The disk figure is the bf16 checkpoint. Loading it 4-bit lands roughly a
    quarter of that, and comparing the disk figure against free VRAM refused
    loads that would have fitted comfortably: a 6 GB card was told Phi-4-mini
    "needs about 8.2 GB" when the 4-bit load it was about to perform came to
    about 3 GB. Every card under 12 GB auto-selects 4-bit, so every one of them
    was measuring the wrong number.
    """
    if bits not in (4, 8):
        return float(weights)

    source_bytes = _dtype_bytes(config)
    params = float(weights) / source_bytes
    kept = min(_unquantized_params(config), params)
    quantized = max(params - kept, 0.0)

    # nf4 with double quantisation lands near 0.55 bytes/param once the
    # per-block scales are counted; int8 near 1.05.
    per_param = 0.55 if bits == 4 else 1.05
    return quantized * per_param + kept * source_bytes


def _requested_bits(quant: Any) -> Optional[int]:
    """The bit width of a BitsAndBytesConfig, or None if not quantizing."""
    if quant is None:
        return None
    if getattr(quant, "load_in_4bit", False):
        return 4
    if getattr(quant, "load_in_8bit", False):
        return 8
    return None


def _preflight_vram(
    model_path: str,
    prequantized: Any,
    offload: bool,
    config: Any = None,
    bits: Optional[int] = None,
) -> Optional[str]:
    """Refuse a load that cannot fit, instead of dying inside the allocator.

    Running out of VRAM here does not raise a Python exception. bitsandbytes
    and the CUDA allocator fault, and the whole worker exits with 0xC0000005 -
    an access violation with no traceback, which reads like a crash in the
    model rather than a machine that is simply out of room. That is exactly
    what a leftover worker from an earlier load produced.

    Returns a message when the load should be refused, or None to proceed.
    """
    try:
        import torch

        if not torch.cuda.is_available():
            return None
        free, _total = torch.cuda.mem_get_info(0)
    except Exception:  # noqa: BLE001 - a probe failure must not block a load
        return None

    weights = _weights_bytes(model_path)
    if not weights:
        return None

    gib = 1024 ** 3
    # Activations, the KV cache and CUDA's own context need headroom beyond
    # the weights themselves.
    needed = _projected_bytes(config, weights, bits) * 1.15

    if needed <= free:
        return None

    # Weights that arrive already quantized by bitsandbytes cannot be split to
    # the CPU: 4-bit parameters have to live on the device. So for those,
    # "offload is on" does not rescue a card that is too small.
    prequant_method = ""
    if prequantized:
        prequant_method = str(
            prequantized.get("quant_method")
            if isinstance(prequantized, dict)
            else getattr(prequantized, "quant_method", "")
        ).lower()

    if offload and prequant_method != "bitsandbytes":
        return None

    return (
        f"Not enough free VRAM. This model needs about {needed / gib:.1f} GB and "
        f"only {free / gib:.1f} GB is free of the card. "
        + (
            "Weights that are already bitsandbytes-quantized cannot be moved to "
            "system RAM, so CPU offload does not help here. "
            if prequant_method == "bitsandbytes"
            else ""
        )
        + "Unload the current model first, or close other GPU applications."
    )


def _device_split(model: Any) -> Dict[str, int]:
    """Where the weights actually ended up, counted per device.

    Reported back so the UI can state the split it got rather than the split it
    asked for - accelerate rounds to module boundaries, so the two are rarely
    identical.

    hf_device_map is the cheap answer but it is not always populated: a model
    small enough to be placed in one go can come back with it empty, which is
    how this first reported "split: {}" for a model it had just placed. Falling
    back to the parameters themselves always works, because every tensor knows
    the device it is on.
    """
    counts: Dict[str, int] = {}

    def bump(device: Any) -> None:
        text = str(device)
        if text.startswith("cuda"):
            # "cuda:0" -> gpu0, bare "cuda" -> gpu0
            _, _, index = text.partition(":")
            key = f"gpu{index or 0}"
        elif text in ("cpu", "disk", "meta"):
            # Disk is kept separate from CPU on purpose: a module paged off an
            # SSD is orders of magnitude slower than one in RAM, and someone
            # watching a slow generation deserves to know which they got.
            key = text
        else:
            key = text
        counts[key] = counts.get(key, 0) + 1

    device_map = getattr(model, "hf_device_map", None) or {}
    if device_map:
        for device in device_map.values():
            bump(device)
        return counts

    try:
        for _name, param in model.named_parameters():
            bump(param.device)
    except Exception:  # noqa: BLE001 - reporting must never break a good load
        pass
    return counts


def _attn_implementation() -> str:
    try:
        import flash_attn  # noqa: F401

        return "flash_attention_2"
    except ImportError:
        return "sdpa"


# --------------------------------------------------------------------------
# prompt building
# --------------------------------------------------------------------------

def _fallback_chat_template(messages: List[Dict[str, Any]]) -> str:
    parts = []
    for m in messages:
        role = m.get("role") or "user"
        role = role.lower() if isinstance(role, str) else "user"
        raw = m.get("content")
        content = (raw if isinstance(raw, str) else "").strip()
        if role == "system":
            parts.append(f"System: {content}\n")
        elif role == "user":
            parts.append(f"User: {content}\n")
        elif role == "assistant":
            parts.append(f"Assistant: {content}\n")
    parts.append("Assistant: ")
    return "".join(parts)


def _has_images(messages: List[Dict[str, Any]]) -> bool:
    for m in messages:
        c = m.get("content")
        if isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and part.get("type") in ("image", "image_url", "video"):
                    return True
    return False


def _apply_chat_template(
    messages: List[Dict[str, Any]],
    tokenizer: Any,
    base_model: str = "",
    enable_thinking: bool = False,
) -> str:
    if not messages:
        return ""
    try:
        if getattr(tokenizer, "chat_template", None) and hasattr(tokenizer, "apply_chat_template"):
            kwargs = {"tokenize": False, "add_generation_prompt": True}
            # Qwen3 reasoning models gate <think> blocks on this flag. Off by
            # default: most callers here want parseable JSON, not reasoning.
            if "qwen3" in (base_model or "").lower():
                kwargs["enable_thinking"] = enable_thinking
            prompt = tokenizer.apply_chat_template(messages, **kwargs)
            return "".join(str(p) for p in prompt) if isinstance(prompt, list) else str(prompt)
    except TypeError:
        try:
            prompt = tokenizer.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True
            )
            return "".join(str(p) for p in prompt) if isinstance(prompt, list) else str(prompt)
        except Exception:
            pass
    except Exception:
        pass

    if base_model:
        try:
            from model_template_util import messages_to_prompt as util_messages_to_prompt

            return util_messages_to_prompt(messages, base_model)
        except Exception:
            pass
    return _fallback_chat_template(messages)


def _load_image(ref: Any):
    """Accept a local path, an http(s) URL, or a data: URI."""
    import base64
    import io

    from PIL import Image

    if not isinstance(ref, str):
        return ref
    if ref.startswith("data:"):
        _header, _, b64 = ref.partition(",")
        return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
    if ref.startswith(("http://", "https://")):
        import urllib.request

        with urllib.request.urlopen(ref, timeout=30) as r:
            return Image.open(io.BytesIO(r.read())).convert("RGB")
    return Image.open(ref).convert("RGB")


def _build_inputs(messages, model, tokenizer, processor, device, options):
    """Return a dict of tensors ready for model.generate()."""
    if processor is not None and _has_images(messages):
        images = []
        for m in messages:
            c = m.get("content")
            if isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") in ("image", "image_url"):
                        ref = part.get("image") or part.get("image_url") or part.get("url")
                        if isinstance(ref, dict):
                            ref = ref.get("url")
                        try:
                            images.append(_load_image(ref))
                        except Exception as exc:
                            _log("could not load image %r: %s", ref, exc)
        text = processor.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        return processor(
            text=[text], images=images or None, return_tensors="pt", padding=True
        ).to(device)

    prompt = _apply_chat_template(
        messages, tokenizer, _loaded_model_path, bool(options.get("enable_thinking"))
    )
    return tokenizer([prompt], return_tensors="pt").to(device)


# --------------------------------------------------------------------------
# load
# --------------------------------------------------------------------------

_compat_shims_installed = False


def _install_transformers_compat_shims() -> None:
    """Restore names that transformers 5 removed, for repos that still import them.

    A model repo can ship its own modeling code, and `trust_remote_code` runs
    that code inside our process. It was written against whatever transformers
    existed when the model was published, and it imports private helpers by
    name - so a helper that has since been renamed is not a warning, it is an
    ImportError that surfaces as a failed model load with no obvious cause:

        cannot import name 'LossKwargs' from 'transformers.utils'

    Nothing is missing from the install when that happens; the name simply
    moved. `LossKwargs` became `TransformersKwargs` and is otherwise the same
    TypedDict, so aliasing it back lets code from the 4.4x era import cleanly.

    Only for repos that leave us no alternative. Where transformers has its own
    implementation of the architecture, `_load_config` skips the remote code
    entirely rather than patching around it.
    """
    global _compat_shims_installed
    if _compat_shims_installed:
        return
    _compat_shims_installed = True

    try:
        from transformers import utils as _tu
    except ImportError:  # pragma: no cover - torch/transformers absent
        return

    if not hasattr(_tu, "LossKwargs"):
        replacement = getattr(_tu, "TransformersKwargs", None)
        if replacement is None:
            from typing import TypedDict

            class replacement(TypedDict, total=False):  # type: ignore[no-redef]
                num_items_in_batch: int

        _tu.LossKwargs = replacement
        _log("compat: aliased transformers.utils.LossKwargs -> %s", replacement.__name__)


def _vision_auto_class():
    """The auto-class for image-text-to-text models, whatever it is called here.

    transformers 5 removed `AutoModelForVision2Seq`. Its replacement is
    `AutoModelForImageTextToText` - same role, new name - and importing the old
    one now fails outright:

        cannot import name 'AutoModelForVision2Seq' from 'transformers'

    which took down every VLM load, SmolVLM2 included, even though
    transformers supports `smolvlm` natively and the repo ships no code of its
    own. Resolved by name at call time so this keeps working across the rename
    in both directions.
    """
    import transformers

    for name in ("AutoModelForImageTextToText", "AutoModelForVision2Seq"):
        cls = getattr(transformers, name, None)
        if cls is not None:
            return cls, name

    # Neither name present: fall back to the generic auto-class, which reads
    # the architecture out of the config. Worse error messages, but it loads.
    return transformers.AutoModel, "AutoModel"


def _load_config(model_path: str):
    """Load a model config, preferring transformers' own implementation.

    Returns (config, trust_remote_code) - the flag every subsequent
    from_pretrained in this load has to agree with, or the tokenizer and the
    weights come from different implementations of the same model.

    Remote code is a last resort, not a default. Phi-4-mini is the case that
    forced this: `auto_map` points at a bundled `modeling_phi3.py` from the
    transformers 4.4x era, and loading it raised

        cannot import name 'LossKwargs' from 'transformers.utils'

    even though transformers has supported `phi3` natively for years. The
    remote copy was never needed - it was preferred purely because we asked for
    it. Declining it also drops an arbitrary-code-execution path and picks up
    the maintained implementation, which is the one that supports SDPA and
    flash attention.
    """
    from transformers import AutoConfig

    try:
        config = AutoConfig.from_pretrained(model_path, trust_remote_code=False)
        model_type = getattr(config, "model_type", None)
        _log("using the built-in transformers implementation for %s", model_type or "?")
        return config, False
    except Exception as exc:  # noqa: BLE001
        # An architecture transformers does not know. Its own code is the only
        # way to load it, whatever that code was written against.
        _log("no built-in implementation (%s); falling back to the repo's own code", exc)

    config = AutoConfig.from_pretrained(model_path, trust_remote_code=True)
    return config, True


def handle_load(req_id: str, model_path: str, adapter_path: Optional[str] = None, options=None):
    global _loaded_model_path, _is_vlm
    options = options or {}
    _log(
        "load request id=%s path=%s adapter=%s",
        req_id, model_path or "(empty)", adapter_path or "(none)",
    )

    if not model_path or not str(model_path).strip():
        _send_error(req_id, "MODEL_LOAD_FAILED", "Model path is empty.")
        return None
    model_path = str(model_path).strip()
    adapter_path = str(adapter_path).strip() if adapter_path else None

    try:
        import torch  # noqa: F401
        from transformers import AutoConfig, AutoTokenizer
    except ImportError as exc:
        _send_error(req_id, "MODEL_LOAD_FAILED", f"torch/transformers not installed: {exc}")
        return None

    _install_transformers_compat_shims()

    try:
        device, dtype = _pick_device_and_dtype(options)

        config, trust = _load_config(model_path)

        # A model that arrives already quantized brings its own config, and
        # handing it a second one is a hard error:
        #
        #   The model is quantized with AwqConfig but you are passing a
        #   BitsAndBytesConfig config.
        #
        # AWQ, GPTQ and pre-quantized bitsandbytes checkpoints are all common
        # downloads - most 7B builds that fit a consumer card are one of them -
        # so quantizing on our side has to be conditional on the weights not
        # being quantized already.
        prequantized = getattr(config, "quantization_config", None)
        if prequantized:
            method = (
                prequantized.get("quant_method")
                if isinstance(prequantized, dict)
                else getattr(prequantized, "quant_method", None)
            )
            method = str(method or "unknown").lower()

            # AWQ and GPTQ need a kernel package we cannot ship on Windows.
            #
            # transformers routes both through gptqmodel now, and neither
            # gptqmodel nor autoawq publishes a wheel for any platform - they
            # build CUDA extensions from source, which needs the full toolkit
            # and a compiler the user is not required to have. Adding them to
            # requirements would hang or fail first-run bootstrap for everyone,
            # including the people who never touch an AWQ model.
            #
            # So the refusal happens here, before transformers raises a
            # "pip install gptqmodel" that would not succeed if followed.
            if method in ("awq", "gptq"):
                _send_error(
                    req_id,
                    "QUANT_UNSUPPORTED",
                    f"{method.upper()} models cannot be loaded by this build. "
                    f"{method.upper()} requires the gptqmodel package, which has no "
                    "prebuilt Windows wheel and must be compiled against the CUDA "
                    "toolkit. Use a bitsandbytes 4-bit model (names usually contain "
                    "'bnb-4bit') or an unquantized model - cudaweb quantizes those to "
                    "4-bit itself on load.",
                )
                return None

            _log("model is already quantized (%s); using its own config", method)
            quant = None
        else:
            quant = _quantization_config(options) if device == "cuda" else None

        if device == "cuda":
            # The preflight has to measure the load that is about to happen -
            # `quant` is already decided above, and on any card under 12 GB it
            # is 4-bit.
            refusal = _preflight_vram(
                model_path,
                prequantized,
                bool((options or {}).get("offload")),
                config=config,
                bits=_requested_bits(quant),
            )
            if refusal:
                _log("refusing load: %s", refusal)
                _send_error(req_id, "INSUFFICIENT_VRAM", refusal)
                return None
        arch = " ".join(getattr(config, "architectures", None) or [])
        is_vlm = bool(
            getattr(config, "vision_config", None)
            or any(k in arch for k in ("VL", "Vision", "Image", "Conditional"))
        )

        kwargs = {
            "dtype": dtype,                       # transformers 5: was torch_dtype
            "device_map": "auto" if device == "cuda" else None,
            "trust_remote_code": trust,
            "attn_implementation": _attn_implementation(),
        }
        if quant is not None:
            kwargs["quantization_config"] = quant
            _log("loading 4/8-bit quantized (small VRAM detected or requested)")
        elif prequantized:
            # Its own quantization is read from config.json; dtype must not be
            # forced over it.
            kwargs.pop("dtype", None)

        # VRAM + RAM sharing. Without max_memory, device_map="auto" claims the
        # whole card and then OOMs on the first module that does not fit,
        # rather than putting that module in system RAM.
        max_memory = _offload_plan(options) if device == "cuda" else None
        if max_memory:
            kwargs["max_memory"] = max_memory
            # Modules that fit in neither budget spill to disk; without a
            # folder accelerate raises instead of spilling.
            offload_dir = options.get("offload_folder") or os.path.join(
                tempfile.gettempdir(), "cudaweb-offload"
            )
            os.makedirs(offload_dir, exist_ok=True)
            kwargs["offload_folder"] = offload_dir
            kwargs["offload_state_dict"] = True
            _log("offload enabled, max_memory=%s", max_memory)

        processor = None
        if is_vlm:
            from transformers import AutoProcessor

            vision_cls, vision_cls_name = _vision_auto_class()
            _log("vision model: loading through %s", vision_cls_name)
            processor = AutoProcessor.from_pretrained(model_path, trust_remote_code=trust)
            model = vision_cls.from_pretrained(model_path, **kwargs)
            tokenizer = getattr(processor, "tokenizer", None) or AutoTokenizer.from_pretrained(
                model_path, trust_remote_code=trust
            )
        else:
            from transformers import AutoModelForCausalLM

            tokenizer = AutoTokenizer.from_pretrained(model_path, trust_remote_code=trust)
            model = AutoModelForCausalLM.from_pretrained(model_path, **kwargs)

        if tokenizer.pad_token_id is None and tokenizer.eos_token_id is not None:
            tokenizer.pad_token = tokenizer.eos_token

        if adapter_path:
            from peft import PeftModel

            model = PeftModel.from_pretrained(model, adapter_path)
            _log("attached LoRA adapter from %s", adapter_path)

        model.eval()

        _loaded_model_path = model_path
        _is_vlm = is_vlm
        split = _device_split(model)
        _send(
            {
                "type": "loaded",
                "id": req_id,
                "device": device,
                "offload": bool(max_memory),
                # Module counts per device, so the caller can say "38 layers on
                # the GPU, 12 in RAM" instead of guessing.
                "split": split,
                "max_memory": max_memory or None,
                "quantized": quant is not None or bool(prequantized),
                "prequantized": bool(prequantized),
            }
        )
        _log(
            "model loaded id=%s device=%s dtype=%s vlm=%s attn=%s",
            req_id, device, dtype, is_vlm, kwargs["attn_implementation"],
        )
        return model, tokenizer, processor, device

    except FileNotFoundError as exc:
        _send_error(req_id, "MODEL_LOAD_FAILED", f"Model not found: {model_path}. {exc}")
    except Exception as exc:  # noqa: BLE001
        msg = str(exc)
        lowered = msg.lower()
        if "out of memory" in lowered:
            msg = (
                f"{msg}\nThis GPU cannot hold {model_path} at the chosen precision. "
                "Retry with a 4-bit load, a smaller model, or route the model "
                "through a cudawebDC cluster."
            )
        elif "cannot import name" in lowered and "transformers" in lowered and trust:
            # Only when the repo's own modeling code actually ran. Guarding on
            # `trust` matters: without it this advice was attached to a failure
            # in *our* code too. SmolVLM2 ships no modeling code at all and is
            # natively supported, yet a stale `AutoModelForVision2Seq` import
            # here produced "this model ships its own modeling code ... use a
            # GGUF build through Ollama" - confidently wrong, and it pointed
            # away from the one-line cause.
            msg = (
                f"{msg}\nThis model ships its own modeling code, written for an "
                "older version of transformers than this build installs. "
                "transformers has no built-in implementation to fall back on for "
                "this architecture, so it cannot be loaded here. Use a GGUF build "
                "of the model through Ollama, or a repo whose architecture "
                "transformers supports natively."
            )
        _send_error(req_id, "MODEL_LOAD_FAILED", f"Failed to load model: {msg}")
    return None


# --------------------------------------------------------------------------
# generation
# --------------------------------------------------------------------------

def _generation_kwargs(options: Dict[str, Any], tokenizer: Any) -> Dict[str, Any]:
    max_tokens = int(options.get("max_tokens") or 512)
    temperature = float(options.get("temperature", 0.7))
    kwargs = {
        "max_new_tokens": max_tokens,
        "do_sample": temperature > 0,
        "temperature": temperature if temperature > 0 else None,
        "top_p": float(options.get("top_p", 1.0)),
        "repetition_penalty": float(options.get("repeat_penalty", 1.1)),
        "pad_token_id": tokenizer.pad_token_id or tokenizer.eos_token_id,
    }
    if options.get("topK") or options.get("top_k"):
        kwargs["top_k"] = int(options.get("topK") or options.get("top_k"))
    return {k: v for k, v in kwargs.items() if v is not None}


def _resolve_stop(options: Dict[str, Any]) -> List[str]:
    stop = options.get("stop")
    if stop and not isinstance(stop, list):
        stop = [stop]
    if not stop and _loaded_model_path:
        try:
            from model_template_util import get_model_stop_tokens

            stop = get_model_stop_tokens(_loaded_model_path)
        except Exception:
            stop = None
    return stop or []


def _trim_at_stop(text: str, stop: List[str]) -> str:
    for s in stop:
        if s and s in text:
            idx = text.index(s)
            # Do not trim when the stop string opens the response - that would
            # wipe the whole answer.
            if idx > 0:
                return text[:idx].rstrip()
            break
    return text


def _cleanup() -> None:
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    gc.collect()


def handle_generate(req_id, messages, options, model, tokenizer, processor, device):
    import torch

    _log("generate id=%s", req_id)
    try:
        inputs = _build_inputs(messages, model, tokenizer, processor, device, options)
        prompt_len = inputs["input_ids"].shape[-1]

        with torch.inference_mode():
            out = model.generate(**inputs, **_generation_kwargs(options, tokenizer))

        decoder = processor if (processor is not None and _is_vlm) else tokenizer
        text = decoder.decode(out[0][prompt_len:], skip_special_tokens=True)
        text = _trim_at_stop(text or "", _resolve_stop(options))

        _send({"type": "result", "id": req_id, "text": text})
        _log("generate done id=%s len=%s", req_id, len(text))
    except Exception as exc:  # noqa: BLE001
        _send_error(req_id, "GENERATION_ERROR", str(exc))
        _log("generate error id=%s: %s", req_id, exc)
    finally:
        _cleanup()


def handle_stream(req_id, messages, options, model, tokenizer, processor, device):
    import torch
    from transformers import StoppingCriteria, StoppingCriteriaList, TextIteratorStreamer

    class _Cancelled(StoppingCriteria):
        def __call__(self, input_ids, scores, **kw):
            return _check_cancelled(req_id)

    try:
        inputs = _build_inputs(messages, model, tokenizer, processor, device, options)
        streamer = TextIteratorStreamer(
            getattr(processor, "tokenizer", None) or tokenizer,
            skip_prompt=True,
            skip_special_tokens=True,
        )
        kwargs = {
            **inputs,
            **_generation_kwargs(options, tokenizer),
            "streamer": streamer,
            "stopping_criteria": StoppingCriteriaList([_Cancelled()]),
        }

        error_box: List[BaseException] = []

        def _run():
            try:
                with torch.inference_mode():
                    model.generate(**kwargs)
            except BaseException as exc:  # noqa: BLE001
                error_box.append(exc)

        thread = threading.Thread(target=_run, daemon=True)
        thread.start()

        stop = _resolve_stop(options)
        token_count = 0
        emitted = ""
        for seg in streamer:
            if _check_cancelled(req_id):
                break
            if not seg:
                continue
            emitted += seg
            if stop and any(s and s in emitted for s in stop):
                trimmed = _trim_at_stop(emitted, stop)
                tail = trimmed[len(emitted) - len(seg):]
                if tail:
                    _send({"type": "stream_token", "id": req_id, "token": tail})
                break
            _send({"type": "stream_token", "id": req_id, "token": seg})
            token_count += 1
            time.sleep(0)

        thread.join(timeout=5)
        if error_box:
            raise error_box[0]

        _send({"type": "stream_end", "id": req_id})
        _log("stream done id=%s tokens=%s", req_id, token_count)
    except Exception as exc:  # noqa: BLE001
        _send_error(req_id, "GENERATION_ERROR", str(exc))
        _log("stream error id=%s: %s", req_id, exc)
    finally:
        _cleanup()


def handle_cancel(req_id: str) -> None:
    global _cancel_request_id
    with _cancel_lock:
        _cancel_request_id = req_id
    _log("cancel id=%s", req_id)


def main() -> None:
    global _cancel_request_id

    # Keep the desktop responsive: the GPU is shared with the user's session.
    try:
        if hasattr(os, "nice"):
            os.nice(10)
    except OSError:
        pass

    _log("worker started (stdio JSON Lines)")
    model = tokenizer = processor = None
    device = "cpu"

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue

        msg_type = msg.get("type")
        req_id = msg.get("id", "")

        if msg_type == "load":
            _cancel_request_id = None
            result = handle_load(
                req_id,
                msg.get("model", "").strip(),
                adapter_path=msg.get("adapter_path") or msg.get("adapterPath") or None,
                options=msg.get("options") or {},
            )
            if result is not None:
                model, tokenizer, processor, device = result
            continue

        if msg_type == "cancel":
            handle_cancel(req_id)
            continue

        if msg_type in ("generate", "stream") and (model is None or tokenizer is None):
            _send_error(req_id, "MODEL_LOAD_FAILED", "No model loaded. Send a 'load' command first.")
            continue

        if msg_type == "generate":
            handle_generate(
                req_id, msg.get("messages", []), msg.get("options", {}),
                model, tokenizer, processor, device,
            )
            continue

        if msg_type == "stream":
            handle_stream(
                req_id, msg.get("messages", []), msg.get("options", {}),
                model, tokenizer, processor, device,
            )
            continue

        _send_error(req_id or "?", "UNKNOWN_COMMAND", f"Unknown message type: {msg_type!r}")


if __name__ == "__main__":
    main()
