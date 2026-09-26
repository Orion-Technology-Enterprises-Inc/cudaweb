"""
cudawebdc.net_address

Which address should this node advertise to its peers?

DESIGN POSTURE
--------------
The cluster is now expected to span sites, with the overlay as the primary
transport and the LAN as the fallback. That does NOT mean building NAT
traversal, relays or hole punching - ../05 section 1 rules those out
explicitly, and section 7 already names the supported answer:

    "all nodes on one L3-reachable network, whether that is a LAN or the
     customer's own VPN/SD-WAN"

A managed overlay (WireGuard, Tailscale, an SD-WAN) makes every node
L3-reachable from every other node no matter where it sits, with no inbound
port exposed to the internet and no change to enrollment, mutual auth or the
coordinator's consistent view. So cudawebDC does not implement a VPN. It
detects one, prefers it, and says so.

WHAT THIS DOES NOT FIX
----------------------
Reachability is not throughput. Activations cross the network on every forward
pass (see client/sequential_autograd.py), so a 50 ms inter-site link costs
~50 ms per hop per token regardless of how the packets get there. The placement
solver already accounts for this - ../05 section 7 notes it "will keep whole
models on one side rather than straddling, unless VRAM forces otherwise". An
overlay makes multi-site clusters possible and safe; it does not make wide-area
inference fast, and nothing here should be read as claiming otherwise.
"""
from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass
from typing import Iterable, Optional

# Overlay networks announce themselves by address range far more reliably than
# by interface name, which varies per platform and per client version.
#
#   100.64.0.0/10   RFC 6598 carrier-grade NAT space. Tailscale hands out
#                   100.x addresses from it, and it is the strongest single
#                   signal that a machine is on a managed overlay.
#   10.0.0.0/8      Common WireGuard convention. Also ordinary corporate LAN,
#                   so on its own it is weaker evidence - it only counts when
#                   the interface name also looks like a tunnel.
OVERLAY_RANGES = (ipaddress.ip_network("100.64.0.0/10"),)
TUNNEL_HINTS = ("wg", "tailscale", "ts", "tun", "utun", "wireguard", "zt", "nebula")

# Bridges that exist on the host but reach nobody else's machine. docker0
# (172.17.0.1) is the one that matters: DGX OS runs Docker out of the box, the
# address is private, and advertised to a Windows peer it is unreachable.
# Ranked below every real LAN address rather than dropped.
VIRTUAL_PREFIXES = ("docker", "br-", "virbr", "veth", "cni", "flannel", "podman",
                    "lxc", "lxd", "vmnet", "vboxnet", "vethernet")


@dataclass(frozen=True)
class Address:
    ip: str
    kind: str          # 'overlay' | 'lan' | 'virtual' | 'link-local' | 'loopback'
    interface: str = ""
    reason: str = ""

    @property
    def is_overlay(self) -> bool:
        return self.kind == "overlay"


def _candidate_addresses() -> Iterable[tuple[str, str]]:
    """(ip, interface_name) for every IPv4 address on this host.

    psutil gives interface names, which the tunnel-name heuristic needs. It is
    already a dependency of the client runtime. Without it the scan still works
    from the hostname lookup, just with no interface names to reason about.
    """
    try:
        import psutil

        for name, addrs in psutil.net_if_addrs().items():
            for addr in addrs:
                if getattr(addr, "family", None) == socket.AF_INET and addr.address:
                    yield addr.address, name
        return
    except Exception:
        pass

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            yield info[4][0], ""
    except socket.gaierror:
        return


def _classify(ip: str, interface: str) -> Optional[Address]:
    try:
        parsed = ipaddress.ip_address(ip)
    except ValueError:
        return None

    if parsed.is_loopback:
        return Address(ip, "loopback", interface, "loopback")

    # 169.254.0.0/16 is what Windows assigns when DHCP fails. It routes
    # nowhere, and advertising one makes a node look enrolled while being
    # unreachable - which is worse than not advertising at all. Ranked below
    # every real address rather than dropped, so a machine with nothing else
    # still reports something a human can recognise as broken.
    if parsed.is_link_local:
        return Address(ip, "link-local", interface, "APIPA / link-local, not routable")

    for network in OVERLAY_RANGES:
        if parsed in network:
            return Address(ip, "overlay", interface, f"in {network} (managed overlay range)")

    lowered = interface.lower()
    if any(hint in lowered for hint in TUNNEL_HINTS) and parsed.is_private:
        return Address(ip, "overlay", interface, f"interface {interface!r} looks like a tunnel")

    if lowered.startswith(VIRTUAL_PREFIXES):
        return Address(ip, "virtual", interface, f"virtual bridge {interface!r}, not reachable by peers")

    if parsed.is_private:
        return Address(ip, "lan", interface, "private address on a local interface")

    # A globally routable address on the host itself is unusual outside a
    # datacentre, and advertising it would expose the node directly to the
    # internet. Treated as LAN so the overlay is still preferred over it.
    return Address(ip, "lan", interface, "globally routable address on this host")


def list_addresses() -> list[Address]:
    """Every usable address, overlay first, then LAN, loopback last."""
    found = []
    for ip, interface in _candidate_addresses():
        classified = _classify(ip, interface)
        if classified:
            found.append(classified)

    order = {"overlay": 0, "lan": 1, "virtual": 2, "link-local": 3, "loopback": 4}
    # Deduplicate on ip; the same address can appear on more than one alias.
    unique = {addr.ip: addr for addr in found}
    return sorted(unique.values(), key=lambda a: order.get(a.kind, 4))


def preferred_address(allow_loopback: bool = False) -> Optional[Address]:
    """The address peers should use to reach this node.

    Overlay wins when present, which is what makes the cluster work across
    sites. LAN is the fallback, so a single-site cluster behaves exactly as it
    did before - no overlay installed means nothing changes.
    """
    for addr in list_addresses():
        if addr.kind in ("loopback", "link-local") and not allow_loopback:
            continue
        return addr
    return None


def data_address(port: int, allow_loopback: bool = False) -> Optional[str]:
    """`host:port` to advertise as this node's data plane, or None."""
    addr = preferred_address(allow_loopback=allow_loopback)
    return f"{addr.ip}:{port}" if addr else None
