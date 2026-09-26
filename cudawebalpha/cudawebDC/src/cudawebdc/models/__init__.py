"""Per-architecture support for cudawebDC.

Petals carried one hand-written module per architecture (bloom, falcon,
llama, mixtral, ...), each reimplementing a decoder layer against a pinned
transformers version. Under transformers 5.x that is no longer necessary -
see `auto.py`. New architectures are usually a registry entry, not a module.

The per-architecture packages that remain hold only genuine exceptions:
models whose remote code deviates from the standard layer contract.
"""

from cudawebdc.models.auto import (
    ArchSpec,
    REGISTRY,
    count_layers,
    get_layers,
    hidden_size,
    resolve_arch,
)

__all__ = [
    "ArchSpec",
    "REGISTRY",
    "count_layers",
    "get_layers",
    "hidden_size",
    "resolve_arch",
]
