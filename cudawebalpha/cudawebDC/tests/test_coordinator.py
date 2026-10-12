"""
Enrollment and membership, driven over real HTTP against a real server.

These are not unit tests of the registry alone. The thing that has to work is
"a second machine joins the parent's swarm", and that path crosses the HTTP
layer, the token check and the approval gate - so the tests speak to a bound
socket the way a child node does.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request

import pytest

from cudawebdc.coordinator import Registry, make_server
from cudawebdc.data_structures import NodeState


@pytest.fixture()
def coordinator(tmp_path):
    registry = Registry(data_dir=str(tmp_path), org_id="org-test", admin_token="admin-secret")
    registry.upsert_parent(hostname="parent-box", platform="linux-x64")
    server = make_server(registry, host="127.0.0.1", port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[:2]
    base = f"http://{host}:{port}"

    # Wait until it is actually accepting.
    #
    # serve_forever runs on a thread that may not have reached its accept loop
    # when the first request goes out, and on Windows that surfaces as a
    # connection error in whichever test happened to be first. It looked like a
    # flaky assertion about admin tokens; it was a race in this fixture, and the
    # cost of not fixing it is a suite that cries wolf.
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{base}/v1/health", timeout=1):
                break
        except urllib.error.HTTPError:
            break  # answering, which is all this is checking
        except Exception:
            time.sleep(0.05)
    else:
        raise RuntimeError("the coordinator under test never started accepting")

    try:
        yield base, registry
    finally:
        server.shutdown()
        server.server_close()


def call(base, method, path, body=None, token=None):
    """Returns (status, parsed_json)."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{base}{path}", data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read().decode())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


def enroll_a_child(base, code, hostname="child-box"):
    return call(
        base,
        "POST",
        "/v1/enroll",
        {
            "code": code,
            "hostname": hostname,
            "platform": "win32-x64",
            "gpus": [
                {
                    "index": 0,
                    "name": "NVIDIA GeForce RTX 4050 Laptop GPU",
                    "vram_total": 6 * 1024 ** 3,
                    "vram_free": 5 * 1024 ** 3,
                    "compute_capability": "8.9",
                }
            ],
        },
    )


def test_health_reports_parent_role(coordinator):
    base, _ = coordinator
    status, body = call(base, "GET", "/v1/health")
    assert status == 200
    assert body["role"] == "parent"
    assert body["orgId"] == "org-test"


def test_second_machine_enrolls_and_is_approved(coordinator):
    """The whole point: a second machine joins, and only an admin lets it in."""
    base, registry = coordinator

    status, issued = call(base, "POST", "/v1/enroll/code", {"note": "laptop"}, token="admin-secret")
    assert status == 200
    code = issued["code"]

    status, enrolled = enroll_a_child(base, code)
    assert status == 201
    node_id, node_token = enrolled["nodeId"], enrolled["nodeToken"]

    # PENDING: enrolled is not approved.
    assert enrolled["state"] == NodeState.PENDING.value
    assert registry.get(node_id).state is NodeState.PENDING

    # It heartbeats, and heartbeating must NOT promote it past the gate.
    status, beat = call(base, "POST", "/v1/heartbeat", {"onBattery": True}, token=node_token)
    assert status == 200
    assert beat["approved"] is False
    assert registry.get(node_id).state is NodeState.PENDING

    # It is visible to the admin but not connected.
    _, listing = call(base, "GET", "/v1/nodes")
    child = next(n for n in listing["nodes"] if n["id"] == node_id)
    assert child["connected"] is False
    assert child["hostname"] == "child-box"
    assert child["vramTotal"] == 6 * 1024 ** 3

    # The admin approves; now it is part of the swarm.
    status, approved = call(base, "POST", f"/v1/nodes/{node_id}/approve", {}, token="admin-secret")
    assert status == 200
    assert approved["connected"] is True

    status, beat = call(base, "POST", "/v1/heartbeat", {}, token=node_token)
    assert beat["approved"] is True


def test_enrollment_code_is_single_use(coordinator):
    base, _ = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token="admin-secret")
    code = issued["code"]

    assert enroll_a_child(base, code, "first")[0] == 201
    status, body = enroll_a_child(base, code, "second")
    assert status == 403
    assert "already been used" in body["error"]


