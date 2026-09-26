#!/usr/bin/env python3
"""
GGUF Converter - PEFT/HuggingFace to GGUF conversion pipeline.

This module converts trained models (PEFT/LoRA adapters or full HF models)
to GGUF format for use with llama.cpp and Ollama.

Key features:
- Proper tokenizer chain validation (prevents hallucinations)
- Chat template embedding in GGUF (prevents format mismatch)
- Quantization detection with fail-fast (prevents silent quality loss)
- Simple progress reporting
- Clear error messages

Usage:
    python gguf_converter.py /path/to/model --base-model Qwen/Qwen2.5-7B -q f16

Environment:
    LLAMA_CPP_PATH: Path to llama.cpp directory (required)
"""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

GGUF_MAGIC = b"GGUF"
GGUF_MIN_SIZE = 1024  # Minimum viable GGUF file size
DEFAULT_QUANTIZATION = "f16"
SUBPROCESS_TIMEOUT = 3600  # 1 hour

# Quantization tensor suffixes that cannot be converted to GGUF
QUANT_TENSOR_SUFFIXES = (
    ".scales",
    ".biases",
    ".qweight",
    ".qzeros",
    ".g_idx",
    ".weight_scale_inv",
    "._scale",
)


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class ConversionError(Exception):
    """Raised for any conversion pipeline error."""
    pass


# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------


def log(msg: str) -> None:
    """Log message to stderr."""
    print(msg, file=sys.stderr, flush=True)


def log_info(msg: str) -> None:
    log(f"[INFO] {msg}")


def log_warn(msg: str) -> None:
    log(f"[WARN] {msg}")


def log_error(msg: str) -> None:
    log(f"[ERROR] {msg}")


# ---------------------------------------------------------------------------
# Progress Reporting
# ---------------------------------------------------------------------------


class ProgressReporter:
    """Simple progress reporter with percentage and message."""

    def __init__(self, callback: Optional[Callable[[int, str], None]] = None):
        self.callback = callback

    def report(self, percent: int, message: str) -> None:
        """Report progress (0-100%)."""
        log_info(f"[{percent}%] {message}")
        if self.callback:
            self.callback(percent, message)


# ---------------------------------------------------------------------------
# File Detection
# ---------------------------------------------------------------------------


def has_full_weights(model_path: Path) -> bool:
    """Check if directory contains full model weights (not just adapters)."""
    p = Path(model_path)
    if not p.is_dir():
        return False
    return (
        (p / "model.safetensors").exists()
        or (p / "pytorch_model.bin").exists()
        or any(p.glob("model-*.safetensors"))
    )


def detect_adapter_type(model_path: Path) -> Optional[str]:
    """
    Detect adapter type from directory structure.
    
    Returns:
        'legacy_adapters' for an adapter written beside the model dir
        'peft' for PEFT/LoRA adapters
        None for full weights (no adapters)
    
    Raises:
        ConversionError if directory structure is unrecognized
    """
    p = Path(model_path)

    # Adapter in an adapters/ subdirectory (older task layout)
    adapters_dir = p / "adapters"
    if adapters_dir.is_dir():
        if (adapters_dir / "adapters.safetensors").exists() or any(adapters_dir.glob("*.safetensors")):
            return "legacy_adapters"

    # ...or beside final_model/, which is where older runs put it
    parent_adapters_dir = p.parent / "adapters"
    if parent_adapters_dir.is_dir():
        if (parent_adapters_dir / "adapters.safetensors").exists() or any(parent_adapters_dir.glob("*.safetensors")):
            return "legacy_adapters"

    # Check for PEFT adapters (adapter_config.json + adapter_model.safetensors)
    if (p / "adapter_config.json").exists():
        if (p / "adapter_model.safetensors").exists() or (p / "adapter_model.bin").exists():
            return "peft"

    # Check for full weights
    if has_full_weights(p):
        return None

    # Check fused/ subdirectory
    fused = p / "fused"
    if fused.is_dir() and has_full_weights(fused):
        return None

    raise ConversionError(
        f"Unrecognized model structure at {model_path}. "
        f"Expected: adapters/ with a .safetensors adapter, "
        f"PEFT adapters (adapter_config.json + adapter_model.safetensors), "
        f"or full weights (model.safetensors / pytorch_model.bin)"
    )


def read_base_model_id(model_path: Path) -> Optional[str]:
    """Read base model ID from training_config.json or adapter_config.json."""
    p = Path(model_path)

    # Try training_config.json first
    for config_name in ["training_config.json", "adapter_config.json"]:
        config_path = p / config_name
        if not config_path.exists():
            # Also check parent directory
            config_path = p.parent / config_name
        if not config_path.exists():
            continue

        try:
            with open(config_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)

            # training_config.json format
            if "model_info" in cfg:
                model_info = cfg["model_info"]
                base_id = model_info.get("modelId") or model_info.get("modelName")
                if base_id:
                    return str(base_id).strip()

            # adapter_config.json format
            if "base_model_name_or_path" in cfg:
                return str(cfg["base_model_name_or_path"]).strip()

        except (OSError, json.JSONDecodeError):
            continue

    return None


