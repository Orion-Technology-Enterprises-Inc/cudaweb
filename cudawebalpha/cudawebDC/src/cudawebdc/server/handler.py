"""
cudawebdc.server.handler

The network surface of a worker: receive hidden states, run this node's span,
send hidden states back.

Tensors go over the wire as raw little-endian bytes with shape and dtype in
headers, not as JSON numbers. A single hidden-state tensor for one token of a
70B model is ~8K floats; as JSON that is roughly 100KB of decimal text to
serialise, parse, and round-trip per layer group per token. Raw bytes are the
difference between a swarm that generates at a usable rate and one that spends
all its time formatting numbers.

Design reference: ../05 section 3
"""
from __future__ import annotations

import json
import logging
import struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

logger = logging.getLogger(__name__)

DTYPE_CODES = {"float32": "f4", "float16": "f2", "bfloat16": "bf16", "float64": "f8"}
MAX_TENSOR_BYTES = 256 * 1024 * 1024


def encode_tensor(tensor) -> tuple[bytes, dict]:
    """Tensor -> (bytes, headers describing it)."""
    import torch

    # bfloat16 has no numpy equivalent, so it travels as float32 and is cast
    # back by whoever loads it. Silently truncating to float16 instead would
    # cost precision in a way that is very hard to see in generated text.
    wire = tensor.detach().to("cpu")
    if wire.dtype == torch.bfloat16:
        wire = wire.to(torch.float32)
        declared = "bfloat16"
    else:
        declared = str(wire.dtype).replace("torch.", "")

    array = wire.numpy()
    return array.tobytes(), {
        "X-Tensor-Shape": json.dumps(list(array.shape)),
        "X-Tensor-Dtype": declared,
        "X-Tensor-Wire-Dtype": str(array.dtype),
    }


def decode_tensor(payload: bytes, shape, dtype: str, wire_dtype: Optional[str] = None):
    """(bytes, shape, dtype) -> tensor."""
    import numpy as np
    import torch

    np_dtype = np.dtype(wire_dtype or ("float32" if dtype == "bfloat16" else dtype))
    array = np.frombuffer(payload, dtype=np_dtype).reshape(tuple(shape))
    tensor = torch.from_numpy(array.copy())
    if dtype == "bfloat16":
        tensor = tensor.to(torch.bfloat16)
    return tensor


