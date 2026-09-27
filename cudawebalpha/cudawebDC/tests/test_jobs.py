"""Sharded batch jobs on the coordinator - Omniverse shared computation.

Driven over HTTP against a real coordinator, because the trust rules (admin
token to create, approved node token to claim, only the holder may report)
live in the service, not only in the JobBoard.
"""
import time

import pytest

from cudawebdc.coordinator import jobs as jobs_module
from cudawebdc.coordinator.jobs import JobBoard
from test_coordinator import call, coordinator, enroll_a_child  # noqa: F401 - fixture

ADMIN = "admin-secret"
SCRIPT = "import os\nprint('shard', os.environ.get('CUDAWEB_SHARD_INDEX'))\n"


def approved_node(base, hostname):
    _, issued = call(base, "POST", "/v1/enroll/code", {"note": hostname}, token=ADMIN)
    _, joined = enroll_a_child(base, issued["code"], hostname=hostname)
    call(base, "POST", f"/v1/nodes/{joined['nodeId']}/approve", {}, token=ADMIN)
    return joined["nodeId"], joined["nodeToken"]


def create(base, **body):
    payload = {"name": "sdg", "script": SCRIPT, "shards": 2}
    payload.update(body)
    return call(base, "POST", "/v1/jobs", payload, token=ADMIN)


def test_only_the_admin_creates_and_lists(coordinator):
    base, _ = coordinator
    assert call(base, "POST", "/v1/jobs", {"script": SCRIPT})[0] == 401
    assert call(base, "GET", "/v1/jobs")[0] == 401
    _, node_token = approved_node(base, "worker-a")
    assert call(base, "POST", "/v1/jobs", {"script": SCRIPT}, token=node_token)[0] == 401
    status, body = create(base)
    assert status == 200 and body["job"]["status"] == "queued"
    assert "script" not in body["job"]                     # listings never carry the code
    assert call(base, "GET", "/v1/jobs", token=ADMIN)[1]["jobs"][0]["id"] == body["job"]["id"]


def test_bad_jobs_are_refused(coordinator):
    base, _ = coordinator
    assert create(base, script="")[0] == 400
    assert create(base, shards=0)[0] == 400
    assert create(base, shards=10_000)[0] == 400
    assert create(base, args="--not-a-list")[0] == 400


def test_pending_node_gets_no_work(coordinator):
    base, _ = coordinator
    create(base)
    _, issued = call(base, "POST", "/v1/enroll/code", {}, token=ADMIN)
    _, joined = enroll_a_child(base, issued["code"], hostname="unapproved")   # node code -> PENDING
    status, body = call(base, "POST", "/v1/jobs/claim", {}, token=joined["nodeToken"])
    assert status == 401 and "pending" in body["error"]
    assert call(base, "POST", "/v1/jobs/claim", {}, token="forged")[0] == 401


def test_shards_are_shared_out_and_the_job_completes(coordinator):
    base, _ = coordinator
    job_id = create(base, shards=2)[1]["job"]["id"]
    _, tok_a = approved_node(base, "worker-a")
    _, tok_b = approved_node(base, "worker-b")

    work_a = call(base, "POST", "/v1/jobs/claim", {}, token=tok_a)[1]["work"]
    work_b = call(base, "POST", "/v1/jobs/claim", {}, token=tok_b)[1]["work"]
    assert {work_a["shard"], work_b["shard"]} == {0, 1}
    assert work_a["numShards"] == 2 and work_a["script"] == SCRIPT
    assert call(base, "POST", "/v1/jobs/claim", {}, token=tok_a)[1]["work"] is None

    # Only the holder may report on a shard.
    stolen = call(base, "POST", f"/v1/jobs/{job_id}/shards/{work_b['shard']}", {"state": "done"}, token=tok_a)[1]
    assert stolen["cancel"] is True

    for tok, work in ((tok_a, work_a), (tok_b, work_b)):
        reply = call(base, "POST", f"/v1/jobs/{job_id}/shards/{work['shard']}",
                     {"state": "done", "exitCode": 0, "outputFiles": 10, "outputBytes": 2048,
                      "outputPath": "/data/out"}, token=tok)[1]
        assert reply["cancel"] is False
    job = call(base, "GET", f"/v1/jobs/{job_id}", token=ADMIN)[1]["job"]
    assert job["status"] == "done"
    assert {s["hostname"] for s in job["shards"]} == {"worker-a", "worker-b"}
    assert job["script"] == SCRIPT                          # the single-job view does


