"""
cudawebdc.cli.run_gateway

Run the gateway: the customer-facing role.

It terminates the OpenAI-compatible HTTP API, owns tokenization, the embedding
layer, the LM head and sampling, and walks each token through whichever
machines are holding the transformer layers. Applications point a normal
OpenAI client at it and never learn that the model is spread across a room.

Has no equivalent in Petals, where the client process plays this part. It is
split out because it is a service a customer points tools at, it holds the
vocabulary-sized weights, and centralising sampling is what makes constrained
decoding and tool calling possible later.

    cudawebdc-gateway --coordinator http://127.0.0.1:31330 --port 31331

Binds loopback by default. Exposing a completion endpoint to the network is a
decision about who may spend this cluster's compute, so it is an explicit
--host, not a default; the desktop app proxies it for its own UI.

Design reference: ../02 section 3, ../04 section 1, ../09
"""

from __future__ import annotations

import argparse
import logging
import os
import threading

from ..constants import DEFAULT_COORDINATOR_PORT, DEFAULT_GATEWAY_PORT
from ..gateway import SwarmRuntime, make_gateway_server


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cudawebdc-gateway",
        description="Serve an OpenAI-compatible API backed by a swarm of machines.",
    )
    parser.add_argument(
        "--coordinator",
        default=os.environ.get("CUDAWEBDC_COORDINATOR_URL")
        or f"http://127.0.0.1:{DEFAULT_COORDINATOR_PORT}",
        help="control plane to read the placement from",
    )
    parser.add_argument("--host", default="127.0.0.1", help="bind address")
    parser.add_argument("--port", type=int, default=DEFAULT_GATEWAY_PORT)
    parser.add_argument(
        "--device",
        default=None,
        help="where the embedding and LM head live. cuda or cpu; detected when omitted",
    )
    parser.add_argument(
        "--node-token",
        default=os.environ.get("CUDAWEBDC_NODE_TOKEN") or None,
        help="bearer token presented to block servers that require one",
    )
    parser.add_argument(
        "--model-roots",
        default=os.environ.get("CUDAWEB_MODEL_ROOTS") or "",
        help=f"directories to resolve model ids under, separated by {os.pathsep!r}",
    )
    parser.add_argument("--verbose", "-v", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    log = logging.getLogger("cudawebdc.gateway")

    if args.model_roots:
        os.environ["CUDAWEB_MODEL_ROOTS"] = args.model_roots

    runtime = SwarmRuntime(coordinator_url=args.coordinator, device=args.device)
    server = make_gateway_server(
        runtime, host=args.host, port=args.port, node_token=args.node_token
    )

    log.info("gateway on http://%s:%d, coordinator %s", args.host, args.port, args.coordinator)
    log.info("head device: %s", runtime.device())

    # Report what the cluster is holding at startup. An empty answer here is
    # the normal state before anything is loaded, and saying so is what stops
    # "the gateway is up but says nothing is placed" reading as a fault.
    try:
        model, hops, _ = runtime.chain_for()
        log.info(
            "serving %s over %d hop(s): %s",
            model, len(hops),
            ", ".join(f"{h.node_id}[{h.start}:{h.end}]" for h in hops),
        )
    except Exception as exc:  # noqa: BLE001
        log.info("no model placed yet (%s)", exc)

    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    log.info("ready")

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