def test_bad_code_is_refused(coordinator):
    base, _ = coordinator
    status, body = enroll_a_child(base, "NOPE-NOPE-NOPE")
    assert status == 403
    assert "not valid" in body["error"]


def test_expired_code_is_refused(coordinator):
    base, registry = coordinator
    issued = registry.mint_enrollment_code(ttl_s=-1)  # already expired
    status, body = enroll_a_child(base, issued["code"])
    assert status == 403
    assert "expired" in body["error"]


def test_admin_routes_reject_a_node_token(coordinator):
    """A child must not be able to approve itself."""
    base, _ = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])

    status, _ = call(
        base,
        "POST",
        f"/v1/nodes/{enrolled['nodeId']}/approve",
        {},
        token=enrolled["nodeToken"],
    )
    assert status == 401


def test_minting_a_code_requires_admin(coordinator):
    base, _ = coordinator
    assert call(base, "POST", "/v1/enroll/code", {})[0] == 401
    assert call(base, "POST", "/v1/enroll/code", {}, token="wrong")[0] == 401


def test_revoked_node_loses_its_token(coordinator):
    base, _ = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])
    call(base, "POST", f"/v1/nodes/{enrolled['nodeId']}/approve", {}, token="admin-secret")

    call(base, "POST", f"/v1/nodes/{enrolled['nodeId']}/revoke", {}, token="admin-secret")
    status, body = call(base, "POST", "/v1/heartbeat", {}, token=enrolled["nodeToken"])
    assert status == 401
    assert "revoked" in body["error"]


def test_membership_survives_a_restart(coordinator, tmp_path):
    """A parent that reboots comes back with the same swarm.

    This is what replaces consensus: durability, not quorum.
    """
    base, registry = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])
    call(base, "POST", f"/v1/nodes/{enrolled['nodeId']}/approve", {}, token="admin-secret")

    reloaded = Registry(data_dir=str(tmp_path), org_id="org-test", admin_token="admin-secret")
    node = reloaded.get(enrolled["nodeId"])
    assert node is not None
    assert node.hostname == "child-box"
    # Approval survives; liveness does not, because nothing has beaten to the
    # new process yet.
    assert node.state is NodeState.DOWN
    assert reloaded.authenticate_node(enrolled["nodeToken"]).node_id == enrolled["nodeId"]


def test_state_file_holds_no_live_secrets(coordinator, tmp_path):
    base, _ = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {"note": "x"}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])

    raw = (tmp_path / "coordinator-state.json").read_text(encoding="utf-8")
    assert issued["code"] not in raw
    assert enrolled["nodeToken"] not in raw


def test_load_refuses_with_no_approved_nodes(coordinator):
    """Better a clear refusal than a placement that cannot be honoured."""
    base, registry = coordinator
    for node in registry.nodes():
        registry.pause(node.node_id)
    status, body = call(base, "POST", "/v1/models/load", {"model": "some/model"})
    assert status == 503
    assert "no approved" in body["error"]


def test_unknown_route_is_a_clean_404(coordinator):
    base, _ = coordinator
    status, body = call(base, "GET", "/v1/nope")
    assert status == 404
    assert "no route" in body["error"]


def test_parent_stays_online_without_heartbeating_itself(coordinator):
    """The process serving this request IS the parent.

    Nothing heartbeats to the parent on its own behalf, so ageing it like a
    child made the admin's own machine show as DOWN in its own swarm view a
    few seconds after startup.
    """
    base, registry = coordinator
    parent = next(n for n in registry.nodes() if n.role.value == "parent")

    # Backdate well past DOWN_AFTER_MISSES and sweep.
    parent.last_heartbeat = 0.0
    registry.sweep()

    _, listing = call(base, "GET", "/v1/nodes")
    wire = next(n for n in listing["nodes"] if n["isSelf"])
    assert wire["state"] == NodeState.ONLINE.value
    assert wire["connected"] is True


def test_child_ages_to_down_when_it_stops_beating(coordinator):
    """The exemption must not leak to children."""
    base, registry = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])
    call(base, "POST", f"/v1/nodes/{enrolled['nodeId']}/approve", {}, token="admin-secret")

    registry.get(enrolled["nodeId"]).last_heartbeat = 0.0
    registry.sweep()

    assert registry.get(enrolled["nodeId"]).state is NodeState.DOWN
    _, listing = call(base, "GET", "/v1/nodes")
    child = next(n for n in listing["nodes"] if n["id"] == enrolled["nodeId"])
    assert child["connected"] is False