def test_cancel_stops_pending_and_tells_running_shards(coordinator):
    base, _ = coordinator
    job_id = create(base, shards=3)[1]["job"]["id"]
    _, tok = approved_node(base, "worker-a")
    work = call(base, "POST", "/v1/jobs/claim", {}, token=tok)[1]["work"]
    call(base, "POST", f"/v1/jobs/{job_id}/shards/{work['shard']}", {"state": "running"}, token=tok)

    job = call(base, "POST", f"/v1/jobs/{job_id}/cancel", {}, token=ADMIN)[1]["job"]
    assert job["counts"]["cancelled"] == 2 and job["counts"]["running"] == 1
    reply = call(base, "POST", f"/v1/jobs/{job_id}/shards/{work['shard']}", {"state": "running"}, token=tok)[1]
    assert reply["cancel"] is True
    assert call(base, "POST", "/v1/jobs/claim", {}, token=tok)[1]["work"] is None


def test_targeted_job_is_only_offered_to_its_nodes(coordinator):
    base, _ = coordinator
    id_a, tok_a = approved_node(base, "worker-a")
    _, tok_b = approved_node(base, "worker-b")
    create(base, shards=1, nodes=[id_a])
    assert call(base, "POST", "/v1/jobs/claim", {}, token=tok_b)[1]["work"] is None
    assert call(base, "POST", "/v1/jobs/claim", {}, token=tok_a)[1]["work"]["shard"] == 0


def test_a_silent_shard_is_requeued_then_failed(tmp_path, monkeypatch):
    board = JobBoard(str(tmp_path))
    job = board.create({"script": SCRIPT, "shards": 1})
    clock = [1000.0]
    monkeypatch.setattr(jobs_module, "_now", lambda: clock[0])
    for attempt in range(1, jobs_module.MAX_ATTEMPTS + 1):
        work = board.claim("node-x", "flaky-box")
        assert work is not None, f"attempt {attempt} should get the shard back"
        clock[0] += jobs_module.LEASE_S + 1
        board.list()                                       # expiry runs on read
    shard = board.get(job["id"])["shards"][0]
    assert shard["state"] == "failed" and "attempts" in shard["message"]
    assert board.claim("node-x", "flaky-box") is None


def test_jobs_survive_a_coordinator_restart(tmp_path):
    board = JobBoard(str(tmp_path))
    job = board.create({"name": "persisted", "script": SCRIPT, "shards": 4})
    board.claim("node-x", "box")
    again = JobBoard(str(tmp_path))
    restored = again.get(job["id"])
    assert restored["name"] == "persisted" and restored["counts"]["claimed"] == 1


def test_a_shard_stopped_by_cancel_is_recorded_as_cancelled(coordinator):
    base, _ = coordinator
    job_id = create(base, shards=1)[1]["job"]["id"]
    _, tok = approved_node(base, "worker-a")
    call(base, "POST", "/v1/jobs/claim", {}, token=tok)
    call(base, "POST", f"/v1/jobs/{job_id}/cancel", {}, token=ADMIN)
    call(base, "POST", f"/v1/jobs/{job_id}/shards/0", {"state": "failed", "exitCode": 1}, token=tok)
    job = call(base, "GET", f"/v1/jobs/{job_id}", token=ADMIN)[1]["job"]
    assert job["shards"][0]["state"] == "cancelled" and job["status"] == "cancelled"
