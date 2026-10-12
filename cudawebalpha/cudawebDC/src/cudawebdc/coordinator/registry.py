"""
cudawebdc.coordinator.registry

Membership for one organization's swarm: who has enrolled, who has been
approved, and who is currently alive.

WHY THERE IS NO CONSENSUS HERE
------------------------------
../05 section 3 specified Raft across a designated coordinator set. That was
the right answer while the coordinator was an anonymous role that any node
might take. It is not the answer we ended up with: a CudaWeb organization has
exactly one PARENT - the org admin's machine - and it is the parent by virtue
of who owns it, not by election. There is one writer, so there is nothing to
agree about, and Raft would only add a quorum that can be lost.

What we give up is automatic failover of the control plane. That is an
acceptable trade because ../05 already promised the property that makes it
survivable: a coordinator outage is not a cluster outage. Gateways cache
placement, existing routes keep serving, and what stops is enrollment,
approval and re-placement - all administrative actions that a human is
present for anyway. If the parent is off, the admin is not approving nodes.

Durability replaces consensus: state is written to disk on every mutation, so
a parent that reboots comes back with the same swarm rather than an empty one.

TRUST
-----
The approval gate from ../11 is preserved exactly. Enrolling gets a machine a
PENDING record and nothing else - no model list, no placement, no data plane.
An org admin moves it to ONLINE. A machine on the same network with no code
gets nothing at all.

Secrets are stored hashed. The state file holds sha256 of enrollment codes and
node tokens, never the values, so a readable state file does not hand someone
the swarm.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import tempfile
import threading
import time
from dataclasses import asdict
from typing import Any, Optional

from ..constants import DEFAULT_NETWORK_MODE, MIN_SUPPORTED_PROTOCOL, NETWORK_MODES, PROTOCOL_VERSION
from ..data_structures import GpuInfo, NodeProfile, NodeRole, NodeState, Span

DEFAULT_CODE_TTL_S = 900.0
"""15 minutes. Long enough to walk to the other machine, short enough that a
code left in a chat log is dead by the time anyone finds it."""

CODE_RETENTION_S = 3600.0
"""How long a spent or expired code is remembered, so the refusal can say which
of the two it was rather than falling back to "not valid"."""

STATE_FILENAME = "coordinator-state.json"


class EnrollmentError(Exception):
    """Enrollment was refused. The message is safe to return to the caller."""


class AuthError(Exception):
    """A token did not authenticate."""


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _gpu_from_dict(d: dict[str, Any]) -> GpuInfo:
    cc = d.get("compute_capability") or (0, 0)
    if isinstance(cc, str):  # "8.9" from nvidia-smi
        major, _, minor = cc.partition(".")
        cc = (int(major or 0), int(minor or 0))
    return GpuInfo(
        index=int(d.get("index", 0)),
        name=str(d.get("name", "unknown")),
        vram_total=int(d.get("vram_total", 0)),
        vram_free=int(d.get("vram_free", 0)),
        compute_capability=(int(cc[0]), int(cc[1])),
    )


class Registry:
    """The parent's view of its swarm.

    Every public method takes the lock: heartbeats arrive from many nodes at
    once on a threaded server, and membership is small enough that one lock
    costs nothing.
    """

    def __init__(self, data_dir: str, org_id: str = "", admin_token: Optional[str] = None):
        self.data_dir = data_dir
        self.org_id = org_id
        self._lock = threading.RLock()

        self._nodes: dict[str, NodeProfile] = {}
        self._node_token_hashes: dict[str, str] = {}   # node_id -> sha256(token)
        self._codes: dict[str, dict[str, Any]] = {}    # sha256(code) -> metadata
        self._loaded_model: Optional[dict[str, Any]] = None
        self._network_mode: str = DEFAULT_NETWORK_MODE

        os.makedirs(data_dir, exist_ok=True)
        self._load()

        # An admin token supplied by the caller (the desktop app) wins, so the
        # app and the coordinator it launched share one secret. Otherwise mint
        # one and persist it, which is what a standalone coordinator needs.
        if admin_token:
            self.admin_token = admin_token
        elif not getattr(self, "admin_token", None):
            self.admin_token = secrets.token_urlsafe(32)
        self._save()

    # --- persistence --------------------------------------------------------

    @property
    def _state_path(self) -> str:
        return os.path.join(self.data_dir, STATE_FILENAME)

    def _load(self) -> None:
        self.admin_token = ""
        try:
            with open(self._state_path, "r", encoding="utf-8") as fh:
                state = json.load(fh)
        except (FileNotFoundError, json.JSONDecodeError):
            return

        self.admin_token = state.get("admin_token", "")
        self.org_id = self.org_id or state.get("org_id", "")
        self._node_token_hashes = dict(state.get("node_token_hashes", {}))
        self._codes = dict(state.get("codes", {}))
        self._loaded_model = state.get("loaded_model") or None
        mode = state.get("network_mode")
        self._network_mode = mode if mode in NETWORK_MODES else DEFAULT_NETWORK_MODE

        for raw in state.get("nodes", []):
            gpus = [_gpu_from_dict(g) for g in raw.pop("gpus", [])]
            raw.pop("spans", None)  # placement is not persisted; it is recomputed
            try:
                node = NodeProfile(
                    node_id=raw["node_id"],
                    hostname=raw.get("hostname", ""),
                    org_id=raw.get("org_id", ""),
                    role=NodeRole(raw.get("role", NodeRole.CHILD.value)),
                    state=NodeState(raw.get("state", NodeState.PENDING.value)),
                    platform=raw.get("platform", ""),
                    protocol_version=int(raw.get("protocol_version", 1)),
                    gpus=gpus,
                    data_address=raw.get("data_address", ""),
                    # Memory survives a restart along with everything else.
                    # Dropping it meant a coordinator that had just come back
                    # computed the swarm's capacity from VRAM alone until every
                    # node had beaten again, and a placement solved in that
                    # window was sized against a cluster several times smaller
                    # than the real one.
                    ram_total=int(raw.get("ram_total", 0) or 0),
                    ram_free=int(raw.get("ram_free", 0) or 0),
                    last_heartbeat=float(raw.get("last_heartbeat", 0.0)),
                    stability=float(raw.get("stability", 0.5)),
                    on_battery=bool(raw.get("on_battery", False)),
                )
            except (KeyError, ValueError):
                continue

            # A node cannot be ONLINE across a restart: nothing has heartbeated
            # to this process yet. Anything previously live comes back DOWN and
            # is restored by its next beat. Administrative states are kept -
            # losing an approval on reboot would be a security regression.
            if node.state in (NodeState.ONLINE, NodeState.SUSPECT):
                node.state = NodeState.DOWN
            self._nodes[node.node_id] = node

        # Put the placement back.
        #
        # This used to be dropped on purpose, reasoning that a plan restored
        # from disk would hand nodes assignments made for a swarm that no
        # longer exists. What actually happened is worse: the block servers
        # keep their layers loaded across a coordinator restart, so the cluster
        # went on holding a model while the coordinator reported none - every
        # machine showed nothing loaded, the gateway refused to serve, and
        # gigabytes of VRAM stayed occupied by a model nobody could reach.
        #
        # A stale plan is not dangerous here: routing_chain refuses a cover
        # with a hole in it, so a node that really is gone produces a clear
        # "cannot be reached" rather than a wrong answer.
        self._restore_placement()

    def _save(self) -> None:
        state = {
            "version": 1,
            "org_id": self.org_id,
            "admin_token": self.admin_token,
            "node_token_hashes": self._node_token_hashes,
            "codes": self._codes,
            "loaded_model": self._loaded_model,
            "network_mode": self._network_mode,
            "nodes": [self._node_to_dict(n) for n in self._nodes.values()],
        }
        # Written via a temp file in the same directory and renamed, so a
        # coordinator killed mid-write leaves the previous state intact rather
        # than a truncated file that drops the whole swarm.
        fd, tmp = tempfile.mkstemp(dir=self.data_dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(state, fh, indent=2)
            os.replace(tmp, self._state_path)
        except Exception:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    @staticmethod
    def _node_to_dict(node: NodeProfile) -> dict[str, Any]:
        return {
            "node_id": node.node_id,
            "hostname": node.hostname,
            "org_id": node.org_id,
            "role": node.role.value,
            "state": node.state.value,
            "platform": node.platform,
            "protocol_version": node.protocol_version,
            "gpus": [asdict(g) for g in node.gpus],
            "data_address": node.data_address,
            "ram_total": node.ram_total,
            "ram_free": node.ram_free,
            "last_heartbeat": node.last_heartbeat,
            "stability": node.stability,
            "on_battery": node.on_battery,
        }

    # --- enrollment codes ---------------------------------------------------

    def mint_enrollment_code(
        self,
        ttl_s: float = DEFAULT_CODE_TTL_S,
        note: str = "",
        kind: str = "node",
        max_uses: int = 1,
    ) -> dict[str, Any]:
        """Issue a single-use code for one machine.

        Returned in clear exactly once - only its hash is stored, so a lost
        code cannot be recovered, only reissued.
        """
        if kind not in ("node", "member"):
            raise ValueError(f"unknown code kind {kind!r}")
        code = "-".join(secrets.token_hex(2).upper() for _ in range(3))  # ABCD-EF12-3456
        with self._lock:
            self._codes[_hash(code)] = {
                "issued_at": time.time(),
                "expires_at": time.time() + float(ttl_s),
                "note": note,
                # "node"   -> joins PENDING; an admin approves it by hand. The
                #             machine may belong to another organization, and
                #             that approval is the trust decision.
                # "member" -> joins APPROVED. The admin already vouched for this
                #             person by issuing the code; approving the same
                #             person a second time is friction with no security
                #             value.
                "kind": kind,
                # How many machines may redeem this. One is right for a code
                # handed to a specific machine. The organization's standing
                # join code needs to admit every member without an admin
                # minting one each time, so it is issued with a high limit
                # rather than being made unlimited - a bounded code that can be
                # rotated is easier to reason about than one that never expires
                # in any sense.
                "max_uses": max(1, int(max_uses)),
                "use_count": 0,
                "used_by": None,
            }
            self._prune_codes()
            self._save()
        return {
            "code": code,
            "expires_in_s": float(ttl_s),
            "note": note,
            "kind": kind,
            "max_uses": max(1, int(max_uses)),
        }

    def _prune_codes(self) -> None:
        """Drop codes nobody can act on any more.

        Spent and expired codes are kept for a grace period rather than deleted
        on the spot. It costs a hash and two timestamps, and it buys an accurate
        answer to the question an admin actually asks when a machine will not
        join: "already used" and "expired" are different problems with different
        fixes, and both are far more useful than "not valid".
        """
        now = time.time()
        for key, entry in list(self._codes.items()):
            spent_at = entry.get("used_at")
            if spent_at and now - spent_at > CODE_RETENTION_S:
                del self._codes[key]
            elif not spent_at and entry["expires_at"] < now - CODE_RETENTION_S:
                del self._codes[key]

    def pending_codes(self) -> list[dict[str, Any]]:
        now = time.time()
        with self._lock:
            return [
                {
                    "note": v.get("note", ""),
                    # Older saved codes predate the field and are node codes.
                    "kind": v.get("kind", "node"),
                    "expires_in_s": round(v["expires_at"] - now, 1),
                }
                for v in self._codes.values()
                if int(v.get("use_count") or (1 if v.get("used_by") else 0))
                < int(v.get("max_uses") or 1)
                and v["expires_at"] > now
            ]

    # --- enrollment ---------------------------------------------------------

    def enroll(
        self,
        code: str,
        hostname: str,
        platform: str = "",
        gpus: Optional[list[dict[str, Any]]] = None,
        data_address: str = "",
        protocol_version: int = PROTOCOL_VERSION,
        stability: float = 0.5,
    ) -> tuple[NodeProfile, str]:
        """Redeem a code and register the machine as PENDING.

        Returns the profile and the node's bearer token. The token is returned
        once; only its hash is kept.
        """
        if not code:
            raise EnrollmentError("an enrollment code is required")

        if not MIN_SUPPORTED_PROTOCOL <= protocol_version <= PROTOCOL_VERSION:
            raise EnrollmentError(
                f"node speaks protocol {protocol_version}; this coordinator supports "
                f"{MIN_SUPPORTED_PROTOCOL}-{PROTOCOL_VERSION}"
            )

        key = _hash(code.strip().upper())
        with self._lock:
            entry = self._codes.get(key)
            if entry is None:
                raise EnrollmentError("that enrollment code is not valid")
            used = int(entry.get("use_count") or (1 if entry.get("used_by") else 0))
            if used >= int(entry.get("max_uses") or 1):
                raise EnrollmentError("that enrollment code has already been used")
            if entry["expires_at"] < time.time():
                raise EnrollmentError("that enrollment code has expired; ask the admin for a new one")

            node_id = f"node-{secrets.token_hex(8)}"
            token = secrets.token_urlsafe(32)

            # A member code skips the approval queue; a node code does not.
            # ONLINE is what approval means here - there is no separate
            # APPROVED state, and set_state(ONLINE) is exactly what the admin's
            # approve button does. enroll() already stamps last_heartbeat, so
            # the node will not be swept to SUSPECT before its first beat.
            joins_as = (
                NodeState.ONLINE if entry.get("kind") == "member" else NodeState.PENDING
            )

            node = NodeProfile(
                node_id=node_id,
                hostname=hostname or "unknown",
                org_id=self.org_id,
                role=NodeRole.CHILD,
                state=joins_as,
                platform=platform,
                protocol_version=protocol_version,
                gpus=[_gpu_from_dict(g) for g in (gpus or [])],
                data_address=data_address,
                last_heartbeat=time.time(),
                stability=stability,
            )

            self._nodes[node_id] = node
            self._node_token_hashes[node_id] = _hash(token)
            entry["use_count"] = used + 1
            entry["used_by"] = node_id
            entry["used_at"] = time.time()
            self._prune_codes()
            self._save()

        return node, token

    # --- authentication -----------------------------------------------------

    def authenticate_node(self, token: str) -> NodeProfile:
        """Resolve a node bearer token, or raise.

        Compared with compare_digest against the stored hash so a token cannot
        be recovered a byte at a time by timing the response.
        """
        if not token:
            raise AuthError("missing node token")
        digest = _hash(token)
        with self._lock:
            for node_id, stored in self._node_token_hashes.items():
                if secrets.compare_digest(digest, stored):
                    node = self._nodes.get(node_id)
                    if node is None:
                        raise AuthError("unknown node")
                    if node.state is NodeState.REVOKED:
                        raise AuthError("this node's approval was revoked")
                    return node
        raise AuthError("invalid node token")

    def authenticate_admin(self, token: str) -> bool:
        return bool(token) and secrets.compare_digest(token, self.admin_token)

    # --- membership ---------------------------------------------------------

    def heartbeat(
        self,
        node: NodeProfile,
        gpus: Optional[list[dict[str, Any]]] = None,
        on_battery: Optional[bool] = None,
        data_address: str = "",
        ram_total: Optional[int] = None,
        ram_free: Optional[int] = None,
    ) -> NodeProfile:
        """Record a beat and refresh derived state."""
        with self._lock:
            node.last_heartbeat = time.time()
            if gpus is not None:
                node.gpus = [_gpu_from_dict(g) for g in gpus]
            if ram_total is not None:
                node.ram_total = int(ram_total)
            if ram_free is not None:
                node.ram_free = int(ram_free)
            if on_battery is not None:
                node.on_battery = bool(on_battery)
            if data_address:
                node.data_address = data_address

            # refresh_state deliberately refuses to move PENDING to ONLINE, so
            # a machine cannot heartbeat its way past approval.
            node.refresh_state()
            self._save()
        return node

    def _restore_placement(self) -> None:
        """Re-attach the persisted plan's spans to the nodes that hold them."""
        plan = (self._loaded_model or {}).get("plan") or {}
        for raw in plan.get("spans") or []:
            node = self._nodes.get(raw.get("node_id"))
            if node is None:
                continue
            try:
                node.spans.append(
                    Span(
                        model_id=raw["model_id"],
                        start=int(raw["start"]),
                        end=int(raw["end"]),
                        node_id=raw["node_id"],
                    )
                )
            except (KeyError, TypeError, ValueError):
                continue

    def loaded_model(self) -> Optional[dict[str, Any]]:
        with self._lock:
            return self._loaded_model

    def network_mode(self) -> str:
        with self._lock:
            return self._network_mode

    def set_network_mode(self, mode: str) -> str:
        """Set which addresses the organization's nodes advertise.

        Nodes read it from every heartbeat reply and re-derive their data
        address, so a change reaches the whole swarm within a beat or two.
        """
        if mode not in NETWORK_MODES:
            raise ValueError(f"network mode must be one of {', '.join(NETWORK_MODES)}")
        with self._lock:
            self._network_mode = mode
            self._save()
            return mode

    def set_loaded_model(self, model: Optional[dict[str, Any]]) -> None:
        """Record what this cluster is holding, durably.

        Kept here rather than in the HTTP layer because it has to survive the
        process: every machine asks the coordinator what is loaded, and an
        answer that resets to "nothing" on restart makes a model that is still
        resident on every node invisible to all of them.
        """
        with self._lock:
            self._loaded_model = model
            self._save()

    def apply_placement(self, spans: list) -> None:
        """Record which layers each node is responsible for.

        Placement is held in memory and not persisted: it is derived from who
        is online right now, and a plan restored from disk would hand nodes
        layer assignments made for a swarm that no longer exists. Recomputing
        on load is cheap; acting on a stale plan is not.
        """
        with self._lock:
            for node in self._nodes.values():
                node.spans = []
            for span in spans:
                node = self._nodes.get(span.node_id)
                if node is not None:
                    node.spans.append(span)

    def clear_placement(self) -> None:
        with self._lock:
            for node in self._nodes.values():
                node.spans = []

    def set_state(self, node_id: str, state: NodeState) -> NodeProfile:
        with self._lock:
            node = self._nodes.get(node_id)
            if node is None:
                raise KeyError(node_id)
            node.state = state
            if state is NodeState.ONLINE:
                # Approving a node that has not beaten in a while must not make
                # it instantly SUSPECT on the next sweep.
                node.last_heartbeat = time.time()
            self._save()
        return node

    def approve(self, node_id: str) -> NodeProfile:
        return self.set_state(node_id, NodeState.ONLINE)

    def revoke(self, node_id: str) -> NodeProfile:
        return self.set_state(node_id, NodeState.REVOKED)

    def pause(self, node_id: str) -> NodeProfile:
        return self.set_state(node_id, NodeState.PAUSED)

    def forget(self, node_id: str) -> None:
        with self._lock:
            self._nodes.pop(node_id, None)
            self._node_token_hashes.pop(node_id, None)
            self._save()

    def sweep(self) -> None:
        """Age out nodes that have stopped beating.

        Called on a timer and before every read, so a listing is never stale in
        the direction that matters - showing a dead laptop as ONLINE.

        The parent is exempt, and not as a special case for its own sake: the
        parent is the machine running this process, so the code executing this
        sweep is itself the liveness proof. Ageing it on missed heartbeats made
        the admin's own machine appear DOWN in its own swarm view fifteen
        seconds after start, because nothing was ever going to beat to it.

        Nodes that have been DOWN past NODE_EVICT_AFTER_S are left in place on
        purpose. They drop out of the live view by state, but their approval is
        remembered - a laptop that was approved in March and comes back in
        April should not need re-approving.
        """
        now = time.time()
        with self._lock:
            for node in self._nodes.values():
                if node.role is NodeRole.PARENT:
                    node.last_heartbeat = now
                node.refresh_state(now)

    def nodes(self) -> list[NodeProfile]:
        self.sweep()
        with self._lock:
            return list(self._nodes.values())

    def get(self, node_id: str) -> Optional[NodeProfile]:
        with self._lock:
            return self._nodes.get(node_id)

    def upsert_parent(
        self,
        hostname: str,
        platform: str = "",
        gpus: Optional[list[dict]] = None,
        ram_total: Optional[int] = None,
        ram_free: Optional[int] = None,
        data_address: str = "",
    ) -> NodeProfile:
        """Register the machine running this coordinator as the parent.

        The parent is approved by construction: it is the admin's own machine,
        and asking the admin to approve themselves would be theatre.
        """
        with self._lock:
            for node in self._nodes.values():
                if node.role is NodeRole.PARENT:
                    node.hostname = hostname or node.hostname
                    node.last_heartbeat = time.time()
                    if gpus is not None:
                        node.gpus = [_gpu_from_dict(g) for g in gpus]
                    # The parent has no heartbeat to carry these, so they are
                    # refreshed here or not at all. Without them the machine
                    # hosting the swarm counted as having no system RAM, and
                    # CPU offload is a real part of every node's budget.
                    if ram_total is not None:
                        node.ram_total = int(ram_total)
                    if ram_free is not None:
                        node.ram_free = int(ram_free)
                    if data_address:
                        node.data_address = data_address
                    node.state = NodeState.ONLINE
                    self._save()
                    return node

            node = NodeProfile(
                node_id="parent",
                hostname=hostname or "parent",
                org_id=self.org_id,
                role=NodeRole.PARENT,
                state=NodeState.ONLINE,
                platform=platform,
                gpus=[_gpu_from_dict(g) for g in (gpus or [])],
                ram_total=int(ram_total or 0),
                ram_free=int(ram_free or 0),
                data_address=data_address,
                last_heartbeat=time.time(),
                stability=1.0,
            )
            self._nodes[node.node_id] = node
            self._save()
            return node

    # --- presentation -------------------------------------------------------

    @staticmethod
    def to_wire(node: NodeProfile) -> dict[str, Any]:
        """The shape the desktop app's /api/cudawebdc/nodes already consumes."""
        return {
            "id": node.node_id,
            "hostname": node.hostname,
            "platform": node.platform,
            "role": node.role.value,
            "state": node.state.value,
            "connected": node.connected,
            # host:port of the node's data plane. Without this a peer is
            # discoverable but not addressable, so every direct send failed
            # with "has no data-plane address registered" - the listing simply
            # never carried the one field the sender needs.
            "dataAddress": node.data_address,
            "isSelf": node.role is NodeRole.PARENT,
            "gpuName": (
                node.gpus[0].name
                if len(node.gpus) == 1
                else f"{len(node.gpus)}x {node.gpus[0].name}"
                if node.gpus
                else "no GPU"
            ),
            "gpuCount": len(node.gpus),
            "vramTotal": node.vram_total,
            "vramFree": node.vram_free,
            # RAM belongs on the wire for the same reason VRAM does: with CPU
            # offload it is part of the budget that decides what will run.
            "ramTotal": node.ram_total,
            "ramFree": node.ram_free,
            "onBattery": node.on_battery,
            "lastHeartbeat": node.last_heartbeat,
            "shards": [f"{s.model_id}:{s.start}-{s.end}" for s in node.spans],
            # The same assignment as `shards` above, structured.
            #
            # `shards` is one string per span and fine to print; anything that
            # wants to SHOW a range, count the layers, or offer to change them
            # had to parse that string back apart. The admin view does all
            # three, so the numbers travel as numbers.
            "spans": [
                {"model": s.model_id, "start": s.start, "end": s.end} for s in node.spans
            ],
            "layerCount": sum(len(s) for s in node.spans),
            "model": node.spans[0].model_id if node.spans else None,
        }
