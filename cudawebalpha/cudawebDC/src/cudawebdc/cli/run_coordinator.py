"""
cudawebdc.cli.run_coordinator

Start the parent's control plane: membership, enrollment, approval.

The original design ran three of these as Raft members. It runs as one now,
because an organization has exactly one parent and that machine is the parent
by ownership rather than by election - there is a single writer and so nothing
to reach consensus about. See cudawebdc/coordinator/registry.py for the full
reasoning and for what durability replaces it with.

    cudawebdc-coordinator --data-dir ~/.cudaweb/coordinator
    cudawebdc-coordinator --host 0.0.0.0 --print-code   # let the LAN reach it

Design reference: ../05 sections 2, 3
"""

from __future__ import annotations

import argparse
import logging
import os
import platform
import socket
import subprocess
import sys
import threading

from ..constants import DEFAULT_COORDINATOR_PORT, DEFAULT_DATA_PORT, DEFAULT_GATEWAY_PORT
from ..net_address import data_address, preferred_address
from ..coordinator import Registry, make_server


def default_data_dir() -> str:
    """Where membership lives when the caller does not say.

    Alongside the desktop app's own data, because on the machine that matters
    the app is what launches this.
    """
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
        return os.path.join(base, "cudaweb", "coordinator")
    if sys.platform == "darwin":
        return os.path.expanduser("~/Library/Application Support/cudaweb/coordinator")
    return os.path.expanduser("~/.config/cudaweb/coordinator")


