# cudawebDC

**CudaWeb Distributed Core** — the distributed inference and fine-tuning engine
behind CudaWeb.

This package is the CUDA/PyTorch counterpart to CudaWeb's MLX engine. It splits
open-weight transformer models into per-layer *blocks*, spreads those blocks
across enrolled Linux and Windows machines with NVIDIA GPUs, and serves the
assembled model over an OpenAI-compatible endpoint on the customer's own
network.

## Status

Scaffold only. No component below is implemented. Every module carries a
docstring stating its intended responsibility and the design document that
specifies it. See `../00-INDEX.txt` for the full technology plan.

## Layout

    src/cudawebdc/
      cli/        entry points: coordinator, server (worker), gateway
      client/     the side that assembles a model from remote blocks
      server/     the side that holds blocks in VRAM and executes them
      models/     per-architecture adapters (llama, qwen, mistral, ...)
      utils/      shared plumbing
    tests/        correctness, including exact-match against a reference run
    benchmarks/   forward, inference, and training benchmarks
    examples/     end-to-end usage demos

## Provenance

The directory layout deliberately parallels the Petals project, which is the
best-known prior art for BitTorrent-style distributed transformer inference,
so that anyone who has read that work can navigate this one. **No Petals or
hivemind code is used, vendored, or depended on.** See `STRUCTURE-MAP.txt` for
the layout mapping and `../17-clean-room-policy.txt` for the rule.
