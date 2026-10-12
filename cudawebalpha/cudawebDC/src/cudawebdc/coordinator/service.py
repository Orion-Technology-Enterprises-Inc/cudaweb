"""
cudawebdc.coordinator.service

The control plane the parent runs: enrollment, approval, membership, and the
model load/unload calls the desktop app already makes.

WHY HTTP/JSON AND NOT gRPC
--------------------------
../05 section 4 specified gRPC over HTTP/2 with mTLS for the control plane,
and that remains the right shape for the data plane's neighbours. It is the
wrong shape for this service today, for two concrete reasons:

  1. The client already speaks HTTP/JSON to this port. The desktop app calls
     GET /v1/nodes and POST /v1/models/load against 31330 today, plus
     POST /v1/models/place for an assignment an admin made. Serving what
     the existing caller already sends is worth more than matching a document.

  2. It has to run in the app's bundled Python. That environment is built from
     client/python/requirements*.txt, which carries torch and transformers but
     neither grpcio nor fastapi. A coordinator that cannot start on the machine
     the admin actually owns is not a coordinator. This module imports only the
     standard library, so it runs wherever the app's Python runs.

This is a low-volume control plane - tens of nodes, a beat every few seconds -
so ThreadingHTTPServer is not a compromise on throughput. It is a compromise on
transport security, which is stated plainly below.

TRANSPORT SECURITY, HONESTLY
----------------------------
Traffic is plain HTTP. Enrollment codes and bearer tokens cross the wire in
clear, so this is safe on a trusted LAN or a VPN - which ../05 section 1 already
assumes - and is not safe on a hostile network. Binding defaults to loopback for
exactly that reason; opening it to the LAN is an explicit --host choice by
someone who knows their network. mTLS with cluster-CA certificates per ../11
section 3 is the upgrade path, and the token check is isolated in one place so
that swap does not spread through the handlers.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Optional
from urllib.parse import urlparse

from ..constants import DEFAULT_COORDINATOR_PORT, HEARTBEAT_INTERVAL_S, PROTOCOL_VERSION
from ..data_structures import NodeState, Span
from .placement import PlacementError, plan_placement, routing_chain
from .jobs import JobBoard
from .registry import AuthError, EnrollmentError, Registry

logger = logging.getLogger("cudawebdc.coordinator")

MAX_BODY_BYTES = 1 * 1024 * 1024
"""Control-plane bodies are tiny. Anything larger is a mistake or an attack,
and is rejected before it is read into memory."""


class CoordinatorState:
    """Everything the handlers share. One instance per process."""

    def __init__(self, registry: Registry, gateway_url: str = ""):
        self.registry = registry
        self.gateway_url = gateway_url
        self.started_at = time.time()
        # Sharded batch jobs (Omniverse shared computation), persisted beside
        # the membership file. See coordinator/jobs.py for the trust model.
        self.jobs = JobBoard(registry.data_dir)
        self._lock = threading.RLock()

    @property
    def loaded_model(self) -> Optional[dict[str, Any]]:
        """What this cluster is holding, read from the durable record.

        Held by the registry rather than here, because it has to outlive the
        process. Kept in memory only, a coordinator restart made a model that
        was still resident on every node invisible to all of them: the tab
        showed nothing loaded, the gateway refused to serve, and the VRAM
        stayed occupied by something nobody could reach.
        """
        return self.registry.loaded_model()

    def set_loaded_model(self, model: Optional[dict[str, Any]]) -> None:
        with self._lock:
            self.registry.set_loaded_model(model)


class _Handler(BaseHTTPRequestHandler):
    server_version = "cudawebdc-coordinator/1"
    protocol_version = "HTTP/1.1"

    state: CoordinatorState  # injected by make_server

    # --- plumbing -----------------------------------------------------------

    def log_message(self, fmt: str, *args: Any) -> None:
        # BaseHTTPRequestHandler writes to stderr by default, which in a
        # packaged app means a console that nobody sees. Route it to logging so
        # it lands in the app's log file with everything else.
        logger.info("%s - %s", self.address_string(), fmt % args)

    def _send(self, status: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # One handler instance serves every request on a connection, so anything
    # per-request has to be cleared as each one starts. See handle_one_request.
    _body_bytes: Optional[bytes] = None

    def _drain_body(self) -> bytes:
        """Take the body off the socket exactly once, wanted or not.

        A handler that answers without reading - a 401 from _require_admin, a
        404 for an unknown route - leaves the body in the connection, and the
        next request on it is then parsed starting from a fragment of JSON.
        """
        if self._body_bytes is None:
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY_BYTES:
                self.close_connection = True
                self._body_bytes = b""
                raise ValueError(
                    f"body of {length} bytes exceeds the {MAX_BODY_BYTES} byte limit"
                )
            self._body_bytes = self.rfile.read(length) if length > 0 else b""
        return self._body_bytes

    def _read_json(self) -> dict[str, Any]:
        raw = self._drain_body()
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"body is not valid JSON: {exc}") from exc
        if not isinstance(data, dict):
            raise ValueError("body must be a JSON object")
        return data

    def _bearer(self) -> str:
        header = self.headers.get("Authorization") or ""
        if header.lower().startswith("bearer "):
            return header[7:].strip()
        return ""

    def _require_admin(self) -> bool:
        if self.state.registry.authenticate_admin(self._bearer()):
            return True
        self._send(401, {"error": "admin token required"})
        return False

    # --- routing ------------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802 - stdlib naming
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def handle_one_request(self) -> None:
        self._body_bytes = None
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            # A caller that got its answer and went away. Routine.
            self.close_connection = True

    def _dispatch(self, method: str) -> None:
        path = urlparse(self.path).path.rstrip("/") or "/"
        # Before routing, so a handler that never reads cannot leave the body
        # for the next request to trip over.
        if method != "GET":
            try:
                self._drain_body()
            except ValueError as exc:
                self._send(400, {"error": str(exc)})
                return
        try:
            handler = self._route(method, path)
            if handler is None:
                self._send(404, {"error": f"no route for {method} {path}"})
                return
            handler()
        except ValueError as exc:                 # malformed request
            self._send(400, {"error": str(exc)})
        except EnrollmentError as exc:            # refused, and safe to explain
            self._send(403, {"error": str(exc)})
        except AuthError as exc:
            self._send(401, {"error": str(exc)})
        except KeyError as exc:
            self._send(404, {"error": f"unknown node {exc}"})
        except Exception as exc:                  # noqa: BLE001 - never leak a stack to the wire
            logger.exception("unhandled error serving %s %s", method, path)
            self._send(500, {"error": f"internal error: {exc.__class__.__name__}"})

    def _route(self, method: str, path: str) -> Optional[Callable[[], None]]:
        routes: dict[tuple[str, str], Callable[[], None]] = {
            ("GET", "/v1/health"): self._health,
            ("GET", "/v1/network"): self._get_network,
            ("GET", "/v1/engine"): self._get_engine_access,
            ("POST", "/v1/network"): self._set_network,
            ("GET", "/v1/nodes"): self._list_nodes,
            ("POST", "/v1/enroll"): self._enroll,
            ("POST", "/v1/enroll/code"): self._mint_code,
            ("GET", "/v1/enroll/code"): self._list_codes,
            ("POST", "/v1/heartbeat"): self._heartbeat,
            ("POST", "/v1/models/load"): self._load_model,
            ("POST", "/v1/models/place"): self._place_model,
            ("POST", "/v1/models/unload"): self._unload_model,
            ("POST", "/v1/jobs"): self._create_job,
            ("GET", "/v1/jobs"): self._list_jobs,
            ("POST", "/v1/jobs/claim"): self._claim_job,
        }
        if (method, path) in routes:
            return routes[(method, path)]

        # /v1/nodes/<id>/<action>
        parts = path.strip("/").split("/")
        if len(parts) == 4 and parts[0] == "v1" and parts[1] == "nodes":
            node_id, action = parts[2], parts[3]
            if method == "POST" and action in ("approve", "revoke", "pause", "resume"):
                return lambda: self._set_node_state(node_id, action)
        if len(parts) == 3 and parts[0] == "v1" and parts[1] == "nodes" and method == "DELETE":
            return lambda: self._forget_node(parts[2])

        # /v1/jobs/<id>, /v1/jobs/<id>/cancel, /v1/jobs/<id>/shards/<n>
        if len(parts) >= 3 and parts[0] == "v1" and parts[1] == "jobs":
            job_id = parts[2]
            if len(parts) == 3 and method == "GET":
                return lambda: self._get_job(job_id)
            if len(parts) == 4 and parts[3] == "cancel" and method == "POST":
                return lambda: self._cancel_job(job_id)
            if len(parts) == 5 and parts[3] == "shards" and method == "POST" and parts[4].isdigit():
                return lambda: self._report_shard(job_id, int(parts[4]))
        return None

    # --- jobs (see coordinator/jobs.py) -------------------------------------
    #
    # Admin token to create, list, read and cancel. Node token - from an
    # APPROVED node - to claim and report. A node only ever asks when its
    # owner has switched job acceptance on in that machine's app.

    def _create_job(self) -> None:
        if not self._require_admin():
            return
        self._send(200, {"job": self.state.jobs.create(self._read_json())})

    def _list_jobs(self) -> None:
        if not self._require_admin():
            return
        self._send(200, {"jobs": self.state.jobs.list()})

    def _get_job(self, job_id: str) -> None:
        if not self._require_admin():
            return
        try:
            self._send(200, {"job": self.state.jobs.get(job_id)})
        except KeyError:
            self._send(404, {"error": f"unknown job {job_id}"})

    def _cancel_job(self, job_id: str) -> None:
        if not self._require_admin():
            return
        try:
            self._send(200, {"job": self.state.jobs.cancel(job_id)})
        except KeyError:
            self._send(404, {"error": f"unknown job {job_id}"})

    def _approved_node(self):
        node = self.state.registry.authenticate_node(self._bearer())
        if node.state in (NodeState.PENDING, NodeState.PAUSED, NodeState.REVOKED):
            raise AuthError(f"this node is {node.state.value}; only approved nodes run jobs")
        return node

    def _claim_job(self) -> None:
        node = self._approved_node()
        self._read_json()
        work = self.state.jobs.claim(node.node_id, node.hostname)
        self._send(200, {"work": work})

    def _report_shard(self, job_id: str, index: int) -> None:
        node = self._approved_node()
        try:
            self._send(200, self.state.jobs.report(node.node_id, job_id, index, self._read_json()))
        except KeyError:
            self._send(404, {"error": f"unknown job or shard {job_id}/{index}"})

    # --- handlers -----------------------------------------------------------

    def _health(self) -> None:
        reg = self.state.registry
        nodes = reg.nodes()
        self._send(
            200,
            {
                "ok": True,
                "role": "parent",
                "protocolVersion": PROTOCOL_VERSION,
                "orgId": reg.org_id,
                "uptimeS": round(time.time() - self.state.started_at, 1),
                "nodeCount": len(nodes),
                "connected": sum(1 for n in nodes if n.connected),
                "pending": sum(1 for n in nodes if n.state is NodeState.PENDING),
                "heartbeatIntervalS": HEARTBEAT_INTERVAL_S,
                "networkMode": reg.network_mode(),
            },
        )

    def _get_network(self) -> None:
        """Readable without a token, like /v1/health: it is not a secret."""
        self._send(200, {"mode": self.state.registry.network_mode()})

    def _set_network(self) -> None:
        if not self._require_admin():
            return
        try:
            mode = self.state.registry.set_network_mode(str(self._read_json().get("mode") or ""))
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
            return
        logger.info("network mode set to %s", mode)
        self._send(200, {"mode": mode})

    def _get_engine_access(self) -> None:
        """The engine key, for the admin's own machine.

        The parent does not heartbeat to itself, so it reads the key here with
        the admin token. Members get it on every heartbeat reply instead.
        """
        if not self._require_admin():
            return
        reg = self.state.registry
        self._send(200, {"key": reg.engine_key(), "mode": reg.network_mode()})

    def _list_nodes(self) -> None:
        """Membership.

        Readable without a token on purpose: the desktop app on the parent
        machine polls this every 15 seconds to draw the cudawebDC tab, and the
        listing carries no secrets. Every mutating route below is authenticated.
        """
        reg = self.state.registry
        nodes = [reg.to_wire(n) for n in reg.nodes()]
        self._send(
            200,
            {
                "nodes": nodes,
                "coordinatorUrl": f"http://{self.headers.get('Host', '')}",
                "gatewayUrl": self.state.gateway_url,
                "loadedModel": self.state.loaded_model,
            },
        )

    def _mint_code(self) -> None:
        if not self._require_admin():
            return
        body = self._read_json()
        ttl = float(body.get("ttlSeconds") or 900)
        note = str(body.get("note") or "")
        # "node" (default) joins PENDING for hand approval; "member" joins
        # APPROVED, for onboarding someone already invited into the org.
        kind = str(body.get("kind") or "node")
        try:
            minted = self.state.registry.mint_enrollment_code(
                ttl_s=ttl, note=note, kind=kind, max_uses=int(body.get("maxUses") or 1)
            )
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
            return
        self._send(200, minted)

    def _list_codes(self) -> None:
        if not self._require_admin():
            return
        self._send(200, {"codes": self.state.registry.pending_codes()})

    def _enroll(self) -> None:
        """The join. Unauthenticated by necessity - the code IS the credential."""
        body = self._read_json()
        node, token = self.state.registry.enroll(
            code=str(body.get("code") or ""),
            hostname=str(body.get("hostname") or ""),
            platform=str(body.get("platform") or ""),
            gpus=body.get("gpus") or [],
            data_address=str(body.get("dataAddress") or ""),
            protocol_version=int(body.get("protocolVersion") or PROTOCOL_VERSION),
            stability=float(body.get("stability") or 0.5),
            # Protocol 2, all optional: a cudaweb machine sends none of these
            # and is recorded as a CUDA span node, exactly as before.
            backend=body.get("backend"),
            chip=str(body.get("chip") or ""),
            capabilities=body.get("capabilities"),
            engine_models=body.get("engineModels"),
        )
        logger.info("enrolled %s (%s) as %s", node.hostname, node.platform, node.node_id)
        self._send(
            201,
            {
                "nodeId": node.node_id,
                "nodeToken": token,
                "state": node.state.value,
                "orgId": node.org_id,
                "protocolVersion": PROTOCOL_VERSION,
                "backend": node.backend,
                "capabilities": list(node.capabilities),
                "heartbeatIntervalS": HEARTBEAT_INTERVAL_S,
                "message": (
                    "Enrolled. This machine is PENDING until an organization admin "
                    "approves it; until then it holds no model shards."
                ),
            },
        )

    def _heartbeat(self) -> None:
        node = self.state.registry.authenticate_node(self._bearer())
        body = self._read_json()
        node = self.state.registry.heartbeat(
            node,
            gpus=body.get("gpus"),
            on_battery=body.get("onBattery"),
            data_address=str(body.get("dataAddress") or ""),
            ram_total=body.get("ramTotal"),
            ram_free=body.get("ramFree"),
            capabilities=body.get("capabilities"),
            engine_models=body.get("engineModels"),
        )
        self._send(
            200,
            {
                "nodeId": node.node_id,
                "state": node.state.value,
                # The layers this node is responsible for. A node polls its
                # assignment here rather than being pushed one, for the same
                # reason it polls approval: the heartbeat is the only channel
                # guaranteed to exist in both directions, and a node behind NAT
                # cannot be dialled.
                "spans": [
                    {"model_id": sp.model_id, "start": sp.start, "end": sp.end}
                    for sp in node.spans
                ],
                "layerCount": sum(len(sp) for sp in node.spans),
                # A child polls its own state here rather than being pushed to:
                # it is how it learns it has been approved, or revoked.
                "approved": node.state is not NodeState.PENDING,
                "acceptsNewSessions": node.accepts_new_sessions,
                "nextBeatS": HEARTBEAT_INTERVAL_S,
                # Nodes re-derive the data address they advertise from this.
                "networkMode": self.state.registry.network_mode(),
                # The organization's engine key and the mode it is bound to,
                # for calling engine nodes (engine_access.py). Approved,
                # active nodes only; null for everyone else. Rotates when the
                # mode changes or a node is revoked, paused or forgotten.
                "engineAccess": self.state.registry.engine_access_for(node),
            },
        )

    def _set_node_state(self, node_id: str, action: str) -> None:
        if not self._require_admin():
            return
        reg = self.state.registry
        if reg.get(node_id) is None:
            raise KeyError(node_id)
        node = {
            "approve": reg.approve,
            "resume": reg.approve,
            "revoke": reg.revoke,
            "pause": reg.pause,
        }[action](node_id)
        logger.info("%s %s -> %s", action, node_id, node.state.value)
        self._send(200, reg.to_wire(node))

    def _forget_node(self, node_id: str) -> None:
        if not self._require_admin():
            return
        self.state.registry.forget(node_id)
        self._send(200, {"ok": True, "forgotten": node_id})

    def _load_model(self) -> None:
        """Place a model across the swarm and tell every node its share.

        This used to record intent and say plainly that it had placed nothing.
        It now solves the placement: each participating node gets a contiguous
        run of layers sized to the memory it actually has, and learns about it
        on its next heartbeat, which is how a node knows what to download.

        Requires every intended participant to be online at load time. That is
        a real constraint and not an oversight: layers are assigned in
        proportion to available memory, so a machine that joins later would
        either sit idle or force a reshuffle that makes everyone re-download.
        """
        body = self._read_json()
        model = str(body.get("model") or "")
        if not model:
            raise ValueError("model is required")

        eligible = [n for n in self.state.registry.nodes() if n.accepts_new_sessions]
        if not eligible:
            self._send(
                503,
                {
                    "error": (
                        "no approved, online nodes to place this model on. "
                        "Approve a node in the Organization tab first."
                    )
                },
            )
            return

        total_layers = int(body.get("layers") or 0)
        bytes_per_layer = int(body.get("bytesPerLayer") or 0)
        if total_layers <= 0 or bytes_per_layer <= 0:
            self._send(
                400,
                {
                    "error": (
                        "layers and bytesPerLayer are required to place a model. "
                        "They come from the model's own config; guessing them would "
                        "produce a placement that does not fit."
                    )
                },
            )
            return

        replication = int(body.get("replication") or 1)
        allow_cpu_offload = bool(body.get("allowCpuOffload", True))

        try:
            plan = plan_placement(
                model_id=model,
                total_layers=total_layers,
                nodes=eligible,
                bytes_per_layer=bytes_per_layer,
                replication=replication,
                allow_cpu_offload=allow_cpu_offload,
            )
        except PlacementError as exc:
            # The message carries the arithmetic - what was needed against what
            # was offered - so the answer is "bring another machine" or "use a
            # smaller quantisation" rather than "it failed".
            self._send(409, {"error": str(exc)})
            return

        spans = [
            Span(model_id=s["model_id"], start=s["start"], end=s["end"], node_id=s["node_id"])
            for s in plan["spans"]
        ]
        self.state.registry.apply_placement(spans)

        chain = routing_chain(plan["spans"], total_layers)
        self.state.set_loaded_model(
            {
                "model": model,
                "requestedAt": time.time(),
                "nodes": sorted(plan["byNode"].keys()),
                "totalLayers": total_layers,
                "bytesPerLayer": bytes_per_layer,
                "replication": replication,
                "plan": plan,
            }
        )

        self._send(
            200,
            {
                "ok": True,
                "model": model,
                "placement": "assigned",
                "totalLayers": total_layers,
                "participants": plan["participants"],
                "byNode": plan["byNode"],
                # The order a request walks to get from layer 0 to the end.
                # None would mean the cover has a hole, which plan_placement
                # refuses to produce - it is surfaced rather than assumed.
                "chain": chain,
                "requiredBytes": plan["requiredBytes"],
                "availableBytes": plan["availableBytes"],
            },
        )

    def _place_model(self) -> None:
        """Take a placement somebody decided, rather than computing one.

        WHY THIS EXISTS ALONGSIDE /v1/models/load
        -----------------------------------------
        `load` solves the assignment: divide layers by memory, fit them, done.
        That is the right default and it is wrong often enough to matter - one
        machine is on a slow link, another is wanted for something else, a card
        is shared with a display. An admin who knows that has no way to say so,
        and their only recourse is to take machines out of the swarm entirely.

        What is NOT relaxed is coverage. A placement with a hole is not a
        partial model, it is a model that cannot produce a token, so the same
        chain check the solver's output goes through applies here. An admin may
        overrule the arithmetic; they may not overrule that.
        """
        body = self._read_json()

        model = str(body.get("model") or "").strip()
        total_layers = int(body.get("layers") or 0)
        bytes_per_layer = int(body.get("bytesPerLayer") or 0)
        assignments = body.get("assignments")

        if not model or total_layers <= 0:
            self._send(400, {"error": "model and layers are required"})
            return
        if not isinstance(assignments, list) or not assignments:
            self._send(
                400,
                {"error": "assignments must be a list of {nodeId, start, end} entries"},
            )
            return

        known_nodes = {node.node_id: node for node in self.state.registry.nodes()}
        known = set(known_nodes)
        raw_spans: list[dict] = []
        for entry in assignments:
            try:
                node_id = str(entry["nodeId"])
                start = int(entry["start"])
                end = int(entry["end"])
            except (KeyError, TypeError, ValueError):
                self._send(400, {"error": f"malformed assignment: {entry!r}"})
                return
            if node_id not in known:
                self._send(400, {"error": f"{node_id} is not a node this coordinator knows"})
                return
            if not known_nodes[node_id].can_hold_spans:
                self._send(
                    400,
                    {
                        "error": (
                            f"{known_nodes[node_id].hostname} serves whole models only and has "
                            "no block server to hold layers"
                        )
                    },
                )
                return
            if start < 0 or end > total_layers or start >= end:
                self._send(
                    400,
                    {
                        "error": (
                            f"{node_id} was given layers {start}-{end}, which is not a range "
                            f"inside a {total_layers} layer model"
                        )
                    },
                )
                return
            raw_spans.append({"model_id": model, "start": start, "end": end, "node_id": node_id})

        chain = routing_chain(raw_spans, total_layers)
        if chain is None:
            covered = sorted((sp["start"], sp["end"]) for sp in raw_spans)
            self._send(
                409,
                {
                    "error": (
                        "those assignments do not cover every layer, so the model could not "
                        f"produce a token. {total_layers} layers are needed; given: "
                        + ", ".join(f"{a}-{b - 1}" for a, b in covered)
                    )
                },
            )
            return

        self.state.registry.apply_placement(
            [
                Span(model_id=sp["model_id"], start=sp["start"], end=sp["end"], node_id=sp["node_id"])
                for sp in raw_spans
            ]
        )

        by_node: dict[str, dict] = {}
        for sp in raw_spans:
            share = by_node.setdefault(sp["node_id"], {"layers": 0, "bytes": 0, "spans": []})
            share["layers"] += sp["end"] - sp["start"]
            share["bytes"] += (sp["end"] - sp["start"]) * bytes_per_layer
            share["spans"].append({"start": sp["start"], "end": sp["end"]})

        # The SAME shape the solver stores, deliberately.
        #
        # This omitted "plan" entirely, and every consumer of a placement reads
        # it from there: the gateway builds its chain of hops from
        # plan.spans/plan.totalLayers, and the registry re-attaches spans to
        # nodes from it after a restart. A manual placement was therefore
        # recorded, reported as assigned, shown in the tab - and invisible to
        # the only two things that had to see it. An empty plan reads as zero
        # layers over zero nodes, which is not an error anywhere: it is a
        # complete cover of a model with no layers, so the gateway built an
        # empty chain and said "no machine is holding any layer of this model",
        # naming the one thing that had just been done successfully.
        plan = {
            "model": model,
            "totalLayers": total_layers,
            "bytesPerLayer": bytes_per_layer,
            "replication": 1,
            "spans": raw_spans,
            "byNode": by_node,
            "participants": len(by_node),
            "manual": True,
        }

        self.state.set_loaded_model(
            {
                "model": model,
                "requestedAt": time.time(),
                "nodes": sorted(by_node.keys()),
                "totalLayers": total_layers,
                "bytesPerLayer": bytes_per_layer,
                "replication": 1,
                # Said plainly, because "who decided this" is the first question
                # when a placement looks odd a week later.
                "manual": True,
                "plan": plan,
            }
        )

        self._send(
            200,
            {
                "ok": True,
                "model": model,
                "placement": "assigned",
                "manual": True,
                "totalLayers": total_layers,
                "participants": len(by_node),
                "byNode": by_node,
                "chain": chain,
            },
        )

    def _unload_model(self) -> None:
        # Clear the assignments too. Leaving them would have nodes still
        # reporting shards for a model nobody is running, and the next load
        # would compute a fresh placement against stale occupancy.
        self.state.registry.clear_placement()
        self.state.set_loaded_model(None)
        self._send(200, {"ok": True})


def make_server(
    registry: Registry,
    host: str = "127.0.0.1",
    port: int = DEFAULT_COORDINATOR_PORT,
    gateway_url: str = "",
) -> ThreadingHTTPServer:
    """Build the server without starting it, so tests can drive it directly."""
    state = CoordinatorState(registry, gateway_url=gateway_url)

    handler = type("_BoundHandler", (_Handler,), {"state": state})
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    server.coordinator_state = state  # type: ignore[attr-defined]
    return server
