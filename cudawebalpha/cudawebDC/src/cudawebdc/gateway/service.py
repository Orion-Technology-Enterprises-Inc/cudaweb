"""
cudawebdc.gateway.service

The OpenAI-compatible surface of the swarm.

    GET  /v1/health              is a model placed, and can its chain be walked
    GET  /v1/models              what is placed, in OpenAI's listing shape
    POST /v1/chat/completions    messages in, completion out (stream optional)
    POST /v1/completions         a bare prompt, same machinery

Speaking OpenAI's shapes is the point rather than a convenience: applications
already have clients for it. A tool that can be pointed at a base URL can be
pointed at this one, and the model it talks to happens to be spread over
several machines.

Streaming matters more here than for a single-machine model. Every token costs
one network round trip per hop, so a fifty-token answer that arrives all at
once looks like a hang for as long as it takes; the same answer streamed looks
like it is working.

Errors come back in OpenAI's error envelope, with the swarm's own wording
inside it. "Node sagax did not answer for layers 18-35" is the fix; "internal
server error" is not.
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import urlparse

from ..client.inference_session import SwarmError
from .runtime import SwarmUnavailable

logger = logging.getLogger("cudawebdc.gateway")

MAX_BODY_BYTES = 8 * 1024 * 1024
DEFAULT_MAX_TOKENS = 512


class _ClientGone(Exception):
    """The caller hung up. Expected, and not a failure of this service.

    A streaming client stops reading at `data: [DONE]` - that is what the
    sentinel is for - so the terminating chunk is very often written into a
    socket that is already closed. Left unhandled it surfaces as a stack trace
    per request and then a second one from trying to report the first down the
    same dead socket, which makes a perfectly normal completion look like an
    outage in the log.
    """


class _Handler(BaseHTTPRequestHandler):
    server_version = "cudawebdc-gateway/1"
    protocol_version = "HTTP/1.1"

    runtime: Any = None
    node_token: Optional[str] = None

    def log_message(self, fmt: str, *args: Any) -> None:
        logger.info("%s - %s", self.address_string(), fmt % args)

    def handle_one_request(self) -> None:
        """Keep-alive reads fail when the caller has gone, which is routine.

        BaseHTTPRequestHandler reads the next request line off the socket after
        every response. A client that got what it wanted and closed - which is
        every streaming client, at the [DONE] sentinel - makes that read fail
        inside the base class, well outside any handler this module writes. The
        stack trace that produces belongs to nothing and alarms whoever reads
        the log.
        """
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            self.close_connection = True

    # --- plumbing --------------------------------------------------------

    def _write(self, data: bytes) -> None:
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError) as exc:
            raise _ClientGone(str(exc)) from exc

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError) as exc:
            raise _ClientGone(str(exc)) from exc
        self._responded = True
        self._write(body)

    def _send_error(self, status: int, message: str, kind: str = "swarm_error") -> None:
        # Once a stream has begun the status line is spent, and writing a
        # second response onto the same connection corrupts it. The error has
        # already gone out as a final event in that case.
        if getattr(self, "_responded", False):
            logger.warning("not sending %d after the response began: %s", status, message)
            return
        self._send_json(status, {"error": {"message": message, "type": kind, "code": status}})

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError(f"body of {length} bytes exceeds the {MAX_BODY_BYTES} byte limit")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _begin_stream(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("Access-Control-Allow-Origin", "*")
        # Chunked, because the length of a completion is not known until it
        # ends - which is the entire reason for streaming it.
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self._responded = True

    def _write_chunk(self, text: str) -> None:
        data = text.encode("utf-8")
        self._write(f"{len(data):X}\r\n".encode("ascii"))
        self._write(data)
        self._write(b"\r\n")
        try:
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError) as exc:
            raise _ClientGone(str(exc)) from exc

    def _end_chunks(self) -> None:
        self._write(b"0\r\n\r\n")
        try:
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError) as exc:
            raise _ClientGone(str(exc)) from exc

    def _safe_error(self, status: int, message: str, kind: str = "internal_error") -> None:
        """Report a failure, unless the caller is no longer there to hear it."""
        try:
            self._send_error(status, message, kind)
        except _ClientGone:
            logger.debug("caller hung up before %d could be sent", status)

    # --- routing ---------------------------------------------------------

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/") or "/"
        try:
            if path in ("/v1/health", "/health"):
                self._health()
            elif path == "/v1/models":
                self._models()
            else:
                self._send_error(404, f"no route for GET {path}", "not_found")
        except _ClientGone:
            logger.debug("caller hung up during GET %s", path)
        except Exception as exc:  # noqa: BLE001
            logger.exception("gateway failed serving GET %s", path)
            self._safe_error(500, f"{exc.__class__.__name__}: {exc}")

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/") or "/"
        try:
            if path == "/v1/chat/completions":
                self._completions(chat=True)
            elif path == "/v1/completions":
                self._completions(chat=False)
            elif path == "/v1/preload":
                self._preload()
            elif path == "/v1/unload":
                self.runtime.release()
                self._send_json(200, {"ok": True})
            else:
                self._send_error(404, f"no route for POST {path}", "not_found")
        except _ClientGone:
            # A streaming caller stops reading at [DONE]; that is the protocol
            # working, not a failure.
            logger.debug("caller hung up during POST %s", path)
        except SwarmUnavailable as exc:
            # 503: the request was fine, the cluster is not ready to serve it.
            self._safe_error(503, str(exc), "swarm_unavailable")
        except SwarmError as exc:
            # 502: a hop failed mid-generation, and the message names which.
            self._safe_error(502, str(exc), "swarm_hop_failed")
        except FileNotFoundError as exc:
            self._safe_error(404, str(exc), "model_not_found")
        except ValueError as exc:
            self._safe_error(400, str(exc), "invalid_request_error")
        except Exception as exc:  # noqa: BLE001
            logger.exception("gateway failed serving POST %s", path)
            self._safe_error(500, f"{exc.__class__.__name__}: {exc}")

    # --- handlers --------------------------------------------------------

    def _health(self) -> None:
        try:
            model, hops, plan = self.runtime.chain_for()
            self._send_json(
                200,
                {
                    "ok": True,
                    "model": model,
                    "device": self.runtime.device(),
                    "totalLayers": plan.get("totalLayers"),
                    "hops": [
                        {"node": h.node_id, "start": h.start, "end": h.end, "address": h.address}
                        for h in hops
                    ],
                },
            )
        except SwarmUnavailable as exc:
            # Not an error status: "nothing is placed yet" is the normal state
            # of a cluster that has just started, and a health check that goes
            # red for it teaches people to ignore health checks.
            self._send_json(200, {"ok": False, "reason": str(exc), "device": self.runtime.device()})

    def _models(self) -> None:
        loaded = None
        try:
            loaded = self.runtime.loaded_model()
        except SwarmUnavailable:
            loaded = None

        data = []
        if loaded and loaded.get("model"):
            data.append(
                {
                    "id": loaded["model"],
                    "object": "model",
                    "created": int(loaded.get("requestedAt") or time.time()),
                    "owned_by": "cudawebdc",
                    # Not in OpenAI's schema, and worth more than schema purity:
                    # this is how a caller sees that the model is spread over
                    # several machines rather than sitting on one.
                    "cudawebdc": {
                        "totalLayers": loaded.get("totalLayers"),
                        "nodes": loaded.get("nodes"),
                        "replication": loaded.get("replication"),
                    },
                }
            )
        self._send_json(200, {"object": "list", "data": data})

    def _adopt_coordinator(self, body: dict) -> None:
        """Take the coordinator the app names, if it named one.

        The gateway starts pointed at loopback, which is only correct on the
        machine hosting the swarm. Every other machine's own coordinator knows
        about one node - itself - so a model spread over two machines looked,
        from a member's gateway, like a model on one.
        """
        url = str(body.get("coordinator") or "").strip()
        if url:
            self.runtime.set_coordinator(url)

    def _preload(self) -> None:
        """Load the model on every machine in the chain, and here.

        Called when a model is placed, so the waiting happens where a person
        has just pressed Load and expects to wait - rather than inside the
        first completion, where the same seconds read as a hung request. It is
        also the only honest test of a placement: this is where a node that
        does not have the checkpoint says so.
        """
        started = time.time()
        self._adopt_coordinator(self._read_json())
        # Ask the coordinator afresh. This is called the instant a placement is
        # made, which is exactly when the cached one is stale.
        self.runtime.forget_plan()
        model, hops, plan = self.runtime.chain_for()
        loaded = self.runtime.preload(model, hops, token=self.node_token)
        # The head is this machine's share of the work and takes its own time.
        self.runtime.head(model)
        self.runtime.tokenizer(model)
        self._send_json(
            200,
            {
                "ok": True,
                "model": model,
                "totalLayers": plan.get("totalLayers"),
                "hops": [
                    {"node": h.node_id, "start": h.start, "end": h.end} for h in hops
                ],
                "nodes": loaded,
                "seconds": round(time.time() - started, 1),
            },
        )

    def _completions(self, chat: bool) -> None:
        body = self._read_json()
        self._adopt_coordinator(body)
        requested = str(body.get("model") or "") or None
        model, hops, _plan = self.runtime.chain_for(requested)

        max_tokens = int(body.get("max_tokens") or body.get("max_completion_tokens") or DEFAULT_MAX_TOKENS)
        temperature = float(body.get("temperature", 0.7) or 0.0)
        top_k = int(body.get("top_k") or 50)
        top_p = float(body.get("top_p", 1.0) or 1.0)
        stream = bool(body.get("stream"))

        if chat:
            messages = body.get("messages") or []
            if not messages:
                raise ValueError("messages is required")
            # `chat_template_kwargs` is the convention other OpenAI-compatible
            # servers use; the flat spelling is accepted because it is the one
            # people reach for first.
            template_kwargs = dict(body.get("chat_template_kwargs") or {})
            if body.get("enable_thinking") is not None:
                template_kwargs["enable_thinking"] = bool(body["enable_thinking"])
            input_ids, prompt_text = self.runtime.encode_chat(model, messages, template_kwargs)
        else:
            prompt_text = body.get("prompt")
            if not prompt_text:
                raise ValueError("prompt is required")
            tokenizer = self.runtime.tokenizer(model)
            input_ids = tokenizer(str(prompt_text), return_tensors="pt").input_ids

        # Every hop loads its span before the first token, so the wait happens
        # here rather than inside a request that looks hung.
        self.runtime.preload(model, hops, token=self.node_token)

        head = self.runtime.head(model)
        tokenizer = self.runtime.tokenizer(model)
        eos = getattr(tokenizer, "eos_token_id", None)
        prompt_tokens = int(input_ids.shape[-1])

        if stream:
            self._stream(chat, model, hops, head, tokenizer, input_ids, max_tokens, temperature, top_k, top_p, eos, prompt_tokens)
            return

        from ..client.remote_generation import generate

        started = time.time()
        with self.runtime.session(model, hops, token=self.node_token) as session:
            output = generate(
                session, head, input_ids,
                max_new_tokens=max_tokens, temperature=temperature,
                top_k=top_k, top_p=top_p, eos_token_id=eos,
            )

        new_tokens = output[0][prompt_tokens:]
        text = tokenizer.decode(new_tokens, skip_special_tokens=True)
        completion_tokens = int(new_tokens.shape[-1])
        logger.info(
            "%s: %d prompt + %d new tokens across %d hops in %.1fs",
            model, prompt_tokens, completion_tokens, len(hops), time.time() - started,
        )

        completion_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
        created = int(time.time())
        if chat:
            choice = {
                "index": 0,
                "message": {"role": "assistant", "content": text},
                "finish_reason": "stop" if completion_tokens < max_tokens else "length",
            }
        else:
            choice = {
                "index": 0,
                "text": text,
                "finish_reason": "stop" if completion_tokens < max_tokens else "length",
            }

        self._send_json(
            200,
            {
                "id": completion_id,
                "object": "chat.completion" if chat else "text_completion",
                "created": created,
                "model": model,
                "choices": [choice],
                "usage": {
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "total_tokens": prompt_tokens + completion_tokens,
                },
            },
        )

    def _stream(
        self, chat, model, hops, head, tokenizer, input_ids,
        max_tokens, temperature, top_k, top_p, eos, prompt_tokens,
    ) -> None:
        """Server-sent events, in OpenAI's chunk shape.

        Text is decoded from the whole token list each step and only the new
        tail is sent, rather than decoding tokens one at a time. A token is not
        a character: many are fragments of a multi-byte sequence, and decoding
        them individually emits replacement characters in the middle of
        perfectly good words.
        """
        from ..client.remote_generation import stream as stream_tokens

        completion_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
        created = int(time.time())
        self._begin_stream()

        def chunk(delta: dict, finish: Optional[str] = None) -> str:
            payload = {
                "id": completion_id,
                "object": "chat.completion.chunk" if chat else "text_completion",
                "created": created,
                "model": model,
                "choices": [{"index": 0, "finish_reason": finish, **delta}],
            }
            return f"data: {json.dumps(payload)}\n\n"

        if chat:
            self._write_chunk(chunk({"delta": {"role": "assistant", "content": ""}}))

        produced: list[int] = []
        text_so_far = ""
        finish = "stop"

        try:
            with self.runtime.session(model, hops, token=self.node_token) as session:
                for token_id in stream_tokens(
                    session, head, input_ids,
                    max_new_tokens=max_tokens, temperature=temperature,
                    top_k=top_k, top_p=top_p, eos_token_id=eos,
                ):
                    if eos is not None and token_id == int(eos):
                        break
                    produced.append(token_id)
                    decoded = tokenizer.decode(produced, skip_special_tokens=True)
                    delta_text = decoded[len(text_so_far):]
                    text_so_far = decoded
                    if not delta_text:
                        continue
                    self._write_chunk(
                        chunk({"delta": {"content": delta_text}} if chat else {"text": delta_text})
                    )
                    if len(produced) >= max_tokens:
                        finish = "length"
        except (SwarmError, SwarmUnavailable) as exc:
            # The stream is already open, so the status line is spent. Send the
            # reason as a final event: a client that sees the stream simply stop
            # has no way to tell a finished answer from a machine that vanished.
            self._write_chunk(
                f"data: {json.dumps({'error': {'message': str(exc), 'type': 'swarm_hop_failed'}})}\n\n"
            )
            self._write_chunk("data: [DONE]\n\n")
            self._end_chunks()
            return

        self._write_chunk(chunk({"delta": {}} if chat else {"text": ""}, finish=finish))
        self._write_chunk("data: [DONE]\n\n")
        self._end_chunks()


def make_gateway_server(runtime, host: str = "127.0.0.1", port: int = 31331, node_token=None):
    """Build the gateway without starting it, so tests can drive it directly."""
    handler = type(
        "_BoundGatewayHandler",
        (_Handler,),
        {"runtime": runtime, "node_token": node_token},
    )
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server
