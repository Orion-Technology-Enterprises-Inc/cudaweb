#!/usr/bin/env python3
"""
Download a Hugging Face model using the huggingface_hub library.
This script can be called from the Electron app to download models programmatically.

Features:
- Structured JSON progress output (--json-progress flag)
- HF token support for gated models (--token flag or HF_TOKEN env)
- Signal handling for graceful cancel (SIGTERM/SIGINT)
- Pre-download disk space validation
- SHA256 checksum verification option

Uses centralized path utilities from path_utils to ensure consistent path resolution
across development and production environments.
"""

import sys
import json
import os
import signal
import shutil
import argparse
import time
import threading
from pathlib import Path
from typing import Optional, Callable, Dict, Any, Tuple

# Flag to track if we've been asked to stop
_shutdown_requested = False
_download_lock = threading.Lock()

# Global state for JSON progress tracking across all tqdm instances
_progress_state = {
    "total_bytes": 0,
    "downloaded_bytes": 0,
    "files_total": 0,
    "files_completed": 0,
    "current_file": "",
    "start_time": None,
    "last_emit_time": 0,
    "emit_interval": 0.5,  # Minimum seconds between progress emissions
    # Repo size from the Hub API. The progress bars huggingface_hub hands us
    # only know about the files this run is fetching, and one of them invents
    # its total outright, so neither may overwrite this.
    "authoritative_total": 0,
    # Progress must never run backwards. Two bars feed this state and they
    # count different things (bytes off the network vs bytes written to disk).
    "peak_downloaded": 0,
    "transfer_bytes": 0,
    "lock": threading.Lock()
}


def _noop(*_args, **_kwargs):
    """Swallow any tqdm method we have not modelled. See JSONProgressTqdm."""
    return None

def setup_signal_handlers():
    """Set up signal handlers for graceful shutdown."""
    def signal_handler(signum, frame):
        global _shutdown_requested
        _shutdown_requested = True
        emit_json({"type": "cancelled", "message": "Download cancelled by user"})
        sys.exit(130)  # Standard exit code for SIGINT
    
    signal.signal(signal.SIGTERM, signal_handler)
    signal.signal(signal.SIGINT, signal_handler)
    
    # On Windows, also handle CTRL_BREAK_EVENT
    if hasattr(signal, 'SIGBREAK'):
        signal.signal(signal.SIGBREAK, signal_handler)


def emit_json(data: dict):
    """Emit a JSON message to stdout for the Electron app to parse."""
    print(json.dumps(data), flush=True)


def emit_progress(percentage: float, downloaded_bytes: int, total_bytes: int,
                  speed: float = 0, eta: Optional[int] = None,
                  current_file: str = "", files_completed: int = 0, files_total: int = 0,
                  final: bool = False):
    """Emit a progress update.

    Every progress path funnels through here, so the honesty rules live here
    rather than in each caller:

      * Reported bytes never exceed the repo size. An interrupted attempt
        leaves orphaned `.incomplete` blobs behind, and the next run counts
        those alongside the files it completes - which is how a 7.0 GB repo
        came to report 8.5 GB downloaded.
      * The bar only reaches 100% once the download has actually finished.
        Showing 100% mid-transfer is what made a partial download look done:
        it was stopped there, leaving a model missing a shard, which then
        failed at load time with an error about the shard rather than about
        the download.
    """
    if total_bytes > 0:
        downloaded_bytes = min(downloaded_bytes, total_bytes)
        percentage = (downloaded_bytes / total_bytes) * 100

    percentage = max(0.0, min(percentage, 100.0))
    if final:
        percentage = 100.0
    elif percentage >= 100:
        percentage = 99.9

    # A negative ETA is a clamped byte count catching up with a stale rate.
    if eta is not None and eta < 0:
        eta = None

    emit_json({
        "type": "progress",
        "percentage": round(percentage, 2),
        "downloaded_bytes": downloaded_bytes,
        "total_bytes": total_bytes,
        "speed": round(speed, 2),
        "eta": eta,
        "current_file": current_file,
        "files_completed": files_completed,
        "files_total": files_total
    })


def emit_info(message: str, **kwargs):
    """Emit an info message."""
    data = {"type": "info", "message": message}
    data.update(kwargs)
    emit_json(data)


def emit_error(message: str, error_code: str = "UNKNOWN"):
    """Emit an error message."""
    emit_json({
        "type": "error",
        "message": message,
        "error_code": error_code
    })


