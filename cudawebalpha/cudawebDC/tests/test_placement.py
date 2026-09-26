"""Placement: covering every layer across machines of unequal size."""
import pytest

from cudawebdc.coordinator.placement import (
    PlacementError, plan_placement, routing_chain, usable_bytes_for,
)
from cudawebdc.data_structures import GpuInfo, NodeProfile, NodeRole, NodeState

GB = 1024**3


def node(node_id, vram_gb, ram_gb=32, state=NodeState.ONLINE):
    return NodeProfile(
        node_id=node_id,
        hostname=node_id,
        org_id="org",
        role=NodeRole.CHILD,
        state=state,
        gpus=[GpuInfo(index=0, name="GPU", vram_total=vram_gb * GB, vram_free=vram_gb * GB, compute_capability=(8, 6))],
        ram_total=ram_gb * GB,
        ram_free=ram_gb * GB,
    )


def covered_layers(plan):
    layers = set()
    for span in plan["spans"]:
        layers.update(range(span["start"], span["end"]))
    return layers


def test_every_layer_is_covered_exactly_once_for_one_copy():
    nodes = [node("a", 24), node("b", 12), node("c", 8)]
    plan = plan_placement("m", total_layers=80, nodes=nodes, bytes_per_layer=256 * 1024**2)

    assert covered_layers(plan) == set(range(80))
    # Contiguity: the spans, laid end to end, walk 0 -> 80 without a gap.
    chain = routing_chain(plan["spans"], 80)
    assert chain is not None
    assert chain[0]["start"] == 0
    assert chain[-1]["end"] == 80


def test_larger_machines_carry_more_layers():
    """A 24GB card and a 6GB card must not be given equal work.

    Equal division makes the small machine the bottleneck for every single
    token while the large one idles.
    """
    nodes = [node("big", 24, ram_gb=8), node("small", 6, ram_gb=8)]
    plan = plan_placement("m", total_layers=60, nodes=nodes, bytes_per_layer=128 * 1024**2)

    big = plan["byNode"]["big"]["layers"]
    small = plan["byNode"]["small"]["layers"]
    assert big > small
    assert big + small == 60


def test_ram_lets_a_model_fit_that_vram_alone_cannot():
    small_gpu = [node("solo", 4, ram_gb=64)]
    per_layer = 512 * 1024**2  # 0.5GB per layer

    # VRAM alone: 4GB minus headroom cannot hold 20 layers (10GB).
    with pytest.raises(PlacementError):
        plan_placement("m", 20, small_gpu, per_layer, allow_cpu_offload=False)

    # With CPU offload the 64GB of RAM makes it possible - slower, but possible.
    plan = plan_placement("m", 20, small_gpu, per_layer, allow_cpu_offload=True)
    assert covered_layers(plan) == set(range(20))


def test_refusal_names_the_numbers():
    nodes = [node("tiny", 2, ram_gb=4)]
    with pytest.raises(PlacementError) as excinfo:
        plan_placement("huge-model", 200, nodes, bytes_per_layer=GB)
    message = str(excinfo.value)
    # An actionable refusal states what was needed against what was offered.
    assert "huge-model" in message
    assert "GB" in message


def test_replication_puts_copies_on_different_nodes():
    nodes = [node("a", 24), node("b", 24), node("c", 24)]
    plan = plan_placement("m", 30, nodes, bytes_per_layer=128 * 1024**2, replication=2)

    assert plan["replication"] == 2
    # Every layer is held by two nodes, and never twice by the same one.
    holders = {}
    for span in plan["spans"]:
        for layer in range(span["start"], span["end"]):
            holders.setdefault(layer, []).append(span["node_id"])
    for layer, who in holders.items():
        assert len(who) == 2, f"layer {layer} has {len(who)} copies"
        assert len(set(who)) == 2, f"layer {layer} replicated onto the same node"


def test_routing_chain_reports_a_gap_rather_than_hiding_it():
    # A cover with a hole cannot produce a token; None says so.
    holed = [
        {"start": 0, "end": 10, "node_id": "a"},
        {"start": 12, "end": 20, "node_id": "b"},
    ]
    assert routing_chain(holed, 20) is None

    whole = [
        {"start": 0, "end": 12, "node_id": "a"},
        {"start": 12, "end": 20, "node_id": "b"},
    ]
    assert routing_chain(whole, 20) is not None


