#!/usr/bin/env python3
"""
Standalone Python script for fine-tuning models using PyTorch.
Called from Electron main process as a child process.

Uses single pipeline: train_core.run_training (same CLI: --task-id, --db-path, --config/--config-file).
"""

import argparse
import json
import os
import platform
import signal
import sys
import traceback
from pathlib import Path
from typing import Any, Dict

# Ensure services dir is on path so "training" package is found
_services_dir = Path(__file__).resolve().parent
if str(_services_dir) not in sys.path:
    sys.path.insert(0, str(_services_dir))

try:
    from training.output import emit_error, emit_progress
except ImportError:

    def emit_progress(data: Dict[str, Any]) -> None:
        print(json.dumps(data, ensure_ascii=False), flush=True)

    def emit_error(
        message: str, error_type: str = None, traceback: str = None, **kwargs: Any
    ) -> None:
        d = {"type": "error", "message": message}
        if error_type:
            d["error_type"] = error_type
        if traceback:
            d["traceback"] = traceback
        d.update(kwargs)
        print(json.dumps(d, ensure_ascii=False), flush=True)


def check_dependencies() -> str:
    """Check if required Python packages are installed. Returns error message or None."""
    missing = []
    pyarrow_error = None
    try:
        import torch
    except ImportError:
        missing.append("torch")
    try:
        import transformers
    except ImportError:
        missing.append("transformers")
    try:
        import pyarrow as pa

        _ = pa.__version__
        try:
            import pyarrow.parquet as pq
        except Exception as e:
            pyarrow_error = (
                f"PyArrow native libraries failed to load: {str(e)}\n"
                f"Try: pip uninstall pyarrow -y && pip install --no-cache-dir pyarrow"
            )
    except ImportError as e:
        err = str(e)
        if "dlopen" in err or "Library not loaded" in err or "dylib" in err:
            pyarrow_error = (
                f"PyArrow native libraries failed: {err}\n"
                f"Try: pip uninstall pyarrow -y && pip install --no-cache-dir pyarrow"
            )
        else:
            missing.append("pyarrow")
            pyarrow_error = "PyArrow is required. Install with: pip install pyarrow"
    except Exception as e:
        pyarrow_error = f"PyArrow load error: {str(e)}\nTry: pip uninstall pyarrow -y && pip install --no-cache-dir pyarrow"

    if missing:
        req_path = Path(__file__).resolve().parent.parent / "requirements.txt"
        msg = (
            f"Missing required packages: {', '.join(missing)}\n"
            f"Install: pip install {' '.join(missing)}\n"
            f"Or: pip install -r {req_path}"
        )
        if pyarrow_error:
            msg += f"\n\n{pyarrow_error}"
        return msg
    if pyarrow_error:
        return pyarrow_error
    return None


def setup_sigterm_handler(task_id: str, api_url: str) -> None:
    """On SIGTERM, update task to paused via ApiClient and exit."""
    if not hasattr(signal, "SIGTERM") or platform.system() == "Windows":
        return

    def handler(signum, frame):
        print(
            "[INFO] SIGTERM received - setting shutdown flag and exiting.",
            file=sys.stderr,
            flush=True,
        )
        try:
            from training import shutdown_flag

            shutdown_flag.set_shutdown_requested()
        except Exception as e:
            print(
                f"[WARN] Failed to set shutdown flag: {e}", file=sys.stderr, flush=True
            )
        print(
            "[INFO] Received SIGTERM - pausing training...", file=sys.stderr, flush=True
        )
        try:
            from training.task_state import update_task

            update_task(
                task_id,
                api_url,
                status=4,
                detail={"statusMessage": "Training paused", "phase": "paused"},
            )
        except Exception as e:
            print(
                f"[WARN] Failed to update task on pause: {e}",
                file=sys.stderr,
                flush=True,
            )
        emit_progress(
            {"type": "progress", "message": "Training paused", "phase": "paused"}
        )
        sys.exit(0)

    signal.signal(signal.SIGTERM, handler)


