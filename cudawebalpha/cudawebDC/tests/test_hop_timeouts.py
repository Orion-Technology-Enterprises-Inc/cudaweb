"""What a slow machine looks like from the gateway.

`TimeoutError: timed out`, typed `internal_error`, was what an image request
produced. Both halves were wrong: it is not internal, and the message named
neither the machine that ran out of time nor the layers nobody finished.

Two causes, and this covers both.
"""
from __future__ import annotations

import json
import threading
import urllib.error

import pytest

torch = pytest.importorskip("torch")

from cudawebdc.client.inference_session import (  # noqa: E402
    DEFAULT_TIMEOUT_S,
    PREFILL_TIMEOUT_S,
    Hop,
    InferenceSession,
    SwarmError,
)


def _session():
    return InferenceSession(
        model_id="Qwen/Qwen3-4B",
        hops=[Hop(node_id="parent", address="http://127.0.0.1:9/api/cudawebdc", start=25, end=36)],
    )


def test_a_bare_socket_timeout_names_the_node(monkeypatch):
    """urlopen raises a BARE TimeoutError when the READ runs out of time.

    Only HTTPError and URLError were caught, so this fell past every handler,
    past the gateway's SwarmError branch, and out of its catch-all as a 500.
    """
    def slow(*_args, **_kwargs):
        raise TimeoutError("timed out")

    monkeypatch.setattr(
        "cudawebdc.client.inference_session.urlrequest.urlopen", slow, raising=True
    )

    with pytest.raises(SwarmError) as caught:
        _session().step(torch.zeros(1, 1, 8))

    message = str(caught.value)
    assert "parent" in message
    assert "25-36" in message


def test_a_timeout_wrapped_in_a_urlerror_is_also_a_swarm_error(monkeypatch):
    """The same story, when the deadline lands during the connect instead."""
    def slow(*_args, **_kwargs):
        raise urllib.error.URLError(TimeoutError("timed out"))

    monkeypatch.setattr(
        "cudawebdc.client.inference_session.urlrequest.urlopen", slow, raising=True
    )

    with pytest.raises(SwarmError) as caught:
        _session().step(torch.zeros(1, 1, 8))

    assert "parent" in str(caught.value)


def test_prefill_gets_a_longer_deadline_than_a_decode_step(monkeypatch):
    """A prompt is not the same size of job as one token, and cannot share its deadline.

    One image at Qwen2.5-VL's resolution is over a thousand tokens before the
    question starts. Running that through a span - part of it on the CPU - takes
    minutes, and the two-minute decode deadline cut it off every time.
    """
    seen = []

    def record(_request, timeout=None):
        seen.append(timeout)
        raise TimeoutError("timed out")

    monkeypatch.setattr(
        "cudawebdc.client.inference_session.urlrequest.urlopen", record, raising=True
    )

    session = _session()
    with pytest.raises(SwarmError):
        session.step(torch.zeros(1, 1, 8))       # decode: one token
    with pytest.raises(SwarmError):
        session.step(torch.zeros(1, 1200, 8))    # prefill: a prompt with an image in it

    assert seen == [DEFAULT_TIMEOUT_S, PREFILL_TIMEOUT_S]
    assert PREFILL_TIMEOUT_S > DEFAULT_TIMEOUT_S
