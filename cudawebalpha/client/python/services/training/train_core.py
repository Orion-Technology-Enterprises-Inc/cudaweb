#!/usr/bin/env python3
"""
Single linear training pipeline: load model/tokenizer, load data, train, save, optional GGUF.
"""

import json
import math
import os
import sys
import warnings
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import torch
from torch.nn import Linear
from torch.utils.data import Dataset
from transformers import (
    AutoConfig,
    AutoModel,
    AutoModelForCausalLM,
    AutoTokenizer,
    BitsAndBytesConfig,
    DataCollatorForLanguageModeling,
    Trainer,
    TrainerCallback,
    TrainerControl,
    TrainingArguments,
)
from peft import LoraConfig, TaskType, get_peft_model, prepare_model_for_kbit_training

# Ensure services dir is on path for path_utils, system_utils
_services_dir = Path(__file__).resolve().parent.parent
if str(_services_dir) not in sys.path:
    sys.path.insert(0, str(_services_dir))

from path_utils import get_models_dir, normalize_and_save_path
from system_utils import detect_device, get_cpu_count, get_optimal_dataloader_workers

try:
    from .config import get_training_config
    from .dataset import (
        load_and_validate_dataset,
        resolve_dataset_sources,
        serialize_for_model,
        TrainingDataset,
    )
    from .output import emit_error, emit_progress
    from .task_state import get_task, update_task
    from .data_collator import CustomDataCollatorForLanguageModeling
    from .loss_computer import compute_loss
    from .speed_tracker import SpeedTracker
    from .shutdown_flag import get_shutdown_requested, check_stop_file
except ImportError:
    from config import get_training_config
    from dataset import (
        load_and_validate_dataset,
        resolve_dataset_sources,
        serialize_for_model,
        TrainingDataset,
    )
    from output import emit_error, emit_progress
    from task_state import get_task, update_task
    from data_collator import CustomDataCollatorForLanguageModeling
    from loss_computer import compute_loss
    from speed_tracker import SpeedTracker
    from shutdown_flag import get_shutdown_requested, check_stop_file


def _resolve_model_name(model_info: Dict[str, Any]) -> str:
    """Resolve HuggingFace model name from model_info (modelId or modelName)."""
    provider = (model_info.get("providerName") or "").lower()
    model_id = model_info.get("modelId") or ""
    model_name = model_info.get("modelName") or ""
    if provider == "ollama":
        hf_map = {
            "llama2": "meta-llama/Llama-2-7b-hf",
            "llama3": "meta-llama/Meta-Llama-3-8B",
            "mistral": "mistralai/Mistral-7B-v0.1",
            "qwen": "Qwen/Qwen-7B",
            "phi": "microsoft/phi-2",
            "gemma": "google/gemma-2b",
        }
        search = (model_id + " " + model_name).lower()
        for k, v in hf_map.items():
            if k in search:
                return v
        return "microsoft/DialoGPT-medium"
    name = model_id or model_name
    return name or "microsoft/DialoGPT-medium"


def _is_local_path(path: str) -> bool:
    if not path:
        return False
    p = Path(path)
    if p.is_absolute() or str(p).startswith("./") or str(p).startswith("../"):
        return True
    return p.exists() and p.is_dir()


def _validate_local_model(path: str) -> bool:
    p = Path(path)
    if not p.exists() or not p.is_dir():
        return False
    if not (p / "config.json").exists():
        return False
    return (
        (p / "pytorch_model.bin").exists()
        or (p / "model.safetensors").exists()
        or any(f.startswith("pytorch_model") for f in os.listdir(p))
        or any(f.startswith("model-") for f in os.listdir(p))
    )


def _detect_lora_target_modules(model: Any) -> List[str]:
    """Detect target module names for LoRA from model architecture."""
    all_names = [name for name, _ in model.named_modules()]
    all_linear = [name.split(".")[-1] for name, m in model.named_modules() if isinstance(m, Linear)]
    if not all_linear:
        raise ValueError("Could not find Linear layers for LoRA target_modules.")

    # Prefer explicit list from config if we had it; here we auto-detect
    for pattern, modules in [
        ("gptq", ["q_proj", "k_proj", "v_proj", "o_proj"]),
        ("q_proj", ["q_proj", "k_proj", "v_proj", "o_proj"]),
        ("k_proj", ["q_proj", "k_proj", "v_proj", "o_proj"]),
        (".q.", ["q", "k", "v", "o"]),
    ]:
        if any(pattern in n for n in all_names):
            found = [m for m in modules if any(m in n for n in all_names)]
            if found:
                return found
    # Fallback: up to 4 attention-related linear names
    seen = set()
    for name in all_linear:
        n = name.lower()
        if ("attn" in n or "attention" in n) and n not in seen:
            seen.add(n)
            if len(seen) >= 4:
                return list(seen)
    return list(seen) if seen else list(set(all_linear))[:4]