def main() -> None:
    print("[INFO] Training script started", file=sys.stderr, flush=True)
    parser = argparse.ArgumentParser(description="Train model using PyTorch")
    parser.add_argument("--task-id", required=True, help="Task ID")
    parser.add_argument("--db-path", required=True, help="Path to SQLite database")
    parser.add_argument("--config", help="Training config as JSON string")
    parser.add_argument("--config-file", help="Path to training config JSON file")
    args = parser.parse_args()

    if args.config_file:
        with open(args.config_file, "r", encoding="utf-8") as f:
            config = json.load(f)
    elif args.config:
        config = json.loads(args.config)
    else:
        emit_error("Either --config or --config-file must be provided")
        sys.exit(1)

    task_id = args.task_id
    print(
        f"[INFO] Training process started for task_id={task_id!r}",
        file=sys.stderr,
        flush=True,
    )
    db_path = str(Path(args.db_path).resolve())
    if not Path(db_path).exists():
        emit_error(f"Database file not found: {db_path}")
        sys.exit(1)

    api_url = config.get(
        "apiUrl", os.getenv("TRAINING_API_URL", "http://localhost:1717")
    )
    setup_sigterm_handler(task_id, api_url)

    # There is one backend now. The MLX branch that used to live here went with
    # the Apple Silicon path; trainingBackend is still read so old task rows
    # deserialise, but anything other than "pytorch" is just a warning.
    training_backend = (
        config.get("trainingBackend")
        or (config.get("trainingConfig") or {}).get("trainingBackend")
        or "pytorch"
    )
    if training_backend != "pytorch":
        print(
            f"[WARN] trainingBackend={training_backend!r} is no longer supported; "
            "running the CUDA/PyTorch trainer.",
            file=sys.stderr,
            flush=True,
        )

    dep_error = check_dependencies()
    if dep_error:
        print(f"[ERROR] {dep_error}", file=sys.stderr, flush=True)
        emit_error(dep_error)
        sys.exit(1)
    try:
        from training.train_core import run_training
    except ImportError as e:
        emit_error(f"Failed to import train_core: {e}")
        sys.exit(1)
    run_training_fn = run_training

    if platform.system() == "Windows":
        print(
            "[INFO] On Windows, shutdown flag is not set by signal; stop via process kill (taskkill).",
            file=sys.stderr,
            flush=True,
        )

    try:
        result = run_training_fn(config, task_id, db_path)
        if result.get("cancelled"):
            print("[INFO] Training was cancelled by user.", file=sys.stderr, flush=True)
            sys.exit(0)
        print("[INFO] Training completed successfully", file=sys.stderr, flush=True)
        print(
            f"[INFO] Model path: {result.get('model_path', 'N/A')}",
            file=sys.stderr,
            flush=True,
        )
        if result.get("gguf_path"):
            print(
                f"[INFO] GGUF path: {result['gguf_path']}", file=sys.stderr, flush=True
            )
        sys.exit(0)
    except KeyboardInterrupt:
        emit_error("Training interrupted by user")
        sys.exit(130)
    except Exception as e:
        error_msg = str(e)
        error_trace = traceback.format_exc()
        print(f"[ERROR] Training failed: {error_msg}", file=sys.stderr, flush=True)
        print(error_trace, file=sys.stderr, flush=True)
        emit_error(error_msg, error_type=type(e).__name__, traceback=error_trace)
        try:
            from training.task_state import update_task

            update_task(
                task_id,
                api_url,
                status=2,
                detail={
                    "error": error_msg,
                    "error_type": type(e).__name__,
                    "traceback": error_trace,
                    "phase": "failed",
                    "statusMessage": error_msg,
                },
            )
        except Exception as db_err:
            print(
                f"[ERROR] Failed to update task status: {db_err}",
                file=sys.stderr,
                flush=True,
            )
        sys.exit(1)


if __name__ == "__main__":
    main()