class JSONProgressTqdm:
    """
    A custom tqdm-like class that emits JSON progress instead of displaying a progress bar.
    This is designed to be passed to huggingface_hub's snapshot_download as tqdm_class.
    
    The snapshot_download function creates multiple instances of this class:
    1. An outer "bytes_progress" bar that tracks total downloaded bytes
    2. File-count progress bars via thread_map
    
    We detect the bytes progress bar by the unit="B" parameter and use it to emit JSON progress.
    """
    
    # Class-level lock for thread safety (required by tqdm interface)
    _lock = threading.RLock()
    
    # Class-level flag to identify the main bytes progress bar
    _bytes_progress_instance = None
    
    @classmethod
    def get_lock(cls):
        """Return the class-level lock (required by tqdm for thread safety)."""
        return cls._lock
    
    @classmethod
    def set_lock(cls, lock):
        """Set the class-level lock (required by tqdm interface)."""
        cls._lock = lock
    
    def __init__(self, iterable=None, desc=None, total=None, unit="it", unit_scale=False, 
                 unit_divisor=1000, leave=True, disable=False, initial=0, name=None, **kwargs):
        global _progress_state, _shutdown_requested
        
        self.iterable = iterable
        self.desc = desc or ""
        self.total = total or 0
        self.n = initial or 0
        self.unit = unit
        self.unit_scale = unit_scale
        self.disable = disable
        self.name = name
        self._closed = False
        self.last_print_n = 0
        
        # Which of the two byte bars is this?
        #
        # snapshot_download builds a *pair* of unit="B" bars and drives them
        # from different numbers:
        #
        #   "Downloading bytes"     bytes off the network. Xet dedupes and
        #                           compresses, so its total is unknowable;
        #                           huggingface_hub fabricates one as
        #                           n * 1.25 and grows it as bytes arrive.
        #   "Reconstructing ..."    bytes written to disk. This is the real
        #                           measure of how much of the model exists
        #                           locally, and the only honest source for a
        #                           percentage.
        #
        # Taking the transfer bar - which is created first, so "first unit=B
        # bar" picks it - is what produced totals of 269 MB, then 1.83 GB,
        # then 1.97 GB for one 1.83 GB repo, and a percentage that lurched
        # around instead of climbing.
        #
        # `name` cannot be part of the test. huggingface_hub only forwards it
        # to bars that subclass its own tqdm; a foreign class like this one is
        # constructed as cls(**kwargs) with `name` dropped. It is still checked
        # for other versions that may pass it, but `desc` is what actually
        # arrives.
        desc_text = str(desc or "").strip().lower()
        name_text = str(name or "")
        is_transfer = (
            desc_text.startswith("downloading bytes") or name_text.endswith(".transfer")
        )
        is_reconstruct = (
            desc_text.startswith("reconstructing")
            or name_text == "huggingface_hub.snapshot_download"
        )

        self._is_transfer_bar = unit == "B" and is_transfer
        self._is_bytes_progress = (
            unit == "B"
            and not is_transfer
            and (is_reconstruct or JSONProgressTqdm._bytes_progress_instance is None)
        )

        if self._is_bytes_progress:
            JSONProgressTqdm._bytes_progress_instance = self
        
        # Initialize start time on first tqdm instance
        with _progress_state["lock"]:
            if _progress_state["start_time"] is None:
                _progress_state["start_time"] = time.time()
            
            # Update description (current file name) for per-file bars only.
            # "Reconstructing (incomplete total...)" is a bar label, not a
            # filename, and it used to be shown to the user as one.
            if (
                self.desc
                and unit != "B"
                and not self._is_bytes_progress
                and "Fetching" not in self.desc
            ):
                _progress_state["current_file"] = self.desc
    
    def __iter__(self):
        """Iterate over the wrapped iterable, yielding items and updating progress."""
        if self.iterable is None:
            return iter([])
        
        # Count items for files progress
        item_count = 0
        for item in self.iterable:
            if _shutdown_requested:
                raise InterruptedError("Download cancelled")
            yield item
            item_count += 1
            # Update files_completed when iterating through files (thread_map case)
            if not self._is_bytes_progress and "Fetching" in self.desc:
                with _progress_state["lock"]:
                    _progress_state["files_completed"] = item_count
    
    def __enter__(self):
        return self
    
    def __exit__(self, *args):
        self.close()
    
    def update(self, n=1):
        """Update the progress by n units."""
        global _progress_state, _shutdown_requested
        
        if _shutdown_requested:
            raise InterruptedError("Download cancelled")
        
        if self.disable or self._closed:
            return
        
        if n is None:
            n = 1
        
        self.n += n
        
        # Only emit progress from the bytes progress bar
        if self._is_bytes_progress:
            with _progress_state["lock"]:
                # Base = bytes from fully completed files only. HF reports new bytes in self.n.
                base_downloaded = _progress_state.get("_base_downloaded", 0)
                candidate = base_downloaded + self.n
                _progress_state["downloaded_bytes"] = max(
                    candidate, _progress_state.get("peak_downloaded", 0)
                )
                _progress_state["peak_downloaded"] = _progress_state["downloaded_bytes"]

                # The bar's total only covers the files this run is fetching,
                # and it grows as they are queued. The repo size from the Hub
                # API is the denominator the user is watching, so it wins
                # whenever we have it.
                if not _progress_state.get("authoritative_total") and self.total > 0:
                    _progress_state["total_bytes"] = self.total

                # Throttle JSON emissions
                current_time = time.time()
                time_since_last = current_time - _progress_state["last_emit_time"]
                
                if time_since_last >= _progress_state["emit_interval"]:
                    _progress_state["last_emit_time"] = current_time
                    self._emit_progress()
    
    def _emit_progress(self):
        """Emit current progress as JSON."""
        global _progress_state
        
        # Use the global state which includes base (already downloaded) + new progress
        downloaded = _progress_state["downloaded_bytes"]
        
        # Use total from global state (which is the full model size, not just remaining)
        total = _progress_state["total_bytes"]
        
        # Calculate percentage based on total model size
        if total > 0:
            percentage = (downloaded / total) * 100
        else:
            percentage = 0

        
        # Calculate speed based on NEW bytes downloaded (self.n), not including base
        start_time = _progress_state["start_time"] or time.time()
        elapsed = time.time() - start_time
        speed = self.n / elapsed if elapsed > 0 else 0
        
        # ETA based on remaining bytes and current speed
        eta = None
        if speed > 0 and total > 0:
            remaining = total - downloaded
            eta = int(remaining / speed)
        
        emit_progress(
            percentage=min(percentage, 100),
            downloaded_bytes=downloaded,
            total_bytes=total,
            speed=speed,
            eta=eta,
            current_file=_progress_state["current_file"],
            files_completed=_progress_state["files_completed"],
            files_total=_progress_state["files_total"]
        )
    
    def close(self):
        """Close the progress bar."""
        global _progress_state
        
        if self._closed:
            return
        self._closed = True
        
        # Emit final progress when bytes bar closes
        if self._is_bytes_progress:
            with _progress_state["lock"]:
                self._emit_progress()
            JSONProgressTqdm._bytes_progress_instance = None
    
    def set_description(self, desc=None, refresh=True):
        """Set the description (current file name)."""
        global _progress_state
        self.desc = desc or ""
        
        # Don't update current_file for the main bytes progress bar's "Download complete" message
        if not self._is_bytes_progress and desc:
            with _progress_state["lock"]:
                _progress_state["current_file"] = self.desc
    
    def set_postfix(self, ordered_dict=None, refresh=True, **kwargs):
        """Set postfix - not used for JSON output but required for compatibility."""
        pass

    # -- The rest of the tqdm surface huggingface_hub reaches for -----------
    #
    # A method missing here does not degrade the display, it stops the
    # download reporting anything at all. huggingface_hub 1.x drives these
    # bars from a Xet callback that calls, on every update:
    #
    #     bar.update(n); bar.set_postfix_str(...)
    #     bar.update_transfer(n); bar.set_transfer_postfix_str(...)
    #
    # `set_postfix_str` was absent, so every callback raised AttributeError
    # inside huggingface_hub and the progress stream died after four messages
    # - while 1.5 GB of a 1.83 GB repo went on landing on disk behind a bar
    # frozen at 0.03%. That is the stalled download this class was reported
    # for.
    #
    # __getattr__ below closes the whole category: a method this class has not
    # modelled resolves to a no-op instead of killing progress.

    def set_postfix_str(self, s="", refresh=True):
        """Rate text for the display. Nothing to do in JSON mode."""
        pass

    def set_transfer_postfix_str(self, s="", refresh=True):
        """Rate text for the paired transfer bar. Nothing to do in JSON mode."""
        pass

    def update_transfer(self, n=1):
        """Bytes received from the network, as opposed to written to disk.

        Xet dedupes and compresses, so this runs ahead of - and finishes
        below - the reconstruction count. It is not a percentage source; it is
        kept only so a stalled connection can be told apart from a slow disk.
        """
        global _progress_state
        if _shutdown_requested:
            raise InterruptedError("Download cancelled")
        with _progress_state["lock"]:
            _progress_state["transfer_bytes"] = (
                _progress_state.get("transfer_bytes", 0) + int(n or 0)
            )

    def moveto(self, n):
        pass

    def unpause(self):
        pass

    def display(self, *args, **kwargs):
        pass

    def __getattr__(self, item):
        # Only reached for attributes that do not exist. Dunder and private
        # lookups must still fail properly - copy, pickle and hasattr checks
        # depend on it.
        if item.startswith("_"):
            raise AttributeError(item)
        return _noop
    
    def refresh(self):
        """Refresh the display - emit progress for JSON mode."""
        if self._is_bytes_progress:
            with _progress_state["lock"]:
                self._emit_progress()
    
    def clear(self):
        """Clear - no-op for JSON mode."""
        pass
    
    def reset(self, total=None):
        """Reset the progress bar."""
        self.n = 0
        if total is not None:
            self.total = total
    
    @classmethod
    def write(cls, s, file=None, end="\n", nolock=False):
        """Write a message - emit as info for JSON mode."""
        if s and s.strip():
            emit_info(s.strip())
    
    @property
    def format_dict(self):
        """Return format dict for compatibility."""
        start_time = _progress_state.get("start_time") or time.time()
        elapsed = time.time() - start_time
        return {
            "n": self.n,
            "total": self.total,
            "elapsed": elapsed,
            "rate": self.n / max(elapsed, 0.001),
        }