# --- placing a model by hand -------------------------------------------------
#
# The solver divides layers by memory, which is the right default and wrong
# often enough to matter: a machine on a slow link, a card wanted for something
# else. An admin can say where layers go - but not that some layers go nowhere.


def _two_online_nodes(base, registry):
    """The parent plus one approved child, both taking work."""
    registry.upsert_parent(hostname="parent-box", platform="linux-x64")
    nodes = registry.nodes()
    for node in nodes:
        node.state = NodeState.ONLINE
    return [n.node_id for n in registry.nodes()]


def test_an_admin_can_place_layers_by_hand(coordinator):
    base, registry = coordinator
    ids = _two_online_nodes(base, registry)

    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 36,
            "bytesPerLayer": 1000,
            "assignments": [
                {"nodeId": ids[0], "start": 0, "end": 20},
                {"nodeId": ids[0] if len(ids) == 1 else ids[1], "start": 20, "end": 36},
            ],
        },
        token="admin-secret",
    )
    assert status == 200, body
    assert body["manual"] is True
    assert body["totalLayers"] == 36
    # The registry now holds what was asked for, not what the solver preferred.
    assigned = {n.node_id: [(sp.start, sp.end) for sp in n.spans] for n in registry.nodes()}
    assert (0, 20) in assigned[ids[0]]


def test_a_hand_placement_is_routable(coordinator):
    """The placement has to survive the trip the gateway actually makes.

    Recording the spans is not the deliverable. The gateway reads
    `loadedModel.plan` and builds its chain of hops from `plan.spans` and
    `plan.totalLayers`, and `/v1/models/place` stored a loadedModel with no
    plan at all - so every hand placement produced an EMPTY chain, and the
    gateway reported "no machine is holding any layer of this model" about a
    model it had just been handed. An empty plan is not an error to any of the
    code in between: it reads as a complete cover of a zero-layer model.

    So this asserts on the chain, not on the record.
    """
    from cudawebdc.client.inference_session import chain_from_plan

    base, registry = coordinator
    ids = _two_online_nodes(base, registry)
    second = ids[0] if len(ids) == 1 else ids[1]

    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 36,
            "bytesPerLayer": 1000,
            "assignments": [
                {"nodeId": ids[0], "start": 0, "end": 25},
                {"nodeId": second, "start": 25, "end": 36},
            ],
        },
        token="admin-secret",
    )
    assert status == 200, body

    status, listing = call(base, "GET", "/v1/nodes")
    assert status == 200, listing
    plan = (listing.get("loadedModel") or {}).get("plan") or {}
    assert plan.get("totalLayers") == 36, listing["loadedModel"]

    addresses = {node_id: f"http://{node_id}.test/api/cudawebdc" for node_id in ids}
    hops = chain_from_plan(plan, addresses)
    assert [(h.start, h.end) for h in hops] == [(0, 25), (25, 36)]


def test_a_hand_placement_survives_a_restart(coordinator):
    """A coordinator that restarts must still know who holds what.

    The spans are re-attached to nodes from the persisted plan, so a placement
    stored without one came back as a model that was loaded on every machine
    and assigned to none of them.
    """
    base, registry = coordinator
    ids = _two_online_nodes(base, registry)

    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 36,
            "bytesPerLayer": 1000,
            "assignments": [{"nodeId": ids[0], "start": 0, "end": 36}],
        },
        token="admin-secret",
    )
    assert status == 200, body

    reopened = Registry(data_dir=registry.data_dir, org_id=registry.org_id)
    spans = {n.node_id: [(sp.start, sp.end) for sp in n.spans] for n in reopened.nodes()}
    assert (0, 36) in spans[ids[0]]


def test_a_placement_with_a_hole_is_refused(coordinator):
    base, registry = coordinator
    ids = _two_online_nodes(base, registry)

    # Layers 20-29 belong to nobody. That is not a smaller model, it is one
    # that cannot produce a token, so it is refused rather than recorded.
    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 36,
            "bytesPerLayer": 1000,
            "assignments": [
                {"nodeId": ids[0], "start": 0, "end": 20},
                {"nodeId": ids[0], "start": 30, "end": 36},
            ],
        },
        token="admin-secret",
    )
    assert status == 409, body
    assert "cover every layer" in body["error"]


