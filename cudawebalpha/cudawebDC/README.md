# cudawebDC

**CudaWeb Distributed Core** — the engine that splits one open-weight
transformer's layers across enrolled NVIDIA machines and serves the assembled
model over an OpenAI-compatible API.

The desktop app ships `src/` only and runs it with `PYTHONPATH=src` from the
runtime venv; nothing here is pip-installed. See
`engineering overview/04 Distributed inference (cudawebDC).txt` for the design.

## Processes

Each is started and supervised by the app (`electron/modules/coordinator.js`,
`electron/modules/swarm.js`) and binds loopback; the app forwards to it.

| Entry point | Port | Role |
| --- | --- | --- |
| `cli/run_coordinator.py` | 31329 | Membership, enrollment, placement of layer spans, jobs |
| `cli/run_server.py` | 31333 | Block server: holds this machine's layer span in VRAM |
| `cli/run_gateway.py` | 31331 | OpenAI API: tokenizer, embeddings, LM head, sampling; walks each token through the block servers |

## Layout

    src/cudawebdc/
      cli/            the three entry points above
      coordinator/    registry (nodes, codes, tokens), placement, jobs, HTTP service
      server/         backend.py (load a span, run it), handler.py (HTTP)
      gateway/        runtime.py (session across block servers), service.py (HTTP)
      client/         inference_session.py, remote_generation.py - used by the gateway
      models/         auto.py (architecture detection), checkpoint.py (span-only loading)
      constants.py, data_structures.py, model_store.py, net_address.py
    tests/            CPU tests against tiny random models

## Tests

From this directory, with the runtime venv's Python plus pytest:

    PYTHONPATH=src python -m pytest -q tests

## Provenance

The original layout paralleled the Petals project. **No Petals or hivemind code
is used, vendored, or depended on.**
