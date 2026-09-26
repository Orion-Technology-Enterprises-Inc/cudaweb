"""LinkdOut - the servers people share compute with.

Standard library only, so it runs anywhere Python does: on a server, in a
container, or inside the cudaweb desktop app's own bundled runtime. That last
one is the reason for the constraint - a LinkdOut server that cannot start on
the machine of the person who owns it is not a LinkdOut server.

    python main.py --port 8100
    python main.py --host 0.0.0.0 --db /var/lib/linkdout/linkdout.db

It keeps no accounts: identities come from the alphaweb control plane, verified
per request and cached briefly (app/identity.py).
"""

from __future__ import annotations

import argparse
import logging
import os
import threading

from app.identity import IdentityVerifier
from app.service import make_server
from app.store import Store

DEFAULT_PORT = 8100


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="linkdout", description=__doc__)
    parser.add_argument(
        "--host",
        default=os.getenv("LINKDOUT_HOST", "127.0.0.1"),
        help="bind address. Loopback by default; 0.0.0.0 to serve a network",
    )
    parser.add_argument("--port", type=int, default=int(os.getenv("LINKDOUT_PORT", DEFAULT_PORT)))
    parser.add_argument(
        "--db",
        default=os.getenv("LINKDOUT_DB", "./linkdout.db"),
        help="where the sqlite database lives",
    )
    parser.add_argument(
        "--alphaweb-api",
        default=os.getenv("LINKDOUT_ALPHAWEB_API", "https://api.alphaweb.space/api/v1"),
        help="control plane used to verify identities",
    )
    parser.add_argument(
        "--identity-ttl",
        type=int,
        default=int(os.getenv("LINKDOUT_IDENTITY_TTL_S", "60")),
        help="seconds an identity is trusted before it is checked again",
    )
    parser.add_argument(
        "--personal-pro",
        default=os.getenv("LINKDOUT_PERSONAL_PRO_EMAILS", ""),
        help="comma-separated emails allowed to create servers without an organization",
    )
    parser.add_argument("--verbose", "-v", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    log = logging.getLogger("linkdout")

    store = Store(args.db)
    verifier = IdentityVerifier(
        alphaweb_api=args.alphaweb_api,
        ttl_s=args.identity_ttl,
        personal_pro_emails=args.personal_pro.split(","),
    )

    httpd = make_server(store, verifier, host=args.host, port=args.port)
    log.info("LinkdOut on http://%s:%d", args.host, args.port)
    log.info("database %s", os.path.abspath(args.db))
    log.info("identities verified against %s", verifier.alphaweb_api)

    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    log.info("ready")

    try:
        while thread.is_alive():
            thread.join(1.0)
    except KeyboardInterrupt:
        log.info("shutting down")
    finally:
        httpd.shutdown()
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