class BlockRequestHandler(BaseHTTPRequestHandler):
    """HTTP surface. Wired to a BlockBackend by make_worker_server."""

    backend = None
    node_token_check = None
    # What the process itself says about its state: bound but still importing
    # torch, ready, or ready-except-the-runtime-is-broken. Supplied by
    # make_worker_server; None means "assume ready", which is what a worker
    # embedded in a test or a script wants.
    readiness = None

    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        logger.debug("worker %s - %s", self.address_string(), fmt % args)

    def handle_one_request(self):
        """Reset the per-request body cache before each request on a connection.

        HTTP/1.1 keep-alive means one connection carries many requests, and the
        cache below is per REQUEST. Clearing it here rather than trusting every
        handler to is the same discipline the coordinator and LinkdOut arrived
        at after the identical bug bit both of them.
        """
        self._body_cache = b""
        return super().handle_one_request()

    # --- helpers ---------------------------------------------------------

    def _send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_tensor(self, tensor) -> None:
        body, headers = encode_tensor(tensor)
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _drain_body(self) -> bytes:
        """Take the request body off the socket, once, whatever happens next.

        THE BUG THIS PREVENTS
        ---------------------
        This speaks HTTP/1.1, so connections are reused - and the Next proxy in
        front of it uses an agent that keeps them alive. A handler that answers
        WITHOUT reading the body leaves those bytes in the socket, and the next
        request on that connection is parsed starting from a fragment of the
        previous one's JSON. It presents as a 501, or a connection abort, or an
        intermittently failing test, and never as what it is.

        The same defect has already been found and fixed in the coordinator and
        in LinkdOut. Every early return below - 401, 404, 400 - is one of the
        handlers that would have had it.
        """
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_TENSOR_BYTES:
            raise ValueError(f"payload of {length} bytes exceeds the {MAX_TENSOR_BYTES} limit")
        self._body_cache = self.rfile.read(length) if length else b""
        return self._body_cache

    def _read_body(self) -> bytes:
        return getattr(self, "_body_cache", b"")

    def _authorized(self) -> bool:
        if self.node_token_check is None:
            return True
        header = self.headers.get("Authorization") or ""
        token = header[7:].strip() if header.lower().startswith("bearer ") else ""
        return bool(self.node_token_check(token))

    # --- routes ----------------------------------------------------------

    def do_GET(self):  # noqa: N802
        if self.path.startswith("/v1/blocks/has"):
            # Does this machine have the checkpoint? Answered by resolving a
            # path and nothing else, so it costs a directory listing rather
            # than a load.
            #
            # Asked of every node BEFORE a placement is made. Without it the
            # first anyone hears of a missing model is a node refusing its span
            # after the placement is already recorded, which leaves the cluster
            # holding a plan it cannot run.
            from urllib.parse import parse_qs, urlparse

            from ..model_store import model_roots, resolve_model_path

            query = parse_qs(urlparse(self.path).query)
            model_id = (query.get("model") or [""])[0]
            if not model_id:
                self._send_json(400, {"error": "model is required"})
                return
            local = resolve_model_path(model_id)
            self._send_json(
                200,
                {
                    "ok": True,
                    "model": model_id,
                    "has": bool(local),
                    "searched": None if local else model_roots(),
                },
            )
            return

        if self.path == "/v1/blocks/health":
            from . import block_functions

            # Answered WITHOUT forcing the device probe.
            #
            # This asked backend.device(), which imports torch and initialises
            # CUDA the first time - tens of seconds on a cold start. So the one
            # endpoint whose whole job is to say "the worker is up" was the
            # slowest thing the worker did, and a caller with any sane timeout
            # could not tell a machine that was starting from one that was
            # dead. The probe now runs on its own thread at startup and this
            # reports whatever it has concluded so far.
            state = {}
            if self.readiness is not None:
                try:
                    state = dict(self.readiness() or {})
                except Exception as exc:  # noqa: BLE001
                    state = {"ready": False, "stage": f"readiness check failed: {exc}"}

            payload = {
                "ok": True,
                "ready": True,
                "stage": "ready",
                "device": (self.backend.device_if_known() if self.backend else None) or "probing",
                "spans": self.backend.loaded_spans() if self.backend else [],
                "sessions": block_functions.active_sessions(),
            }
            payload.update(state)
            self._send_json(200, payload)
            return
        self._send_json(404, {"error": f"no such path {self.path}"})

    def do_POST(self):  # noqa: N802
        try:
            self._drain_body()
        except ValueError as exc:
            # The bytes are still in the socket and there is no reading past
            # them, so this connection is finished. Saying so beats leaving the
            # caller to discover it on its next request.
            self._send_json(413, {"error": str(exc)})
            self.close_connection = True
            return

        try:
            if self.path.startswith("/v1/blocks/forward"):
                self._forward()
            elif self.path.startswith("/v1/blocks/session/close"):
                self._close_session()
            elif self.path.startswith("/v1/blocks/load"):
                self._load()
            elif self.path.startswith("/v1/blocks/unload"):
                self._unload()
            else:
                self._send_json(404, {"error": f"no such path {self.path}"})
        except FileNotFoundError as exc:
            # The model is not on this machine. A 404 rather than a 500: it is
            # a statement about this node, and the gateway turns it into "node
            # X does not have this model" instead of "something went wrong".
            self._send_json(404, {"error": str(exc)})
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            logger.exception("worker failed serving %s", self.path)
            self._send_json(500, {"error": f"{exc.__class__.__name__}: {exc}"})

    def _forward(self) -> None:
        if not self._authorized():
            self._send_json(401, {"error": "a valid node token is required"})
            return

        from . import block_functions

        model_id = self.headers.get("X-Model-Id") or ""
        start = self.headers.get("X-Block-Start")
        end = self.headers.get("X-Block-End")
        if not model_id or start is None or end is None:
            raise ValueError("X-Model-Id, X-Block-Start and X-Block-End are required")

        shape = json.loads(self.headers.get("X-Tensor-Shape") or "[]")
        dtype = self.headers.get("X-Tensor-Dtype") or "float32"
        wire_dtype = self.headers.get("X-Tensor-Wire-Dtype")
        session_id = self.headers.get("X-Session-Id") or None

        hidden = decode_tensor(self._read_body(), shape, dtype, wire_dtype)
        out = block_functions.forward(
            backend=self.backend,
            model_id=model_id,
            hidden_states=hidden,
            session_id=session_id,
            block_range=(int(start), int(end)),
        )
        self._send_tensor(out)

    def _load(self) -> None:
        """Load a span before anyone needs it.

        Loading takes seconds to minutes - weights come off disk and onto the
        card - and it happens on the first forward otherwise. That first token
        then looks like a hang or times out, on every node at once, which is
        the worst possible first impression of a distributed model. The gateway
        calls this on each hop when a model is placed, so the cost is paid at
        load time where a person is already expecting to wait.

        Doubles as the answer to "does this machine have this model?", which is
        the question that actually decides whether a placement can run.
        """
        if not self._authorized():
            self._send_json(401, {"error": "a valid node token is required"})
            return

        body = self._read_body()
        request = json.loads(body.decode("utf-8")) if body else {}
        model_id = str(request.get("model") or self.headers.get("X-Model-Id") or "")
        start = request.get("start", self.headers.get("X-Block-Start"))
        end = request.get("end", self.headers.get("X-Block-End"))
        if not model_id or start is None or end is None:
            raise ValueError("model, start and end are required")

        # A node holds the span it is currently assigned and nothing else.
        # Without this every re-placement left the previous range resident and
        # the card filled up with near-duplicate copies of the same model.
        superseded = self.backend.retain_only(model_id, int(start), int(end))

        span = self.backend.load_span(model_id, int(start), int(end))
        self._send_json(
            200,
            {
                "ok": True,
                "model": model_id,
                "start": span.start,
                "end": span.end,
                "layers": len(span),
                "device": span.device,
                "supersededSpans": superseded,
                # How this node actually placed them. A span larger than the
                # card is filled onto the GPU and spilled into system RAM, and
                # the person who pressed Load should be able to see that rather
                # than infer it from the speed.
                "split": span.split,
            },
        )

    def _unload(self) -> None:
        if not self._authorized():
            self._send_json(401, {"error": "a valid node token is required"})
            return
        body = self._read_body()
        request = json.loads(body.decode("utf-8")) if body else {}
        dropped = self.backend.unload(request.get("model") or None)
        self._send_json(200, {"ok": True, "dropped": dropped})

    def _close_session(self) -> None:
        from . import block_functions

        session_id = self.headers.get("X-Session-Id") or ""
        self._send_json(200, {"ok": True, "dropped": block_functions.close_session(session_id)})


def make_worker_server(
    backend,
    host: str = "0.0.0.0",
    port: int = 31332,
    node_token_check=None,
    readiness=None,
):
    """A worker listening for spans of work.

    Binds every interface by default: a worker that only loopback can reach
    contributes nothing to a swarm, which is the whole reason it is running.
    """
    handler = type(
        "BoundBlockRequestHandler",
        (BlockRequestHandler,),
        {
            "backend": backend,
            "node_token_check": staticmethod(node_token_check) if node_token_check else None,
            "readiness": staticmethod(readiness) if readiness else None,
        },
    )
    return ThreadingHTTPServer((host, port), handler)
