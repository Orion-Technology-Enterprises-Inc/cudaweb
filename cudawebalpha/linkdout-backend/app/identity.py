"""Who is calling, and what they are allowed to do.

LINKDOUT HAS NO ACCOUNTS OF ITS OWN
-----------------------------------
It borrows them. A request arrives with the same bearer token the desktop app
already holds, and this service asks the control plane who that is. Two reasons
that is worth a network hop:

  * No shared secret to distribute or rotate. This service can be deployed by
    someone who cannot be trusted with the token-signing key, which is most of
    the point of it being a separate service.
  * Losing an organization role takes effect here within a minute, because the
    answer comes from the place that knows. A locally cached "is an admin" is
    exactly the kind of thing that goes stale in the direction that matters.

Standard library only - urllib, not httpx - so this runs in the desktop app's
bundled Python as readily as on a server. See store.py for why that constraint
exists.

ACCOUNT LEVEL IS DERIVED, NEVER STORED
--------------------------------------
  org_admin     - owns or administers an organization. Creates corporate
                  servers, backed by that organization.
  personal_pro  - an independent account cleared to create servers. Marked
                  Not Corporate, because nobody stands behind it.
  org_user      - belongs to an organization. Joins servers, cannot create.
  personal      - joins servers, cannot create.

Only the first two may create. Any level may be invited into a server, and an
invitation crosses organizations on purpose: pooling machines with people
outside your company is the point of LinkdOut, not an edge case.
"""

from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass
from typing import Optional
from urllib import request as urlrequest
from urllib.error import HTTPError, URLError

ORG_ADMIN = "org_admin"
PERSONAL_PRO = "personal_pro"
ORG_USER = "org_user"
PERSONAL = "personal"

MAY_CREATE = {ORG_ADMIN, PERSONAL_PRO}


class AuthError(Exception):
    """The caller could not be identified. Carries an HTTP status."""

    def __init__(self, message: str, status: int = 401):
        super().__init__(message)
        self.status = status


@dataclass
class Identity:
    user_id: int
    email: str
    username: str
    org_id: Optional[int]
    org_role: Optional[str]
    level: str

    @property
    def may_create_servers(self) -> bool:
        return self.level in MAY_CREATE


class IdentityVerifier:
    def __init__(self, alphaweb_api: str, ttl_s: int = 60, personal_pro_emails=()):
        self.alphaweb_api = alphaweb_api.rstrip("/")
        self.ttl_s = ttl_s
        self.personal_pro_emails = {e.strip().lower() for e in personal_pro_emails if e.strip()}
        self._cache: dict[str, tuple[float, Identity]] = {}
        self._lock = threading.RLock()

    def level_for(self, payload: dict) -> str:
        org_role = (payload.get("org_role") or "").lower()
        if org_role in ("owner", "admin"):
            return ORG_ADMIN
        if (payload.get("role") or "").lower() == "admin":
            return ORG_ADMIN

        email = (payload.get("email") or "").lower()
        if email and email in self.personal_pro_emails:
            return PERSONAL_PRO

        return ORG_USER if payload.get("org_id") else PERSONAL

    def identify(self, authorization: str) -> Identity:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not token.strip():
            raise AuthError("Sign in to use LinkdOut")
        token = token.strip()

        with self._lock:
            cached = self._cache.get(token)
            if cached and time.time() - cached[0] < self.ttl_s:
                return cached[1]

        payload = self._ask_control_plane(token)
        identity = Identity(
            user_id=int(payload.get("id")),
            email=payload.get("email") or "",
            username=payload.get("username") or payload.get("email") or "",
            org_id=payload.get("org_id"),
            org_role=payload.get("org_role"),
            level=self.level_for(payload),
        )
        with self._lock:
            self._cache[token] = (time.time(), identity)
        return identity

    def _ask_control_plane(self, token: str) -> dict:
        request = urlrequest.Request(f"{self.alphaweb_api}/auth/me", method="GET")
        request.add_header("Authorization", f"Bearer {token}")
        try:
            with urlrequest.urlopen(request, timeout=10) as response:
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            if exc.code == 401:
                with self._lock:
                    self._cache.pop(token, None)
                raise AuthError("Sign in to use LinkdOut") from exc
            raise AuthError(
                f"The control plane refused the identity check ({exc.code})", status=502
            ) from exc
        except (URLError, ValueError) as exc:
            # Unreachable is not the caller's fault, and saying so beats a 401
            # that sends them to check their password.
            raise AuthError(
                f"Could not reach the control plane to verify this account: {exc}",
                status=503,
            ) from exc
