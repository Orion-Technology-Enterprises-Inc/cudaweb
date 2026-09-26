#!/usr/bin/env python3
"""
Single place for progress and error output to stdout (JSON lines for Electron).
Optional: append progress to a JSONL file per run for crash recovery.
"""

import json
import sys
from pathlib import Path
from typing import Dict, Any, Optional


def emit_progress(data: Dict[str, Any], progress_file_path: Optional[Path] = None) -> None:
    """Write one JSON line to stdout for Electron. If progress_file_path set, append same line to file (flush on every write for crash safety)."""
    line = json.dumps(data, ensure_ascii=False)
    print(line, flush=True)
    if progress_file_path is not None:
        with open(progress_file_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
            f.flush()


def emit_error(
    message: str,
    error_type: Optional[str] = None,
    traceback: Optional[str] = None,
    **kwargs: Any
) -> None:
    """Emit error as JSON line to stdout."""
    error_data: Dict[str, Any] = {
        "type": "error",
        "message": message,
    }
    if error_type:
        error_data["error_type"] = error_type
    if traceback:
        error_data["traceback"] = traceback
    error_data.update(kwargs)
    print(json.dumps(error_data, ensure_ascii=False), flush=True)