def load_tokenizer(model_name: str, is_local: bool) -> Any:
    """Load tokenizer for model_name. Ensures EOS is set so training examples can end with EOS."""
    try:
        tokenizer = AutoTokenizer.from_pretrained(
            model_name, trust_remote_code=True, local_files_only=is_local
        )
    except Exception:
        tokenizer = AutoTokenizer.from_pretrained(model_name, local_files_only=is_local)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    # Training appends EOS per example; require a valid EOS so the model learns to stop
    if tokenizer.eos_token is None and getattr(tokenizer, "eos_token_id", None) is None:
        eos_id = None
        if hasattr(tokenizer, "special_tokens_map") and tokenizer.special_tokens_map.get("eos_token"):
            tokenizer.eos_token = tokenizer.special_tokens_map["eos_token"]
        if tokenizer.eos_token is None and hasattr(tokenizer, "config") and tokenizer.config is not None:
            eos_id = getattr(tokenizer.config, "eos_token_id", None)
            if eos_id is not None and hasattr(tokenizer, "convert_ids_to_tokens"):
                tokenizer.eos_token = tokenizer.convert_ids_to_tokens(eos_id)
        if tokenizer.eos_token is None:
            raise ValueError(
                "Tokenizer has no eos_token or eos_token_id. Training requires EOS so the model "
                "learns to stop. Set tokenizer.eos_token (or eos_token_id) or use a different tokenizer."
            )
    if getattr(tokenizer, "eos_token_id", None) is None and tokenizer.eos_token is not None:
        try:
            tokenizer.eos_token_id = tokenizer.convert_tokens_to_ids(tokenizer.eos_token)
        except Exception:
            pass
    return tokenizer


def _load_base_model(model_name: str, model_kwargs: Dict[str, Any], model_class: type) -> Any:
    """Step 1: Load base model only (no LoRA, no compile)."""
    return model_class.from_pretrained(model_name, **model_kwargs)


def _apply_quantization(
    model: Any,
    training_config: Dict[str, Any],
    is_cuda: bool,
    is_mps: bool,
    use_quantization: bool,
    quantization_config: Optional[Any],
) -> Any:
    """Step 2: Post-load quantization. MPS .half(); CUDA BitsAndBytes + prepare_model_for_kbit_training. CPU: no quantization."""
    if not use_quantization:
        return model
    if is_mps and quantization_config is None:
        try:
            model = model.half()
        except Exception:
            pass
        return model
    if is_cuda and quantization_config is not None:
        model = prepare_model_for_kbit_training(model)
    return model


def _apply_lora(model: Any, training_config: Dict[str, Any], is_mps: bool) -> Any:
    """Step 3: Apply LoRA (get_peft_model, enable_input_require_grads, gradient checkpointing)."""
    task_type = TaskType.CAUSAL_LM
    explicit = training_config.get("loraTargetModules")
    if isinstance(explicit, list) and len(explicit) > 0 and all(isinstance(x, str) for x in explicit):
        target_modules = list(explicit)
    else:
        target_modules = _detect_lora_target_modules(model)
    lora_r = training_config.get("loraRank", 16)
    if is_mps:
        lora_r = min(lora_r, 8)
    lora_alpha = training_config.get("loraAlpha", 32)
    if lora_r != training_config.get("loraRank", 16):
        lora_alpha = lora_r * 2
    lora_config = LoraConfig(
        task_type=task_type,
        r=lora_r,
        lora_alpha=lora_alpha,
        lora_dropout=training_config.get("loraDropout", 0.1),
        target_modules=target_modules,
        bias="none",
    )
    model = get_peft_model(model, lora_config)
    model.enable_input_require_grads()
    if training_config.get("gradientCheckpointing", True):
        try:
            model.gradient_checkpointing_enable()
        except Exception:
            pass
    return model


