"""What the worker says about itself before it can do anything.

The failure these guard against is one message: "the block server on this
machine is not answering". It was true, and it was true for forty seconds
after a perfectly healthy start, because the process imported torch and
initialised CUDA BEFORE it bound its port. A caller in that window cannot tell
a machine that is warming up from one whose runtime never installed, and those
need opposite responses - wait, versus go and look at that machine.

So: the socket is open immediately, health answers immediately, and health
says which of the two it is.
"""
from __future__ import annotations

import http.client
import json
import threading

import pytest

from cudawebdc.server.handler import make_worker_server


class StubBackend:
    """A backend whose device probe is the expensive thing, made observable."""

    def __init__(self, device=None):
        self._device = device
        self.probes = 0

    def device(self):
        self.probes += 1
        self._device = self._device or "cuda"
        return self._device

    def device_if_known(self):
        return self._device

    def loaded_spans(self):
        return []


@pytest.fixture
def worker():
    backend = StubBackend()
    state = {"ready": False, "stage": "loading the Python runtime", "error": None}
    server = make_worker_server(
        backend, host="127.0.0.1", port=0, readiness=lambda: dict(state)
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[:2]
    try:
        yield f"{host}:{port}", backend, state
    finally:
        server.shutdown()
        server.server_close()


def _get(address, path, connection=None):
    conn = connection or http.client.HTTPConnection(address, timeout=5)
    conn.request("GET", path)
    response = conn.getresponse()
    body = json.loads(response.read().decode("utf-8"))
    if connection is None:
        conn.close()
    return response.status, body


def test_health_answers_while_the_runtime_is_still_loading(worker):
    address, backend, _state = worker

    status, body = _get(address, "/v1/blocks/health")

    assert status == 200
    # Answering at all is the point: "starting" is a thing a caller can wait
    # for, a refused connection is not.
    assert body["ready"] is False
    assert "runtime" in body["stage"]


def test_health_does_not_pay_for_the_device_probe(worker):
    """The one endpoint that says "I am up" must not be the slowest one.

    backend.device() imports torch. Health called it, so the check that was
    supposed to distinguish starting from dead took as long as starting.
    """
    address, backend, _state = worker

    _get(address, "/v1/blocks/health")

    assert backend.probes == 0
    assert _get(address, "/v1/blocks/health")[1]["device"] == "probing"


def test_health_reports_a_runtime_that_never_came_up(worker):
    """A broken runtime is a different fault from a missing process.

    The worker keeps answering rather than exiting, precisely so that this can
    be read from another machine instead of inferred from a refused connection.
    """
    address, _backend, state = worker
    state.update(
        {"ready": False, "stage": "the Python runtime did not come up", "error": "ImportError: x"}
    )

    _status, body = _get(address, "/v1/blocks/health")

    assert body["ready"] is False
    assert body["error"] == "ImportError: x"


def test_a_refused_post_does_not_poison_the_connection(worker):
    """The keep-alive bug, for the third service it turned up in.

    This speaks HTTP/1.1 and the Next proxy in front of it reuses connections.
    A handler that answers without reading the request body leaves those bytes
    in the socket, and the NEXT request on that connection is parsed from a
    fragment of the previous one's JSON. urllib cannot see this - it opens a
    fresh connection per request - so this uses one connection deliberately.
    """
    address, _backend, _state = worker
    conn = http.client.HTTPConnection(address, timeout=5)

    conn.request(
        "POST",
        "/v1/blocks/nonsense",
        body=json.dumps({"model": "Qwen/Qwen3-4B", "start": 0, "end": 36}),
        headers={"Content-Type": "application/json"},
    )
    first = conn.getresponse()
    first.read()
    assert first.status == 404

    # Same connection. Before the drain, this parsed the leftover JSON as a
    # request line.
    status, body = _get(address, "/v1/blocks/health", connection=conn)
    assert status == 200
    assert body["ok"] is True
    conn.close()
