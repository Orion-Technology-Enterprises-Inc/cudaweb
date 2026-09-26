#!/usr/bin/env python3
"""
Single source of training config defaults and validation.
UI sends trainingConfig; get_training_config merges onto defaults and validates before training.
"""

from typing import Any, Dict


DEFAULT_TRAINING_CONFIG: Dict[str, Any] = {
    "epochs": 1,
    "batchSize": 32,
    # 2e-5 is conservative; for LoRA + small dataset, 1e-4 or 2e-4 often works better (override in UI).
    "learningRate": 2e-5,
    "maxLength": 512,
    "validationSplit": 0.1,
    "responseOnlyMasking": True,  # Loss only on assistant reply (reduces hallucination)
    "labelSmoothing": 0.0,  # Slight smoothing can reduce overconfident wrong predictions
    "lrSchedulerType": "cosine",
    "warmupRatio": 0.03,
    "gradientCheckpointing": True,
    "optimizer": "adamw_torch",
    "maxGradNorm": 0.3,
    "evalSteps": 500,
    "saveSteps": 100,  # More frequent checkpoints to minimize lost progress on crash
    "saveTotalLimit": 3,  # Keep 3 checkpoints for better crash recovery
    "loggingSteps": 5,
    "useQuantization": False,
    "quantizationBits": 4,
    "quantizationType": "nf4",
    "loraRank": 16,
    "loraAlpha": 32,
    "loraDropout": 0.1,
    "loraTargetModules": None,  # If list of str, use instead of auto-detect (e.g. ["q_proj","v_proj"])
    "compileModel": False,
    "compileMode": "default",
    "autoConvertToGGUF": True,
    "ggufQuantization": "f16",
    "skipSuspiciousMultiTurn": False,  # If True, skip rows that look like multi-turn/concatenated Q&A
    "seed": 42,  # Random seed for reproducibility (Trainer rejects None)
}

def _get(key: str, ui: Dict[str, Any], default: Any) -> Any:
    """Get key from UI (support camelCase); fallback to default."""
    if key in ui:
        return ui[key]
    return default


def get_training_config(ui_config: Dict[str, Any]) -> Dict[str, Any]:
    """
    Merge ui_config onto DEFAULT_TRAINING_CONFIG and validate.
    Raises ValueError with a clear message if any value is invalid (before training starts).
    """
    if not isinstance(ui_config, dict):
        raise ValueError(f"trainingConfig must be a dict, got {type(ui_config).__name__}")
    merged = {**DEFAULT_TRAINING_CONFIG}
    for k, v in ui_config.items():
        if k in merged:
            merged[k] = v

    # Type/range validation
    def num(key: str, min_val: float = None, max_val: float = None, allow_zero: bool = False) -> None:
        val = merged.get(key)
        if val is None:
            return
        try:
            f = float(val)
        except (TypeError, ValueError):
            raise ValueError(f"trainingConfig.{key} must be a number, got {type(val).__name__}")
        if min_val is not None and f < min_val:
            raise ValueError(f"trainingConfig.{key} must be >= {min_val}, got {f}")
        if not allow_zero and f <= 0:
            raise ValueError(f"trainingConfig.{key} must be > 0, got {f}")
        if max_val is not None and f > max_val:
            raise ValueError(f"trainingConfig.{key} must be <= {max_val}, got {f}")

    num("epochs", min_val=1)
    num("batchSize", min_val=1)
    num("learningRate", min_val=1e-10)
    num("maxLength", min_val=1)
    # validationSplit in (0, 1) exclusive so we always have train and val
    v = merged.get("validationSplit")
    if v is not None:
        try:
            f = float(v)
            if f <= 0 or f >= 1:
                raise ValueError(f"trainingConfig.validationSplit must be strictly between 0 and 1, got {f}")
        except (TypeError, ValueError) as e:
            if isinstance(e, ValueError) and "strictly between" in str(e):
                raise
            raise ValueError(f"trainingConfig.validationSplit must be a number in (0, 1), got {v}")
    num("warmupRatio", min_val=0, max_val=1, allow_zero=True)
    num("evalSteps", min_val=1, allow_zero=False)
    num("saveSteps", min_val=1, allow_zero=False)
    num("saveTotalLimit", min_val=0, allow_zero=True)
    num("loggingSteps", min_val=1, allow_zero=False)
    num("loraRank", min_val=1)
    num("loraAlpha", min_val=1)
    num("loraDropout", min_val=0, max_val=1, allow_zero=True)
    num("maxGradNorm", min_val=0)
    num("labelSmoothing", min_val=0.0, max_val=1.0, allow_zero=True)
    # seed: must be non-None int for Trainer (seed() rejects None and causes "Invoked with types: NoneType")
    seed_val = merged.get("seed")
    if seed_val is not None:
        try:
            s = int(seed_val)
            if s < 0:
                raise ValueError(f"trainingConfig.seed must be >= 0, got {s}")
            merged["seed"] = s
        except (TypeError, ValueError) as e:
            if isinstance(e, ValueError) and ">=" in str(e):
                raise
            raise ValueError(f"trainingConfig.seed must be an integer, got {seed_val}")
    else:
        merged["seed"] = 42
    # Final guard: never leave seed as None (e.g. if UI sent seed: null and key was in merged)
    if merged.get("seed") is None:
        merged["seed"] = 42

    # Optional int constraints
    qb = merged.get("quantizationBits")
    if qb is not None and qb not in (4, 8):
        raise ValueError(f"trainingConfig.quantizationBits must be 4 or 8, got {qb}")

    return merged