def test_a_range_outside_the_model_is_refused(coordinator):
    base, registry = coordinator
    ids = _two_online_nodes(base, registry)
    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 36,
            "bytesPerLayer": 1000,
            "assignments": [{"nodeId": ids[0], "start": 0, "end": 99}],
        },
        token="admin-secret",
    )
    assert status == 400, body


def test_layers_cannot_be_given_to_a_machine_that_is_not_a_node(coordinator):
    base, registry = coordinator
    _two_online_nodes(base, registry)
    status, body = call(
        base,
        "POST",
        "/v1/models/place",
        {
            "model": "Qwen/Qwen3-4B",
            "layers": 4,
            "bytesPerLayer": 1000,
            "assignments": [{"nodeId": "someone-elses-box", "start": 0, "end": 4}],
        },
        token="admin-secret",
    )
    assert status == 400, body
    assert "not a node" in body["error"]


def test_a_refused_post_does_not_poison_the_connection(coordinator):
    """An answer given without reading the body must not break the next request.

    The coordinator speaks HTTP/1.1, so connections are reused. `_require_admin`
    answers 401 and returns without touching the body, and those bytes were
    then parsed as the start of the NEXT request - which failed, or on Windows
    aborted the connection outright. It presented as an intermittently flaky
    suite for exactly the admin-rejection tests.
    """
    import http.client
    from urllib.parse import urlparse as _urlparse

    base, _registry = coordinator
    parsed = _urlparse(base)
    conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=10)
    try:
        # Refused, and its body never read by the handler.
        conn.request(
            "POST",
            "/v1/enroll/code",
            body=json.dumps({"ttlSeconds": 900}),
            headers={"Content-Type": "application/json", "Authorization": "Bearer wrong"},
        )
        first = conn.getresponse()
        first.read()
        assert first.status == 401

        # Same connection, straight after.
        conn.request("GET", "/v1/nodes")
        second = conn.getresponse()
        body = second.read()
        assert second.status == 200, f"{second.status}: {body[:200]!r}"
        assert json.loads(body.decode())["nodes"]
    finally:
        conn.close()


def test_network_mode_defaults_to_pair_and_tailscale(coordinator):
    base, _ = coordinator
    assert call(base, "GET", "/v1/network") == (200, {"mode": "pair-tailscale"})
    assert call(base, "GET", "/v1/health")[1]["networkMode"] == "pair-tailscale"


def test_only_an_admin_changes_the_network_mode(coordinator):
    base, _ = coordinator
    status, _ = call(base, "POST", "/v1/network", {"mode": "tailscale"})
    assert status == 401
    status, _ = call(base, "POST", "/v1/network", {"mode": "wifi"}, token="admin-secret")
    assert status == 400
    assert call(base, "POST", "/v1/network", {"mode": "pair"}, token="admin-secret") == (
        200,
        {"mode": "pair"},
    )
    assert call(base, "GET", "/v1/network")[1]["mode"] == "pair"


def test_nodes_learn_the_network_mode_from_their_heartbeat(coordinator):
    """A mode change reaches members on their next beat; nobody re-joins."""
    base, _ = coordinator
    _, issued = call(base, "POST", "/v1/enroll/code", {"kind": "member"}, token="admin-secret")
    _, enrolled = enroll_a_child(base, issued["code"])
    token = enrolled["nodeToken"]

    assert call(base, "POST", "/v1/heartbeat", {}, token=token)[1]["networkMode"] == "pair-tailscale"
    call(base, "POST", "/v1/network", {"mode": "tailscale"}, token="admin-secret")
    assert call(base, "POST", "/v1/heartbeat", {}, token=token)[1]["networkMode"] == "tailscale"


def test_network_mode_survives_a_restart(coordinator, tmp_path):
    base, _ = coordinator
    call(base, "POST", "/v1/network", {"mode": "pair"}, token="admin-secret")
    reloaded = Registry(data_dir=str(tmp_path), org_id="org-test", admin_token="admin-secret")
    assert reloaded.network_mode() == "pair"