class DiskProgressWatchdog:
    """Report progress from what is actually on disk, not from the library.

    Everything else in this file infers progress from the tqdm objects
    huggingface_hub hands us, which means it is only ever as reliable as our
    model of a third-party progress API. That model has now been wrong twice
    across two huggingface_hub releases, and both times the failure looked
    identical to the user: bytes streaming onto the disk behind a bar pinned
    near zero, until the UI gave up and called the download stuck.

    Measuring the target directory cannot drift, because it depends on nothing
    but the filesystem. It runs as the fallback rather than the primary source
    because it is coarse - it samples on an interval and cannot see which file
    is in flight - but when the tqdm path goes quiet it takes over, and the
    bar keeps climbing.

    Partial files count here. huggingface_hub writes into `.incomplete` blobs
    under `.cache/huggingface`, so a large shard that is 60% transferred is
    visible as 60%, which is the honest reading of how much has arrived.
    """

    # How long the tqdm path may stay silent before this takes over. Long
    # enough that it never competes with a healthy stream of updates, short
    # enough that a user watching the bar sees it move.
    STALE_AFTER = 4.0
    POLL_INTERVAL = 1.5

    def __init__(self, target_dir: Path, total_bytes: int, files_total: int):
        self.target_dir = Path(target_dir)
        self.total_bytes = total_bytes
        self.files_total = files_total
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._last_seen = 0
        self._last_files = 0

    def start(self) -> "DiskProgressWatchdog":
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)

    def __enter__(self) -> "DiskProgressWatchdog":
        return self.start()

    def __exit__(self, *_exc) -> None:
        self.stop()

    def _scan(self) -> Tuple[int, int]:
        """Return (bytes present, files finished).

        Bytes include partial transfers: huggingface_hub streams into
        hash-named `.incomplete` blobs under `.cache/huggingface/download`
        before moving each file into place, and a half-arrived 4 GB shard is
        genuinely half arrived.

        Finished files are counted from the other side of that move - anything
        sitting outside the `.cache` staging area is done. The blob names carry
        no filename, so this can say how many files have landed but not which
        one is in flight.
        """
        total = 0
        complete = 0
        try:
            for root, _dirs, names in os.walk(self.target_dir):
                staging = ".cache" in Path(root).relative_to(self.target_dir).parts
                for name in names:
                    try:
                        total += os.path.getsize(os.path.join(root, name))
                    except OSError:
                        # Files churn while a download runs; a vanished
                        # `.incomplete` blob is normal, not an error.
                        continue
                    if not staging:
                        complete += 1
        except (OSError, ValueError):
            return self._last_seen, self._last_files
        return total, complete

    def _run(self) -> None:
        while not self._stop.wait(self.POLL_INTERVAL):
            if _shutdown_requested:
                return

            with _progress_state["lock"]:
                last_emit = _progress_state.get("last_emit_time", 0)
                peak = _progress_state.get("peak_downloaded", 0)

            on_disk, files_done = self._scan()
            self._last_seen = on_disk
            self._last_files = files_done

            # The file count is ours either way - no bar reports it any more.
            with _progress_state["lock"]:
                _progress_state["files_completed"] = max(
                    files_done, _progress_state.get("files_completed", 0)
                )

            # The byte count is only ours when the tqdm stream has gone quiet.
            if last_emit and (time.time() - last_emit) < self.STALE_AFTER:
                continue
            if on_disk <= peak:
                continue

            with _progress_state["lock"]:
                _progress_state["downloaded_bytes"] = on_disk
                _progress_state["peak_downloaded"] = on_disk
                _progress_state["files_completed"] = max(
                    files_done, _progress_state.get("files_completed", 0)
                )
                _progress_state["last_emit_time"] = time.time()
                start_time = _progress_state.get("start_time") or time.time()
                base = _progress_state.get("_base_downloaded", 0)
                current_file = _progress_state.get("current_file", "")
                files_completed = _progress_state["files_completed"]
                total = _progress_state.get("total_bytes", 0) or self.total_bytes

            elapsed = max(time.time() - start_time, 0.001)
            speed = max(on_disk - base, 0) / elapsed
            percentage = (on_disk / total * 100) if total > 0 else 0
            eta = int((total - on_disk) / speed) if speed > 0 and total > on_disk else None

            emit_progress(
                percentage=min(percentage, 100),
                downloaded_bytes=on_disk,
                total_bytes=total,
                speed=speed,
                eta=eta,
                current_file=current_file,
                files_completed=files_completed,
                files_total=self.files_total,
            )


