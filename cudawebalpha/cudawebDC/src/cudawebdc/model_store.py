"""Turning a model id into a directory on THIS machine.

A swarm request carries a model id, not a path, because a path is a fact about
one computer. Every node then has to answer the same question locally: where
are these weights here?

The desktop app downloads models to

    %APPDATA%/cudaweb/models/downloaded/<org>/<name>          (packaged)
    %APPDATA%/cudaweb-client/models/downloaded/<org>/<name>   (development)
    ~/.cache/huggingface/hub                                  (anything pulled
                                                               by transformers)

so those are the roots, in that order. The app can override them with
CUDAWEB_MODEL_ROOTS (os.pathsep separated), which is what the Electron process
sets so the two sides can never drift apart.

Resolution deliberately never falls back to "let transformers download it". A
worker that silently pulls 8GB because the id did not resolve turns a fast
failure into twenty minutes of unexplained disk activity on somebody else's
machine, and it does it once per node. Absent means absent, and the error says
where it looked.
"""

from __future__ import annotations

import os
from typing import Optional

WEIGHT_SUFFIXES = (".safetensors", ".bin", ".pt", ".pth", ".gguf")


def model_roots() -> list[str]:
    """Directories a model id may be found under, best first."""
    configured = os.environ.get("CUDAWEB_MODEL_ROOTS", "")
    roots = [r for r in configured.split(os.pathsep) if r.strip()]

    appdata = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Roaming")
    for app_name in ("cudaweb", "cudaweb-client"):
        roots.append(os.path.join(appdata, app_name, "models", "downloaded"))
    roots.append(os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub"))
    return roots


def looks_like_model(path: str) -> bool:
    """A directory is usable when it has a config and some weights."""
    try:
        if not path or not os.path.isfile(os.path.join(path, "config.json")):
            return False
        return any(f.lower().endswith(WEIGHT_SUFFIXES) for f in os.listdir(path))
    except OSError:
        return False


def resolve_model_path(model_id: str) -> Optional[str]:
    """Local directory for this model id, or None.

    Accepts an absolute path (already resolved by the caller), an "org/name"
    repo id, or a bare name.
    """
    if not model_id:
        return None

    if os.path.isabs(model_id) and looks_like_model(model_id):
        return model_id

    parts = [p for p in model_id.replace("\\", "/").split("/") if p]
    for root in model_roots():
        candidate = os.path.join(root, *parts)
        if looks_like_model(candidate):
            return candidate

    return None


def require_model_path(model_id: str) -> str:
    """Resolve, or raise with the list of places that were searched."""
    path = resolve_model_path(model_id)
    if path:
        return path
    raise FileNotFoundError(
        f"{model_id} is not on this machine. Looked in: {', '.join(model_roots())}. "
        "Every node that holds layers of a model needs the checkpoint locally - "
        "download it on this machine first."
    )
