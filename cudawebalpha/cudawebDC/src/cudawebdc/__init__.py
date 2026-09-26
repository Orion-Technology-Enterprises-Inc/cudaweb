"""
cudawebdc - CudaWeb Distributed Core.

Splits open-weight transformer models into per-layer blocks, distributes them
across enrolled NVIDIA machines, and serves the assembled model locally.

Public surface (planned):
    AutoDistributedModelForCausalLM  - client-side model assembled from blocks
    AutoDistributedConfig            - config resolution against the catalog
    Server                           - the block-hosting worker

Design reference: ../02-architecture-overview.txt
"""

__version__ = "0.0.0.dev0"

# TODO: re-export the client model classes and Server once implemented.
