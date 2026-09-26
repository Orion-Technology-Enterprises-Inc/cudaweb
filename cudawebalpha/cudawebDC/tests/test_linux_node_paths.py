"""Two ways a Linux node used to be enrolled but useless.

1. model_store fell back to %APPDATA% on every platform, so a Linux block
   server never found a model under ~/.config/cudaweb/models/downloaded.
2. net_address ranked docker0 (172.17.0.1) alongside the real LAN adapter,
   so a Linux node running Docker - DGX OS does by default - could advertise
   an address no peer can reach.
"""
import os
import sys

from cudawebdc import model_store, net_address


def test_linux_model_roots_include_electron_user_data(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delenv("CUDAWEB_MODEL_ROOTS", raising=False)
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))

    roots = model_store.model_roots()

    assert os.path.join(str(tmp_path / "config"), "cudaweb", "models", "downloaded") in roots
    assert not any("Roaming" in r for r in roots)


def test_linux_model_resolves_from_config_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.delenv("CUDAWEB_MODEL_ROOTS", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    model_dir = tmp_path / "cudaweb" / "models" / "downloaded" / "Qwen" / "Qwen3-4B"
    model_dir.mkdir(parents=True)
    (model_dir / "config.json").write_text("{}")
    (model_dir / "model.safetensors").write_bytes(b"")

    assert model_store.resolve_model_path("Qwen/Qwen3-4B") == str(model_dir)


def test_docker_bridge_ranks_below_lan(monkeypatch):
    monkeypatch.setattr(
        net_address,
        "_candidate_addresses",
        lambda: [("172.17.0.1", "docker0"), ("10.1.2.3", "br-0a1b"), ("192.168.1.40", "enP7s7")],
    )
    assert net_address.preferred_address().ip == "192.168.1.40"


def test_overlay_still_wins(monkeypatch):
    monkeypatch.setattr(
        net_address,
        "_candidate_addresses",
        lambda: [("172.17.0.1", "docker0"), ("192.168.1.40", "eth0"), ("100.90.1.2", "tailscale0")],
    )
    assert net_address.preferred_address().ip == "100.90.1.2"