def _maybe_compile(model: Any, training_config: Dict[str, Any]) -> Any:
    """Step 4: Optional torch.compile."""
    if not training_config.get("compileModel", False):
        return model
    try:
        return torch.compile(model, mode=training_config.get("compileMode", "default"))
    except Exception as e:
        print(f"[WARN] torch.compile failed: {e}. Continuing without.", file=sys.stderr, flush=True)
        return model


def load_model_and_tokenizer(
    config: Dict[str, Any],
    model_info: Dict[str, Any],
) -> Tuple[Any, Any]:
    """
    Load base model and tokenizer. Order: base load -> quantize (if enabled) -> prepare_for_kbit -> LoRA -> optional compile.
    """
    model_name = _resolve_model_name(model_info)
    is_local = _is_local_path(model_name)
    if is_local and not _validate_local_model(model_name):
        raise ValueError(f"Local path does not look like a HuggingFace model: {model_name}")

    tokenizer = load_tokenizer(model_name, is_local)
    is_cuda, is_mps, is_cpu = detect_device()
    training_config = config.get("trainingConfig", {})

    use_quantization = training_config.get("useQuantization", False)
    q_bits = training_config.get("quantizationBits", 4)
    q_type = training_config.get("quantizationType", "nf4")
    quantization_config = None
    if use_quantization and is_cuda:
        try:
            quantization_config = BitsAndBytesConfig(
                load_in_4bit=(q_bits == 4),
                load_in_8bit=(q_bits == 8),
                bnb_4bit_compute_dtype=torch.bfloat16 if q_bits == 4 else None,
                bnb_4bit_use_double_quant=True if q_bits == 4 else None,
                bnb_4bit_quant_type=q_type if q_bits == 4 else None,
            )
        except Exception as e:
            print(f"[WARN] BitsAndBytes failed: {e}. Disabling quantization.", file=sys.stderr, flush=True)
            use_quantization = False
            quantization_config = None
    elif use_quantization and is_mps:
        use_quantization = True
    elif use_quantization and is_cpu:
        use_quantization = False

    dtype = None if use_quantization else (torch.float16 if is_cuda else torch.float32)
    device_map = "auto" if (is_cuda or (use_quantization and quantization_config)) else None

    try:
        model_config = AutoConfig.from_pretrained(
            model_name, trust_remote_code=True, local_files_only=is_local
        )
        model_type = (getattr(model_config, "model_type", "") or "").lower()
        use_causal = any(
            x in model_type for x in ["gpt", "llama", "mistral", "phi", "qwen", "gemma", "bloom"]
        )
        model_class = AutoModelForCausalLM if use_causal else AutoModel
    except Exception:
        model_class = AutoModelForCausalLM

    model_kwargs = {
        "trust_remote_code": True,
        "low_cpu_mem_usage": True,
        "local_files_only": is_local,
    }
    if quantization_config is not None:
        model_kwargs["quantization_config"] = quantization_config
        model_kwargs["device_map"] = "auto"
    else:
        model_kwargs["torch_dtype"] = dtype
        model_kwargs["device_map"] = device_map

    model = _load_base_model(model_name, model_kwargs, model_class)
    model = _apply_quantization(model, training_config, is_cuda, is_mps, use_quantization, quantization_config)
    model = _apply_lora(model, training_config, is_mps)
    model = _maybe_compile(model, training_config)
    return model, tokenizer