def probe_local_gpus() -> list[dict]:
    """Report this machine's GPUs so the parent appears with real numbers.

    nvidia-smi rather than torch: the coordinator must start on a machine whose
    Python environment may not have torch yet, and the parent's own capability
    is not worth a multi-second CUDA init.
    """
    smi = "nvidia-smi"
    if sys.platform == "win32":
        win = os.environ.get("SystemRoot") or os.path.join("C:", os.sep, "Windows")
        # Sysnative first: the un-redirected view of System32 for a 32-bit host.
        for candidate in (
            os.path.join(win, "Sysnative", "nvidia-smi.exe"),
            os.path.join(win, "System32", "nvidia-smi.exe"),
        ):
            if os.path.exists(candidate):
                smi = candidate
                break

    try:
        out = subprocess.run(
            [
                smi,
                "--query-gpu=index,name,memory.total,memory.used,compute_cap",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if out.returncode != 0:
            return []
    except (OSError, subprocess.SubprocessError):
        return []

    gpus = []
    for line in out.stdout.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 4:
            continue
        total_mb = float(parts[2] or 0)
        used_mb = float(parts[3] or 0)
        cc = parts[4] if len(parts) > 4 else "0.0"
        major, _, minor = cc.partition(".")
        gpus.append(
            {
                "index": int(parts[0] or 0),
                "name": parts[1],
                "vram_total": int(total_mb * 1024 * 1024),
                "vram_free": int(max(0.0, total_mb - used_mb) * 1024 * 1024),
                "compute_capability": (int(major or 0), int(minor or 0)),
            }
        )
    return gpus


def probe_local_ram() -> tuple[int, int]:
    """Total and available system RAM, without a third-party dependency.

    The parent registers itself here rather than heartbeating, so nothing ever
    told the registry how much memory the admin's own machine has. It was
    recorded as zero - and because RAM is what lets a card carry layers it
    could not otherwise hold, the machine hosting the swarm was consistently
    given the smallest share of any model placed across it.

    psutil would answer this in a line and is not guaranteed to be present in
    the app's bundled Python, which is the environment that matters. Returns
    (0, 0) rather than raising: a missing memory reading means a smaller
    placement, not a coordinator that refuses to start.
    """
    try:
        if sys.platform == "win32":
            import ctypes

            class MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = MemoryStatusEx()
            status.dwLength = ctypes.sizeof(MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return int(status.ullTotalPhys), int(status.ullAvailPhys)
            return 0, 0

        # Linux and anything else exposing the POSIX page counts.
        if hasattr(os, "sysconf") and "SC_PHYS_PAGES" in os.sysconf_names:
            page = os.sysconf("SC_PAGE_SIZE")
            total = os.sysconf("SC_PHYS_PAGES") * page
            free = (
                os.sysconf("SC_AVPHYS_PAGES") * page
                if "SC_AVPHYS_PAGES" in os.sysconf_names
                else 0
            )
            return int(total), int(free)
    except Exception:  # noqa: BLE001 - a memory reading must not stop a startup
        pass
    return 0, 0


def _refresh_parent(registry: Registry, stop: threading.Event, interval: float = 10.0) -> None:
    """Keep the parent's own GPU and memory figures current.

    Children report theirs on every heartbeat; the parent has no heartbeat, so
    without this its free VRAM is whatever it was at startup - and free VRAM is
    exactly what placement divides. A stale reading on the machine that hosts
    the swarm is the one most likely to matter, because it is usually the
    machine also running the models.
    """
    log = logging.getLogger("cudawebdc.coordinator")
    while not stop.wait(interval):
        try:
            total, free = probe_local_ram()
            registry.upsert_parent(
                hostname=socket.gethostname(),
                platform=f"{sys.platform}-{platform.machine()}",
                gpus=probe_local_gpus(),
                ram_total=total,
                ram_free=free,
            )
        except Exception:  # noqa: BLE001 - a refresh failure must not kill the service
            log.exception("parent refresh failed")


def _sweeper(registry: Registry, stop: threading.Event, interval: float = 5.0) -> None:
    """Age nodes out even when nobody is looking.

    Without this a listing is only correct when it is requested: a child that
    vanished stays ONLINE in the persisted state until the next read, and a
    restart would restore it as though it had been live all along.
    """
    log = logging.getLogger("cudawebdc.coordinator")
    while not stop.wait(interval):
        try:
            registry.sweep()
        except Exception:  # noqa: BLE001 - a sweep failure must not kill the service
            log.exception("sweep failed")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cudawebdc-coordinator",
        description="Run the parent node's control plane for one organization.",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help=(
            "bind address. Default is loopback; use 0.0.0.0 to let child machines "
            "reach it - read the transport note in coordinator/service.py first"
        ),
    )
    parser.add_argument("--port", type=int, default=DEFAULT_COORDINATOR_PORT)
    parser.add_argument(
        "--advertise",
        default=None,
        help=(
            "host:port peers should use to reach this node's data plane. "
            "Resolved automatically when omitted, preferring a managed overlay "
            "(WireGuard/Tailscale/SD-WAN) over the LAN so a cluster can span "
            "sites without exposing an inbound port to the internet"
        ),
    )
    parser.add_argument(
        "--data-port",
        type=int,
        default=DEFAULT_DATA_PORT,
        help="port the data plane listens on, used when --advertise is resolved automatically",
    )
    parser.add_argument("--data-dir", default=None, help="where membership is persisted")
    parser.add_argument("--org-id", default="", help="organization this swarm belongs to")
    parser.add_argument(
        "--admin-token",
        default=os.environ.get("CUDAWEBDC_ADMIN_TOKEN", ""),
        help="shared secret for admin routes. Generated and persisted if omitted",
    )
    parser.add_argument("--gateway-url", default=f"http://127.0.0.1:{DEFAULT_GATEWAY_PORT}")
    parser.add_argument(
        "--print-code",
        action="store_true",
        help="mint an enrollment code at startup and print it",
    )
    parser.add_argument("--verbose", "-v", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    log = logging.getLogger("cudawebdc.coordinator")

    data_dir = args.data_dir or default_data_dir()
    registry = Registry(data_dir=data_dir, org_id=args.org_id, admin_token=args.admin_token or None)

    ram_total, ram_free = probe_local_ram()
    # The parent's own data-plane address, so the gateway can send activations
    # to the blocks this machine is holding. It was left empty because the
    # parent never enrolls - and a node with no address is unreachable, so a
    # placement that put layers on the admin's machine produced a chain with a
    # hop nobody could dial.
    parent_address = args.advertise or data_address(args.data_port) or ""
    parent = registry.upsert_parent(
        hostname=socket.gethostname(),
        platform=f"{sys.platform}-{platform.machine()}",
        gpus=probe_local_gpus(),
        ram_total=ram_total,
        ram_free=ram_free,
        data_address=parent_address,
    )

    server = make_server(registry, host=args.host, port=args.port, gateway_url=args.gateway_url)

    stop = threading.Event()
    threading.Thread(target=_sweeper, args=(registry, stop), daemon=True).start()
    threading.Thread(target=_refresh_parent, args=(registry, stop), daemon=True).start()

    log.info("coordinator listening on http://%s:%d", args.host, args.port)
    log.info(
        "parent %s: %d GPU(s), %.1f GB VRAM",
        parent.hostname,
        len(parent.gpus),
        parent.vram_total / 1024 ** 3,
    )
    log.info("membership at %s", data_dir)
    if args.host == "127.0.0.1":
        log.info("bound to loopback - pass --host 0.0.0.0 to let other machines enroll")

    # Say plainly which address peers were told to use, and why.
    #
    # A node that advertises the wrong interface looks enrolled and healthy
    # while being unreachable, and the failure then shows up much later as a
    # route that times out. Reporting the choice at startup makes a
    # misconfigured overlay obvious immediately.
    advertised = args.advertise or data_address(args.data_port)
    if advertised:
        chosen = preferred_address()
        if chosen and chosen.is_overlay:
            log.info("advertising %s over the overlay (%s)", advertised, chosen.reason)
        elif chosen:
            log.info(
                "advertising %s on the local network (%s) - no overlay interface found, "
                "so peers on other networks will not be able to reach this node",
                advertised,
                chosen.reason,
            )
    else:
        log.warning(
            "no usable address found to advertise; this node can coordinate but peers "
            "will have no data-plane address for it"
        )

    if args.print_code:
        issued = registry.mint_enrollment_code(note="startup")
        log.info(
            "enrollment code: %s (expires in %.0f minutes)",
            issued["code"],
            issued["expires_in_s"] / 60,
        )
    if not args.admin_token:
        log.info("admin token: %s", registry.admin_token)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info("shutting down")
    finally:
        stop.set()
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