# ---------------------------------------------------------------------------
# Quantization Detection
# ---------------------------------------------------------------------------


def list_safetensor_keys(model_path: Path) -> List[str]:
    """List all tensor names from safetensors files."""
    try:
        from safetensors import safe_open
    except ImportError:
        log_warn("safetensors not installed, cannot inspect tensors")
        return []

    p = Path(model_path)
    keys = []

    # Check index file for sharded models
    index_path = p / "model.safetensors.index.json"
    if index_path.is_file():
        try:
            with open(index_path, "r", encoding="utf-8") as f:
                index = json.load(f)
            return list(index.get("weight_map", {}).keys())
        except (OSError, json.JSONDecodeError):
            pass

    # Check individual safetensor files
    for sf in p.glob("*.safetensors"):
        if sf.name.startswith("adapter_"):
            continue
        try:
            with safe_open(str(sf), framework="pt") as f:
                keys.extend(f.keys())
        except Exception:
            continue

    return sorted(set(keys))


def detect_quantization(model_path: Path) -> Dict[str, Any]:
    """
    Detect if model has quantization tensors that will be stripped.
    
    Returns:
        {
            "quantized": bool,
            "quant_tensor_count": int,
            "total_tensor_count": int,
            "quant_ratio": float,
            "sample_tensors": list (first 5)
        }
    """
    keys = list_safetensor_keys(model_path)
    if not keys:
        return {"quantized": False, "quant_tensor_count": 0, "total_tensor_count": 0}

    quant_tensors = [k for k in keys if any(k.endswith(s) for s in QUANT_TENSOR_SUFFIXES)]

    return {
        "quantized": len(quant_tensors) > 0,
        "quant_tensor_count": len(quant_tensors),
        "total_tensor_count": len(keys),
        "quant_ratio": len(quant_tensors) / len(keys) if keys else 0,
        "sample_tensors": quant_tensors[:5],
    }


def strip_quantization_tensors(model_path: Path) -> int:
    """
    Remove quantization tensors (.scales, .biases, etc.) from safetensors files.
    
    This is necessary because llama.cpp cannot map these tensors.
    
    Returns:
        Number of tensors stripped
    """
    try:
        from safetensors.torch import load_file, save_file
    except ImportError:
        log_warn("safetensors not installed, cannot strip quantization tensors")
        return 0

    p = Path(model_path)
    stripped_count = 0

    # Handle single model.safetensors
    single_path = p / "model.safetensors"
    if single_path.is_file():
        try:
            tensors = load_file(str(single_path))
            to_remove = [k for k in tensors.keys() if any(k.endswith(s) for s in QUANT_TENSOR_SUFFIXES)]
            
            if to_remove:
                for k in to_remove:
                    del tensors[k]
                save_file(tensors, str(single_path))
                stripped_count += len(to_remove)
                log_info(f"Stripped {len(to_remove)} quantization tensors from model.safetensors")
        except Exception as e:
            log_warn(f"Could not strip tensors from model.safetensors: {e}")

    # Handle sharded models (model.safetensors.index.json)
    index_path = p / "model.safetensors.index.json"
    if index_path.is_file():
        try:
            with open(index_path, "r", encoding="utf-8") as f:
                index = json.load(f)
            
            weight_map = index.get("weight_map", {})
            to_remove_from_index = []
            
            # Group tensors by file
            files_to_process = {}
            for tensor_name, file_name in weight_map.items():
                if any(tensor_name.endswith(s) for s in QUANT_TENSOR_SUFFIXES):
                    if file_name not in files_to_process:
                        files_to_process[file_name] = []
                    files_to_process[file_name].append(tensor_name)
                    to_remove_from_index.append(tensor_name)
            
            # Process each file
            for file_name, tensor_names in files_to_process.items():
                file_path = p / file_name
                if not file_path.is_file():
                    continue
                try:
                    tensors = load_file(str(file_path))
                    for k in tensor_names:
                        if k in tensors:
                            del tensors[k]
                    save_file(tensors, str(file_path))
                    stripped_count += len(tensor_names)
                except Exception as e:
                    log_warn(f"Could not strip tensors from {file_name}: {e}")
            
            # Update index
            if to_remove_from_index:
                for k in to_remove_from_index:
                    if k in weight_map:
                        del weight_map[k]
                with open(index_path, "w", encoding="utf-8") as f:
                    json.dump(index, f, indent=2)
                log_info(f"Updated index file after stripping {len(to_remove_from_index)} tensors")
                
        except Exception as e:
            log_warn(f"Could not process sharded model: {e}")

    return stripped_count