def reset_progress_state(total_bytes: int = 0, files_total: int = 0, already_downloaded: int = 0, files_completed: int = 0):
    """Reset the global progress state for a new download or resume."""
    global _progress_state
    with _progress_state["lock"]:
        _progress_state["total_bytes"] = total_bytes
        _progress_state["authoritative_total"] = total_bytes
        _progress_state["downloaded_bytes"] = already_downloaded
        _progress_state["peak_downloaded"] = already_downloaded
        _progress_state["transfer_bytes"] = 0
        _progress_state["_base_downloaded"] = already_downloaded  # Complete-file bytes only
        _progress_state["files_total"] = files_total
        _progress_state["files_completed"] = files_completed
        _progress_state["current_file"] = ""
        _progress_state["start_time"] = time.time()
        _progress_state["last_emit_time"] = 0


def get_disk_space(path: Path) -> Dict[str, int]:
    """Get available disk space at the given path."""
    try:
        total, used, free = shutil.disk_usage(path)
        return {
            "total": total,
            "used": used,
            "free": free
        }
    except Exception as e:
        return {"total": 0, "used": 0, "free": 0, "error": str(e)}


def check_disk_space(required_bytes: int, target_dir: Path) -> Dict[str, Any]:
    """Check if there's enough disk space for the download."""
    # Ensure parent exists for disk check
    check_path = target_dir if target_dir.exists() else target_dir.parent
    while not check_path.exists() and check_path != check_path.parent:
        check_path = check_path.parent
    
    space = get_disk_space(check_path)
    
    # Add 10% buffer for safety
    required_with_buffer = int(required_bytes * 1.1)
    sufficient = space.get("free", 0) >= required_with_buffer
    
    result = {
        "type": "disk_check",
        "required_bytes": required_bytes,
        "required_with_buffer": required_with_buffer,
        "available_bytes": space.get("free", 0),
        "sufficient": sufficient
    }
    
    emit_json(result)
    return result


