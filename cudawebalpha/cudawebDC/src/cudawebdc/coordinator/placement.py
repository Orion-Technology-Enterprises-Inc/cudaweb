"""Turning a model and a set of machines into per-node layer assignments.

The unit of placement is a contiguous run of layers - a Span - because the cost
that dominates distributed inference is network hops, not arithmetic. A node
holding layers 0-15 can carry an activation fifteen layers forward before
anyone else has to be involved. The same fifteen layers scattered across five
machines costs five round trips for identical work.

So the solver optimises for two things, in this order:

  1. Cover every layer. A model with a gap cannot run at all, and a placement
     that covers 90% of the layers is worth exactly as much as one that covers
     none.
  2. Give each node a contiguous run sized to what it can actually hold.

It deliberately does NOT optimise for perfectly equal division. A machine with
24GB of VRAM and one with 6GB should not carry the same number of layers; the
small one becomes the bottleneck for every token, and the large one idles.

Replication is supported but off by default. A second copy of every layer
doubles the memory required across the swarm and buys the ability to lose a
node mid-generation without the whole model becoming unrunnable. That is a
trade worth making deliberately, not by default.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Optional

from ..constants import MLX_MEMORY_HEADROOM
from ..data_structures import NodeProfile, Span

# Fraction of VRAM left for the compositor and CUDA context. Claiming all of it
# produces a machine that cannot draw its own windows, which users experience
# as the app freezing their desktop rather than as a tight memory budget.
VRAM_HEADROOM = 0.15

# System RAM left for the OS. Filling it moves the problem to the pagefile,
# which is far slower than simply placing fewer layers here.
RAM_RESERVE_BYTES = 4 * 1024**3

# A node must be able to hold at least this many layers to be worth including.
# Below it, the hop cost of routing through the node exceeds what its memory
# contributes.
MIN_LAYERS_PER_NODE = 1


class PlacementError(Exception):
    """The swarm cannot hold this model. Carries the arithmetic that says so."""


@dataclass(frozen=True)
class NodeBudget:
    node_id: str
    hostname: str
    usable_bytes: int
    max_layers: int


def usable_bytes_for(node: NodeProfile, allow_cpu_offload: bool = True) -> int:
    """Memory this node can give to model weights.

    A node with no NVIDIA VRAM contributes NOTHING, and returns zero here
    however much system RAM it has. That is a deliberate rule, not an
    oversight: a CPU-only machine can technically hold weights, but it runs a
    layer one to two orders of magnitude slower than a GPU, and because the
    swarm is a chain, every token in the whole model waits on the slowest hop.
    One CPU-only participant does not add capacity - it sets the pace for
    everybody.

    RAM therefore SUPPLEMENTS a GPU, and never substitutes for one. It is what
    lets a 6GB card carry layers it could not otherwise hold, which is the
    difference between running a large model slowly and not running it at all.
    """
    vram = max(0, int(node.vram_total or 0))
    if vram <= 0:
        return 0

    if getattr(node, "backend", "cuda") == "mlx":
        # Apple unified memory. vram_total is already the Metal working set -
        # the share of RAM macOS lets the GPU use - and the rest of RAM is the
        # same physical memory, so adding it as "offload" would count it twice.
        return int(vram * (1 - MLX_MEMORY_HEADROOM))

    budget = int(vram * (1 - VRAM_HEADROOM))

    if allow_cpu_offload:
        ram = max(0, int(getattr(node, "ram_total", 0) or 0))
        budget += max(0, ram - RAM_RESERVE_BYTES)

    return budget


def budgets_for(
    nodes: Iterable[NodeProfile],
    bytes_per_layer: int,
    allow_cpu_offload: bool = True,
) -> list[NodeBudget]:
    """What each node could hold, largest first.

    Ordering by capacity is what makes the assignment stable: the same swarm
    produces the same placement, so a node that reconnects is asked for the
    layers it already has rather than a fresh set it would have to download.
    """
    if bytes_per_layer <= 0:
        raise PlacementError("bytes_per_layer must be positive")

    out: list[NodeBudget] = []
    for node in nodes:
        # No NVIDIA GPU, no participation. usable_bytes_for returns zero for
        # such a node, so this filter is a restatement - but an explicit one,
        # because "why is my machine not being given layers" is otherwise a
        # very hard question to answer from the outside.
        if int(getattr(node, "vram_total", 0) or 0) <= 0:
            continue
        # A node that serves whole models but has no block server - an Apple
        # engine node today - has memory and nothing to run layers with.
        if not getattr(node, "can_hold_spans", True):
            continue

        usable = usable_bytes_for(node, allow_cpu_offload)
        max_layers = usable // bytes_per_layer
        if max_layers >= MIN_LAYERS_PER_NODE:
            out.append(
                NodeBudget(
                    node_id=node.node_id,
                    hostname=node.hostname,
                    usable_bytes=usable,
                    max_layers=int(max_layers),
                )
            )

    # Capacity first, then node_id so ties break the same way every time.
    out.sort(key=lambda b: (-b.max_layers, b.node_id))
    return out


def plan_placement(
    model_id: str,
    total_layers: int,
    nodes: Iterable[NodeProfile],
    bytes_per_layer: int,
    replication: int = 1,
    allow_cpu_offload: bool = True,
) -> dict[str, Any]:
    """Assign every layer to at least `replication` nodes.

    Raises PlacementError when the swarm genuinely cannot hold the model,
    including the numbers - "needs 48.0GB, swarm has 31.2GB" is actionable in a
    way that "placement failed" is not.
    """
    if total_layers <= 0:
        raise PlacementError("total_layers must be positive")
    if replication < 1:
        raise PlacementError("replication must be at least 1")

    budgets = budgets_for(nodes, bytes_per_layer, allow_cpu_offload)
    if not budgets:
        with_gpu = [n for n in nodes if int(getattr(n, "vram_total", 0) or 0) > 0]
        span_capable = [n for n in with_gpu if getattr(n, "can_hold_spans", True)]
        if with_gpu and not span_capable:
            raise PlacementError(
                "The machines online serve whole models only (engine nodes, such as an "
                "Apple Mac through alphaweb) and cannot hold a share of a split model. "
                "Bring a machine with an NVIDIA card online to split a model."
            )
        if not with_gpu:
            raise PlacementError(
                "No node in this swarm has an NVIDIA GPU. cudaweb shards across GPUs; "
                "a CPU-only machine would set the pace for every token in the model, "
                "so it is not given layers. Bring a machine with an NVIDIA card online."
            )
        raise PlacementError(
            "No node can hold even a single layer of this model. "
            "The model is too large for the GPUs currently online."
        )

    required = total_layers * bytes_per_layer * replication
    available = sum(b.usable_bytes for b in budgets)
    if available < required:
        raise PlacementError(
            f"This swarm cannot hold {model_id}: it needs "
            f"{required / 1024**3:.1f}GB across {replication} "
            f"cop{'y' if replication == 1 else 'ies'}, and the online nodes offer "
            f"{available / 1024**3:.1f}GB. Bring more machines online, use a smaller "
            f"quantisation, or lower replication."
        )

    spans: list[Span] = []
    # Each pass lays down one complete copy of the model. Starting each pass at
    # a different node means a layer's replicas land on different machines -
    # replicating onto the same node would cost the memory and buy nothing.
    for copy_index in range(replication):
        spans.extend(
            _assign_one_copy(
                model_id=model_id,
                total_layers=total_layers,
                budgets=budgets,
                rotate_by=copy_index,
            )
        )

    by_node: dict[str, list[Span]] = {}
    for span in spans:
        by_node.setdefault(span.node_id, []).append(span)

    return {
        "model": model_id,
        "totalLayers": total_layers,
        "bytesPerLayer": bytes_per_layer,
        "replication": replication,
        "spans": [
            {"model_id": s.model_id, "start": s.start, "end": s.end, "node_id": s.node_id}
            for s in spans
        ],
        "byNode": {
            node_id: {
                "layers": sum(len(s) for s in node_spans),
                "spans": [{"start": s.start, "end": s.end} for s in node_spans],
                "bytes": sum(len(s) for s in node_spans) * bytes_per_layer,
            }
            for node_id, node_spans in by_node.items()
        },
        "participants": len(by_node),
        "requiredBytes": required,
        "availableBytes": available,
    }


def _assign_one_copy(
    model_id: str,
    total_layers: int,
    budgets: list[NodeBudget],
    rotate_by: int,
) -> list[Span]:
    """Lay one contiguous cover of [0, total_layers) across the nodes."""
    if not budgets:
        return []

    # Rotate so successive copies do not all start on the same machine.
    order = budgets[rotate_by % len(budgets):] + budgets[: rotate_by % len(budgets)]

    capacity = sum(b.max_layers for b in order)
    spans: list[Span] = []
    cursor = 0

    for index, budget in enumerate(order):
        if cursor >= total_layers:
            break

        remaining_layers = total_layers - cursor
        remaining_nodes = len(order) - index

        if remaining_nodes == 1:
            # Last node takes whatever is left, capped by what it can hold.
            take = min(remaining_layers, budget.max_layers)
        else:
            # Proportional to this node's share of total capacity, but never
            # more than it can hold and never less than one layer - a node
            # assigned zero layers is just a node that is not participating.
            share = (budget.max_layers / capacity) if capacity else 0
            take = int(round(total_layers * share))
            take = max(MIN_LAYERS_PER_NODE, min(take, budget.max_layers, remaining_layers))

        if take <= 0:
            continue

        spans.append(Span(model_id=model_id, start=cursor, end=cursor + take, node_id=budget.node_id))
        cursor += take

    if cursor < total_layers:
        # Rounding left a tail. Hand it to whoever still has room, largest
        # first, rather than failing a placement the swarm can actually hold.
        for budget in order:
            if cursor >= total_layers:
                break
            already = sum(len(s) for s in spans if s.node_id == budget.node_id)
            room = budget.max_layers - already
            if room <= 0:
                continue
            take = min(room, total_layers - cursor)
            spans.append(
                Span(model_id=model_id, start=cursor, end=cursor + take, node_id=budget.node_id)
            )
            cursor += take

    if cursor < total_layers:
        raise PlacementError(
            f"Could not cover all {total_layers} layers; stopped at {cursor}. "
            "This usually means replication is set higher than the swarm can hold."
        )

    return spans


def routing_chain(spans: Iterable[dict], total_layers: int) -> Optional[list[dict]]:
    """Order spans into a walk from layer 0 to the end.

    Returns None when the spans do not cover the model, because a chain with a
    hole in it is not a shorter chain - it is a model that cannot produce a
    token. Callers check for None rather than discovering the gap mid-request.
    """
    ordered = sorted(spans, key=lambda s: (s["start"], -(s["end"] - s["start"])))
    chain: list[dict] = []
    cursor = 0

    for span in ordered:
        if span["start"] > cursor:
            return None  # gap
        if span["end"] <= cursor:
            continue      # fully covered already by an earlier, longer span
        chain.append(span)
        cursor = span["end"]
        if cursor >= total_layers:
            break

    return chain if cursor >= total_layers else None
