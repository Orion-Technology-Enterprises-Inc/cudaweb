"""
cudawebdc.server.reachability

Am I actually reachable by my peers?

Verifies inbound connectivity on the data plane port after enrollment and
re-verifies after network changes, so a node behind a firewall rule fails
loudly at join time instead of silently poisoning routes later. Reports
wired vs wireless, which the placement solver uses to keep Wi-Fi nodes out
of the middle of routes.

Design reference: ../10 section 2, ../05 section 5

WHAT THIS CAN AND CANNOT PROVE
------------------------------
A node cannot confirm its own inbound reachability unaided - that needs a
second party to dial it. What it can establish cheaply is that the address it
is about to advertise is one it could actually accept connections on:

    bindable      the advertised IP belongs to a live interface on this host
    connectable   a socket opened to that IP:port from this host completes

That catches the failures that actually happen at join time: an address on the
wrong interface, one left over from a previous network, an APIPA address from a
failed DHCP lease, or a local firewall blocking the port. It cannot see an
upstream firewall or a NAT between two sites; only a peer dialling in can prove
that, so `usable` is deliberately named for "safe to advertise" rather than
"confirmed reachable".
"""
from __future__ import annotations

import socket
from dataclasses import dataclass
from typing import Optional

from ..net_address import Address, list_addresses, preferred_address

DEFAULT_TIMEOUT = 3.0


@dataclass(frozen=True)
class Reachability:
    address: str                  # host:port that was checked
    bindable: bool                # the IP is on a live local interface
    connectable: bool             # a socket to it completes from here
    kind: str                     # 'overlay' | 'lan' | 'link-local' | 'loopback' | 'unknown'
    link: str                     # 'wired' | 'wireless' | 'unknown'
    detail: str = ""

    @property
    def usable(self) -> bool:
        """Safe to advertise: bound, accepting connections, and a real network."""
        return self.bindable and self.connectable and self.kind in ("overlay", "lan")

    @property
    def spans_sites(self) -> bool:
        """Peers on other networks can plausibly reach this node."""
        return self.usable and self.kind == "overlay"


def _split(address: str) -> tuple[str, int]:
    host, _, port = address.rpartition(":")
    return host, int(port or 0)


def _can_bind(host: str) -> tuple[bool, str]:
    """Could we serve on this address?

    Binds port 0 on the same host, which proves the interface exists and is up
    without colliding with a data plane that may already hold the real port.
    """
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.bind((host, 0))
        return True, ""
    except OSError as exc:
        return False, f"cannot bind {host}: {exc}"
    finally:
        probe.close()


def _can_connect(host: str, port: int, timeout: float) -> tuple[bool, str]:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True, ""
    except OSError as exc:
        return False, f"cannot connect to {host}:{port}: {exc}"


def _link_kind(interface: str) -> str:
    """Wired or wireless, for the placement solver's route preferences.

    A Wi-Fi node makes a poor middle of a pipeline: its latency variance lands
    on every token that crosses it, not only on the hop that owns it.
    """
    lowered = (interface or "").lower()
    if any(hint in lowered for hint in ("wi-fi", "wifi", "wlan", "wireless", "802.11")):
        return "wireless"
    if any(hint in lowered for hint in ("ethernet", "eth", "en0", "lan")):
        return "wired"
    return "unknown"


def check(
    address: Optional[str] = None,
    port: Optional[int] = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Reachability:
    """Check the address this node intends to advertise.

    With no address given, the overlay-first choice from `net_address` is used -
    the same one enrollment advertises, so this verifies what peers will
    actually be told rather than some other address that happens to work.
    """
    if address:
        host, resolved_port = _split(address)
        chosen: Optional[Address] = next((a for a in list_addresses() if a.ip == host), None)
    else:
        chosen = preferred_address()
        if chosen is None:
            return Reachability("", False, False, "unknown", "unknown", "no usable local address found")
        host, resolved_port = chosen.ip, int(port or 0)

    target = f"{host}:{resolved_port}"
    kind = chosen.kind if chosen else "unknown"
    link = _link_kind(chosen.interface if chosen else "")

    bindable, bind_detail = _can_bind(host)
    if not bindable:
        return Reachability(target, False, False, kind, link, bind_detail)

    if not resolved_port:
        return Reachability(target, True, False, kind, link, "no data plane port to check yet")

    connectable, connect_detail = _can_connect(host, resolved_port, timeout)

    if not connectable:
        detail = connect_detail
    elif kind == "overlay":
        detail = "reachable over the overlay, so peers on other networks can reach this node"
    elif kind == "lan":
        detail = "reachable on the local network only; peers on other networks will not reach this node"
    else:
        detail = f"reachable, but on a {kind} address that peers should not be given"

    return Reachability(target, True, connectable, kind, link, detail)
