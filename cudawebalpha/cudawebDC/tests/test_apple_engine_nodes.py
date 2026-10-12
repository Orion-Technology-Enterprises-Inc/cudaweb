"""
Protocol 2: Apple machines (alphaweb, MLX) as engine nodes.

Over real HTTP, like test_coordinator.py, because what has to hold is the path
a Mac takes: enroll with a chip, heartbeat its models, receive the engine key,
and lose it again when the admin changes the connection mode or removes a
machine. Plus the guarantees for everyone else: a protocol 1 cudaweb node is
recorded exactly as before, and placement never hands layers to a machine
with no block server.
"""

from __future__ import annotations

import json

import pytest

from cudawebdc.constants import PROTOCOL_VERSION
from cudawebdc.coordinator import Registry
from cudawebdc.coordinator.placement import PlacementError, plan_placement, usable_bytes_for
from cudawebdc.data_structures import GpuInfo, NodeProfile, NodeRole, NodeState
from cudawebdc.engine_access import (
    address_kind,
    apple_chip_generation,
    apple_chip_refusal,
    check_engine_call,
    path_allowed,
)

from test_coordinator import call, coordinator  # noqa: F401 - fixture

GB = 1024**3

MAC_GPU = {
    "index": 0,
    "name": "Apple M4 Pro",
    "backend": "mlx",
    "vram_total": 36 * GB,
    "vram_free": 30 * GB,
    "compute_capability": "0.0",
}


def mint(base, kind="node"):
    status, minted = call(base, "POST", "/v1/enroll/code", {"kind": kind}, token="admin-secret")
    assert status == 200
    return minted["code"]


def enroll_mac(base, code, chip="Apple M4 Pro", **extra):
    body = {
        "code": code,
        "hostname": "studio-mac",
        "platform": "darwin-arm64",
        "protocolVersion": 2,
        "backend": "mlx",
        "chip": chip,
        "gpus": [MAC_GPU],
        "dataAddress": "100.101.102.103:1717",
        "engineModels": [{"id": "qwen3-30b-a3b", "source": "mlx", "context": 32768}],
    }
    body.update(extra)
    return call(base, "POST", "/v1/enroll", body)


def beat(base, token, **body):
    return call(base, "POST", "/v1/heartbeat", body, token=token)


# --- the M4 floor ---------------------------------------------------------------


def test_chip_generation_is_read_from_the_name():
    assert apple_chip_generation("Apple M4 Pro") == 4
    assert apple_chip_generation("Apple M10 Ultra") == 10
    assert apple_chip_generation("Apple M1") == 1
    assert apple_chip_generation("NVIDIA GeForce RTX 5070") is None
    assert apple_chip_refusal("Apple M4") is None
    assert "M3" in apple_chip_refusal("Apple M3 Max")


def test_an_m4_mac_enrolls_as_an_engine_node(coordinator):
    base, registry = coordinator
    status, joined = enroll_mac(base, mint(base))
    assert status == 201, joined
    assert joined["backend"] == "mlx"
    assert joined["capabilities"] == ["engine"]
    assert joined["protocolVersion"] == PROTOCOL_VERSION

    node = registry.get(joined["nodeId"])
    assert node.chip == "Apple M4 Pro"
    assert node.can_hold_spans is False
    assert [m.id for m in node.engine_models] == ["qwen3-30b-a3b"]


@pytest.mark.parametrize("chip", ["Apple M3 Max", "Apple M1", "", "Intel Core i9"])
def test_macs_below_m4_are_refused_and_keep_their_code(coordinator, chip):
    base, _ = coordinator
    code = mint(base)
    status, refused = enroll_mac(base, code, chip=chip)
    assert status == 403
    assert "M4" in refused["error"]

    # The refusal happened before the code was spent: an M4 can still use it.
    status, _ = enroll_mac(base, code)
    assert status == 201


