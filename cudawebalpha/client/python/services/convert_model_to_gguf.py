#!/usr/bin/env python3
"""
Electron Integration Wrapper for GGUF Conversion.

This script provides the CLI interface expected by the Electron app.
It accepts task-id, resolves the model path from the database,
calls the clean gguf_converter, and updates the database with results.

All actual conversion logic is in gguf_converter.py.

Usage (called by Electron):
    python convert_model_to_gguf.py --task-id <id> --db-path <path> --quantization f16
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, Optional

# Ensure services directory is in path
services_dir = Path(__file__).resolve().parent
if str(services_dir) not in sys.path:
    sys.path.insert(0, str(services_dir))

from gguf_converter import convert, ConversionError

# Import path utilities
try:
    from path_utils import normalize_and_save_path, get_db_path, find_task_models_dir
except ImportError:
    normalize_and_save_path = str
    get_db_path = lambda: None
    find_task_models_dir = lambda x: None

# Default quantization
DEFAULT_QUANTIZATION = "f16"


# ---------------------------------------------------------------------------
# Logging (stderr only - stdout is for JSON progress)
# ---------------------------------------------------------------------------


def log(msg: str) -> None:
    """Log to stderr only."""
    print(msg, file=sys.stderr, flush=True)


def log_info(msg: str) -> None:
    log(f"[INFO] {msg}")


def log_error(msg: str) -> None:
    log(f"[ERROR] {msg}")


# ---------------------------------------------------------------------------
# JSON Progress Output (stdout only - for Electron)
# ---------------------------------------------------------------------------


def emit_progress(data: Dict[str, Any]) -> None:
    """Emit JSON progress to stdout for Electron."""
    print(json.dumps(data), flush=True)


def emit_error(task_id: str, message: str, details: Optional[str] = None) -> None:
    """Emit error JSON to stdout."""
    data = {
        "type": "error",
        "taskId": task_id,
        "message": message,
    }
    if details:
        data["details"] = details
    emit_progress(data)


def emit_completed(task_id: str, gguf_path: str, quantization: str) -> None:
    """Emit completion JSON to stdout."""
    emit_progress({
        "type": "completed",
        "taskId": task_id,
        "ggufPath": gguf_path,
        "quantization": quantization,
        "message": "GGUF conversion completed successfully",
        "step": 100,
        "total_steps": 100,
    })


# ---------------------------------------------------------------------------
# Database Operations
# ---------------------------------------------------------------------------


def get_task_info(db_path: str, task_id: str) -> Optional[Dict[str, Any]]:
    """Get task row from database."""
    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cur.execute("SELECT * FROM Task WHERE id = ?", (task_id,))
        row = cur.fetchone()
        conn.close()
        return dict(row) if row else None
    except Exception as e:
        log_error(f"Failed to get task info: {e}")
        return None


def _normalize_base_model_from_note(base_model: Optional[str]) -> Optional[str]:
    """
    Return a HuggingFace model ID suitable for conversion.
    Converts cache paths (e.g. .../models--org--name) to org/name so they resolve on any machine.
    """
    if not base_model or not str(base_model).strip():
        return None
    s = str(base_model).strip()
    if "/.cache/huggingface/hub/models--" in s:
        try:
            parts = s.split("models--")
            if len(parts) > 1:
                model_part = parts[1].split("/")[0]
                return model_part.replace("--", "/")
        except Exception:
            pass
    return s


def get_model_path_from_task(db_path: str, task_id: str) -> Optional[Path]:
    """
    Get model path from task's note field or by searching standard locations.
    
    Returns:
        Path to model directory, or None if not found
    """
    task = get_task_info(db_path, task_id)
    if not task:
        log_error(f"Task {task_id} not found in database")
        return None

    # Try to get from note
    note = task.get("note")
    if note:
        try:
            note_data = json.loads(note) if isinstance(note, str) else note
            if isinstance(note_data, dict):
                model_path = note_data.get("modelPath")
                if model_path and os.path.exists(model_path):
                    return Path(model_path)
        except (json.JSONDecodeError, TypeError):
            pass

    # Try to find using path utilities
    if find_task_models_dir:
        task_dir = find_task_models_dir(task_id)
        if task_dir:
            # Check for final_model subdirectory first
            final_model = task_dir / "final_model"
            if final_model.exists():
                return final_model
            return task_dir

    return None


def update_task_note(db_path: str, task_id: str, updates: Dict[str, Any]) -> bool:
    """Update task note with new data (merges with existing)."""
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        
        # Get existing note
        cur.execute("SELECT note FROM Task WHERE id = ?", (task_id,))
        row = cur.fetchone()
        existing_note = {}
        if row and row[0]:
            try:
                existing_note = json.loads(row[0]) if isinstance(row[0], str) else row[0]
            except (json.JSONDecodeError, TypeError):
                existing_note = {}
        
        # Merge and update
        merged = {**existing_note, **updates}
        cur.execute("UPDATE Task SET note = ? WHERE id = ?", (json.dumps(merged), task_id))
        conn.commit()
        conn.close()
        log_info(f"Updated task note with: {list(updates.keys())}")
        return True
    except Exception as e:
        log_error(f"Failed to update task note: {e}")
        return False


def update_task_detail(db_path: str, task_id: str, updates: Dict[str, Any]) -> bool:
    """Update task detail with new data (merges with existing)."""
    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        
        # Get existing detail
        cur.execute("SELECT detail FROM Task WHERE id = ?", (task_id,))
        row = cur.fetchone()
        existing_detail = {}
        if row and row[0]:
            try:
                existing_detail = json.loads(row[0]) if isinstance(row[0], str) else row[0]
            except (json.JSONDecodeError, TypeError):
                existing_detail = {}
        
        # Merge and update
        merged = {**existing_detail, **updates}
        cur.execute("UPDATE Task SET detail = ? WHERE id = ?", (json.dumps(merged), task_id))
        conn.commit()
        conn.close()
        return True
    except Exception as e:
        log_error(f"Failed to update task detail: {e}")
        return False


# ---------------------------------------------------------------------------
# Main Conversion Entry Point
# ---------------------------------------------------------------------------


def run_conversion(task_id: str, db_path: str, quantization: str) -> bool:
    """
    Run GGUF conversion for a task.
    
    Args:
        task_id: Task ID from database
        db_path: Path to SQLite database
        quantization: Output quantization (f16, bf16, q8_0, etc.)
        
    Returns:
        True if successful, False otherwise
    """
    log_info(f"Starting GGUF conversion for task {task_id}")
    log_info(f"Database: {db_path}")
    log_info(f"Quantization: {quantization}")

    # Check if GGUF already exists
    task = get_task_info(db_path, task_id)
    if task and task.get("note"):
        try:
            note = json.loads(task["note"]) if isinstance(task["note"], str) else task["note"]
            if isinstance(note, dict) and note.get("ggufPath"):
                existing_path = note["ggufPath"]
                if os.path.exists(existing_path):
                    log_info(f"GGUF already exists: {existing_path}")
                    emit_progress({
                        "type": "info",
                        "taskId": task_id,
                        "message": "GGUF file already exists",
                        "ggufPath": existing_path,
                    })
                    return True
        except (json.JSONDecodeError, TypeError):
            pass

    # Get model path
    model_path = get_model_path_from_task(db_path, task_id)
    if not model_path:
        emit_error(task_id, f"Could not find model path for task {task_id}")
        return False

    log_info(f"Model path: {model_path}")

    # Prefer base model from task note (persisted at training time) so conversion works after migration
    base_model_id = None
    task = get_task_info(db_path, task_id)
    if task and task.get("note"):
        try:
            note_data = json.loads(task["note"]) if isinstance(task["note"], str) else task["note"]
            if isinstance(note_data, dict):
                raw_base = note_data.get("baseModel") or note_data.get("baseModelId")
                base_model_id = _normalize_base_model_from_note(raw_base)
        except (json.JSONDecodeError, TypeError):
            pass
    if base_model_id:
        log_info(f"Using base model from task note: {base_model_id}")

    # Update task detail to show conversion in progress
    update_task_detail(db_path, task_id, {
        "phase": "converting_to_gguf",
        "statusMessage": "Starting GGUF conversion...",
        "progressStep": 0,
    })

    # Progress callback that emits JSON and updates DB
    def progress_callback(percent: int, message: str) -> None:
        emit_progress({
            "type": "progress",
            "taskId": task_id,
            "message": message,
            "step": percent,
            "total_steps": 100,
            "phase": "converting_to_gguf",
        })
        update_task_detail(db_path, task_id, {
            "statusMessage": message,
            "progressStep": percent,
        })

    # Run conversion (base_model_id from note, or None to auto-detect from training_config.json)
    try:
        gguf_path = convert(
            model_path=str(model_path),
            output_dir=None,  # Default: model_path/gguf
            base_model_id=base_model_id,
            quantization=quantization,
            progress_callback=progress_callback,
        )
    except ConversionError as e:
        log_error(str(e))
        emit_error(task_id, str(e))
        update_task_detail(db_path, task_id, {
            "phase": "error",
            "statusMessage": f"GGUF conversion failed: {e}",
            "error": str(e),
        })
        return False
    except Exception as e:
        log_error(f"Unexpected error: {e}")
        log_error(traceback.format_exc())
        emit_error(task_id, f"Unexpected error: {e}", traceback.format_exc())
        update_task_detail(db_path, task_id, {
            "phase": "error",
            "statusMessage": f"GGUF conversion failed: {e}",
            "error": str(e),
        })
        return False

    if not gguf_path:
        emit_error(task_id, "Conversion completed but no output file generated")
        return False

    # Normalize path
    normalized_path = normalize_and_save_path(gguf_path)

    # Update task note with ggufPath
    update_task_note(db_path, task_id, {
        "ggufPath": normalized_path,
        "ggufQuantization": quantization,
    })

    # Update task detail to show completion
    update_task_detail(db_path, task_id, {
        "phase": "completed",
        "statusMessage": f"GGUF conversion completed: {os.path.basename(normalized_path)}",
        "progressStep": 100,
        "gguf": True,
    })

    # Emit completion
    emit_completed(task_id, normalized_path, quantization)
    log_info(f"Conversion completed: {normalized_path}")

    return True


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------


def main() -> None:
    """CLI entry point for Electron integration."""
    parser = argparse.ArgumentParser(
        description="Convert trained model to GGUF format (Electron wrapper)"
    )
    parser.add_argument("--task-id", type=str, required=True, help="Task ID")
    parser.add_argument("--db-path", type=str, required=True, help="Database path")
    parser.add_argument("--quantization", type=str, default=DEFAULT_QUANTIZATION,
                        help=f"Quantization type (default: {DEFAULT_QUANTIZATION})")
    parser.add_argument("--device", type=str, default="cpu",
                        help="Device for merge operations (ignored, for compatibility)")
    parser.add_argument("--dry-run", action="store_true",
                        help="Dry run mode (ignored, for compatibility)")

    args = parser.parse_args()

    # Validate database path
    if not os.path.exists(args.db_path):
        log_error(f"Database not found: {args.db_path}")
        emit_error(args.task_id, f"Database not found: {args.db_path}")
        sys.exit(1)

    # Run conversion
    success = run_conversion(
        task_id=args.task_id,
        db_path=args.db_path,
        quantization=args.quantization,
    )

    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