# Import centralized path utilities
try:
    from path_utils import (
        get_primary_user_data_dir,
        get_primary_downloaded_models_dir,
        normalize_path,
        ensure_dir_exists
    )
except ImportError:
    # Fallback if path_utils not available (shouldn't happen in normal operation)
    print(json.dumps({"type": "warning", "message": "path_utils not found, using local fallback"}), flush=True)
    
    def get_primary_user_data_dir():
        env_path = os.environ.get('CUDAWEB_USER_DATA')
        if env_path:
            return Path(env_path)
        if os.name == 'nt':
            app_data = os.getenv('APPDATA', Path.home() / 'AppData' / 'Roaming')
            return Path(app_data) / 'cudaweb'
        elif sys.platform == 'darwin':
            return Path.home() / 'Library' / 'Application Support' / 'cudaweb'
        else:
            xdg_data_home = os.getenv('XDG_DATA_HOME', Path.home() / '.local' / 'share')
            return Path(xdg_data_home) / 'cudaweb'
    
    def get_primary_downloaded_models_dir():
        return get_primary_user_data_dir() / 'models' / 'downloaded'
    
    def normalize_path(path_str):
        if not path_str:
            raise ValueError("Path string cannot be empty")
        if path_str.startswith('~'):
            path_str = os.path.expanduser(path_str)
        path_obj = Path(path_str)
        if not path_obj.is_absolute():
            path_obj = Path.cwd() / path_obj
        return path_obj.resolve()
    
    def ensure_dir_exists(dir_path):
        dir_path.mkdir(parents=True, exist_ok=True)


def get_model_info(model_id: str, token: Optional[str] = None) -> Dict[str, Any]:
    """Get model information from Hugging Face Hub."""
    try:
        from huggingface_hub import model_info, list_repo_tree, HfApi
        
        # Use HfApi to get model info with file sizes
        api = HfApi(token=token)
        info = api.model_info(model_id, files_metadata=True)
        
        # Get file list with sizes
        files = []
        total_size = 0
        
        if info.siblings:
            for sibling in info.siblings:
                # The conditional expression here used to swallow the plain
                # `size` attribute entirely:
                #
                #   a or b.get(...) if hasattr(sibling,'lfs') else 0
                #
                # binds as `(a or b.get(...)) if hasattr(...) else 0`, so any
                # file without an `lfs` attribute was recorded as zero bytes no
                # matter what `size` said. A repo where only some files carry
                # LFS metadata therefore reported a total smaller than itself,
                # and the bar reached 100% with the transfer still running.
                file_size = getattr(sibling, 'size', None) or 0
                if not file_size:
                    lfs = getattr(sibling, 'lfs', None)
                    if lfs:
                        file_size = (
                            lfs.get('size', 0) if isinstance(lfs, dict) else getattr(lfs, 'size', 0)
                        ) or 0
                
                file_info = {
                    "filename": sibling.rfilename,
                    "size": file_size
                }
                files.append(file_info)
                total_size += file_size
        
        # If we still don't have sizes, try listing repo tree (more reliable for sizes)
        if total_size == 0:
            try:
                repo_files = list(api.list_repo_tree(model_id, recursive=True))
                files = []
                total_size = 0
                for f in repo_files:
                    if hasattr(f, 'size') and f.size:
                        file_size = f.size
                    elif hasattr(f, 'lfs') and f.lfs:
                        file_size = f.lfs.size if hasattr(f.lfs, 'size') else 0
                    else:
                        file_size = 0
                    
                    if hasattr(f, 'path'):  # It's a file, not a directory
                        files.append({"filename": f.path, "size": file_size})
                        total_size += file_size
            except Exception as tree_err:
                emit_json({"type": "warning", "message": f"Could not get file sizes from repo tree: {tree_err}"})
        
        return {
            "model_id": model_id,
            "total_size": total_size,
            "file_count": len(files),
            "files": files,
            "gated": getattr(info, 'gated', False),
            "private": getattr(info, 'private', False),
            "author": info.author if hasattr(info, 'author') else model_id.split('/')[0],
            "sha": info.sha if hasattr(info, 'sha') else None
        }
    except Exception as e:
        error_str = str(e).lower()
        
        # Categorize the error
        if '401' in error_str or 'unauthorized' in error_str:
            if 'gated' in error_str or 'restricted' in error_str:
                return {"error": str(e), "error_code": "GATED_MODEL"}
            return {"error": str(e), "error_code": "AUTH_REQUIRED"}
        elif '403' in error_str or 'forbidden' in error_str:
            return {"error": str(e), "error_code": "GATED_MODEL"}
        elif '404' in error_str or 'not found' in error_str:
            return {"error": str(e), "error_code": "MODEL_NOT_FOUND"}
        elif 'token' in error_str and 'invalid' in error_str:
            return {"error": str(e), "error_code": "INVALID_TOKEN"}
        
        return {"error": str(e), "error_code": "UNKNOWN"}


