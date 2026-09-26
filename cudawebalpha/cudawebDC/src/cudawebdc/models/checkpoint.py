"""
cudawebdc.models.checkpoint

Filling a meta-device module from a checkpoint, one tensor at a time.

WHY THIS IS NOT `from_pretrained`
---------------------------------
`from_pretrained` builds the WHOLE model in memory and then lets the caller
keep the piece it wanted. Every part of this system exists because a machine
cannot hold the whole model: the gateway keeps only the embeddings and the
head, and a block server keeps eleven layers out of thirty-six. Loading the
whole thing first to arrive at a fraction of it is not a wasteful way to do the
job - it is the failure the job was invented to avoid, and on a machine with
less free RAM than the checkpoint it does not merely waste time, it dies in the
allocator.

So: build the module on the meta device, look up exactly the tensors its own
parameters name, and read those out of the safetensors files. What is read is
what is kept.

Lived in client/remote_generation.py, where the gateway's head loader was the
only caller. The block server was still going through `from_pretrained`.
"""
from __future__ import annotations

from typing import Optional


def _checkpoint_shards(model_path: str) -> dict:
    """Which safetensors file holds which tensor.

    Uses the index when the checkpoint is sharded, and the single file
    otherwise. Returns {} for anything that is not safetensors, which sends the
    caller down the whole-model path.
    """
    import json
    import os

    index_path = os.path.join(model_path, "model.safetensors.index.json")
    if os.path.isfile(index_path):
        try:
            with open(index_path, "r", encoding="utf-8") as fh:
                weight_map = json.load(fh).get("weight_map") or {}
            return {name: os.path.join(model_path, file) for name, file in weight_map.items()}
        except (OSError, ValueError):
            return {}

    single = os.path.join(model_path, "model.safetensors")
    if os.path.isfile(single):
        try:
            from safetensors import safe_open

            with safe_open(single, framework="pt") as fh:
                return {name: single for name in fh.keys()}
        except Exception:  # noqa: BLE001 - fall back to the whole-model path
            return {}
    return {}


def _checkpoint_name(wanted: str, shards: dict) -> Optional[str]:
    """The name this tensor actually goes by in THIS checkpoint.

    Module paths and checkpoint keys drift apart when transformers reorganises
    an architecture. Qwen2.5-VL is the case that matters here: transformers 5
    builds the text stack at `model.language_model.*` and remaps old
    checkpoints on load, but the files on disk - every Qwen2.5-VL checkpoint in
    circulation - still say `model.layers.*` and `model.embed_tokens.weight`.

    The cost of not handling it was not a clear failure. Every lookup missed,
    the span loader and the head loader both concluded "this checkpoint cannot
    be read tensor by tensor", and both quietly fell back to building the WHOLE
    model - 824 tensors, on every machine, for a model that had been sharded
    precisely so that no machine had to. That is how a VL model still managed
    to load seven gigabytes per node after the whole point of the span loader
    was to stop it.

    So the exact name is tried first, then the same name with the
    `language_model` level removed or inserted. Returns None when nothing
    matches, which is the caller's signal to take the expensive path honestly.
    """
    if wanted in shards:
        return wanted

    stripped = wanted.replace(".language_model.", ".", 1)
    if stripped != wanted and stripped in shards:
        return stripped

    if ".language_model." not in wanted:
        head, sep, tail = wanted.partition(".")
        if sep:
            inserted = f"{head}.language_model.{tail}"
            if inserted in shards:
                return inserted

    return None


def _materialise(module, prefix: str, shards: dict, device: str, dtype) -> bool:
    """Fill one meta-device module from the checkpoint, tensor by tensor.

    Returns False when a tensor it needs is absent - a tied lm_head is the
    usual reason - so the caller decides what to do, rather than being handed a
    module full of uninitialised memory that produces confident nonsense
    instead of an error.
    """
    import torch
    from safetensors import safe_open

    wanted = {}
    for name, _ in list(module.named_parameters()) + list(module.named_buffers()):
        full = f"{prefix}.{name}" if prefix else name
        resolved = _checkpoint_name(full, shards)
        if resolved is None:
            return False
        wanted[name] = resolved

    # to_empty allocates real storage but keeps the meta module's dtype, which
    # came from the config - so a checkpoint declaring bfloat16 produced a
    # bfloat16 head however the caller had asked for it, and copy_ then cast
    # the incoming tensors DOWN into it silently. The mismatch only surfaced
    # one matmul later, as "expected m1 and m2 to have the same dtype".
    module.to_empty(device=device)
    module.to(dtype=dtype)
    handles: dict = {}
    try:
        with torch.no_grad():
            for name, full in wanted.items():
                file = shards[full]
                if file not in handles:
                    handles[file] = safe_open(file, framework="pt")
                tensor = handles[file].get_tensor(full)
                target = module
                *path, leaf = name.split(".")
                for part in path:
                    target = getattr(target, part)
                getattr(target, leaf).copy_(tensor.to(device=device, dtype=dtype))
    finally:
        for handle in handles.values():
            try:
                handle.__exit__(None, None, None)
            except Exception:  # noqa: BLE001
                pass
    return True
