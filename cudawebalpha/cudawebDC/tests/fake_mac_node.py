"""
A stand-in for an Apple M4+ Mac running alphaweb, for testing without a Mac.

It does what Phase 2 of the alphaweb integration asks alphaweb to do, with
canned text where alphaweb would run MLX:

  - enrolls with a coordinator as backend "mlx", chip "Apple M4 Pro",
    capabilities ["engine"], offering engine models;
  - heartbeats at the advertised interval, keeping the engine key and the
    connection mode from each reply;
  - serves GET  /api/cudawebdc/v1/models
           POST /api/cudawebdc/v1/chat/completions   (streaming or not)
    and checks every call with cudawebdc.engine_access.check_engine_call:
    the current engine key, from a path the connection mode allows.

So it is also a working reference for alphaweb's engine route. Standard
library only, plus cudawebdc.

    python tests/fake_mac_node.py --coordinator http://127.0.0.1:31340 \\
        --admin-token SECRET --host 192.168.12.222 --port 17171 \\
        --lan 192.168.12.0/24 --model qwen3-30b-a3b

--admin-token mints a member code itself (a test convenience; a real Mac is
given a code by the admin). --code uses one you were given instead.
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import logging
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

from cudawebdc.engine_access import check_engine_call

log = logging.getLogger("fake-mac")

GB = 1024**3


def http_json(method: str, url: str, body: Optional[dict] = None, token: str = "") -> tuple[int, Any]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read().decode() or "null")
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode() or "null")


class FakeMac:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.coordinator = args.coordinator.rstrip("/")
        self.hostname = args.hostname
        self.models = [{"id": m, "source": "mlx", "context": 32768} for m in args.model]
        self.lan = [ipaddress.ip_network(n, strict=False) for n in args.lan]
        self.data_address = f"{args.host}:{args.port}"
        self.node_id = ""
        self.node_token = ""
        self.engine_key = ""
        self.mode = ""
        self.state = ""
        self.served = 0
        self._stop = threading.Event()

    # --- membership --------------------------------------------------------

    def gpus(self) -> list[dict]:
        working_set = int(self.args.memory_gb * 0.75 * GB)
        return [{
            "index": 0, "name": self.args.chip, "backend": "mlx",
            "vram_total": working_set, "vram_free": working_set,
            "compute_capability": "0.0",
        }]

    def enroll(self) -> None:
        code = self.args.code
        if not code:
            status, minted = http_json(
                "POST", f"{self.coordinator}/v1/enroll/code",
                {"kind": "member", "note": f"fake mac {self.hostname}"}, token=self.args.admin_token,
            )
            if status != 200:
                raise SystemExit(f"could not mint a code ({status}): {minted}")
            code = minted["code"]
        status, joined = http_json("POST", f"{self.coordinator}/v1/enroll", {
            "code": code, "hostname": self.hostname, "platform": "darwin-arm64",
            "protocolVersion": 2, "backend": "mlx", "chip": self.args.chip,
            "capabilities": ["engine"], "gpus": self.gpus(),
            "dataAddress": self.data_address, "engineModels": self.models,
        })
        if status != 201:
            raise SystemExit(f"enrollment refused ({status}): {joined.get('error')}")
        self.node_id, self.node_token, self.state = joined["nodeId"], joined["nodeToken"], joined["state"]
        log.info("enrolled as %s (%s), state %s", self.node_id, self.args.chip, self.state)

    def beat_once(self) -> float:
        status, reply = http_json("POST", f"{self.coordinator}/v1/heartbeat", {
            "gpus": self.gpus(), "dataAddress": self.data_address,
            "ramTotal": int(self.args.memory_gb * 0.25 * GB), "ramFree": int(self.args.memory_gb * 0.2 * GB),
            "onBattery": False, "engineModels": self.models,
        }, token=self.node_token)
        if status == 401:
            log.warning("revoked: dropping credentials")
            self.node_token, self.engine_key = "", ""
            self._stop.set()
            return 5.0
        if status != 200:
            log.warning("heartbeat %s: %s", status, reply)
            return 5.0
        access = reply.get("engineAccess")
        new_key = (access or {}).get("key", "")
        if new_key != self.engine_key:
            log.info("engine key %s (mode %s)", "rotated" if self.engine_key else "received" if new_key else "withdrawn",
                     (access or {}).get("mode"))
        self.engine_key = new_key
        self.mode = (access or {}).get("mode") or reply.get("networkMode") or ""
        self.state = reply.get("state", "")
        return float(reply.get("nextBeatS") or 5.0)

    def heartbeat_forever(self) -> None:
        while not self._stop.is_set():
            try:
                wait = self.beat_once()
            except Exception as exc:  # noqa: BLE001 - the coordinator being off is ordinary
                log.warning("heartbeat failed: %s", exc)
                wait = 5.0
            self._stop.wait(wait)

    # --- the engine route ----------------------------------------------------

    def authorize(self, handler: BaseHTTPRequestHandler) -> tuple[int, str]:
        return check_engine_call(
            handler.headers.get("Authorization") or "",
            handler.client_address[0],
            self.engine_key,
            self.mode,
            self.lan,
        )

    def answer(self, messages: list[dict]) -> str:
        last = next((m.get("content") for m in reversed(messages or []) if m.get("role") == "user"), "")
        if isinstance(last, list):
            last = " ".join(p.get("text", "") for p in last if isinstance(p, dict))
        return f"[fake {self.args.chip} on {self.hostname}, MLX stand-in] You said: {last}"


def make_handler(mac: FakeMac):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            log.debug("%s %s", self.address_string(), fmt % args)

        def _json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b""
            return json.loads(raw.decode() or "{}")

        def _refused(self) -> bool:
            status, reason = mac.authorize(self)
            if status == 200:
                return False
            log.info("refused %s from %s: %s %s", self.path, self.client_address[0], status, reason)
            self._json(status, {"error": {"message": reason, "type": "engine_access"}})
            return True

        def do_GET(self):  # noqa: N802
            if self.path.rstrip("/") != "/api/cudawebdc/v1/models":
                return self._json(404, {"error": "no such path"})
            if self._refused():
                return
            self._json(200, {"object": "list", "data": [
                {"id": m["id"], "object": "model", "owned_by": mac.hostname} for m in mac.models
            ]})

        def do_POST(self):  # noqa: N802
            body = self._body()  # always drained, refused or not
            if self.path.rstrip("/") != "/api/cudawebdc/v1/chat/completions":
                return self._json(404, {"error": "no such path"})
            if self._refused():
                return
            model = body.get("model")
            if model not in {m["id"] for m in mac.models}:
                return self._json(404, {"error": {"message": f"{model} is not offered here"}})
            text = mac.answer(body.get("messages") or [])
            mac.served += 1
            log.info("answered %s for %s (%s)", model, self.client_address[0],
                     "stream" if body.get("stream") else "whole")
            created = int(time.time())
            if not body.get("stream"):
                return self._json(200, {
                    "id": f"chatcmpl-fake-{mac.served}", "object": "chat.completion",
                    "created": created, "model": model,
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": text},
                                 "finish_reason": "stop"}],
                })
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            words = text.split(" ")
            for i, word in enumerate(words):
                chunk = {"id": f"chatcmpl-fake-{mac.served}", "object": "chat.completion.chunk",
                         "created": created, "model": model,
                         "choices": [{"index": 0, "delta": {"content": word + (" " if i < len(words) - 1 else "")},
                                      "finish_reason": None}]}
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                self.wfile.flush()
                time.sleep(0.02)
            done = {"id": f"chatcmpl-fake-{mac.served}", "object": "chat.completion.chunk",
                    "created": created, "model": model,
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
            self.wfile.write(f"data: {json.dumps(done)}\n\ndata: [DONE]\n\n".encode())
            self.wfile.flush()
            self.close_connection = True

    return Handler


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--coordinator", required=True)
    p.add_argument("--code", default="", help="an enrollment code from the admin")
    p.add_argument("--admin-token", default="", help="mint a member code with this instead")
    p.add_argument("--host", required=True, help="address to bind AND advertise (LAN or Tailscale IP)")
    p.add_argument("--port", type=int, default=17171)
    p.add_argument("--lan", action="append", default=[], help="this machine's LAN subnet, e.g. 192.168.12.0/24")
    p.add_argument("--hostname", default=f"fake-mac-{socket.gethostname()}".lower())
    p.add_argument("--chip", default="Apple M4 Pro")
    p.add_argument("--memory-gb", type=float, default=48)
    p.add_argument("--model", action="append", default=[], help="engine model id to offer (repeatable)")
    p.add_argument("--verbose", "-v", action="store_true")
    return p


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.model:
        args.model = ["qwen3-30b-a3b"]
    if not args.code and not args.admin_token:
        print("give --code, or --admin-token to mint one", file=sys.stderr)
        return 2
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s fake-mac %(message)s", datefmt="%H:%M:%S")
    mac = FakeMac(args)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(mac))
    server.daemon_threads = True
    mac.enroll()
    threading.Thread(target=mac.heartbeat_forever, daemon=True).start()
    log.info("engine route on http://%s/api/cudawebdc/v1 offering %s", mac.data_address,
             ", ".join(args.model))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
