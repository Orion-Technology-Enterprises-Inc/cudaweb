"""
cudawebdc.coordinator.jobs

Sharded batch jobs for the cluster - Omniverse "shared computation".

Omniverse renders a viewport on one GPU; it does not split one scene across
machines. What shares well is batch work: Replicator synthetic data
generation, headless Isaac Sim / Isaac Lab runs. A job here is one Python
script run N times, once per shard, each shard on whichever consenting node
claims it. The script learns its slice from its arguments and environment
(--shard i --num-shards N --output DIR; CUDAWEB_SHARD_INDEX, ...).

TRUST, WHICH IS THE WHOLE DESIGN
--------------------------------
Running a job runs someone else's Python on a machine. So:
  - creating, listing and cancelling jobs needs the coordinator's ADMIN token -
    only the organization admin's machine holds it;
  - claiming and reporting needs a NODE token - only machines this
    coordinator enrolled and an admin approved; PENDING, PAUSED and REVOKED
    nodes get nothing;
  - a node claims ONLY when its owner switched "accept Omniverse jobs" on in
    that machine's app (off by default). Nothing is pushed: a node pulls work
    from the coordinator it joined, which also keeps NAT out of the picture.

LEASES
------
A claimed shard must report at least every LEASE_S seconds. One that goes
quiet - machine off, app closed, crash - returns to the queue, up to
MAX_ATTEMPTS, so one lost machine does not strand a job.

Standard library only, like the rest of the coordinator.
"""

from __future__ import annotations

import json
import os
import secrets
import tempfile
import threading
import time
from typing import Any, Optional

JOBS_FILENAME = "jobs.json"
LEASE_S = 180
MAX_ATTEMPTS = 3
MAX_SCRIPT_BYTES = 256 * 1024
MAX_SHARDS = 256
MAX_JOBS_KEPT = 200

SHARD_STATES = ("pending", "claimed", "running", "done", "failed", "cancelled")
FINAL_SHARD_STATES = ("done", "failed", "cancelled")


class JobError(ValueError):
    """A request the job board refuses; safe to show the caller."""


def _now() -> float:
    return time.time()


