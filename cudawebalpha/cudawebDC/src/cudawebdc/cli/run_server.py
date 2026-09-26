"""
cudawebdc.cli.run_server

Run a block server: this machine's contribution of compute to the swarm.

It holds no model until it is asked to. A forward arrives naming a model and a
layer range, the span is loaded from this machine's own copy of the checkpoint,
and from then on it stays resident and answers with hidden states. The process
never sees a prompt, a token id or a completion - only tensors.

WHY IT BINDS LOOPBACK
---------------------
Windows Firewall grants inbound access per PROGRAM, and the permission a user
has already granted is for cudaweb.exe. python.exe has none, so a worker
listening on 0.0.0.0 has its SYNs dropped on any network Windows has classified
Public - the same failure that cost the coordinator its LAN reachability, see
electron/modules/coordinator-proxy.js. The LAN-facing surface is therefore the
app's own server, which proxies /api/cudawebdc/v1/blocks/* through to here. One
inbound port, one firewall rule, no elevation.

    cudawebdc-server --port 31333
    cudawebdc-server --host 0.0.0.0 --port 31332   # standalone, no desktop app

Design reference: ../02 section 3, ../04 section 8
"""

from __future__ import annotations

import argparse
import logging
import os
import threading

from ..server.backend import BlockBackend
from ..server.handler import make_worker_server

DEFAULT_INTERNAL_PORT = 31333


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cudawebdc-server",
        description="Serve a span of transformer layers to this organization's swarm.",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help=(
            "bind address. Loopback by default, because the desktop app fronts this on the "
            "LAN; 0.0.0.0 is for running a worker without the app"
        ),
    )
    parser.add_argument("--port", type=int, default=DEFAULT_INTERNAL_PORT)
    parser.add_argument("--device", default=None, help="cuda or cpu. Detected when omitted")
    parser.add_argument(
        "--cache-dir",
        default=os.environ.get("CUDAWEB_MODEL_CACHE") or None,
        help="where model weights are cached",
    )
    parser.add_argument(
        "--model-roots",
        default=os.environ.get("CUDAWEB_MODEL_ROOTS") or "",
        help=(
            f"directories to resolve model ids under, separated by {os.pathsep!r}. "
            "Defaults to the desktop app's download folders"
        ),
    )
    parser.add_argument(
        "--preload",
        default=None,
        help="model:start:end to load at startup, for a worker with a standing assignment",
    )
    parser.add_argument("--verbose", "-v", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    log = logging.getLogger("cudawebdc.server")

    if args.model_roots:
        os.environ["CUDAWEB_MODEL_ROOTS"] = args.model_roots

    backend = BlockBackend(cache_dir=args.cache_dir, device=args.device)

    # BIND FIRST, THEN IMPORT TORCH.
    #
    # This used to probe the device before creating the server, and probing
    # means importing torch and initialising CUDA: twenty to sixty seconds on a
    # cold Windows machine, during which nothing was listening on this port.
    # Every caller in that window - the app's own proxy, another machine's
    # gateway warming a placement - got a refused connection, which is
    # indistinguishable from a worker that was never started at all. It read as
    # "the block server on this machine is not answering", and the honest
    # answer was "it is answering in forty seconds".
    #
    # So the socket is open from the first moment and the expensive part
    # happens behind it. A caller that arrives early is told the worker is
    # starting, which is something it can wait for.
    state: dict[str, object] = {"ready": False, "stage": "starting", "error": None}

    def readiness() -> dict:
        return dict(state)

    server = make_worker_server(backend, host=args.host, port=args.port, readiness=readiness)
    log.info("block server listening on %s:%d, warming up", args.host, args.port)

    def warm_up() -> None:
        try:
            state["stage"] = "loading the Python runtime"
            # Say what this machine can actually offer at startup rather than on
            # the first request. "cpu" here means every token in the whole model
            # waits on this node, which is worth knowing before a placement is
            # made rather than after a generation turns out twenty times slower
            # than expected.
            device = backend.device()
            log.info("block server ready on %s:%d, device=%s", args.host, args.port, device)
            if device == "cpu":
                log.warning(
                    "no CUDA device visible to this process: layers placed here run on the "
                    "CPU and will pace every token in the model"
                )
            state["device"] = device
            state["ready"] = True
            state["stage"] = "ready"
        except Exception as exc:  # noqa: BLE001
            # A worker that cannot import its runtime keeps answering, on
            # purpose: the failure belongs in the health endpoint, where
            # whoever is trying to place a model can read it, rather than in a
            # process that vanishes and leaves a refused connection behind.
            log.exception("the runtime did not come up")
            state["stage"] = "the Python runtime did not come up"
            state["error"] = f"{exc.__class__.__name__}: {exc}"
            return

        if args.preload:
            try:
                model_id, start, end = args.preload.rsplit(":", 2)
                span = backend.load_span(model_id, int(start), int(end))
                log.info("preloaded %s layers %d-%d", model_id, span.start, span.end)
            except Exception:  # noqa: BLE001 - a failed preload must not stop the server
                log.exception("could not preload %s", args.preload)

    threading.Thread(target=warm_up, name="block-warmup", daemon=True).start()

    # Served on a thread so KeyboardInterrupt lands on the main one:
    # serve_forever swallows it on Windows, which leaves the process alive
    # after Ctrl-C still holding the port the next run needs.
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log.info("accepting requests")

    try:
        while thread.is_alive():
            thread.join(1.0)
    except KeyboardInterrupt:
        log.info("shutting down")
    finally:
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