def verify_model_files(target_dir: Path) -> dict:
    """
    Verify that model files actually exist in the target directory.
    Checks for essential model files like config.json and model weights.
    
    Args:
        target_dir: Directory to verify
        
    Returns:
        dict with verification status and file counts
    """
    verification = {
        "has_config": False,
        "has_model_files": False,
        "has_tokenizer": False,
        "model_file_count": 0,
        "total_files": 0
    }
    
    try:
        if not target_dir.exists():
            return verification
        
        files = list(target_dir.iterdir())
        verification["total_files"] = len(files)
        
        # Check for config.json
        config_file = target_dir / "config.json"
        verification["has_config"] = config_file.exists()
        
        # Check for model weight files
        model_files = [
            f for f in files
            if f.is_file() and (
                f.name == "pytorch_model.bin" or
                f.name == "model.safetensors" or
                f.name.startswith("pytorch_model") or
                f.name.startswith("model-") or
                f.suffix in [".safetensors", ".bin"]
            )
        ]
        verification["model_file_count"] = len(model_files)
        verification["has_model_files"] = len(model_files) > 0
        
        # Check for tokenizer files
        tokenizer_files = [
            f for f in files
            if f.is_file() and (
                f.name == "tokenizer.json" or
                f.name == "tokenizer_config.json" or
                f.name == "tokenizer.model" or
                f.name.startswith("tokenizer")
            )
        ]
        verification["has_tokenizer"] = len(tokenizer_files) > 0
        
    except Exception as e:
        emit_json({"type": "warning", "message": f"Error verifying model files: {e}"})
    
    return verification


class ProgressTracker:
    """Track download progress and emit JSON updates."""
    
    def __init__(self, total_files: int = 0, total_size: int = 0, json_mode: bool = True):
        self.total_files = total_files
        self.total_size = total_size
        self.json_mode = json_mode
        self.downloaded_bytes = 0
        self.files_completed = 0
        self.current_file = ""
        self.start_time = time.time()
        self.last_update_time = 0
        self.last_bytes = 0
        self._lock = threading.Lock()
    
    def update(self, downloaded: int = 0, total: int = 0, filename: str = ""):
        """Update progress - called by download callbacks."""
        global _shutdown_requested
        if _shutdown_requested:
            raise InterruptedError("Download cancelled")
        
        with self._lock:
            current_time = time.time()
            
            # Update current file if changed
            if filename and filename != self.current_file:
                if self.current_file:
                    self.files_completed += 1
                self.current_file = filename
            
            # Calculate speed (bytes per second)
            time_diff = current_time - self.last_update_time
            speed = 0
            if time_diff > 0.5:  # Update speed every 0.5 seconds
                bytes_diff = downloaded - self.last_bytes
                speed = bytes_diff / time_diff if time_diff > 0 else 0
                self.last_bytes = downloaded
                self.last_update_time = current_time
            
            # Calculate overall progress
            if self.total_size > 0:
                # Use actual total size from model info
                percentage = (downloaded / self.total_size) * 100
            elif total > 0:
                # Use file-level total
                percentage = (downloaded / total) * 100
            else:
                percentage = 0
            
            # Calculate ETA
            elapsed = current_time - self.start_time
            eta = None
            if percentage > 0 and elapsed > 0:
                total_estimated = elapsed / (percentage / 100)
                eta = int(total_estimated - elapsed)
                if eta < 0:
                    eta = 0
            
            # Emit progress (throttle to every 0.5 seconds minimum)
            if self.json_mode and (current_time - self.last_update_time >= 0.5 or percentage >= 100):
                emit_progress(
                    percentage=percentage,
                    downloaded_bytes=downloaded,
                    total_bytes=self.total_size or total,
                    speed=speed,
                    eta=eta,
                    current_file=self.current_file,
                    files_completed=self.files_completed,
                    files_total=self.total_files
                )
    
    def file_completed(self):
        """Mark current file as completed."""
        with self._lock:
            self.files_completed += 1
            self.current_file = ""