def handle_quantization(model_path: Path, force_strip: bool = False) -> None:
    """
    Check for quantization and fail-fast if problematic.
    If force_strip=True, also strips the quantization tensors from safetensors.
    
    Args:
        model_path: Path to model
        force_strip: If True, proceed with warning and strip tensors
        
    Raises:
        ConversionError if heavily quantized and force_strip=False
    """
    quant_info = detect_quantization(model_path)

    if not quant_info["quantized"]:
        return

    count = quant_info["quant_tensor_count"]
    ratio = quant_info["quant_ratio"]

    if ratio > 0.3:
        # Heavily quantized - this will cause significant quality loss
        msg = (
            f"Model is heavily quantized ({count} quantization tensors, {ratio:.0%} of total). "
            f"GGUF conversion will strip these, causing significant quality loss.\n\n"
            f"Options:\n"
            f"1. Re-train without quantization (recommended)\n"
            f"2. Use Local HF (CUDA) inference directly instead of GGUF\n"
            f"3. Use --force-strip to proceed anyway (quality will degrade)"
        )
        if force_strip:
            log_warn(msg)
            log_warn("Proceeding with --force-strip")
            # Actually strip the tensors
            stripped = strip_quantization_tensors(model_path)
            log_info(f"Stripped {stripped} quantization tensors from model files")
        else:
            raise ConversionError(msg)
    else:
        # Lightly quantized - warn and strip
        log_warn(f"Model has {count} quantization tensors ({ratio:.1%} of total)")
        log_warn("These will be stripped during GGUF conversion - minor quality impact expected")
        stripped = strip_quantization_tensors(model_path)
        if stripped:
            log_info(f"Stripped {stripped} quantization tensors")


# ---------------------------------------------------------------------------
# Tokenizer Handling
# ---------------------------------------------------------------------------