class JobBoard:
    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        self._lock = threading.RLock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._load()

    # --- persistence ------------------------------------------------------

    @property
    def _path(self) -> str:
        return os.path.join(self.data_dir, JOBS_FILENAME)

    def _load(self) -> None:
        try:
            with open(self._path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            self._jobs = {j["id"]: j for j in data.get("jobs", []) if isinstance(j, dict) and "id" in j}
        except (OSError, ValueError):
            self._jobs = {}

    def _save(self) -> None:
        os.makedirs(self.data_dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.data_dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump({"version": 1, "jobs": list(self._jobs.values())}, fh)
            os.replace(tmp, self._path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    # --- admin side -------------------------------------------------------

    def create(self, body: dict[str, Any]) -> dict[str, Any]:
        name = str(body.get("name") or "").strip()[:80] or "Omniverse job"
        script = body.get("script")
        if not isinstance(script, str) or not script.strip():
            raise JobError("script is required: the Python the Isaac Sim of each node will run")
        if len(script.encode("utf-8")) > MAX_SCRIPT_BYTES:
            raise JobError(f"script is larger than {MAX_SCRIPT_BYTES // 1024} KB")
        try:
            # Not `or 1`: 0 is a request to refuse, not to default.
            shards = int(body["shards"]) if body.get("shards") is not None else 1
        except (TypeError, ValueError) as exc:
            raise JobError("shards must be a whole number") from exc
        if not 1 <= shards <= MAX_SHARDS:
            raise JobError(f"shards must be between 1 and {MAX_SHARDS}")
        args = body.get("args") or []
        if not isinstance(args, list) or not all(isinstance(a, str) and len(a) < 500 for a in args) or len(args) > 40:
            raise JobError("args must be a list of up to 40 short strings")
        targets = body.get("nodes")
        if targets is not None and (not isinstance(targets, list) or not all(isinstance(n, str) for n in targets)):
            raise JobError("nodes must be a list of node ids, or omitted for any consenting node")

        job_id = "job_" + secrets.token_hex(5)
        now = _now()
        job = {
            "id": job_id,
            "name": name,
            "kind": "isaac-sim-script",
            "script": script,
            "args": args,
            "nodes": targets or None,
            "createdAt": now,
            "cancelled": False,
            "shards": [
                {
                    "index": i,
                    "state": "pending",
                    "nodeId": None,
                    "hostname": None,
                    "attempts": 0,
                    "claimedAt": None,
                    "reportedAt": None,
                    "finishedAt": None,
                    "exitCode": None,
                    "message": None,
                    "outputPath": None,
                    "outputBytes": None,
                    "outputFiles": None,
                }
                for i in range(shards)
            ],
        }
        with self._lock:
            self._jobs[job_id] = job
            self._trim()
            self._save()
        return self.describe(job, include_script=False)

    def _trim(self) -> None:
        if len(self._jobs) <= MAX_JOBS_KEPT:
            return
        finished = sorted(
            (j for j in self._jobs.values() if self.status(j) in ("done", "failed", "cancelled")),
            key=lambda j: j["createdAt"],
        )
        for job in finished[: len(self._jobs) - MAX_JOBS_KEPT]:
            del self._jobs[job["id"]]

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._get(job_id)
            job["cancelled"] = True
            for shard in job["shards"]:
                if shard["state"] == "pending":
                    shard["state"] = "cancelled"
                    shard["finishedAt"] = _now()
            # Claimed/running shards are told on their next report.
            self._save()
            return self.describe(job, include_script=False)

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            self._expire_leases()
            return [self.describe(j, include_script=False)
                    for j in sorted(self._jobs.values(), key=lambda j: -j["createdAt"])]

    def get(self, job_id: str, include_script: bool = True) -> dict[str, Any]:
        with self._lock:
            self._expire_leases()
            return self.describe(self._get(job_id), include_script=include_script)

    def _get(self, job_id: str) -> dict[str, Any]:
        job = self._jobs.get(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    # --- node side --------------------------------------------------------

    def claim(self, node_id: str, hostname: str) -> Optional[dict[str, Any]]:
        """The next pending shard this node may run, or None."""
        with self._lock:
            self._expire_leases()
            for job in sorted(self._jobs.values(), key=lambda j: j["createdAt"]):
                if job["cancelled"]:
                    continue
                if job["nodes"] and node_id not in job["nodes"]:
                    continue
                for shard in job["shards"]:
                    if shard["state"] != "pending":
                        continue
                    now = _now()
                    shard.update(state="claimed", nodeId=node_id, hostname=hostname,
                                 claimedAt=now, reportedAt=now, attempts=shard["attempts"] + 1,
                                 message=None, exitCode=None)
                    self._save()
                    return {
                        "jobId": job["id"],
                        "name": job["name"],
                        "kind": job["kind"],
                        "script": job["script"],
                        "args": job["args"],
                        "shard": shard["index"],
                        "numShards": len(job["shards"]),
                        "leaseS": LEASE_S,
                    }
            return None

    def report(self, node_id: str, job_id: str, index: int, body: dict[str, Any]) -> dict[str, Any]:
        """Progress or a result for a shard this node holds. Returns {cancel}."""
        state = str(body.get("state") or "running")
        if state not in ("running", "done", "failed"):
            raise JobError("state must be running, done or failed")
        with self._lock:
            job = self._get(job_id)
            if not 0 <= index < len(job["shards"]):
                raise KeyError(f"{job_id}/{index}")
            shard = job["shards"][index]
            if shard["nodeId"] != node_id or shard["state"] in FINAL_SHARD_STATES:
                # Reassigned after its lease ran out, or already finished:
                # this node must stop, and must not overwrite the record.
                return {"cancel": True, "reason": "this shard is no longer assigned to this machine"}
            now = _now()
            shard["reportedAt"] = now
            # A shard stopped because the job was cancelled exits non-zero;
            # record it as cancelled, which is what happened, not failed.
            shard["state"] = "cancelled" if (job["cancelled"] and state == "failed") else state
            for key in ("message", "outputPath"):
                if body.get(key) is not None:
                    shard[key] = str(body[key])[:1000]
            for key in ("exitCode", "outputBytes", "outputFiles"):
                if isinstance(body.get(key), (int, float)):
                    shard[key] = body[key]
            if shard["state"] in FINAL_SHARD_STATES:
                shard["finishedAt"] = now
            self._save()
            return {"cancel": bool(job["cancelled"]) and state == "running"}

    def _expire_leases(self) -> None:
        now = _now()
        changed = False
        for job in self._jobs.values():
            for shard in job["shards"]:
                if shard["state"] in ("claimed", "running") and now - (shard["reportedAt"] or 0) > LEASE_S:
                    changed = True
                    if job["cancelled"]:
                        shard["state"] = "cancelled"
                    elif shard["attempts"] >= MAX_ATTEMPTS:
                        shard["state"] = "failed"
                        shard["message"] = f"no report for {LEASE_S}s after {shard['attempts']} attempts"
                    else:
                        shard["state"] = "pending"
                        shard["message"] = f"{shard['hostname']} stopped reporting; requeued"
                        shard["nodeId"] = None
                    shard["finishedAt"] = now if shard["state"] != "pending" else None
        if changed:
            self._save()

    # --- description ------------------------------------------------------

    @staticmethod
    def status(job: dict[str, Any]) -> str:
        states = [s["state"] for s in job["shards"]]
        if all(s == "done" for s in states):
            return "done"
        if job["cancelled"] and all(s in FINAL_SHARD_STATES for s in states):
            return "cancelled"
        if all(s in FINAL_SHARD_STATES for s in states):
            return "failed" if any(s == "failed" for s in states) else "done"
        if any(s in ("claimed", "running", "done") for s in states):
            return "running"
        return "queued"

    def describe(self, job: dict[str, Any], include_script: bool) -> dict[str, Any]:
        out = {k: v for k, v in job.items() if k != "script"}
        out["status"] = self.status(job)
        counts: dict[str, int] = {s: 0 for s in SHARD_STATES}
        for shard in job["shards"]:
            counts[shard["state"]] = counts.get(shard["state"], 0) + 1
        out["counts"] = counts
        out["scriptBytes"] = len(job["script"].encode("utf-8"))
        if include_script:
            out["script"] = job["script"]
        return out