def test_a_mac_cannot_dodge_the_floor_by_claiming_cuda(coordinator):
    base, _ = coordinator
    status, refused = enroll_mac(base, mint(base), chip="Apple M2", backend="cuda")
    assert status == 403
    assert "M4" in refused["error"]


def test_approval_rechecks_the_chip(tmp_path):
    # A node recorded before protocol 2 never met the enrollment check.
    registry = Registry(data_dir=str(tmp_path), org_id="o", admin_token="a")
    registry._nodes["old-mac"] = NodeProfile(
        node_id="old-mac", hostname="old", org_id="o", platform="darwin-arm64",
        backend="mlx", chip="Apple M2", capabilities=["engine"],
    )
    with pytest.raises(Exception, match="M4"):
        registry.approve("old-mac")


# --- protocol 1 is unchanged ----------------------------------------------------


def test_a_protocol_1_node_is_a_cuda_span_node(coordinator):
    base, registry = coordinator
    status, joined = call(
        base, "POST", "/v1/enroll",
        {"code": mint(base), "hostname": "rtx-box", "platform": "win32-x64",
         "gpus": [{"index": 0, "name": "RTX 5070", "vram_total": 12 * GB,
                   "vram_free": 11 * GB, "compute_capability": "12.0"}]},
    )
    assert status == 201
    node = registry.get(joined["nodeId"])
    assert node.backend == "cuda"
    assert node.capabilities == ["spans"]
    assert node.engine_models == []
    assert node.gpus[0].backend == "cuda"


def test_unknown_backend_or_capability_is_refused(coordinator):
    base, _ = coordinator
    status, _ = enroll_mac(base, mint(base), backend="rocm")
    assert status == 403
    status, _ = enroll_mac(base, mint(base), capabilities=["teleport"])
    assert status == 403


def test_engine_model_ids_may_not_contain_the_pin_separator(coordinator):
    base, _ = coordinator
    status, refused = enroll_mac(
        base, mint(base), engineModels=[{"id": "qwen@studio-mac", "source": "mlx"}]
    )
    assert status == 403
    assert "@" in refused["error"]


# --- what a node is told ----------------------------------------------------------


def test_nodes_listing_carries_backend_chip_and_engine_models(coordinator):
    base, _ = coordinator
    enroll_mac(base, mint(base, kind="member"))
    status, listing = call(base, "GET", "/v1/nodes")
    assert status == 200
    mac = next(n for n in listing["nodes"] if n["hostname"] == "studio-mac")
    assert mac["backend"] == "mlx"
    assert mac["chip"] == "Apple M4 Pro"
    assert mac["capabilities"] == ["engine"]
    assert mac["engineModels"] == [{"id": "qwen3-30b-a3b", "source": "mlx", "context": 32768}]
    # No secret rides on the public listing.
    assert "engineAccess" not in json.dumps(listing)
    assert "key" not in mac


def test_heartbeat_updates_the_offered_models(coordinator):
    base, registry = coordinator
    _, joined = enroll_mac(base, mint(base, kind="member"))
    status, _ = beat(
        base, joined["nodeToken"],
        engineModels=[{"id": "llama3-8b", "source": "ollama"}, {"id": "qwen3-4b"}],
    )
    assert status == 200
    node = registry.get(joined["nodeId"])
    assert [(m.id, m.source) for m in node.engine_models] == [
        ("llama3-8b", "ollama"), ("qwen3-4b", "mlx")
    ]


def test_a_cuda_node_cannot_offer_engine_models_without_the_capability(coordinator):
    base, registry = coordinator
    _, joined = call(base, "POST", "/v1/enroll",
                     {"code": mint(base, kind="member"), "hostname": "rtx"})
    beat(base, joined["nodeToken"], engineModels=[{"id": "something"}])
    assert registry.get(joined["nodeId"]).engine_models == []


# --- the engine key -----------------------------------------------------------------


def test_pending_nodes_get_no_engine_key(coordinator):
    base, _ = coordinator
    _, joined = enroll_mac(base, mint(base, kind="node"))
    assert joined["state"] == "pending"
    status, reply = beat(base, joined["nodeToken"])
    assert status == 200
    assert reply["engineAccess"] is None


