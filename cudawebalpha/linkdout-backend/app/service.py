"""The LinkdOut HTTP service.

    GET    /api/v1/linkdout/me                     who am I, and may I create
    GET    /api/v1/linkdout/servers                the servers I am trusted in
    POST   /api/v1/linkdout/servers                create one (admin levels only)
    GET    /api/v1/linkdout/servers/{id}           one server
    PUT    /api/v1/linkdout/servers/{id}/allocation   RAM/VRAM the host offers
    POST   /api/v1/linkdout/servers/{id}/invites   mint an invite code
    POST   /api/v1/linkdout/servers/join           redeem one
    GET    /api/v1/linkdout/servers/{id}/members   the roster
    POST   /api/v1/linkdout/servers/{id}/members/{uid}/trust   admit someone
    GET    /api/v1/linkdout/servers/{id}/feed      posts, newest first
    POST   /api/v1/linkdout/servers/{id}/feed      write one
    DELETE /api/v1/linkdout/servers/{id}/feed         admins clear it entirely
    DELETE /api/v1/linkdout/servers/{id}/feed/{pid}   admins remove one
    GET    /api/v1/linkdout/servers/{id}/files     my files not yet posted
    POST   /api/v1/linkdout/servers/{id}/files     stage a file (raw body)
    GET    /api/v1/linkdout/servers/{id}/files/{fid}    download one
    DELETE /api/v1/linkdout/servers/{id}/files/{fid}    remove one
    GET    /api/v1/linkdout/connections            people I share a server with
    GET    /api/v1/linkdout/org/admins            cudaweb admins in my org
    POST   /api/v1/linkdout/org/admins/{uid}      make one
    DELETE /api/v1/linkdout/org/admins/{uid}      take it back
    GET    /api/v1/linkdout/profile                my profile
    PUT    /api/v1/linkdout/profile                write it (commas split entries)
    GET    /api/v1/linkdout/profiles/pending       profiles awaiting my approval
    POST   /api/v1/linkdout/profiles/{uid}/approve confirm one
    GET    /health

ThreadingHTTPServer and sqlite3, no third-party imports. That is not a
compromise on throughput - this is a control plane for tens of people, not a
serving path - it is what lets the service run inside the desktop app's own
Python, on the machine of the person who owns the server. See store.py.

WHAT "TRUSTED" GATES
--------------------
Everything. A member row with trusted=0 is a request to join and nothing more:
no feed, no roster, and crucially no overlay address - so an untrusted member
cannot point their cudawebDC at the server's coordinator. Same approval gate
the swarm already enforces, stated once more where people are invited rather
than machines.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import replace
import re
import shutil
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, quote, urlparse

from .identity import ORG_ADMIN, AuthError, Identity
from .store import PROFILE_ENTRY_FIELDS, Store, split_entries

logger = logging.getLogger("linkdout")

MAX_BODY_BYTES = 256 * 1024
MAX_POST_CHARS = 4000

# An upload is the one request whose body is deliberately large, so it is read
# straight to disk in chunks rather than into memory and past the JSON cap.
MAX_UPLOAD_BYTES = 200 * 1024 * 1024
UPLOAD_CHUNK = 1024 * 1024
MAX_STAGED_FILES = 20

# How many machines one invite admits. LinkdOut is the public, social half of
# cudaweb - a channel is meant to gather people, not a handful of them - so an
# invite is effectively open and the TRUST gate, not the code, is what limits
# who actually holds part of a model.
DEFAULT_INVITE_USES = 999
MAX_FILE_NAME_CHARS = 180

# A model's evaluation is longer than a person's post and shorter than a book.
MAX_EVALUATION_CHARS = 20000


def _decode_file_name(raw: Optional[str]) -> str:
    """The name a caller gave a file, made safe to store and show.

    It arrives percent-encoded because a header may only carry latin-1 and
    filenames are routinely neither. What comes back is a NAME and never a
    path: separators and traversal are stripped here rather than trusted to
    the layer below, and the bytes on disk are stored under a name this
    service minted anyway.
    """
    if not raw:
        return ""
    try:
        from urllib.parse import unquote

        name = unquote(str(raw))
    except Exception:  # noqa: BLE001 - a broken header is not worth a 500
        name = str(raw)
    name = unicodedata.normalize("NFC", name)
    name = name.replace(chr(92), "/").split("/")[-1]
    name = "".join(ch for ch in name if ch.isprintable() and ch not in '<>:"|?*')
    name = name.strip().strip(".")
    return name[:MAX_FILE_NAME_CHARS]


def _disposition(name: str) -> str:
    """Content-Disposition for a download, with the name encoded per RFC 5987."""
    quoted = quote(name or "download", safe="")
    return "attachment; filename*=UTF-8" + chr(39) + chr(39) + quoted


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _server_json(store: Store, server: dict, member: Optional[dict]) -> dict:
    trusted = bool(member and member.get("trusted"))
    is_admin = bool(
        member
        and (member.get("role") == "admin" or server.get("owner_user_id") == member.get("user_id"))
    )
    return {
        "id": server["id"],
        "name": server["name"],
        "description": server.get("description"),
        "kind": server.get("kind"),
        "owner_user_id": server.get("owner_user_id"),
        "owner_email": server.get("owner_email"),
        "is_admin": is_admin,
        "member_count": store.trusted_member_count(server["id"]),
        "model_id": server.get("model_id"),
        "vram_limit_mb": server.get("vram_limit_mb", 0),
        "ram_limit_mb": server.get("ram_limit_mb", 0),
        # Only a trusted member is told where the server actually is.
        "overlay_address": server.get("overlay_address") if trusted else None,
        "overlay_kind": server.get("overlay_kind"),
        "created_at": server.get("created_at"),
    }


class _Handler(BaseHTTPRequestHandler):
    server_version = "linkdout/1"
    protocol_version = "HTTP/1.1"

    store: Store
    verifier: Any
    prefix = "/api/v1/linkdout"

    def log_message(self, fmt: str, *args: Any) -> None:
        logger.info("%s - %s", self.address_string(), fmt % args)

    # One handler instance serves every request on a connection, so anything
    # per-request has to be cleared as each one starts.
    _body_bytes: Optional[bytes] = None

    def handle_one_request(self) -> None:
        # A caller that got its answer and closed makes the next keep-alive
        # read fail inside the base class. Routine, and not worth a stack trace.
        self._body_bytes = None
        try:
            super().handle_one_request()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
            self.close_connection = True

    # --- plumbing --------------------------------------------------------

    def _send(self, status: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            # When this connection cannot be reused, say so rather than
            # letting the caller discover it by writing into a closed socket.
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            self.close_connection = True

    @staticmethod
    def _is_upload(method: str, path: str) -> bool:
        return method == "POST" and bool(re.search(r"/servers/\d+/files$", path))

    def _drain_body(self) -> bytes:
        """Take the request body off the socket, exactly once, wanted or not.

        It has to come off either way. Whatever is left unread is still in the
        connection when the next keep-alive request is parsed, and the server
        then reads a fragment of JSON as a request line and answers 501 to a
        request that was perfectly good. Not hypothetical: confirming a
        profile is a POST whose handler has no use for a body, and the client
        sends "{}" on every non-GET call.
        """
        if self._body_bytes is None:
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY_BYTES:
                # Refused without reading, so this connection cannot be reused.
                self.close_connection = True
                self._body_bytes = b""
                raise ApiError("That request body is too large", 413)
            self._body_bytes = self.rfile.read(length) if length > 0 else b""
        return self._body_bytes

    def _body(self) -> dict:
        raw = self._drain_body()
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(f"Body is not valid JSON: {exc}") from exc
        if not isinstance(data, dict):
            raise ApiError("Body must be a JSON object")
        return data

    def _identity(self) -> Identity:
        """Who is calling, and what cudaweb lets them do.

        The control plane says who someone IS and which organization they
        belong to. What they may do inside cudaweb - approve nodes, confirm
        profiles, create servers, moderate a feed - is cudaweb's own question,
        and an administrator here is one this service was told about. So a
        grant is applied on top of the level the control plane implies.

        Deliberately not the other way round: nothing here can take away
        standing the control plane gave, and nothing here touches seats,
        billing, or membership.
        """
        identity = self.verifier.identify(self.headers.get("Authorization") or "")
        if identity.level != ORG_ADMIN and self.store.is_org_admin(
            identity.org_id, identity.user_id
        ):
            identity = replace(identity, level=ORG_ADMIN)
        return identity

    # --- authorization helpers -------------------------------------------

    def _trusted(self, server_id: int, identity: Identity) -> tuple[dict, dict]:
        server = self.store.get_server(server_id)
        member = self.store.membership(server_id, identity.user_id) if server else None
        if server is None or member is None or not member.get("trusted"):
            # 404 rather than 403 for a stranger: that a private server exists
            # is itself something its members have not agreed to publish.
            raise ApiError("No such server", 404)
        return server, member

    def _admin(self, server_id: int, identity: Identity) -> dict:
        server, member = self._trusted(server_id, identity)
        if member.get("role") != "admin" and server.get("owner_user_id") != identity.user_id:
            raise ApiError("Only a server's admins can do that", 403)
        return server

    # --- routing ---------------------------------------------------------

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def _dispatch(self, method: str) -> None:
        path = urlparse(self.path).path.rstrip("/") or "/"

        # Before anything else - including the routes that answer without ever
        # looking at a body, and the 404s. See _drain_body. An upload is the
        # exception: its body is meant to be large, and it streams itself to
        # disk, which drains the connection just as effectively.
        if method != "GET" and not self._is_upload(method, path):
            try:
                self._drain_body()
            except ApiError as exc:
                self._send(exc.status, {"detail": str(exc)})
                return

        if path in ("/health", "/"):
            self._send(200, {"ok": True, "service": "linkdout"})
            return

        if not path.startswith(self.prefix):
            self._send(404, {"detail": f"No route for {method} {path}"})
            return

        route = path[len(self.prefix):].strip("/")
        # An upload streams its own body, so any answer OTHER than the one its
        # handler gives after reading leaves those bytes on the socket. Refusing
        # a 200 MB upload must not poison the next request, and there is nothing
        # to gain by reading a file we have already decided to reject.
        refuse_closes = self._is_upload(method, path)
        try:
            handler = self._route(method, route)
            if handler is None:
                self.close_connection = self.close_connection or refuse_closes
                self._send(404, {"detail": f"No route for {method} /{route}"})
                return
            identity = self._identity()
            status, payload = handler(identity)
            # A handler that streamed its own response - a file download -
            # reports None rather than a status, because there is nothing left
            # to send and sending anything would corrupt what it already wrote.
            if status is not None:
                self._send(status, payload)
        except AuthError as exc:
            self.close_connection = self.close_connection or refuse_closes
            self._send(exc.status, {"detail": str(exc)})
        except ApiError as exc:
            self.close_connection = self.close_connection or refuse_closes
            self._send(exc.status, {"detail": str(exc)})
        except Exception as exc:  # noqa: BLE001 - never leak a stack to the wire
            logger.exception("failed serving %s %s", method, path)
            self.close_connection = self.close_connection or refuse_closes
            self._send(500, {"detail": f"internal error: {exc.__class__.__name__}"})

    def _route(self, method: str, route: str) -> Optional[Callable[[Identity], tuple[int, Any]]]:
        if method == "GET" and route == "me":
            return self._me
        if method == "GET" and route == "connections":
            return self._connections
        if method == "GET" and route == "profile":
            return self._get_profile
        if method == "PUT" and route == "profile":
            return self._put_profile
        if method == "GET" and route == "profiles/pending":
            return self._pending_profiles

        match = re.fullmatch(r"profiles/(\d+)/approve", route)
        if match and method == "POST":
            return lambda i: self._approve_profile(i, int(match.group(1)))
        if method == "GET" and route == "servers":
            return self._list_servers
        if method == "POST" and route == "servers":
            return self._create_server
        if method == "POST" and route == "servers/join":
            return self._join

        match = re.fullmatch(r"servers/(\d+)", route)
        if match and method == "GET":
            return lambda i: self._get_server(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/allocation", route)
        if match and method == "PUT":
            return lambda i: self._set_allocation(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/invites", route)
        if match and method == "POST":
            return lambda i: self._create_invite(i, int(match.group(1)))
        if match and method == "GET":
            return lambda i: self._list_invites(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/invites/(\d+)", route)
        if match and method == "DELETE":
            return lambda i: self._revoke_invite(i, int(match.group(1)), int(match.group(2)))

        match = re.fullmatch(r"servers/(\d+)/members", route)
        if match and method == "GET":
            return lambda i: self._members(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/members/(\d+)/trust", route)
        if match and method == "POST":
            return lambda i: self._trust(i, int(match.group(1)), int(match.group(2)))

        if method == "GET" and route == "org/admins":
            return self._list_org_admins

        match = re.fullmatch(r"org/admins/(\d+)", route)
        if match and method == "POST":
            return lambda i: self._grant_org_admin(i, int(match.group(1)))
        if match and method == "DELETE":
            return lambda i: self._revoke_org_admin(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/feed", route)
        if match and method == "GET":
            return lambda i: self._read_feed(i, int(match.group(1)))
        if match and method == "POST":
            return lambda i: self._write_post(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/feed", route)
        if match and method == "DELETE":
            return lambda i: self._clear_feed(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/feed/(\d+)", route)
        if match and method == "DELETE":
            return lambda i: self._delete_post(i, int(match.group(1)), int(match.group(2)))

        match = re.fullmatch(r"servers/(\d+)/files", route)
        if match and method == "POST":
            return lambda i: self._upload_file(i, int(match.group(1)))
        if match and method == "GET":
            return lambda i: self._staged_files(i, int(match.group(1)))

        match = re.fullmatch(r"servers/(\d+)/files/(\d+)", route)
        if match and method == "GET":
            return lambda i: self._download_file(i, int(match.group(1)), int(match.group(2)))
        if match and method == "DELETE":
            return lambda i: self._delete_file(i, int(match.group(1)), int(match.group(2)))

        return None

    # --- handlers --------------------------------------------------------

    def _me(self, identity: Identity) -> tuple[int, Any]:
        return 200, {
            "user_id": identity.user_id,
            "email": identity.email,
            "username": identity.username,
            "org_id": identity.org_id,
            "org_role": identity.org_role,
            "level": identity.level,
            "may_create_servers": identity.may_create_servers,
            "server_count": len(self.store.servers_for(identity.user_id)),
        }

    def _list_servers(self, identity: Identity) -> tuple[int, Any]:
        servers = []
        for row in self.store.servers_for(identity.user_id):
            member = self.store.membership(row["id"], identity.user_id)
            servers.append(_server_json(self.store, row, member))
        return 200, {"servers": servers}

    def _create_server(self, identity: Identity) -> tuple[int, Any]:
        if not identity.may_create_servers:
            raise ApiError(
                "Creating a server needs an organization admin account, or a Personal Pro "
                "account. Any account can be invited into one.",
                403,
            )
        body = self._body()
        name = str(body.get("name") or "").strip()
        if not name:
            raise ApiError("A server needs a name")

        # Corporate or independent is decided from the account and never read
        # off the request: a personal account cannot present its server as
        # being backed by a company.
        kind = "corporate" if identity.org_id and identity.level == "org_admin" else "independent"

        server = self.store.create_server(
            name=name[:120],
            description=(str(body.get("description") or "").strip() or None),
            kind=kind,
            owner_user_id=identity.user_id,
            owner_email=identity.email,
            owner_org_id=identity.org_id if kind == "corporate" else None,
            overlay_address=(str(body.get("overlay_address") or "").strip() or None),
            overlay_kind=(str(body.get("overlay_kind") or "").strip() or None),
            model_id=(str(body.get("model_id") or "").strip() or None),
            vram_limit_mb=body.get("vram_limit_mb") or 0,
            ram_limit_mb=body.get("ram_limit_mb") or 0,
        )
        member = self.store.add_member(
            server_id=server["id"],
            user_id=identity.user_id,
            email=identity.email,
            display_name=identity.username,
            org_id=identity.org_id,
            role="admin",
            trusted=True,
        )
        return 201, _server_json(self.store, server, member)

    def _get_server(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        server, member = self._trusted(server_id, identity)
        return 200, _server_json(self.store, server, member)

    def _set_allocation(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        self._admin(server_id, identity)
        body = self._body()
        updated = self.store.update_server(
            server_id,
            vram_limit_mb=max(0, int(body.get("vram_limit_mb") or 0)),
            ram_limit_mb=max(0, int(body.get("ram_limit_mb") or 0)),
            model_id=body.get("model_id"),
            overlay_address=body.get("overlay_address"),
            overlay_kind=body.get("overlay_kind"),
        )
        return 200, _server_json(self.store, updated, self.store.membership(server_id, identity.user_id))

    def _create_invite(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        self._admin(server_id, identity)
        body = self._body()
        code = self.store.create_invite(
            server_id=server_id,
            created_by=identity.user_id,
            max_uses=int(body.get("max_uses") or DEFAULT_INVITE_USES),
            ttl_days=int(body.get("expires_in_days") or 14),
        )
        return 201, {"code": code, "max_uses": int(body.get("max_uses") or DEFAULT_INVITE_USES)}

    def _list_invites(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        """Every code this server is currently accepting.

        Admin only, and the reason this exists at all: the code used to be
        returned exactly once and stored only as a hash, so leaving the tab
        destroyed the only copy. The server stayed up and joinable with nobody
        able to say how to join it.
        """
        self._admin(server_id, identity)
        now = time.time()
        invites = []
        for row in self.store.invites_for(server_id):
            expires = row.get("expires_at")
            invites.append(
                {
                    "id": row["id"],
                    # Null for codes minted before they were kept readable.
                    # Those still work; they just cannot be shown again.
                    "code": row.get("code"),
                    "maxUses": row["max_uses"],
                    "useCount": row["use_count"],
                    "expiresAt": expires,
                    "createdAt": row["created_at"],
                    "expired": bool(expires and expires < now),
                    "exhausted": row["use_count"] >= row["max_uses"],
                }
            )
        return 200, {"invites": invites}

    def _revoke_invite(self, identity: Identity, server_id: int, invite_id: int) -> tuple[int, Any]:
        """Turn a code off. The admin decides when an invite stops working."""
        self._admin(server_id, identity)
        if not self.store.revoke_invite(server_id, invite_id):
            raise ApiError("That invite does not exist on this server", 404)
        return 200, {"ok": True}

    def _join(self, identity: Identity) -> tuple[int, Any]:
        body = self._body()
        code = str(body.get("code") or "").strip()
        if not code:
            raise ApiError("Enter the invite code you were given")

        invite = self.store.invite_by_code(code)
        if invite is None:
            raise ApiError("That invite code is not valid", 404)
        if invite.get("revoked_at"):
            raise ApiError("That invite has been turned off by an administrator", 410)
        if invite.get("expires_at") and invite["expires_at"] < time.time():
            raise ApiError("That invite has expired; ask for a new one", 410)
        if invite["use_count"] >= invite["max_uses"]:
            raise ApiError("That invite has already been used up", 410)

        existing = self.store.membership(invite["server_id"], identity.user_id)
        if existing is not None:
            if not existing.get("trusted"):
                existing = self.store.set_trusted(invite["server_id"], identity.user_id, True)
            server = self.store.get_server(invite["server_id"])
            return 200, _server_json(self.store, server, existing)

        member = self.store.add_member(
            server_id=invite["server_id"],
            user_id=identity.user_id,
            email=identity.email,
            display_name=identity.username,
            org_id=identity.org_id,
            role="member",
            # An invite IS the admin's decision to trust this person: issued
            # deliberately, to a limited number of uses, with an expiry. Asking
            # for a second approval after redeeming one would be asking the
            # same question twice.
            trusted=True,
        )
        self.store.spend_invite(invite["id"])
        server = self.store.get_server(invite["server_id"])
        return 200, _server_json(self.store, server, member)

    def _members(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        return 200, {
            "members": [
                {
                    "user_id": m["user_id"],
                    "email": m.get("email"),
                    "display_name": m.get("display_name"),
                    "org_id": m.get("org_id"),
                    "role": m.get("role"),
                    "trusted": bool(m.get("trusted")),
                    "joined_at": m.get("joined_at"),
                }
                for m in self.store.members_of(server_id)
            ]
        }

    def _trust(self, identity: Identity, server_id: int, user_id: int) -> tuple[int, Any]:
        self._admin(server_id, identity)
        member = self.store.membership(server_id, user_id)
        if member is None:
            raise ApiError("That account is not on this server's roster", 404)
        self.store.set_trusted(server_id, user_id, True)
        return 200, {"ok": True, "user_id": user_id, "trusted": True}

    def _connections(self, identity: Identity) -> tuple[int, Any]:
        """Everyone this account shares a server with.

        Marked in-organization or not, because that is the distinction that
        matters here: LinkdOut exists so machines can be pooled with people
        outside your company, and seeing which of your connections those are is
        the point rather than a detail.
        """
        people = self.store.connections_for(identity.user_id)
        profiles = self.store.profiles_for([p["user_id"] for p in people])
        for person in people:
            person["same_org"] = bool(
                identity.org_id is not None and person.get("org_id") == identity.org_id
            )
            profile = profiles.get(person["user_id"])
            # Only the CONFIRMED snapshot is shown to others. The draft is what
            # somebody typed about themselves and nobody has vouched for, and
            # presenting that as established fact is the whole thing the
            # approval step exists to prevent. Each field is a list of entries:
            # skills are separate skills, not one string with commas in it.
            confirmed = self._entries(profile, confirmed=True)
            person["profile"] = confirmed if any(confirmed.values()) else None
            person["profile_pending"] = bool(profile and not profile.get("approved"))
        return 200, {
            "connections": people,
            "in_org": sum(1 for p in people if p["same_org"]),
            "outside_org": sum(1 for p in people if not p["same_org"]),
        }

    # --- profiles --------------------------------------------------------

    PROFILE_FIELDS = PROFILE_ENTRY_FIELDS

    def _entries(self, profile: Optional[dict], confirmed: bool = False) -> dict:
        """One profile's fields as LISTS of entries.

        Every field is a list, both halves of the round trip: a comma is how
        people separate entries when they type, so "Data Science,
        Computational Science" has to leave here as two things the UI can show
        separately rather than one string it has to guess at.
        """
        row = profile or {}
        prefix = "confirmed_" if confirmed else ""
        return {field: split_entries(row.get(prefix + field)) for field in self.PROFILE_FIELDS}

    def _profile_json(self, profile: Optional[dict], identity: Identity) -> dict:
        row = profile or {}
        return {
            # The draft: what this person has written, confirmed or not. This
            # is what their own edit boxes are filled from.
            **self._entries(row),
            # The snapshot an admin vouched for: what everyone else sees, and
            # what the app's Profile tab shows as established. Kept separate so
            # editing a confirmed profile does not blank it out for others
            # while the edit sits in a queue.
            "confirmed": self._entries(row, confirmed=True),
            "user_id": row.get("user_id", identity.user_id),
            "display_name": row.get("display_name") or identity.username,
            "email": row.get("email") or identity.email,
            "approved": bool(row.get("approved")),
            "approved_by": row.get("approved_by"),
            "confirmed_at": row.get("confirmed_at"),
            "updated_at": row.get("updated_at"),
            # Written since it was last confirmed, so still awaiting an admin.
            "pending_changes": bool(row) and not row.get("approved"),
            # Whether THIS account's own edits take effect without waiting.
            "self_approves": identity.may_create_servers,
        }

    def _get_profile(self, identity: Identity) -> tuple[int, Any]:
        return 200, self._profile_json(self.store.get_profile(identity.user_id), identity)

    def _put_profile(self, identity: Identity) -> tuple[int, Any]:
        body = self._body()
        # A list or the comma-separated text somebody typed; the store splits
        # either into entries, so both the LinkdOut tab and the Profile tab can
        # send whichever they hold without either having to know the rule.
        fields = {}
        for field in self.PROFILE_FIELDS:
            value = body.get(field)
            fields[field] = value if isinstance(value, list) else str(value or "")[:4000]

        # An admin vouches for themselves; anyone else waits for one. Saving is
        # never refused - a person may describe themselves whenever they like -
        # what an admin controls is whether that description is CONFIRMED. This
        # is also what makes a later edit safe to allow from anywhere: it goes
        # back into the queue rather than taking effect unreviewed.
        approved = identity.may_create_servers

        profile = self.store.save_profile(
            identity.user_id,
            approved=approved,
            email=identity.email,
            display_name=identity.username,
            org_id=identity.org_id,
            approved_by=identity.user_id if approved else None,
            **fields,
        )
        return 200, self._profile_json(profile, identity)

    def _review_json(self, row: dict) -> dict:
        """A profile as its reviewer needs to see it.

        Both halves travel: what is proposed, and what was already confirmed.
        Approving a first description and approving an edit to one somebody
        already vouched for are different decisions, and an admin cannot make
        the second one without being shown what is being replaced.
        """
        confirmed = self._entries(row, confirmed=True)
        return {
            **self._entries(row),
            "confirmed": confirmed,
            "is_update": any(confirmed.values()),
            "user_id": row["user_id"],
            "display_name": row.get("display_name"),
            "email": row.get("email"),
            "org_id": row.get("org_id"),
            "updated_at": row.get("updated_at"),
        }

    def _pending_profiles(self, identity: Identity) -> tuple[int, Any]:
        if not identity.may_create_servers:
            raise ApiError("Only an admin reviews profiles", 403)
        rows = self.store.profiles_awaiting_approval(identity.user_id)
        return 200, {"profiles": [self._review_json(row) for row in rows]}

    def _approve_profile(self, identity: Identity, user_id: int) -> tuple[int, Any]:
        if not identity.may_create_servers:
            raise ApiError("Only an admin can confirm a profile", 403)
        # An admin may only confirm someone they actually share a server with -
        # the same scope the pending list uses, so the button can never do more
        # than the list showed.
        allowed = {p["user_id"] for p in self.store.profiles_awaiting_approval(identity.user_id)}
        if user_id not in allowed:
            raise ApiError("That profile is not yours to confirm", 404)
        profile = self.store.approve_profile(user_id, identity.user_id)
        return 200, {"ok": True, "user_id": user_id, "approved": bool(profile.get("approved"))}

    # --- cudaweb administrators ------------------------------------------

    def _admin_json(self, row: dict) -> dict:
        return {
            "user_id": row["user_id"],
            "email": row.get("email"),
            "display_name": row.get("display_name"),
            "granted_by": row["granted_by"],
            "granted_at": row["granted_at"],
        }

    def _list_org_admins(self, identity: Identity) -> tuple[int, Any]:
        if identity.org_id is None:
            return 200, {"admins": [], "may_grant": False, "org_id": None}
        return 200, {
            "admins": [self._admin_json(r) for r in self.store.org_admins(identity.org_id)],
            "may_grant": identity.may_create_servers,
            "org_id": identity.org_id,
            # True when this account's standing came from the control plane
            # rather than from a grant here, which is the only case that cannot
            # be revoked in cudaweb.
            "is_control_plane_admin": not self.store.is_org_admin(
                identity.org_id, identity.user_id
            )
            and identity.may_create_servers,
        }

    def _require_org_admin(self, identity: Identity, user_id: int) -> int:
        if identity.org_id is None:
            raise ApiError("This account does not belong to an organization", 409)
        if not identity.may_create_servers:
            raise ApiError("Only a cudaweb administrator can do that", 403)
        if user_id == identity.user_id:
            # An admin editing their own standing is at best confusing and at
            # worst a way to lock the last administrator out.
            raise ApiError("You cannot change your own administrator access", 403)
        return identity.org_id

    def _grant_org_admin(self, identity: Identity, user_id: int) -> tuple[int, Any]:
        org_id = self._require_org_admin(identity, user_id)
        body = self._body()
        record = self.store.grant_org_admin(
            org_id,
            user_id,
            granted_by=identity.user_id,
            email=str(body.get("email") or "").strip()[:320] or None,
            display_name=str(body.get("display_name") or "").strip()[:200] or None,
        )
        return 201, self._admin_json(record)

    def _revoke_org_admin(self, identity: Identity, user_id: int) -> tuple[int, Any]:
        org_id = self._require_org_admin(identity, user_id)
        if not self.store.revoke_org_admin(org_id, user_id):
            # Either never granted, or their standing comes from the control
            # plane - which cudaweb did not give and cannot take away.
            raise ApiError(
                "That account is not a cudaweb administrator by grant, so there is "
                "nothing here to revoke",
                404,
            )
        return 200, {"ok": True, "user_id": user_id}

    # --- feed ------------------------------------------------------------

    def _may_moderate(self, server_id: int, identity: Identity) -> bool:
        """Whether this account administers the server, and so may remove
        anything in its feed. Owner counts: it is strictly more privileged."""
        server = self.store.get_server(server_id)
        member = self.store.membership(server_id, identity.user_id) if server else None
        if server is None or member is None:
            return False
        return member.get("role") == "admin" or server.get("owner_user_id") == identity.user_id

    def _attachment_json(self, row: dict) -> dict:
        # No stored_name: what a file is called on this machine's disk is this
        # service's business and tells a caller nothing they can use.
        return {
            "id": row["id"],
            "name": row["name"],
            "content_type": row.get("content_type"),
            "size": row["size"],
            "user_id": row["user_id"],
        }

    def _read_feed(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        limit = int((parse_qs(urlparse(self.path).query).get("limit") or ["50"])[0])
        moderator = self._may_moderate(server_id, identity)
        posts = []
        for post in self.store.posts_of(server_id, limit):
            post["attachments"] = [self._attachment_json(a) for a in post.get("attachments", [])]
            # Said by the service rather than worked out by the UI, so the
            # button that appears and the rule that is enforced are one answer.
            post["can_delete"] = moderator
            posts.append(post)
        return 200, {"posts": posts, "may_moderate": moderator}

    def _write_post(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        body = self._body()
        text = str(body.get("body") or "").strip()
        evaluation = str(body.get("evaluation") or "").strip() or None
        raw_ids = body.get("attachment_ids") or []
        attachment_ids = [int(i) for i in raw_ids if str(i).isdigit()][:MAX_STAGED_FILES]

        # A post with a file and no words is a perfectly ordinary thing to
        # send, so text is only required when nothing else is being shared.
        if not text and not attachment_ids and not evaluation:
            raise ApiError("A post needs something in it")

        post = self.store.add_post(
            server_id,
            identity.user_id,
            identity.username or identity.email,
            text[:MAX_POST_CHARS],
            kind="evaluation" if evaluation else "message",
            evaluation=evaluation[:MAX_EVALUATION_CHARS] if evaluation else None,
            model=str(body.get("model") or "").strip()[:200] or None,
        )
        self.store.attach_to_post(attachment_ids, post["id"], identity.user_id)
        post["attachments"] = [
            self._attachment_json(a)
            for a in self.store.attachments_for_posts([post["id"]]).get(post["id"], [])
        ]
        post["can_delete"] = self._may_moderate(server_id, identity)
        return 201, post

    def _clear_feed(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        """Delete a whole feed. The admin who moderates it is the one who can.

        Kept apart from removing a single post because it is a different
        decision: this takes everyone's posts, not one, and the files with
        them. The UI asks before calling it and says how many.
        """
        self._trusted(server_id, identity)
        if not self._may_moderate(server_id, identity):
            raise ApiError("Only this server's admins can clear its feed", 403)
        removed, stored = self.store.clear_feed(server_id)
        self.store.remove_files(stored)
        return 200, {"ok": True, "posts_removed": removed, "files_removed": len(stored)}

    def _delete_post(self, identity: Identity, server_id: int, post_id: int) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        if not self._may_moderate(server_id, identity):
            raise ApiError("Only this server's admins can remove things from its feed", 403)
        post = self.store.get_post(post_id)
        if post is None or post["server_id"] != server_id:
            raise ApiError("No such post", 404)
        stored = self.store.delete_post(post_id)
        self.store.remove_files(stored)
        return 200, {"ok": True, "id": post_id, "files_removed": len(stored)}

    # --- files -----------------------------------------------------------

    def _staged_files(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        """Files this caller uploaded here and has not posted yet.

        Worth an endpoint because an upload that is never posted would
        otherwise be invisible and unreachable - a reload of the page would
        strand it on disk with no way to see or remove it.
        """
        self._trusted(server_id, identity)
        return 200, {
            "files": [
                self._attachment_json(a)
                for a in self.store.staged_attachments(server_id, identity.user_id)
            ]
        }

    def _upload_file(self, identity: Identity, server_id: int) -> tuple[int, Any]:
        """Take a file, whatever it is, and stage it for a post.

        The bytes arrive as the raw body with the name in a header rather than
        as multipart: parsing multipart correctly is a real piece of work, the
        standard library no longer offers one for this, and the only client is
        this app's own proxy, which is free to send the simpler thing.
        """
        self._trusted(server_id, identity)

        staged = self.store.staged_attachments(server_id, identity.user_id)
        if len(staged) >= MAX_STAGED_FILES:
            raise ApiError(f"Post or remove some files first ({MAX_STAGED_FILES} are waiting)", 409)

        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ApiError("That upload had no content")
        if length > MAX_UPLOAD_BYTES:
            self.close_connection = True
            raise ApiError(
                f"That file is larger than the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit", 413
            )

        name = _decode_file_name(self.headers.get("X-File-Name")) or "upload"
        content_type = (self.headers.get("X-File-Type") or "application/octet-stream")[:200]

        stored_name = self.store.new_stored_name()
        target = self.store.file_path(stored_name)
        written = 0
        try:
            with open(target, "wb") as handle:
                while written < length:
                    chunk = self.rfile.read(min(UPLOAD_CHUNK, length - written))
                    if not chunk:
                        break
                    handle.write(chunk)
                    written += len(chunk)
        except OSError as exc:
            self.store.remove_files([stored_name])
            raise ApiError(f"Could not store that file: {exc}", 500) from exc

        if written != length:
            # A short read means the connection died mid-upload. Keeping the
            # fragment would put a truncated file in the feed under a name that
            # promises the whole thing.
            self.store.remove_files([stored_name])
            self.close_connection = True
            raise ApiError("That upload ended early and was discarded", 400)

        record = self.store.add_attachment(
            server_id, identity.user_id, name, content_type, written, stored_name
        )
        return 201, self._attachment_json(record)

    def _attachment_in(self, server_id: int, attachment_id: int) -> dict:
        record = self.store.get_attachment(attachment_id)
        if record is None or record["server_id"] != server_id:
            raise ApiError("No such file", 404)
        return record

    def _download_file(
        self, identity: Identity, server_id: int, attachment_id: int
    ) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        record = self._attachment_in(server_id, attachment_id)
        # A staged file is not in the feed yet, so it is nobody's to read but
        # the person who uploaded it.
        if record["post_id"] is None and record["user_id"] != identity.user_id:
            raise ApiError("No such file", 404)
        self._send_file(record)
        return None, None

    def _delete_file(
        self, identity: Identity, server_id: int, attachment_id: int
    ) -> tuple[int, Any]:
        self._trusted(server_id, identity)
        record = self._attachment_in(server_id, attachment_id)
        # Your own staged file is yours to discard; anything already in the
        # feed is the admins' to remove.
        own_staged = record["post_id"] is None and record["user_id"] == identity.user_id
        if not own_staged and not self._may_moderate(server_id, identity):
            raise ApiError("Only this server's admins can remove a posted file", 403)
        stored = self.store.delete_attachment(attachment_id)
        self.store.remove_files([stored] if stored else [])
        return 200, {"ok": True, "id": attachment_id}

    def _send_file(self, record: dict) -> None:
        """Stream a stored file back, without reading it into memory."""
        path = self.store.file_path(record["stored_name"])
        try:
            size = os.path.getsize(path)
            handle = open(path, "rb")
        except OSError:
            self._send(410, {"detail": "That file is no longer on this machine"})
            return
        try:
            self.send_response(200)
            self.send_header(
                "Content-Type", record.get("content_type") or "application/octet-stream"
            )
            self.send_header("Content-Length", str(size))
            # attachment, always: a feed carries any file type, and letting a
            # browser render one inline from a shared server is a decision
            # nobody here is in a position to make safely.
            self.send_header("Content-Disposition", _disposition(record["name"]))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            shutil.copyfileobj(handle, self.wfile, UPLOAD_CHUNK)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            self.close_connection = True
        finally:
            handle.close()


def make_server(store: Store, verifier, host: str = "127.0.0.1", port: int = 8100):
    """Build the service without starting it, so tests can drive it directly."""
    handler = type("_BoundLinkdOutHandler", (_Handler,), {"store": store, "verifier": verifier})
    httpd = ThreadingHTTPServer((host, port), handler)
    httpd.daemon_threads = True
    return httpd