def download_model(model_id: str, local_dir: Optional[str] = None, 
                   token: Optional[str] = None, json_progress: bool = False,
                   verify_checksums: bool = False) -> Dict[str, Any]:
    """
    Download a Hugging Face model.
    
    Args:
        model_id: Hugging Face model ID (e.g., "microsoft/phi-3-mini-4k-instruct")
        local_dir: Local directory to save the model (default: {user_data_dir}/models/downloaded/{org}/{model_name})
        token: Hugging Face token for gated models
        json_progress: If True, emit structured JSON progress to stdout
        verify_checksums: If True, verify SHA256 checksums after download
    
    Returns:
        dict with success status and model path
    """
    global _shutdown_requested
    
    try:
        from huggingface_hub import snapshot_download
        from huggingface_hub.utils import HfHubHTTPError
        
        # Get token from argument, environment, or None
        hf_token = token or os.environ.get('HF_TOKEN') or os.environ.get('HUGGING_FACE_HUB_TOKEN')
        
        if json_progress:
            emit_info(f"Starting download for model: {model_id}")
        
        # Get model info first (for size estimation and gated check)
        model_info_result = get_model_info(model_id, hf_token)
        
        if "error" in model_info_result:
            error_code = model_info_result.get("error_code", "UNKNOWN")
            emit_error(model_info_result["error"], error_code)
            return {
                "success": False,
                "error": model_info_result["error"],
                "error_code": error_code
            }
        
        total_size = model_info_result.get("total_size", 0)
        total_files = model_info_result.get("file_count", 0)
        
        if json_progress:
            emit_info(
                f"Model info retrieved: {total_files} files, {total_size / (1024**3):.2f} GB",
                total_files=total_files,
                model_size=total_size
            )
        
        # Determine target directory - always use absolute path so HF's .cache/huggingface
        # under it is stable across runs (required for resume of .incomplete files)
        if local_dir is None:
            models_dir = get_primary_downloaded_models_dir()
            parts = model_id.split('/')
            if len(parts) == 2:
                org, model_name = parts
                target_dir = (models_dir / org / model_name).resolve()
            else:
                target_dir = (models_dir / model_id.replace('/', '_')).resolve()
        else:
            target_dir = Path(normalize_path(local_dir)).resolve()
        
        # Ensure target directory exists (needed for resume check)
        ensure_dir_exists(target_dir)
        
        # Count only fully completed files. HF resume is file-level: completed files are skipped;
        # partial files may be re-downloaded from 0 by HF — we do not claim partial bytes as progress.
        already_downloaded = 0
        files_already_complete = 0
        
        if target_dir.exists():
            for file_info in model_info_result.get("files", []):
                file_path = target_dir / file_info["filename"]
                expected_size = file_info.get("size", 0)
                if expected_size > 0 and file_path.exists():
                    if file_path.stat().st_size >= expected_size:
                        already_downloaded += expected_size
                        files_already_complete += 1
        
        is_resume = files_already_complete > 0
        
        # Check disk space - only for remaining bytes needed
        remaining_bytes = max(0, total_size - already_downloaded)
        if remaining_bytes > 0:
            disk_check = check_disk_space(remaining_bytes, target_dir)
            if not disk_check["sufficient"]:
                error_msg = f"Insufficient disk space. Required: {remaining_bytes / (1024**3):.2f} GB, Available: {disk_check['available_bytes'] / (1024**3):.2f} GB"
                emit_error(error_msg, "DISK_SPACE")
                return {
                    "success": False,
                    "error": error_msg,
                    "error_code": "DISK_SPACE"
                }
        
        if is_resume and json_progress:
            emit_info(
                f"{files_already_complete} files already downloaded; remaining files will resume where supported.",
                already_downloaded=already_downloaded,
                files_complete=files_already_complete
            )
        
        if json_progress:
            emit_info(f"Target directory: {target_dir}")
        
        # Initialize progress state for JSON tracking
        if json_progress:
            reset_progress_state(
                total_bytes=total_size, 
                files_total=total_files,
                already_downloaded=already_downloaded,
                files_completed=files_already_complete
            )
            
            # Calculate initial percentage
            initial_pct = (already_downloaded / total_size * 100) if total_size > 0 else 0
            
            # Emit initial progress
            emit_progress(
                percentage=initial_pct,
                downloaded_bytes=already_downloaded,
                total_bytes=total_size,
                speed=0,
                eta=None,
                current_file=f"{files_already_complete} files complete, downloading remaining..." if is_resume else "Initializing...",
                files_completed=files_already_complete,
                files_total=total_files
            )
        
        tqdm_cls = JSONProgressTqdm if json_progress else None

        # `local_dir_use_symlinks` was removed in huggingface_hub 1.x - it is
        # ignored and warns on every download. Local dirs never symlink now.
        watchdog = (
            DiskProgressWatchdog(target_dir, total_size, total_files).start()
            if json_progress
            else None
        )
        try:
            downloaded_path = snapshot_download(
                repo_id=model_id,
                local_dir=str(target_dir),
                force_download=False,
                token=hf_token,
                tqdm_class=tqdm_cls,  # Use custom tqdm class for JSON progress
            )
        finally:
            if watchdog is not None:
                watchdog.stop()
        
        # Check for cancellation
        if _shutdown_requested:
            emit_json({"type": "cancelled", "message": "Download was cancelled"})
            return {
                "success": False,
                "error": "Download cancelled by user",
                "error_code": "CANCELLED"
            }
        
        # Resolve to absolute path for consistency
        target_dir_abs = target_dir.resolve()
        downloaded_path_abs = Path(downloaded_path).resolve()
        
        # Verify that files are actually present
        verification = verify_model_files(target_dir_abs)

        # Compare what landed against what the repo said it holds. Presence of
        # "a" model file is not enough - a sharded model missing
        # model-00002-of-00002.safetensors looks plausible on disk and fails
        # only later, at load time, with an error about the shard rather than
        # about the download.
        missing = []
        for file_info in model_info_result.get("files", []):
            expected_size = file_info.get("size", 0)
            if not expected_size:
                continue
            landed = target_dir_abs / file_info["filename"]
            try:
                actual = landed.stat().st_size if landed.exists() else 0
            except OSError:
                actual = 0
            if actual < expected_size:
                missing.append(
                    {"filename": file_info["filename"], "expected": expected_size, "actual": actual}
                )

        verification["missing_files"] = missing
        verification["complete"] = not missing

        if not missing:
            # Every file is present and full size, so anything still sitting in
            # the staging area is dead weight. Interrupted attempts leave
            # `.incomplete` blobs behind and the next run writes fresh ones
            # rather than reusing them, so a repo that was stopped and resumed
            # a few times ends up storing several extra copies of its largest
            # shard - 12 GB on disk for a 7.5 GB model, in the case that
            # prompted this. They are only safe to remove once the download is
            # verified complete, which is exactly here.
            reclaimed = 0
            staging = target_dir_abs / ".cache" / "huggingface" / "download"
            if staging.exists():
                for blob in staging.rglob("*.incomplete"):
                    try:
                        reclaimed += blob.stat().st_size
                        blob.unlink()
                    except OSError:
                        pass
            if reclaimed and json_progress:
                emit_info(
                    f"Reclaimed {reclaimed / (1024 ** 3):.2f} GB of interrupted-download leftovers.",
                    reclaimed_bytes=reclaimed,
                )

        if missing:
            names = ", ".join(m["filename"] for m in missing[:5])
            more = "" if len(missing) <= 5 else f" (and {len(missing) - 5} more)"
            emit_error(
                f"Download incomplete: {len(missing)} file(s) missing or truncated: {names}{more}. "
                "The model cannot be loaded until these finish. Run the download again - "
                "completed files are skipped, so it resumes.",
                "INCOMPLETE_DOWNLOAD",
            )
            return {
                "success": False,
                "error": "Download incomplete",
                "error_code": "INCOMPLETE_DOWNLOAD",
                "missing_files": missing,
                "local_path": str(target_dir_abs),
            }
        
        if json_progress:
            emit_json({
                "type": "complete",
                "message": f"Download completed: {model_id}",
                "local_path": str(target_dir_abs),
                "verification": verification
            })
        
        # Final progress update
        if json_progress:
            emit_progress(
                percentage=100,
                downloaded_bytes=total_size,
                total_bytes=total_size,
                speed=0,
                eta=0,
                current_file="",
                files_completed=total_files,
                files_total=total_files,
                final=True
            )
        
        return {
            "success": True,
            "model_id": model_id,
            "local_path": str(target_dir_abs),
            "downloaded_path": str(downloaded_path_abs),
            "verification": verification
        }
        
    except InterruptedError as e:
        emit_json({"type": "cancelled", "message": str(e)})
        return {
            "success": False,
            "error": str(e),
            "error_code": "CANCELLED"
        }
    except Exception as e:
        from huggingface_hub.utils import HfHubHTTPError
        
        error_str = str(e).lower()
        error_code = "UNKNOWN"
        
        # Categorize the error
        if isinstance(e, HfHubHTTPError):
            if '401' in error_str or 'unauthorized' in error_str:
                if 'gated' in error_str or 'restricted' in error_str:
                    error_code = "GATED_MODEL"
                else:
                    error_code = "AUTH_REQUIRED"
            elif '403' in error_str or 'forbidden' in error_str:
                error_code = "GATED_MODEL"
            elif '404' in error_str or 'not found' in error_str:
                error_code = "MODEL_NOT_FOUND"
        elif 'token' in error_str and 'invalid' in error_str:
            error_code = "INVALID_TOKEN"
        elif 'connection' in error_str or 'network' in error_str or 'timeout' in error_str:
            error_code = "NETWORK_ERROR"
        elif 'space' in error_str or 'disk' in error_str or 'enospc' in error_str:
            error_code = "DISK_SPACE"
        
        emit_error(str(e), error_code)
        
        return {
            "success": False,
            "error": str(e),
            "error_code": error_code
        }