def test_approved_nodes_receive_the_key_and_mode(coordinator):
    base, registry = coordinator
    _, joined = enroll_mac(base, mint(base, kind="member"))
    _, reply = beat(base, joined["nodeToken"])
    assert reply["engineAccess"] == {"key": registry.engine_key(), "mode": "pair-tailscale"}

    # The parent reads the same key with the admin token.
    status, access = call(base, "GET", "/v1/engine", token="admin-secret")
    assert status == 200 and access["key"] == registry.engine_key()
    status, _ = call(base, "GET", "/v1/engine", token=joined["nodeToken"])
    assert status == 401


def test_changing_the_mode_rotates_the_key(coordinator):
    base, _ = coordinator
    _, joined = enroll_mac(base, mint(base, kind="member"))
    _, before = beat(base, joined["nodeToken"])

    status, _ = call(base, "POST", "/v1/network", {"mode": "tailscale"}, token="admin-secret")
    assert status == 200
    _, after = beat(base, joined["nodeToken"])
    assert after["engineAccess"]["mode"] == "tailscale"
    assert after["engineAccess"]["key"] != before["engineAccess"]["key"]

    # Setting the same mode again is not a change and keeps the key.
    call(base, "POST", "/v1/network", {"mode": "tailscale"}, token="admin-secret")
    _, again = beat(base, joined["nodeToken"])
    assert again["engineAccess"]["key"] == after["engineAccess"]["key"]


@pytest.mark.parametrize("action", ["revoke", "pause"])
def test_removing_a_machine_rotates_the_key_and_it_gets_no_new_one(coordinator, action):
    base, _ = coordinator
    _, mac = enroll_mac(base, mint(base, kind="member"))
    _, other = call(base, "POST", "/v1/enroll", {"code": mint(base, kind="member"), "hostname": "rtx"})
    _, before = beat(base, other["nodeToken"])

    status, _ = call(base, "POST", f"/v1/nodes/{mac['nodeId']}/{action}", token="admin-secret")
    assert status == 200

    _, after = beat(base, other["nodeToken"])
    assert after["engineAccess"]["key"] != before["engineAccess"]["key"]

    status, reply = beat(base, mac["nodeToken"])
    if action == "revoke":
        assert status == 401
    else:
        assert reply["engineAccess"] is None


def test_the_key_survives_a_restart(coordinator, tmp_path):
    _, registry = coordinator
    key = registry.engine_key()
    reborn = Registry(data_dir=registry.data_dir, org_id="org-test", admin_token="admin-secret")
    assert reborn.engine_key() == key


# --- the path check (engine_access) -------------------------------------------------

LAN = ["192.168.1.0/24"]


def test_address_kinds():
    assert address_kind("127.0.0.1") == "loopback"
    assert address_kind("::1") == "loopback"
    assert address_kind("::ffff:192.168.1.20", LAN) == "lan"
    assert address_kind("100.88.1.2") == "overlay"
    assert address_kind("192.168.1.20", LAN) == "lan"
    # Another building's private network is not "the LAN".
    assert address_kind("192.168.7.20", LAN) is None
    assert address_kind("8.8.8.8", LAN) is None


@pytest.mark.parametrize(
    "mode, caller, allowed",
    [
        ("pair", "192.168.1.20", True),
        ("pair", "100.88.1.2", False),
        ("pair-tailscale", "192.168.1.20", True),
        ("pair-tailscale", "100.88.1.2", True),
        ("pair-tailscale", "10.0.0.5", False),
        ("tailscale", "100.88.1.2", True),
        ("tailscale", "192.168.1.20", False),
        ("tailscale", "127.0.0.1", True),
    ],
)
def test_each_mode_allows_its_paths(mode, caller, allowed):
    assert path_allowed(mode, caller, LAN) is allowed