def load_and_prepare_data(
    config: Dict[str, Any],
    tokenizer: Any,
    db_path: str,
) -> Tuple[Dataset, Optional[Dataset]]:
    """Resolve sources -> validate -> serialize -> TrainingDataset. Returns (train_ds, val_ds)."""
    sources = resolve_dataset_sources(config, db_path)
    if not sources:
        raise ValueError("No dataset items found. Check datasetIds and localDatasetFiles.")
    training_config = config.get("trainingConfig", {})
    items = load_and_validate_dataset(
        sources,
        skip_suspicious_multi_turn=training_config.get("skipSuspiciousMultiTurn", False),
    )
    dropped = len(sources) - len(items)
    if dropped > 0:
        print(
            f"[INFO] Dropped {dropped} examples (empty instruction or output). "
            f"Using {len(items)} for training.",
            file=sys.stderr,
            flush=True,
        )
    if not items:
        raise ValueError("No valid instruction/output items after validation.")
    val_split = training_config.get("validationSplit", 0.1)
    train_texts, val_texts, train_instr_lens, val_instr_lens = serialize_for_model(
        items, tokenizer, validation_split=val_split
    )
    max_length = training_config.get("maxLength", 512)
    # Response-only path builds labels then left-truncates in the dataset (alignment preserved).
    # When responseOnlyMasking is False, set left truncation so long examples keep response end and EOS.
    use_response_only_masking = training_config.get("responseOnlyMasking", True)
    if not use_response_only_masking:
        _orig_truncation_side = getattr(tokenizer, "truncation_side", "right")
        try:
            tokenizer.truncation_side = "left"
        except Exception:
            pass
    if not use_response_only_masking:
        warnings.warn(
            "responseOnlyMasking is False: loss is computed on instruction and response. "
            "This is non-standard for instruction tuning and may hurt quality.",
            UserWarning,
            stacklevel=2,
        )
    train_instr = train_instr_lens if use_response_only_masking else None
    val_instr = val_instr_lens if use_response_only_masking else None
    train_ds = TrainingDataset(
        train_texts,
        tokenizer,
        max_length=max_length,
        pre_tokenize=True,
        instruction_lengths=train_instr,
    )
    n_skipped_train = getattr(train_ds, "_n_skipped_no_response", 0)
    if n_skipped_train > 0:
        print(
            f"[INFO] Skipped {n_skipped_train} train examples (no response tokens in truncated window). "
            f"Training on {len(train_ds)} examples.",
            file=sys.stderr,
            flush=True,
        )
    val_ds = None
    if val_texts:
        val_ds = TrainingDataset(
            val_texts,
            tokenizer,
            max_length=max_length,
            pre_tokenize=True,
            instruction_lengths=val_instr,
        )
        n_skipped_val = getattr(val_ds, "_n_skipped_no_response", 0)
        if n_skipped_val > 0:
            print(
                f"[INFO] Skipped {n_skipped_val} val examples (no response in truncated window). "
                f"Evaluating on {len(val_ds)} examples.",
                file=sys.stderr,
                flush=True,
            )
    if not use_response_only_masking:
        try:
            tokenizer.truncation_side = _orig_truncation_side
        except Exception:
            pass
    return train_ds, val_ds