def test_offline_nodes_are_not_given_layers():
    nodes = [node("up", 24), node("down", 24, state=NodeState.DOWN)]
    eligible = [n for n in nodes if n.accepts_new_sessions]
    plan = plan_placement("m", 20, eligible, bytes_per_layer=128 * 1024**2)
    assert set(plan["byNode"]) == {"up"}


def test_placement_is_stable_for_the_same_swarm():
    """A reconnecting node should be asked for the layers it already has."""
    nodes = [node("a", 24), node("b", 12), node("c", 8)]
    first = plan_placement("m", 50, nodes, bytes_per_layer=128 * 1024**2)
    second = plan_placement("m", 50, list(reversed(nodes)), bytes_per_layer=128 * 1024**2)
    assert first["byNode"] == second["byNode"]


def test_usable_bytes_leaves_headroom():
    n = node("x", 10, ram_gb=0)
    # Never the whole card: the compositor needs some, and a machine that
    # cannot draw its own windows reads as a frozen app.
    assert usable_bytes_for(n, allow_cpu_offload=False) < 10 * GB


def test_cpu_only_nodes_are_never_given_layers():
    """A machine with no NVIDIA GPU contributes nothing, whatever its RAM.

    The swarm is a chain: every token waits on the slowest hop, so a CPU-only
    participant does not add capacity, it sets the pace for the whole model.
    """
    beefy_cpu_box = NodeProfile(
        node_id="cpu-only", hostname="cpu-only", org_id="org",
        role=NodeRole.CHILD, state=NodeState.ONLINE,
        gpus=[], ram_total=256 * GB, ram_free=256 * GB,
    )
    assert usable_bytes_for(beefy_cpu_box) == 0

    with pytest.raises(PlacementError) as excinfo:
        plan_placement("m", 10, [beefy_cpu_box], bytes_per_layer=64 * 1024**2)
    assert "NVIDIA" in str(excinfo.value)

    # Mixed swarm: only the GPU machine is given work.
    plan = plan_placement(
        "m", 10, [beefy_cpu_box, node("gpu", 24)], bytes_per_layer=64 * 1024**2
    )
    assert set(plan["byNode"]) == {"gpu"}


def test_ram_supplements_a_gpu_rather_than_replacing_it():
    small_card = node("small", 4, ram_gb=128)
    without_offload = usable_bytes_for(small_card, allow_cpu_offload=False)
    with_offload = usable_bytes_for(small_card, allow_cpu_offload=True)
    # RAM adds to a real card...
    assert with_offload > without_offload
    # ...but the card is what makes the node eligible at all.
    assert without_offload > 0


def test_a_placement_survives_a_coordinator_restart(tmp_path):
    """The layers stay loaded on every node, so the plan must stay too.

    Block servers keep their spans resident across a coordinator restart. When
    the plan was held only in memory, the cluster went on holding a model that
    the coordinator reported as absent: every machine showed nothing loaded,
    the gateway refused to serve, and the VRAM stayed occupied by something
    nobody could reach.
    """
    from cudawebdc.coordinator import Registry
    from cudawebdc.data_structures import Span

    plan = {
        "model": "org/model",
        "totalLayers": 4,
        "plan": {
            "totalLayers": 4,
            "spans": [
                {"model_id": "org/model", "start": 0, "end": 2, "node_id": "parent"},
                {"model_id": "org/model", "start": 2, "end": 4, "node_id": "parent"},
            ],
        },
    }

    first = Registry(data_dir=str(tmp_path), admin_token="t")
    first.upsert_parent(hostname="host-a")
    first.apply_placement(
        [Span(model_id="org/model", start=0, end=2, node_id="parent")]
    )
    first.set_loaded_model(plan)

    # A fresh process reading the same directory.
    second = Registry(data_dir=str(tmp_path), admin_token="t")

    assert second.loaded_model() is not None, "the plan did not survive the restart"
    assert second.loaded_model()["model"] == "org/model"

    parent = second.get("parent")
    assert parent is not None
    assert [(s.start, s.end) for s in parent.spans] == [(0, 2), (2, 4)], (
        "the node's assignment was not restored, so the coordinator would report "
        "a model with no layers behind it"
    )


def test_clearing_the_placement_is_also_durable(tmp_path):
    from cudawebdc.coordinator import Registry

    first = Registry(data_dir=str(tmp_path), admin_token="t")
    first.set_loaded_model({"model": "org/model", "plan": {"spans": []}})
    first.set_loaded_model(None)

    assert Registry(data_dir=str(tmp_path), admin_token="t").loaded_model() is None
