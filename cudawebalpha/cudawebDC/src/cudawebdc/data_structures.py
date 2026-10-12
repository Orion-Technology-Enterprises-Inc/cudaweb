"""The vocabulary of the system. Every other module speaks in these types.

Original to CudaWeb. Petals' equivalents (ModuleUID, ServerInfo, RemoteSpanInfo)
were shaped around hivemind's DHT records; these are shaped around an explicit
membership registry and an organization-scoped approval model, which is a
different problem.

Deliberately serialization-agnostic: plain dataclasses, so tests can build
them without a transport.

Design reference: ../../docs/plan/04-sharding-and-pipeline-design.txt sections 1-3
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Optional

from cudawebdc.constants import (
    DEFAULT_BACKEND,
    DEFAULT_QUANT,
    DOWN_AFTER_MISSES,
    HEARTBEAT_INTERVAL_S,
    SUSPECT_AFTER_MISSES,
)


class NodeState(str, Enum):
    """Where a node sits in the membership lifecycle.

    PENDING is the important one: a machine that has enrolled but has not been
    approved by an organization admin. It is visible to the admin and to nobody
    else, and it holds no blocks. This is the hinge the whole trust model turns
    on - see ../../docs/plan/11-security-and-trust.txt.
    """

    PENDING = "pending"      # enrolled, awaiting org-admin approval
    ONLINE = "online"        # approved and heartbeating
    SUSPECT = "suspect"      # missed a few beats; no new sessions
    DOWN = "down"            # missed enough beats; blocks being re-placed
    PAUSED = "paused"        # user or admin took it out of the swarm
    REVOKED = "revoked"      # admin removed approval; certificate rejected


class NodeRole(str, Enum):
    """A node's job in the organization.

    PARENT is the organization admin's machine. It is the control point for
    that org: it approves child nodes and decides which shards run where.
    """

    PARENT = "parent"
    CHILD = "child"
    GATEWAY = "gateway"


@dataclass
class GpuInfo:
    index: int
    name: str
    vram_total: int
    vram_free: int
    compute_capability: tuple[int, int]
    # "cuda" for an NVIDIA card. "mlx" for an Apple chip, whose vram_total is
    # the Metal recommended working set of its unified memory.
    backend: str = DEFAULT_BACKEND

    @property
    def supports_bf16(self) -> bool:
        if self.backend == "mlx":
            return True
        return self.compute_capability >= (8, 0)

    @property
    def supports_fp8(self) -> bool:
        return self.compute_capability >= (8, 9)


@dataclass
class EngineModel:
    """A model an engine node serves whole, offered by that machine's owner.

    source says what answers it on that machine: "mlx" (alphaweb's MLX worker)
    or "ollama". context is the context length the node will accept, 0 when
    it did not say.
    """

    id: str
    source: str = "mlx"
    context: int = 0


@dataclass
class NodeProfile:
    """What a node is and what it can currently do."""

    node_id: str
    hostname: str
    org_id: str
    role: NodeRole = NodeRole.CHILD
    state: NodeState = NodeState.PENDING

    platform: str = ""              # "win32-x64", "linux-x64"
    protocol_version: int = 1
    gpus: list[GpuInfo] = field(default_factory=list)

    data_address: str = ""          # host:port for the data plane
    last_heartbeat: float = field(default_factory=time.time)

    # 0.0-1.0, how reliably this machine stays up. Feeds placement: a desktop
    # that never sleeps should carry more blocks than a laptop that closes at 5pm.
    stability: float = 0.5
    on_battery: bool = False

    # System RAM, which is a real part of the usable budget and not a footnote:
    # with CPU offload the layers that do not fit in VRAM run from here. The
    # coordinator did not carry these at all, so a cluster's combined RAM was
    # computed from the local machine alone while a per-node reserve was still
    # subtracted for every node - understating the true figure, and reporting
    # a combined capacity the cluster did not have.
    ram_total: int = 0
    ram_free: int = 0

    # Protocol 2. What runs this node's work, and what it offers. A v1 node -
    # every cudaweb machine before 2.5 - is a CUDA node that holds spans.
    #
    # Apple machines arrive through alphaweb with backend "mlx". Their unified
    # memory is reported as one accelerator (see GpuInfo.backend), and they
    # start as engine nodes: they serve whole models and hold no spans until
    # they declare the "spans" capability. Without that distinction placement
    # would hand layers to a machine that has no block server to run them.
    backend: str = DEFAULT_BACKEND
    chip: str = ""                   # "Apple M4 Pro"; empty for NVIDIA nodes
    capabilities: list[str] = field(default_factory=lambda: ["spans"])
    engine_models: list["EngineModel"] = field(default_factory=list)

    spans: list["Span"] = field(default_factory=list)

    @property
    def can_hold_spans(self) -> bool:
        return "spans" in self.capabilities

    @property
    def serves_engine(self) -> bool:
        return "engine" in self.capabilities

    @property
    def vram_total(self) -> int:
        return sum(g.vram_total for g in self.gpus)

    @property
    def vram_free(self) -> int:
        return sum(g.vram_free for g in self.gpus)

    @property
    def supports_bf16(self) -> bool:
        return bool(self.gpus) and all(g.supports_bf16 for g in self.gpus)

    @property
    def connected(self) -> bool:
        """Approved AND currently reachable - what the cudawebDC tab shows."""
        return self.state in (NodeState.ONLINE, NodeState.SUSPECT)

    @property
    def accepts_new_sessions(self) -> bool:
        return self.state is NodeState.ONLINE and not self.on_battery

    def missed_beats(self, now: Optional[float] = None) -> float:
        now = time.time() if now is None else now
        return (now - self.last_heartbeat) / HEARTBEAT_INTERVAL_S

    def refresh_state(self, now: Optional[float] = None) -> NodeState:
        """Advance ONLINE -> SUSPECT -> DOWN based on heartbeat age.

        Never touches PENDING, PAUSED or REVOKED: those are administrative
        states and only an admin action moves a node out of them. Silently
        promoting a PENDING node to ONLINE because it happened to heartbeat
        would be an approval bypass.
        """
        if self.state in (NodeState.PENDING, NodeState.PAUSED, NodeState.REVOKED):
            return self.state

        missed = self.missed_beats(now)
        if missed >= DOWN_AFTER_MISSES:
            self.state = NodeState.DOWN
        elif missed >= SUSPECT_AFTER_MISSES:
            self.state = NodeState.SUSPECT
        else:
            self.state = NodeState.ONLINE
        return self.state


@dataclass(frozen=True)
class Block:
    """One transformer layer, addressed by content hash.

    Content addressing means two nodes that sliced the same checkpoint agree on
    the hash without coordinating, and a corrupted download is caught on load
    rather than as garbage output twenty minutes later.
    """

    model_id: str
    layer_index: int
    content_hash: str
    size_bytes: int
    quant: str = DEFAULT_QUANT

    @property
    def uid(self) -> str:
        return f"{self.model_id}#{self.layer_index}"


@dataclass(frozen=True)
class Span:
    """A maximal run of consecutive blocks held by one node.

    Spans rather than individual blocks because the unit that matters for
    routing is "how far can I get without another network hop".
    """

    model_id: str
    start: int          # inclusive
    end: int            # exclusive
    node_id: str

    def __len__(self) -> int:
        return self.end - self.start

    def covers(self, layer: int) -> bool:
        return self.start <= layer < self.end

    def overlaps(self, other: "Span") -> bool:
        return self.start < other.end and other.start < self.end


@dataclass
class Route:
    """An ordered list of spans covering every layer of a model."""

    model_id: str
    spans: list[Span]

    def is_complete(self, num_layers: int) -> bool:
        """True when the spans tile [0, num_layers) with no gap or overlap."""
        if not self.spans:
            return num_layers == 0
        ordered = sorted(self.spans, key=lambda s: s.start)
        if ordered[0].start != 0 or ordered[-1].end != num_layers:
            return False
        for a, b in zip(ordered, ordered[1:]):
            if a.end != b.start:
                return False
        return True

    def missing_ranges(self, num_layers: int) -> list[tuple[int, int]]:
        """Layer ranges nobody holds. Empty list means the model is servable."""
        gaps: list[tuple[int, int]] = []
        cursor = 0
        for span in sorted(self.spans, key=lambda s: s.start):
            if span.start > cursor:
                gaps.append((cursor, span.start))
            cursor = max(cursor, span.end)
        if cursor < num_layers:
            gaps.append((cursor, num_layers))
        return gaps

    @property
    def hop_count(self) -> int:
        """Distinct machines a token has to traverse."""
        return len({s.node_id for s in self.spans})


@dataclass
class ModelManifest:
    """Everything needed to slice a checkpoint and serve it."""

    model_id: str
    architecture: str           # key into models/auto.py REGISTRY
    num_layers: int
    hidden_size: int
    quant: str = DEFAULT_QUANT
    is_vlm: bool = False
    gated: bool = False
    tokenizer_files: list[str] = field(default_factory=list)
    block_sizes: list[int] = field(default_factory=list)
    license: str = ""

    @property
    def total_bytes(self) -> int:
        return sum(self.block_sizes)

    def bytes_for_range(self, start: int, end: int) -> int:
        return sum(self.block_sizes[start:end])


@dataclass
class Placement:
    """Which nodes hold which block ranges, for one model."""

    model_id: str
    holders: dict[tuple[int, int], list[str]] = field(default_factory=dict)

    def nodes_for_layer(self, layer: int) -> list[str]:
        out: list[str] = []
        for (start, end), node_ids in self.holders.items():
            if start <= layer < end:
                out.extend(node_ids)
        return out

    def under_replicated(self, factor: int) -> list[tuple[int, int]]:
        return [r for r, holders in self.holders.items() if len(holders) < factor]


@dataclass
class SessionHandle:
    """A pinned route plus its KV reservations.

    Pinned because re-routing mid-generation means the KV cache built up on the
    old path is dead and the prompt has to be re-prefilled somewhere else.
    """

    session_id: str
    model_id: str
    route: Route
    max_length: int
    created_at: float = field(default_factory=time.time)
    last_used: float = field(default_factory=time.time)
    tokens_generated: int = 0

    def touch(self) -> None:
        self.last_used = time.time()

    def is_idle(self, timeout_s: float) -> bool:
        return (time.time() - self.last_used) > timeout_s


@dataclass
class ClusterView:
    """What the cudawebDC tab renders."""

    org_id: str
    nodes: list[NodeProfile]
    models_loaded: list[str] = field(default_factory=list)

    @property
    def connected_nodes(self) -> list[NodeProfile]:
        return [n for n in self.nodes if n.connected]

    @property
    def pending_nodes(self) -> list[NodeProfile]:
        """Awaiting org-admin approval. Only an org admin should see these."""
        return [n for n in self.nodes if n.state is NodeState.PENDING]

    @property
    def total_vram(self) -> int:
        return sum(n.vram_total for n in self.connected_nodes)

    @property
    def free_vram(self) -> int:
        return sum(n.vram_free for n in self.connected_nodes)

    def to_json(self) -> dict[str, Any]:
        """Shape the client's /api/cudawebdc/nodes route expects."""
        return {
            "orgId": self.org_id,
            "nodes": [
                {
                    "id": n.node_id,
                    "hostname": n.hostname,
                    "platform": n.platform,
                    "role": n.role.value,
                    "state": n.state.value,
                    "connected": n.connected,
                    "gpuName": n.gpus[0].name if n.gpus else "no CUDA device",
                    "gpuCount": len(n.gpus),
                    "vramTotal": n.vram_total,
                    "vramFree": n.vram_free,
                    "onBattery": n.on_battery,
                    "shards": [f"{s.model_id} [{s.start}:{s.end}]" for s in n.spans],
                }
                for n in self.nodes
            ],
            "totalVram": self.total_vram,
            "freeVram": self.free_vram,
            "modelsLoaded": self.models_loaded,
        }
