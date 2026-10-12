"""
cudawebdc.engine_access

Who may ask an engine node for a completion, and which Apple machines may be
nodes at all. Pure functions, no I/O: the coordinator, the tests, the stand-in
Mac (tests/fixtures) and alphaweb's engine route all apply the same rules, and
this module is the reference for them.

THE ENGINE KEY
--------------
An engine node (an Apple machine running alphaweb) answers whole requests for
the organization. Its engine route is reached over the network, so it needs a
credential, and the node token will not do: that token identifies the node to
the coordinator and must never be handed to other machines.

So the coordinator mints one engine key per organization and gives it, on each
heartbeat reply, to every approved node. A caller presents it as a bearer
token. The coordinator rotates it when the admin changes the connection mode
or revokes, pauses or forgets a node, and nodes pick the new key up on their
next beat - so a machine taken out of the organization stops being able to use
engines within one heartbeat.

BOUND TO THE CONNECTION MODE
----------------------------
A valid key is not enough. The call must also arrive over a path the
organization's connection mode allows (Organization tab):

    pair            the engine node's own LAN subnet - the network PAIR pairs over
    pair-tailscale  that LAN subnet, or the Tailscale overlay (100.64.0.0/10)
    tailscale       the Tailscale overlay only

Loopback is always allowed: it is the engine machine's own app.
"""

from __future__ import annotations

import hmac
import ipaddress
import re
from typing import Iterable, Optional

from .constants import MIN_APPLE_CHIP_GENERATION, NETWORK_MODES

OVERLAY_NETWORK = ipaddress.ip_network("100.64.0.0/10")

_APPLE_CHIP = re.compile(r"\bApple\s+M(\d+)\b", re.IGNORECASE)

MODE_ALLOWS = {
    "pair": ("lan",),
    "pair-tailscale": ("lan", "overlay"),
    "tailscale": ("overlay",),
}
assert set(MODE_ALLOWS) == set(NETWORK_MODES)


# --- Apple silicon floor -------------------------------------------------------


def apple_chip_generation(chip: str) -> Optional[int]:
    """4 for "Apple M4 Pro", 1 for "Apple M1", None when it is not an Apple chip."""
    match = _APPLE_CHIP.search(str(chip or ""))
    return int(match.group(1)) if match else None


def is_apple_node(platform: str = "", backend: str = "") -> bool:
    """An Apple machine, whatever backend it claims.

    The platform counts as much as the backend so that a Mac cannot step
    around the chip floor by declaring itself a CUDA node.
    """
    return backend == "mlx" or str(platform or "").lower().startswith("darwin")


def apple_chip_refusal(chip: str) -> Optional[str]:
    """Why this chip may not join, or None when it may."""
    generation = apple_chip_generation(chip)
    if generation is None:
        return (
            "Apple machines must report their chip (for example \"Apple M4 Pro\"); "
            f"got {chip!r}. Apple M{MIN_APPLE_CHIP_GENERATION} or later is required."
        )
    if generation < MIN_APPLE_CHIP_GENERATION:
        return (
            f"This Mac has an Apple M{generation}. cudaweb accepts Apple "
            f"M{MIN_APPLE_CHIP_GENERATION} or later, the same requirement NVIDIA PAIR sets."
        )
    return None


# --- the path check ------------------------------------------------------------


def address_kind(
    caller: str, local_networks: Iterable[ipaddress.IPv4Network | str] = ()
) -> Optional[str]:
    """'loopback', 'overlay', 'lan', or None when the caller is none of them.

    local_networks are the subnets of the engine machine's own LAN interfaces
    (for example 192.168.1.0/24). A private address OUTSIDE them is not "the
    LAN": it is another building's private network, reachable only through
    something the organization did not choose.
    """
    try:
        ip = ipaddress.ip_address(str(caller).split("%")[0])
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.is_loopback:
        return "loopback"
    if ip.version == 4 and ip in OVERLAY_NETWORK:
        return "overlay"
    for net in local_networks:
        try:
            network = ipaddress.ip_network(str(net), strict=False)
        except ValueError:
            continue
        if ip.version == network.version and ip in network:
            return "lan"
    return None


def path_allowed(
    mode: str, caller: str, local_networks: Iterable[ipaddress.IPv4Network | str] = ()
) -> bool:
    kind = address_kind(caller, local_networks)
    if kind == "loopback":
        return True
    return kind is not None and kind in MODE_ALLOWS.get(mode, ())


def bearer(authorization: str) -> str:
    value = str(authorization or "")
    return value[7:].strip() if value.lower().startswith("bearer ") else ""


def check_engine_call(
    authorization: str,
    caller: str,
    engine_key: str,
    mode: str,
    local_networks: Iterable[ipaddress.IPv4Network | str] = (),
) -> tuple[int, str]:
    """(status, reason) for a call to an engine route. 200 means serve it.

    401 - no key, or not the current one (the caller is not in the organization,
          or has not beaten since the key rotated).
    403 - right key, wrong path for the organization's connection mode.
    503 - this node holds no key yet (not approved, or no heartbeat answered).

    Loopback needs no key: it is this machine's own app.
    """
    kind = address_kind(caller, local_networks)
    if kind == "loopback":
        return 200, "loopback"
    if not engine_key:
        return 503, "this machine has no engine key yet; it is not an approved member"
    presented = bearer(authorization)
    if not presented or not hmac.compare_digest(presented, engine_key):
        return 401, "a current engine key is required"
    if not path_allowed(mode, caller, local_networks):
        allowed = " or ".join(
            {"lan": "this machine's local network", "overlay": "Tailscale"}[k]
            for k in MODE_ALLOWS.get(mode, ())
        ) or "no path"
        return 403, (
            f"connection mode {mode!r} allows calls over {allowed}; "
            f"{caller} is not on an allowed path"
        )
    return 200, kind or ""