def train(
    config: Dict[str, Any],
    model: Any,
    tokenizer: Any,
    train_ds: Dataset,
    val_ds: Optional[Dataset],
    task_id: str,
    api_url: str,
    models_dir: Path,
    progress_callback: Optional[Callable[..., None]] = None,
    progress_file_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Run Trainer; progress_callback(epoch, step, loss, logs) is called from Trainer.log and also used for emit_progress + update_task. If progress_file_path set, progress is appended to JSONL for crash recovery."""
    training_config = config.get("trainingConfig", {})
    is_cuda, is_mps, _ = detect_device()
    device_type = "cuda" if is_cuda else ("mps" if is_mps else "cpu")
    epochs = training_config["epochs"]
    batch_size = training_config["batchSize"]
    learning_rate = training_config["learningRate"]
    max_length = training_config["maxLength"]
    num_workers = get_optimal_dataloader_workers(device_type, get_cpu_count())
    use_fp16 = is_cuda
    use_bf16 = is_mps
    per_device = min(batch_size, 32 if is_cuda else 6 if is_mps else 8)
    grad_accum = max(1, batch_size // per_device)

    output_dir = str(models_dir / "checkpoints")
    # Trainer/transformers seed() requires int; None causes "Invoked with types: NoneType"
    seed = training_config.get("seed")
    seed = 42 if seed is None else int(seed)
    # WARMUP AS STEPS, BECAUSE transformers 5 DELETED warmup_ratio.
    #
    # `TrainingArguments(warmup_ratio=...)` raised
    #   TrainingArguments.__init__() got an unexpected keyword argument
    # on every run, so training never started at all. The argument is gone in
    # transformers 5 - not renamed, removed - and `warmup_steps` is what is
    # left. (`evaluation_strategy` went the same way; this file already uses
    # `eval_strategy`.)
    #
    # The ratio stays the thing a user sets, because "warm up over the first
    # 3% of training" survives a change of dataset or epoch count and a step
    # count does not. It is converted here against the number of optimiser
    # steps this run will actually take.
    steps_per_epoch = max(1, math.ceil(len(train_ds) / max(1, per_device * grad_accum)))
    total_steps = max(1, steps_per_epoch * max(1, int(epochs)))
    warmup_steps = int(total_steps * float(training_config["warmupRatio"]))

    training_args = TrainingArguments(
        output_dir=output_dir,
        num_train_epochs=epochs,
        per_device_train_batch_size=per_device,
        per_device_eval_batch_size=per_device,
        gradient_accumulation_steps=grad_accum,
        learning_rate=learning_rate,
        lr_scheduler_type=training_config["lrSchedulerType"],
        warmup_steps=warmup_steps,
        logging_steps=training_config["loggingSteps"],
        eval_strategy="steps" if val_ds else "no",
        eval_steps=training_config["evalSteps"] if val_ds else None,
        save_strategy="steps",
        save_steps=training_config["saveSteps"],
        save_total_limit=training_config["saveTotalLimit"],
        report_to="none",
        fp16=use_fp16,
        bf16=use_bf16,
        dataloader_pin_memory=is_cuda,
        remove_unused_columns=False,
        gradient_checkpointing=training_config["gradientCheckpointing"],
        dataloader_num_workers=num_workers,
        optim=training_config["optimizer"],
        max_grad_norm=training_config["maxGradNorm"],
        seed=int(seed),
    )
    if num_workers > 1:
        training_args.dataloader_prefetch_factor = 2

    data_collator = CustomDataCollatorForLanguageModeling(
        tokenizer=tokenizer, mlm=False, pad_to_multiple_of=8 if max_length > 128 else None
    )
    speed_tracker = SpeedTracker()

    def _shutdown_requested_check():
        """Check SIGTERM flag and stop file (so cancel works even if signal is delayed)."""
        if get_shutdown_requested():
            return True
        return check_stop_file()

    class ShutdownCallback(TrainerCallback):
        """Stops training when shutdown requested (SIGTERM or stop file from Electron cancel)."""
        _logged_stop = False

        def _maybe_stop(self, control):
            if _shutdown_requested_check():
                if not ShutdownCallback._logged_stop:
                    print("[INFO] Shutdown requested; stopping training via callback.", file=sys.stderr, flush=True)
                    ShutdownCallback._logged_stop = True
                control.should_training_stop = True
            return control

        def on_step_end(self, args, state, control, **kwargs):
            return self._maybe_stop(control)

        def on_log(self, args, state, control, **kwargs):
            return self._maybe_stop(control)

    def _progress(epoch: float, step: int, loss: float, logs: Dict[str, Any]) -> None:
        emit_progress(logs, progress_file_path)
        detail = {
            "phase": "training",
            "statusMessage": logs.get("statusMessage", "Training..."),
            "progressPercentage": logs.get("progressPercentage"),
            "currentStep": logs.get("currentStep"),
            "totalSteps": logs.get("totalSteps"),
            "loss": loss,
            **{k: v for k, v in logs.items() if k not in ("phase", "statusMessage", "progressPercentage", "currentStep", "totalSteps", "loss")},
        }
        update_task(
            task_id,
            api_url,
            detail=detail,
            completed_count=logs.get("currentStep"),
            total_count=logs.get("totalSteps"),
        )
        if progress_callback:
            progress_callback(epoch, step, loss, logs)

    class ProgressTrainer(Trainer):
        def __init__(self, *args, progress_cb=None, tokenizer=None, **kwargs):
            kwargs.pop("tokenizer", None)
            super().__init__(*args, **kwargs)
            self.progress_cb = progress_cb
            self.tokenizer = tokenizer
            self._step_count = 0

        def compute_loss(self, model, inputs, return_outputs=False, **kwargs):
            labels = inputs.get("labels")
            if labels is None:
                raise RuntimeError("Labels required.")
            # Padding is already set to -100 in labels by the collator
            with torch.set_grad_enabled(True):
                outputs = model(**inputs)
            loss = compute_loss(
                model, outputs, inputs["labels"], TaskType.CAUSAL_LM, self.tokenizer, training_config
            )
            
            # Periodically clear MPS cache to prevent memory fragmentation (every 50 steps)
            self._step_count += 1
            if is_mps and self._step_count % 50 == 0:
                if hasattr(torch.mps, 'empty_cache'):
                    torch.mps.empty_cache()
            
            return (loss, outputs) if return_outputs else loss

        def log(self, logs, *args, **kwargs):
            super().log(logs, *args, **kwargs)
            if self.progress_cb:
                epoch = logs.get("epoch", 0)
                step = logs.get("step", 0)
                loss = logs.get("loss", 0.0)
                global_step = logs.get("global_step") or getattr(self.state, "global_step", 0)
                max_steps = getattr(self.state, "max_steps", None)
                progress_pct = (
                    min(100, round((global_step / max_steps) * 100, 2)) if max_steps and max_steps > 0 else None
                )
                samples_per_step = (
                    self.args.per_device_train_batch_size * self.args.gradient_accumulation_steps
                )
                speed_tracker.update(global_step, samples_per_step)
                enhanced = {
                    **logs,
                    "progressPercentage": progress_pct,
                    "currentStep": global_step,
                    "totalSteps": max_steps,
                    "samples_per_second": round(speed_tracker.get_speed(), 2),
                    "eta": speed_tracker.get_eta(global_step, max_steps) if max_steps else "calculating...",
                }
                self.progress_cb(epoch, step, loss, enhanced)

    trainer = ProgressTrainer(
        model=model,
        args=training_args,
        train_dataset=train_ds,
        eval_dataset=val_ds,
        data_collator=data_collator,
        tokenizer=tokenizer,
        progress_cb=_progress,
        callbacks=[ShutdownCallback()],
    )
    
    # Check for existing checkpoints to resume from (crash recovery)
    checkpoint_dir = Path(output_dir)
    last_checkpoint = None
    if checkpoint_dir.exists():
        checkpoints = sorted(
            [d for d in checkpoint_dir.iterdir() if d.is_dir() and d.name.startswith("checkpoint-")],
            key=lambda x: int(x.name.split("-")[1]) if x.name.split("-")[1].isdigit() else 0
        )
        if checkpoints:
            last_checkpoint = str(checkpoints[-1])
            print(f"[INFO] Found checkpoint, resuming from: {last_checkpoint}", file=sys.stderr, flush=True)
    
    trainer.train(resume_from_checkpoint=last_checkpoint)
    return trainer.state.log_history if trainer.state.log_history else []


def save_model(
    model: Any,
    tokenizer: Any,
    model_info: Dict[str, Any],
    training_config: Dict[str, Any],
    models_dir: Path,
    final_metrics: Optional[Dict[str, Any]] = None,
) -> str:
    """Save model and tokenizer to models_dir/final_model."""
    out = models_dir / "final_model"
    out.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out))
    tokenizer.save_pretrained(str(out))
    config_path = out / "training_config.json"
    data = {"model_info": model_info, "training_config": training_config}
    if final_metrics:
        data["final_metrics"] = final_metrics
        (out / "training_metrics.json").write_text(json.dumps(final_metrics, indent=2), encoding="utf-8")
    config_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return str(out)


def convert_to_GGUF(output_dir: str, config: Dict[str, Any]) -> Optional[str]:
    """Optional GGUF conversion. Invoked only when config requests it (autoConvertToGGUF: true). Returns path to .gguf or None."""
    if not config.get("trainingConfig", {}).get("autoConvertToGGUF", False):
        return None
    
    try:
        from gguf_converter import check_llama_cpp_available, convert_to_gguf
    except ImportError as e:
        print(f"[ERROR] Failed to import gguf_converter module: {e}", file=sys.stderr, flush=True)
        print(f"[ERROR] GGUF conversion cannot proceed. Check that gguf_converter.py is available in the services directory.", file=sys.stderr, flush=True)
        return None
    
    if not check_llama_cpp_available():
        print(f"[WARN] llama.cpp converter not available. GGUF conversion skipped.", file=sys.stderr, flush=True)
        return None
    
    quantization = config.get("trainingConfig", {}).get("ggufQuantization", "f16")
    result = convert_to_gguf(model_path=output_dir, quantization=quantization)
    
    # Normalize the path before returning
    return normalize_and_save_path(result) if result else None


def _replay_progress_file(progress_file_path: Path, task_id: str, api_url: str) -> None:
    """If progress file exists (e.g. from a previous crash), replay lines to ApiClient then truncate so this run starts fresh."""
    if not progress_file_path.exists():
        return
    try:
        lines = progress_file_path.read_text(encoding="utf-8").strip().splitlines()
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
                detail = data if isinstance(data, dict) else {"phase": "replay", "raw": data}
                update_task(task_id, api_url, detail=detail)
            except (json.JSONDecodeError, TypeError):
                continue
    except Exception as e:
        print(f"[WARN] Progress replay failed: {e}", file=sys.stderr, flush=True)
    try:
        progress_file_path.write_text("", encoding="utf-8")
    except Exception:
        try:
            progress_file_path.unlink()
        except Exception:
            pass


def run_training(config: Dict[str, Any], task_id: str, db_path: str) -> Dict[str, Any]:
    """
    Single pipeline: load model/tokenizer -> load data -> train -> save -> optional GGUF.
    Progress: training callback calls emit_progress(data) and task_state.update_task for UI.
    Progress is also appended to task_{task_id}_progress.jsonl for crash recovery; on start, any existing file is replayed to ApiClient then truncated.
    """
    api_url = config.get("apiUrl", os.getenv("TRAINING_API_URL", "http://localhost:1717"))
    model_info = config.get("modelInfo", {})
    training_config = get_training_config(config.get("trainingConfig", {}))
    config = {**config, "trainingConfig": training_config}
    models_dir = get_models_dir(task_id)
    models_dir.mkdir(parents=True, exist_ok=True)

    progress_file_path = models_dir / f"task_{task_id}_progress.jsonl"
    _replay_progress_file(progress_file_path, task_id, api_url)

    detail_loading = {"phase": "loading_model", "statusMessage": "Loading model..."}
    update_task(task_id, api_url, detail=detail_loading)
    emit_progress(detail_loading, progress_file_path)
    model, tokenizer = load_model_and_tokenizer(config, model_info)
    detail_data = {"phase": "loading_data", "statusMessage": "Loading data..."}
    update_task(task_id, api_url, detail=detail_data)
    emit_progress(detail_data, progress_file_path)
    train_ds, val_ds = load_and_prepare_data(config, tokenizer, db_path)
    detail_training = {"phase": "training", "statusMessage": "Training..."}
    update_task(task_id, api_url, detail=detail_training)
    emit_progress(detail_training, progress_file_path)

    print(f"[INFO] Starting training phase. shutdown_requested={get_shutdown_requested()}", file=sys.stderr, flush=True)
    final_logs = train(
        config, model, tokenizer, train_ds, val_ds, task_id, api_url, models_dir,
        progress_file_path=progress_file_path,
    )
    if get_shutdown_requested():
        print("[INFO] Training stopped by user (shutdown requested); not saving model.", file=sys.stderr, flush=True)
        update_task(
            task_id,
            api_url,
            status=3,
            detail={"phase": "cancelled", "statusMessage": "Training cancelled", "progressPercentage": None},
        )
        emit_progress({"type": "progress", "message": "Training cancelled", "phase": "cancelled"}, progress_file_path)
        return {"model_path": None, "gguf_path": None, "final_metrics": {}, "cancelled": True}
    final_metrics = {}
    if final_logs:
        last = final_logs[-1] if isinstance(final_logs, list) else final_logs
        if isinstance(last, dict):
            final_metrics = {"train_loss": last.get("loss"), "final_loss": last.get("loss")}

    model_path = save_model(
        model, tokenizer, model_info, training_config, models_dir, final_metrics
    )
    if config.get("trainingConfig", {}).get("autoConvertToGGUF", False):
        update_task(
            task_id,
            api_url,
            detail={"phase": "converting_to_gguf", "statusMessage": "Converting to GGUF format..."},
        )
    gguf_path = convert_to_GGUF(model_path, config)
    existing_note: Dict[str, Any] = {}
    task = get_task(task_id, api_url)
    if task and task.get("note"):
        try:
            raw = task["note"]
            if isinstance(raw, str) and raw.strip() and raw != "null":
                existing_note = json.loads(raw)
            elif isinstance(raw, dict):
                existing_note = raw
        except (json.JSONDecodeError, TypeError):
            pass
    # Normalize paths before saving to ensure cross-platform compatibility
    base_model = model_info.get("modelId") or model_info.get("modelName") or ""
    updated_note = {**existing_note, "modelPath": normalize_and_save_path(model_path)}
    if base_model and str(base_model).strip():
        updated_note["baseModel"] = str(base_model).strip()
    if gguf_path:
        updated_note["ggufPath"] = normalize_and_save_path(gguf_path)
    update_task(
        task_id,
        api_url,
        status=1,
        end_time=datetime.utcnow().isoformat() + "Z",
        note=json.dumps(updated_note),
        detail={
            "phase": "completed",
            "statusMessage": "Training completed",
            "progressPercentage": 100,
            "gguf_path": gguf_path,
        },
    )
    return {"model_path": model_path, "gguf_path": gguf_path, "final_metrics": final_metrics}