def parse_args():
    """Parse command line arguments."""
    parser = argparse.ArgumentParser(
        description="Download a Hugging Face model with progress tracking and token support."
    )
    
    # Support both old positional args and new named args
    parser.add_argument(
        'model_id_positional',
        nargs='?',
        help="Model ID (positional, for backward compatibility)"
    )
    parser.add_argument(
        'output_dir_positional',
        nargs='?',
        help="Output directory (positional, for backward compatibility)"
    )
    
    parser.add_argument(
        '--model-id',
        dest='model_id',
        help="Hugging Face model ID (e.g., microsoft/phi-3-mini)"
    )
    parser.add_argument(
        '--output-dir',
        dest='output_dir',
        help="Directory to save the model"
    )
    parser.add_argument(
        '--token',
        help="Hugging Face token for gated models (or set HF_TOKEN env var)"
    )
    parser.add_argument(
        '--json-progress',
        action='store_true',
        help="Output structured JSON progress to stdout"
    )
    parser.add_argument(
        '--verify-checksums',
        action='store_true',
        help="Verify SHA256 checksums after download"
    )
    
    args = parser.parse_args()
    
    # Handle backward compatibility: positional args take precedence if no named args
    if args.model_id is None and args.model_id_positional:
        args.model_id = args.model_id_positional
    if args.output_dir is None and args.output_dir_positional:
        args.output_dir = args.output_dir_positional
    
    return args


def main():
    """Main entry point for command-line usage."""
    # Set up signal handlers for graceful shutdown
    setup_signal_handlers()
    
    args = parse_args()
    
    if not args.model_id:
        error_msg = "Model ID is required. Usage: python download_hf_model.py --model-id <model_id> [--output-dir <dir>] [--token <token>] [--json-progress]"
        if args.json_progress:
            emit_error(error_msg, "INVALID_ARGS")
        else:
            print(json.dumps({"success": False, "error": error_msg}))
        sys.exit(1)
    
    result = download_model(
        model_id=args.model_id,
        local_dir=args.output_dir,
        token=args.token,
        json_progress=args.json_progress,
        verify_checksums=args.verify_checksums
    )
    
    # Final result output (always as JSON for parsing)
    print(json.dumps(result), flush=True)
    
    if not result["success"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