def test_engine_call_needs_the_current_key_and_an_allowed_path():
    key = "k" * 43
    ok = check_engine_call(f"Bearer {key}", "100.88.1.2", key, "pair-tailscale", LAN)
    assert ok[0] == 200
    assert check_engine_call("", "100.88.1.2", key, "pair-tailscale", LAN)[0] == 401
    assert check_engine_call("Bearer stale", "100.88.1.2", key, "pair-tailscale", LAN)[0] == 401
    assert check_engine_call(f"Bearer {key}", "100.88.1.2", key, "pair", LAN)[0] == 403
    assert check_engine_call(f"Bearer {key}", "100.88.1.2", "", "pair", LAN)[0] == 503
    # The engine machine's own app needs no key.
    assert check_engine_call("", "127.0.0.1", "", "pair", LAN)[0] == 200


# --- placement ------------------------------------------------------------------------


def _mac(capabilities, ram_gb=48, working_set_gb=36):
    return NodeProfile(
        node_id="mac", hostname="mac", org_id="o", role=NodeRole.CHILD, state=NodeState.ONLINE,
        platform="darwin-arm64", backend="mlx", chip="Apple M4 Pro", capabilities=capabilities,
        gpus=[GpuInfo(index=0, name="Apple M4 Pro", vram_total=working_set_gb * GB,
                      vram_free=working_set_gb * GB, compute_capability=(0, 0), backend="mlx")],
        ram_total=ram_gb * GB, ram_free=ram_gb * GB,
    )


def _rtx(vram_gb=12):
    return NodeProfile(
        node_id="rtx", hostname="rtx", org_id="o", role=NodeRole.CHILD, state=NodeState.ONLINE,
        gpus=[GpuInfo(index=0, name="RTX", vram_total=vram_gb * GB, vram_free=vram_gb * GB,
                      compute_capability=(12, 0))],
        ram_total=32 * GB, ram_free=32 * GB,
    )


def test_engine_only_macs_are_never_given_layers():
    plan = plan_placement("m", total_layers=36, nodes=[_mac(["engine"]), _rtx()],
                          bytes_per_layer=200 * 1024**2)
    assert set(plan["byNode"]) == {"rtx"}


def test_a_cluster_of_engine_nodes_says_why_it_cannot_split():
    with pytest.raises(PlacementError, match="whole models only"):
        plan_placement("m", total_layers=36, nodes=[_mac(["engine"])], bytes_per_layer=GB)


def test_unified_memory_is_budgeted_once():
    mac = _mac(["engine", "spans"], ram_gb=48, working_set_gb=36)
    # The working set less headroom - and NOT plus RAM, which is the same memory.
    assert usable_bytes_for(mac) == int(36 * GB * 0.9)


def test_a_span_capable_mac_shares_a_split_with_an_rtx():
    plan = plan_placement("m", total_layers=36, nodes=[_mac(["engine", "spans"]), _rtx()],
                          bytes_per_layer=1 * GB)
    assert set(plan["byNode"]) == {"mac", "rtx"}


def test_manual_placement_refuses_an_engine_only_node(coordinator):
    base, registry = coordinator
    _, mac = enroll_mac(base, mint(base, kind="member"))
    status, refused = call(
        base, "POST", "/v1/models/place",
        {"model": "m", "layers": 4, "bytesPerLayer": 1,
         "assignments": [{"nodeId": mac["nodeId"], "start": 0, "end": 4}]},
    )
    assert status == 400
    assert "whole models only" in refused["error"]


def test_apple_node_details_survive_a_restart(coordinator):
    base, registry = coordinator
    _, mac = enroll_mac(base, mint(base, kind="member"))
    reborn = Registry(data_dir=registry.data_dir, org_id="org-test", admin_token="admin-secret")
    node = reborn.get(mac["nodeId"])
    assert (node.backend, node.chip, node.capabilities) == ("mlx", "Apple M4 Pro", ["engine"])
    assert node.engine_models[0].id == "qwen3-30b-a3b"
    assert node.gpus[0].backend == "mlx"