def validate_tokenizer(model_path: Path, base_model_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Validate tokenizer and return metadata.
    
    Checks:
    - Tokenizer can be loaded
    - Vocab size matches base model (if provided)
    - Required special tokens exist (bos, eos)
    
    Returns:
        {
            "vocab_size": int,
            "bos_token": str,
            "eos_token": str,
            "chat_template": str or None
        }
    """
    from transformers import AutoTokenizer

    try:
        local_tok = AutoTokenizer.from_pretrained(str(model_path), trust_remote_code=True)
    except Exception as e:
        raise ConversionError(f"Cannot load tokenizer from {model_path}: {e}")

    # Compare vocab size with base model
    if base_model_id:
        try:
            base_tok = AutoTokenizer.from_pretrained(base_model_id, trust_remote_code=True)
            if len(local_tok) != len(base_tok):
                raise ConversionError(
                    f"Tokenizer vocab size mismatch: local={len(local_tok)}, base={len(base_tok)}. "
                    f"This will cause hallucinations. Ensure tokenizer matches the base model."
                )
        except Exception as e:
            if "vocab size mismatch" in str(e):
                raise
            log_warn(f"Could not validate against base tokenizer: {e}")

    # Check required special tokens
    if local_tok.eos_token is None:
        raise ConversionError(
            "Tokenizer missing eos_token. This will cause infinite generation. "
            "Ensure tokenizer_config.json has eos_token defined."
        )

    # bos_token is optional for some models (e.g., Qwen uses <|im_start|> instead)
    bos = local_tok.bos_token
    if bos is None:
        log_warn("Tokenizer has no bos_token (may be fine for some models like Qwen)")

    chat_template = getattr(local_tok, "chat_template", None)

    return {
        "vocab_size": len(local_tok),
        "bos_token": bos,
        "eos_token": local_tok.eos_token,
        "chat_template": chat_template,
    }


def ensure_tokenizer(output_path: Path, adapter_path: Optional[Path], base_model_id: str) -> None:
    """
    Ensure tokenizer files are present in output directory.
    
    Priority:
    1. Use adapter tokenizer if present
    2. Fall back to base model tokenizer
    
    Also ensures chat_template is in tokenizer_config.json for GGUF embedding.
    """
    from transformers import AutoTokenizer

    output_path = Path(output_path)
    tok_config_path = output_path / "tokenizer_config.json"

    # Check if tokenizer already exists
    if (output_path / "tokenizer.json").exists() and tok_config_path.exists():
        # Verify chat_template is present
        _ensure_chat_template_in_config(tok_config_path, base_model_id)
        return

    # Try to copy from adapter path first
    if adapter_path:
        adapter_path = Path(adapter_path)
        tok_files = ["tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.json", "merges.txt"]
        copied = False
        for fname in tok_files:
            src = adapter_path / fname
            if src.exists():
                shutil.copy2(src, output_path / fname)
                copied = True
        if copied:
            _ensure_chat_template_in_config(tok_config_path, base_model_id)
            return

    # Fall back to base model tokenizer
    log_info(f"Loading tokenizer from base model: {base_model_id}")
    try:
        tok = AutoTokenizer.from_pretrained(base_model_id, trust_remote_code=True)
        tok.save_pretrained(str(output_path))
        log_info("Saved base model tokenizer to output directory")
    except Exception as e:
        raise ConversionError(f"Cannot load tokenizer from base model {base_model_id}: {e}")


def _ensure_chat_template_in_config(tok_config_path: Path, base_model_id: str) -> None:
    """Ensure chat_template is in tokenizer_config.json for GGUF embedding."""
    if not tok_config_path.exists():
        return

    try:
        with open(tok_config_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, json.JSONDecodeError):
        return

    if cfg.get("chat_template"):
        return  # Already has template

    # Try to get from base model
    try:
        from transformers import AutoTokenizer
        base_tok = AutoTokenizer.from_pretrained(base_model_id, trust_remote_code=True)
        if hasattr(base_tok, "chat_template") and base_tok.chat_template:
            cfg["chat_template"] = base_tok.chat_template
            with open(tok_config_path, "w", encoding="utf-8") as f:
                json.dump(cfg, f, indent=2, ensure_ascii=False)
            log_info("Added chat_template from base model to tokenizer_config.json")
    except Exception as e:
        log_warn(f"Could not add chat_template from base model: {e}")


# ---------------------------------------------------------------------------
# Config Handling
# ---------------------------------------------------------------------------


def validate_config(model_path: Path) -> Dict[str, Any]:
    """
    Validate config.json and return metadata.
    
    Returns:
        {
            "model_type": str,
            "hidden_size": int,
            "vocab_size": int,
            "max_position_embeddings": int
        }
    """
    config_path = Path(model_path) / "config.json"
    if not config_path.exists():
        raise ConversionError(f"Missing config.json at {model_path}")

    try:
        with open(config_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        raise ConversionError(f"Cannot read config.json: {e}")

    # Check required fields for GGUF conversion
    required = ["model_type", "hidden_size", "num_hidden_layers"]
    missing = [f for f in required if f not in cfg]
    if missing:
        raise ConversionError(f"config.json missing required fields: {missing}")

    return {
        "model_type": cfg["model_type"],
        "hidden_size": cfg["hidden_size"],
        "vocab_size": cfg.get("vocab_size"),
        "max_position_embeddings": cfg.get("max_position_embeddings", 2048),
    }


def sanitize_config_for_gguf(config_path: Path) -> bool:
    """
    Remove or fix quantization_config in config.json that causes llama.cpp errors.
    
    Some quantized checkpoints carry a quantization_config with no quant_method, which causes:
    'Quant method is not yet supported: None'
    
    Returns True if config was modified.
    """
    if not config_path.exists():
        return False

    try:
        with open(config_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, json.JSONDecodeError):
        return False

    modified = False

    # Check for problematic quantization_config
    qc = cfg.get("quantization_config")
    if isinstance(qc, dict):
        quant_method = qc.get("quant_method")
        # llama.cpp only supports: bitnet, fp8, gptq, compressed-tensors
        supported_methods = {"bitnet", "fp8", "gptq", "compressed-tensors"}
        if quant_method not in supported_methods:
            del cfg["quantization_config"]
            modified = True
            log_info(f"Removed unsupported quantization_config (quant_method={quant_method!r})")

    # Also remove the bare `quantization` key some exporters emit
    if "quantization" in cfg:
        del cfg["quantization"]
        modified = True
        log_info("Removed stray quantization config")

    if modified:
        with open(config_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=4, ensure_ascii=False)

    return modified


def complete_config(output_path: Path, base_model_id: str) -> None:
    """
    Ensure config.json has all fields needed for GGUF conversion.
    Merges missing fields from base model config.
    """
    config_path = Path(output_path) / "config.json"
    if not config_path.exists():
        # Copy entire config from base model
        try:
            from transformers import AutoConfig
            base_cfg = AutoConfig.from_pretrained(base_model_id, trust_remote_code=True)
            base_cfg.save_pretrained(str(output_path))
            log_info("Copied config.json from base model")
            return
        except Exception as e:
            raise ConversionError(f"Cannot get config from base model {base_model_id}: {e}")

    # Load existing config and merge missing fields
    try:
        with open(config_path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        raise ConversionError(f"Cannot read config.json: {e}")

    # Fields that GGUF conversion needs
    required_fields = [
        "model_type",
        "hidden_size",
        "num_hidden_layers",
        "num_attention_heads",
        "vocab_size",
        "max_position_embeddings",
        "rms_norm_eps",
        "rope_theta",
    ]

    missing = [f for f in required_fields if f not in cfg]
    if not missing:
        return  # All fields present

    # Get missing fields from base model
    try:
        from transformers import AutoConfig
        base_cfg = AutoConfig.from_pretrained(base_model_id, trust_remote_code=True)

        for field in missing:
            if hasattr(base_cfg, field):
                cfg[field] = getattr(base_cfg, field)
                log_info(f"Added missing config field from base: {field}")

        with open(config_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)

    except Exception as e:
        log_warn(f"Could not complete config from base model: {e}")


# ---------------------------------------------------------------------------
# GGUF Utilities
# ---------------------------------------------------------------------------


def get_gguf_tensor_count(gguf_path: Path) -> Tuple[Optional[int], Optional[int]]:
    """
    Read tensor_count and kv_count from GGUF header.
    
    Returns:
        (tensor_count, kv_count) or (None, None) if cannot read
    """
    try:
        with open(gguf_path, "rb") as f:
            magic = f.read(4)
            if magic != GGUF_MAGIC:
                return None, None
            f.read(4)  # version
            buf = f.read(16)
        if len(buf) < 16:
            return None, None
        tensor_count, kv_count = struct.unpack("<QQ", buf)
        return int(tensor_count), int(kv_count)
    except (OSError, struct.error):
        return None, None


def validate_gguf(gguf_path: Path, expected_vocab_size: Optional[int] = None) -> None:
    """
    Validate GGUF file is complete and loadable.
    
    Checks:
    - Magic bytes
    - File size
    - Tensor count > 0
    """
    p = Path(gguf_path)

    if not p.exists():
        raise ConversionError(f"GGUF file does not exist: {gguf_path}")

    # Check magic bytes
    try:
        with open(p, "rb") as f:
            magic = f.read(4)
    except OSError as e:
        raise ConversionError(f"Cannot read GGUF file: {e}")

    if magic != GGUF_MAGIC:
        raise ConversionError(f"Invalid GGUF magic: {magic!r}, expected {GGUF_MAGIC!r}")

    # Check file size
    size = p.stat().st_size
    if size < GGUF_MIN_SIZE:
        raise ConversionError(f"GGUF file too small: {size} bytes (minimum {GGUF_MIN_SIZE})")

    # Check tensor count
    tensor_count, kv_count = get_gguf_tensor_count(p)
    if tensor_count is None:
        log_warn("Could not read GGUF header")
    elif tensor_count == 0:
        raise ConversionError(
            "GGUF has 0 tensors (no weights). "
            "This usually means the source directory had only config/tokenizer, not model weights. "
            "Ensure you are converting from the merged model directory, not the adapter."
        )
    elif tensor_count < 50:
        log_warn(f"Low tensor count ({tensor_count}) - model may be incomplete")

    log_info(f"GGUF validation passed: {tensor_count} tensors, {kv_count} metadata entries")


def verify_chat_template_in_gguf(gguf_path: Path) -> bool:
    """
    Verify chat template was embedded in GGUF metadata.
    Requires 'gguf' package for full verification.
    """
    try:
        import gguf
        reader = gguf.GGUFReader(str(gguf_path))

        for key in reader.fields.keys():
            if "chat_template" in key.lower():
                log_info("Chat template embedded in GGUF metadata")
                return True

        log_warn("Chat template not found in GGUF metadata - Ollama may use wrong format")
        return False
    except ImportError:
        log_info("Install 'gguf' package for chat template verification")
        return True  # Assume OK if can't verify
    except Exception as e:
        log_warn(f"Could not verify chat template in GGUF: {e}")
        return True


# ---------------------------------------------------------------------------
# llama.cpp Integration
# ---------------------------------------------------------------------------


def _converter_candidates():
    """Every place the llama.cpp converter might reasonably be, in order.

    This looked in exactly two: $LLAMA_CPP_PATH and ~/llama.cpp. Neither is
    created by installing cudaweb, so on a machine where nobody had cloned
    llama.cpp by hand, GGUF conversion could never succeed - and the failure
    arrived as "Training warning: {error}" with the reason swallowed by a
    broken i18n placeholder, which is how it went unnoticed.

    cudaweb now ships the converter itself, under python/vendor/llama_cpp, so
    the bundled copy is tried first and the hand-cloned locations below only
    act as an override for somebody running a newer or patched llama.cpp.
    """
    import os
    from pathlib import Path

    seen = []

    def add(base):
        if not base:
            return
        base = Path(base)
        # Either the directory holding the script, or the script itself.
        if base.is_file() and base.name.endswith(".py"):
            seen.append(base)
            return
        for name in ("convert_hf_to_gguf.py", "convert-hf-to-gguf.py"):
            seen.append(base / name)

    # An explicit override always wins, so a user who wants their own llama.cpp
    # checkout is never overruled by the bundled copy.
    add(os.environ.get("LLAMA_CPP_PATH"))

    # The copy that ships with cudaweb. python/services/ and python/vendor/ sit
    # side by side both in the repo and under resources/ in a packaged build, so
    # one relative path covers dev and production.
    add(Path(__file__).resolve().parent.parent / "vendor" / "llama_cpp")

    # Somewhere the app itself controls, so a converter placed by cudaweb (or
    # dropped in by hand next to the runtime) is found without the user having
    # to set an environment variable.
    runtime_dir = os.environ.get("CUDAWEB_RUNTIME_DIR")
    if runtime_dir:
        add(Path(runtime_dir) / "llama.cpp")
    resources = os.environ.get("RESOURCES_PATH")
    if resources:
        add(Path(resources) / "llama.cpp")

    home = Path.home()
    add(home / "llama.cpp")
    add(home / "Documents" / "llama.cpp")
    add(home / "source" / "llama.cpp")
    add(home / "src" / "llama.cpp")

    return seen


def find_converter() -> Path:
    """
    Find llama.cpp convert_hf_to_gguf.py script.

    Raises:
        ConversionError if not found, naming every path that was tried.
    """
    candidates = _converter_candidates()
    for candidate in candidates:
        try:
            if candidate.exists():
                return candidate
        except OSError:
            continue

    # Name what was tried. "Not found" without a list is the kind of message
    # that sends somebody to reinstall the whole application.
    tried = "\n".join("  " + str(c) for c in candidates)
    raise ConversionError(
        "llama.cpp converter not found, so the model could not be exported to GGUF.\n\n"
        "The training itself SUCCEEDED - the merged model is in the run's output\n"
        "folder and can be used with the Local HF provider. Only the GGUF export,\n"
        "which is what Ollama and llama.cpp read, needs this script.\n\n"
        "cudaweb ships this converter at python/vendor/llama_cpp, so finding it\n"
        "missing means the install is incomplete - reinstall the app, or set\n"
        "LLAMA_CPP_PATH to your own llama.cpp checkout.\n\n"
        "Looked in:\n%s" % tried
    )

def run_gguf_conversion(
    model_path: Path,
    output_file: Path,
    quantization: str = "f16",
) -> Path:
    """
    Run llama.cpp convert_hf_to_gguf.py.
    
    Args:
        model_path: Path to HuggingFace model directory
        output_file: Path for output GGUF file
        quantization: Output type (f16, bf16, f32, q8_0, etc.)
        
    Returns:
        Path to output GGUF file
    """
    converter = find_converter()

    cmd = [
        sys.executable,
        str(converter),
        str(model_path),
        "--outfile", str(output_file),
        "--outtype", quantization,
    ]

    log_info(f"Running: {' '.join(cmd)}")

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=SUBPROCESS_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        raise ConversionError(f"GGUF conversion timed out after {SUBPROCESS_TIMEOUT}s")

    if result.returncode != 0:
        # Extract useful error message
        stderr = result.stderr or ""
        if "Can not map tensor" in stderr:
            raise ConversionError(
                f"GGUF conversion failed: tensor mapping error. "
                f"This usually means the model has unsupported tensor types.\n"
                f"Stderr: {stderr[-500:]}"
            )
        raise ConversionError(f"GGUF conversion failed (exit {result.returncode}):\n{stderr[-1000:]}")

    if not output_file.exists():
        raise ConversionError("GGUF conversion completed but output file not found")

    return output_file


# ---------------------------------------------------------------------------
# Adapter Merging
# ---------------------------------------------------------------------------


def merge_peft_adapters(
    base_model_id: str,
    adapter_path: Path,
    output_path: Path,
) -> Path:
    """
    Merge PEFT/LoRA adapters with base model.
    
    Args:
        base_model_id: HuggingFace model ID or path
        adapter_path: Path to PEFT adapter directory
        output_path: Path for merged output
        
    Returns:
        Path to merged model directory
    """
    try:
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from peft import PeftModel
    except ImportError as e:
        raise ConversionError(f"Required packages not installed: {e}. Install: pip install transformers peft")

    output_path = Path(output_path)
    output_path.mkdir(parents=True, exist_ok=True)

    log_info(f"Loading base model: {base_model_id}")

    try:
        base_model = AutoModelForCausalLM.from_pretrained(
            base_model_id,
            trust_remote_code=True,
            low_cpu_mem_usage=True,
        )
    except Exception as e:
        raise ConversionError(f"Cannot load base model {base_model_id}: {e}")

    log_info(f"Loading PEFT adapters from: {adapter_path}")

    try:
        peft_model = PeftModel.from_pretrained(base_model, str(adapter_path))
    except Exception as e:
        raise ConversionError(f"Cannot load PEFT adapters: {e}")

    log_info("Merging adapters...")
    try:
        merged = peft_model.merge_and_unload()
    except Exception as e:
        raise ConversionError(f"Merge failed: {e}")

    log_info(f"Saving merged model to: {output_path}")
    merged.save_pretrained(str(output_path))

    # Save tokenizer
    try:
        tok = AutoTokenizer.from_pretrained(base_model_id, trust_remote_code=True)
        tok.save_pretrained(str(output_path))
    except Exception as e:
        log_warn(f"Could not save tokenizer: {e}")

    return output_path


# ---------------------------------------------------------------------------
# Main Conversion Function
# ---------------------------------------------------------------------------


def convert(
    model_path: str,
    output_dir: Optional[str] = None,
    base_model_id: Optional[str] = None,
    quantization: str = DEFAULT_QUANTIZATION,
    force_strip: bool = False,
    progress_callback: Optional[Callable[[int, str], None]] = None,
) -> str:
    """
    Convert model to GGUF format.
    
    Handles:
    - PEFT LoRA adapters (merged into the base model first)
    - PEFT/LoRA adapters (merges with base model first)
    - Full HuggingFace models (converts directly)
    
    Args:
        model_path: Path to model directory (adapters or full weights)
        output_dir: Output directory (default: model_path/gguf)
        base_model_id: Base model ID for adapter merging (auto-detected if not provided)
        quantization: Output quantization type (f16, bf16, f32, q8_0, etc.)
        force_strip: If True, proceed even with heavy quantization
        progress_callback: Optional callback(percent, message) for progress updates
        
    Returns:
        Path to output GGUF file
        
    Raises:
        ConversionError on any failure
    """
    progress = ProgressReporter(progress_callback)
    model_path = Path(model_path)

    if not model_path.exists():
        raise ConversionError(f"Model path does not exist: {model_path}")

    output_dir = Path(output_dir) if output_dir else model_path / "gguf"
    output_dir.mkdir(parents=True, exist_ok=True)

    progress.report(0, "Starting GGUF conversion")

    # Step 1: Detect model type
    progress.report(5, "Detecting model type")
    adapter_type = detect_adapter_type(model_path)
    log_info(f"Model type: {adapter_type or 'full weights'}")

    # Step 2: Get base model ID if needed
    if adapter_type and not base_model_id:
        base_model_id = read_base_model_id(model_path)
        if not base_model_id:
            raise ConversionError(
                "base_model_id required for adapter models but could not be auto-detected. "
                "Provide --base-model argument."
            )
    log_info(f"Base model: {base_model_id}")

    # Step 3: Merge/fuse adapters if needed
    if adapter_type == "legacy_adapters":
        # Older task folders wrote the adapter beside final_model/ rather than
        # inside it. Same PEFT format underneath, only the location differs.
        progress.report(10, "Merging adapters with base model")
        adapters_dir = model_path / "adapters"
        if not adapters_dir.is_dir():
            adapters_dir = model_path.parent / "adapters"
        if not adapters_dir.is_dir():
            adapters_dir = model_path
        log_info(f"Using adapters from: {adapters_dir}")
        merged_path = output_dir / "merged"
        full_weights_path = merge_peft_adapters(base_model_id, adapters_dir, merged_path)
        progress.report(40, "Adapter merge complete")

    elif adapter_type == "peft":
        progress.report(10, "Merging PEFT adapters with base model")
        merged_path = output_dir / "merged"
        full_weights_path = merge_peft_adapters(base_model_id, model_path, merged_path)
        progress.report(40, "PEFT merge complete")

    else:
        # Full weights - check for fused/ subdirectory
        if has_full_weights(model_path):
            full_weights_path = model_path
        elif has_full_weights(model_path / "fused"):
            full_weights_path = model_path / "fused"
        else:
            raise ConversionError(f"No full weights found at {model_path}")
        progress.report(10, "Using existing full weights")

    # Step 4: Check for quantization issues
    progress.report(45, "Checking for quantization")
    handle_quantization(full_weights_path, force_strip=force_strip)

    # Step 5: Ensure tokenizer and config
    progress.report(50, "Validating tokenizer")
    if adapter_type == "legacy_adapters":
        # Check model_path/adapters first, then parent/adapters
        adapter_tok_path = model_path / "adapters"
        if not adapter_tok_path.is_dir():
            adapter_tok_path = model_path.parent / "adapters"
    else:
        adapter_tok_path = model_path
    ensure_tokenizer(full_weights_path, adapter_tok_path, base_model_id)
    tok_meta = validate_tokenizer(full_weights_path, base_model_id)
    log_info(f"Tokenizer: vocab_size={tok_meta['vocab_size']}, eos={tok_meta['eos_token']!r}")

    progress.report(55, "Validating config")
    complete_config(full_weights_path, base_model_id)
    # Sanitize config to remove unsupported quantization_config
    sanitize_config_for_gguf(full_weights_path / "config.json")
    cfg_meta = validate_config(full_weights_path)
    log_info(f"Config: model_type={cfg_meta['model_type']}, hidden_size={cfg_meta['hidden_size']}")

    # Step 6: Convert to GGUF
    progress.report(60, "Converting to GGUF format")
    output_file = output_dir / f"model-{quantization}.gguf"
    gguf_path = run_gguf_conversion(full_weights_path, output_file, quantization)
    progress.report(90, "GGUF conversion complete")

    # Step 7: Validate output
    progress.report(95, "Validating GGUF file")
    validate_gguf(gguf_path, tok_meta["vocab_size"])
    verify_chat_template_in_gguf(gguf_path)

    progress.report(100, f"Success: {gguf_path}")
    return str(gguf_path)


# ---------------------------------------------------------------------------
# Backward Compatibility Functions
# ---------------------------------------------------------------------------


def is_gguf_valid(path: str) -> Tuple[bool, str]:
    """
    Check if a file has valid GGUF magic (backward compatible).
    
    Returns:
        (True, "") if valid, (False, "reason") if not
    """
    p = Path(path)
    if not p.exists():
        return False, "File does not exist"
    if not p.is_file():
        return False, "Path is not a file"
    try:
        size = p.stat().st_size
    except OSError as e:
        return False, f"Cannot read file: {e}"
    if size < GGUF_MIN_SIZE:
        return False, f"File too small ({size} bytes)"
    try:
        with open(p, "rb") as f:
            magic = f.read(4)
    except OSError as e:
        return False, f"Cannot read file: {e}"
    if magic != GGUF_MAGIC:
        return False, f"Invalid GGUF magic: {magic!r}"
    return True, ""


def is_gguf_valid_for_ollama(path: str) -> Tuple[bool, str]:
    """
    Check if a GGUF file is valid and loadable by Ollama (backward compatible).
    
    Returns:
        (True, "") if valid, (False, "reason") if not
    """
    valid, msg = is_gguf_valid(path)
    if not valid:
        return False, msg
    tensor_count, kv_count = get_gguf_tensor_count(Path(path))
    if tensor_count is None:
        return False, "Could not read GGUF header"
    if tensor_count == 0:
        return False, (
            "GGUF has 0 tensors (no model weights). "
            "Usually caused by converting a directory with only config/tokenizer."
        )
    return True, ""


def get_gguf_tensor_and_kv_count(path: str) -> Tuple[Optional[int], Optional[int]]:
    """
    Get tensor and kv count from GGUF file (backward compatible wrapper).
    """
    return get_gguf_tensor_count(Path(path))


def check_llama_cpp_available() -> bool:
    """
    Check if llama.cpp is available (backward compatible).
    """
    try:
        find_converter()
        return True
    except ConversionError:
        return False


def convert_to_gguf(
    model_path: str,
    output_dir: Optional[str] = None,
    quantization: str = "f16",
    progress_callback: Optional[Callable[[str], None]] = None,
    skip_merge: bool = False,
) -> Optional[str]:
    """
    Convert model to GGUF (backward compatible wrapper).
    
    This function provides backward compatibility with the old API.
    New code should use convert() directly.
    """
    # Adapt old-style progress callback (message only) to new style (percent, message)
    def adapted_callback(percent: int, message: str) -> None:
        if progress_callback:
            progress_callback(message)

    try:
        return convert(
            model_path=model_path,
            output_dir=output_dir,
            quantization=quantization,
            progress_callback=adapted_callback,
        )
    except ConversionError as e:
        log_error(str(e))
        return None
    except Exception as e:
        log_error(f"Conversion failed: {e}")
        return None


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main() -> None:
    """CLI entry point."""
    import argparse

    parser = argparse.ArgumentParser(
        description="Convert PEFT/HuggingFace models to GGUF format",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Convert an adapter model
  python gguf_converter.py /path/to/adapter/model --base-model Qwen/Qwen3-8B
  
  # Convert PEFT adapter model
  python gguf_converter.py /path/to/peft/model --base-model meta-llama/Llama-3-8B
  
  # Convert full HuggingFace model
  python gguf_converter.py /path/to/hf/model -q f16
  
  # Force conversion despite quantization warnings
  python gguf_converter.py /path/to/model --force-strip

Environment:
  LLAMA_CPP_PATH  Path to llama.cpp directory (required)
""",
    )
    parser.add_argument("model_path", help="Path to model directory")
    parser.add_argument("--output-dir", "-o", help="Output directory (default: model_path/gguf)")
    parser.add_argument("--base-model", "-b", help="Base model ID for adapter merging")
    parser.add_argument("--quantization", "-q", default=DEFAULT_QUANTIZATION,
                        help=f"Output quantization: f16, bf16, f32, q8_0, etc. (default: {DEFAULT_QUANTIZATION})")
    parser.add_argument("--force-strip", action="store_true",
                        help="Proceed even if model has heavy quantization (quality will degrade)")

    args = parser.parse_args()

    try:
        result = convert(
            model_path=args.model_path,
            output_dir=args.output_dir,
            base_model_id=args.base_model,
            quantization=args.quantization,
            force_strip=args.force_strip,
        )
        print(result)
        sys.exit(0)
    except ConversionError as e:
        log_error(str(e))
        sys.exit(1)
    except KeyboardInterrupt:
        log_error("Interrupted")
        sys.exit(130)
    except Exception as e:
        log_error(f"Unexpected error: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    main()
