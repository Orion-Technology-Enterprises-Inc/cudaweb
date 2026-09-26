"""
Module-level shutdown flag for training. Set by SIGTERM handler in train_model.py,
or when CUDAWEB_STOP_FILE is found; read by Trainer callback in train_core.py.
"""
import os

_shutdown_requested = False


def set_shutdown_requested() -> None:
    global _shutdown_requested
    _shutdown_requested = True


def get_shutdown_requested() -> bool:
    return _shutdown_requested


def check_stop_file() -> bool:
    """If CUDAWEB_STOP_FILE env is set and that file exists, set flag and return True."""
    path = os.environ.get("CUDAWEB_STOP_FILE")
    if not path:
        return False
    if os.path.isfile(path):
        set_shutdown_requested()
        return True
    return False
