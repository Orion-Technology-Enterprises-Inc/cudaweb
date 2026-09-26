"""Storage for LinkdOut, on sqlite3 from the standard library.

WHY NOT AN ORM
--------------
This service has to be able to run inside the desktop app, in the Python
runtime the app builds for itself. That environment carries torch and
transformers and nothing else - no SQLAlchemy, no FastAPI - and a LinkdOut
server that cannot start on the machine of the person who owns it is not a
LinkdOut server. The cudawebDC coordinator reached the same conclusion for the
same reason; see cudawebdc/coordinator/service.py.

So: sqlite3, which ships with Python, behind a small module that is the only
thing in the service that knows SQL. It still runs standalone on a server, and
it still takes a DATABASE path rather than assuming one.

Concurrency: one connection per thread, because a sqlite3 connection may not be
shared across threads, and the HTTP server is threaded. SQLite handles the
locking; this is a service for tens of people, not thousands.
"""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import sqlite3
import threading
import time
from typing import Any, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS servers (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    description       TEXT,
    kind              TEXT NOT NULL DEFAULT 'independent',
    owner_user_id     INTEGER NOT NULL,
    owner_email       TEXT,
    owner_org_id      INTEGER,
    overlay_address   TEXT,
    overlay_kind      TEXT,
    vram_limit_mb     INTEGER NOT NULL DEFAULT 0,
    ram_limit_mb      INTEGER NOT NULL DEFAULT 0,
    model_id          TEXT,
    created_at        REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id     INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id       INTEGER NOT NULL,
    email         TEXT,
    display_name  TEXT,
    org_id        INTEGER,
    role          TEXT NOT NULL DEFAULT 'member',
    trusted       INTEGER NOT NULL DEFAULT 0,
    joined_at     REAL NOT NULL,
    UNIQUE (server_id, user_id)
);

CREATE TABLE IF NOT EXISTS invites (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id   INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    code_hash   TEXT NOT NULL UNIQUE,
    created_by  INTEGER NOT NULL,
    max_uses    INTEGER NOT NULL DEFAULT 1,
    use_count   INTEGER NOT NULL DEFAULT 0,
    expires_at  REAL,
    created_at  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id   INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL,
    author      TEXT,
    body        TEXT NOT NULL,
    -- 'message' or 'evaluation'. An evaluation carries what the server's own
    -- model said about the post, kept beside the text rather than pasted into
    -- it so the feed can show who wrote which half.
    kind        TEXT NOT NULL DEFAULT 'message',
    evaluation  TEXT,
    model       TEXT,
    created_at  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id    INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    -- NULL while a file is uploaded but not yet posted. A staged file belongs
    -- to whoever uploaded it and to nobody else until it is attached.
    post_id      INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL,
    name         TEXT NOT NULL,
    content_type TEXT,
    size         INTEGER NOT NULL,
    -- The name on disk, which is this service's and never the caller's: an
    -- uploaded filename is untrusted input and has no business being a path.
    stored_name  TEXT NOT NULL,
    created_at   REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
    user_id       INTEGER PRIMARY KEY,
    email         TEXT,
    display_name  TEXT,
    org_id        INTEGER,
    -- What this person has written about themselves. Free to change at any
    -- time; changing it is what puts the row back in an admin's queue.
    org_role      TEXT,
    education     TEXT,
    work_history  TEXT,
    skills        TEXT,
    -- What an admin last vouched for. This, not the draft above, is what
    -- other people and the app's own Profile tab are shown: editing a
    -- confirmed profile must not blank it out for everyone while the edit
    -- waits in a queue.
    confirmed_org_role     TEXT,
    confirmed_education    TEXT,
    confirmed_work_history TEXT,
    confirmed_skills       TEXT,
    confirmed_at  REAL,
    -- Whether an admin has confirmed what this person wrote about themselves.
    -- An admin's own entry is confirmed as they save it; anyone else's waits.
    approved      INTEGER NOT NULL DEFAULT 0,
    approved_by   INTEGER,
    updated_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS org_admins (
    org_id       INTEGER NOT NULL,
    user_id      INTEGER NOT NULL,
    email        TEXT,
    display_name TEXT,
    granted_by   INTEGER NOT NULL,
    granted_at   REAL NOT NULL,
    PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS ix_members_user ON members(user_id);
CREATE INDEX IF NOT EXISTS ix_members_server ON members(server_id);
CREATE INDEX IF NOT EXISTS ix_posts_server ON posts(server_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_attachments_post ON attachments(post_id);
CREATE INDEX IF NOT EXISTS ix_attachments_staged ON attachments(server_id, user_id, post_id);
"""


# The four profile fields that hold a LIST rather than a paragraph.
PROFILE_ENTRY_FIELDS = ("org_role", "education", "work_history", "skills")

MAX_ENTRY_CHARS = 200
MAX_ENTRIES = 50

# One entry per line is the stored form; a comma is what people actually type.
_ENTRY_SEPARATORS = str.maketrans({",": "\n", ";": "\n"})


def split_entries(value: Any) -> list[str]:
    """Turn what somebody typed into the separate entries they meant.

    A comma separates entries, the way it does everywhere else people fill in
    skills: "Data Science, Computational Science" is two skills, not one
    string with punctuation in it. Newlines separate them too, so pasting a
    list works, and duplicates collapse case-insensitively so "CUDA, cuda" is
    one skill rather than an argument about capitalisation.

    Applied on the way in AND on the way out, which is what lets rows written
    before this existed - a single comma-joined string - read back correctly
    without a data migration.
    """
    if isinstance(value, (list, tuple)):
        raw = "\n".join(str(item) for item in value)
    else:
        raw = str(value or "")
    seen: dict[str, str] = {}
    for piece in raw.translate(_ENTRY_SEPARATORS).split("\n"):
        entry = " ".join(piece.split())[:MAX_ENTRY_CHARS]
        if entry and entry.casefold() not in seen:
            seen[entry.casefold()] = entry
        if len(seen) >= MAX_ENTRIES:
            break
    return list(seen.values())


def join_entries(entries: Any) -> Optional[str]:
    """The canonical stored form: one entry per line, or NULL for none."""
    return "\n".join(split_entries(entries)) or None


def hash_code(code: str) -> str:
    return hashlib.sha256(code.strip().upper().encode("utf-8")).hexdigest()


def new_code() -> str:
    return "-".join(secrets.token_hex(2).upper() for _ in range(3))


class Store:
    def __init__(self, path: str):
        self.path = path
        directory = os.path.dirname(os.path.abspath(path))
        if directory:
            os.makedirs(directory, exist_ok=True)
        # Uploaded files sit beside the database, not inside it. A feed that
        # carries any file type will hold things far larger than sqlite wants
        # to page around, and a file on disk can be streamed to a caller
        # without being read into memory first.
        self.files_dir = os.path.join(directory or ".", "files")
        os.makedirs(self.files_dir, exist_ok=True)
        self._local = threading.local()
        with self._connect() as conn:
            conn.executescript(SCHEMA)
        self._migrate()

    # --- plumbing --------------------------------------------------------

    # Columns added after a version of this service was already storing data.
    # CREATE TABLE IF NOT EXISTS does nothing to a table that already exists,
    # so an installed copy has to be brought forward explicitly.
    _ADDED_COLUMNS = {
        "profiles": {
            "confirmed_org_role": "TEXT",
            "confirmed_education": "TEXT",
            "confirmed_work_history": "TEXT",
            "confirmed_skills": "TEXT",
            "confirmed_at": "REAL",
        },
        "posts": {
            "kind": "TEXT NOT NULL DEFAULT 'message'",
            "evaluation": "TEXT",
            "model": "TEXT",
        },
        # The code itself, kept so an admin can read it back.
        #
        # It was stored ONLY as a hash, like a password. That is the right
        # model for a secret nobody should ever see again, and the wrong one
        # for this: a server invite is a room code, minted with 999 uses and a
        # fortnight's life, meant to be handed out repeatedly. Hashing it meant
        # the code existed in exactly one place - a React state variable - and
        # navigating to another tab destroyed it for good. The server stayed
        # up and joinable and nobody could ever be told how to reach it.
        #
        # Rows minted before this column exists keep a NULL code and stay
        # redeemable by hash; they simply cannot be displayed.
        "invites": {
            "code": "TEXT",
            "revoked_at": "REAL",
        },
    }

    def _migrate(self) -> None:
        conn = self._connect()
        with conn:
            for table, columns in self._ADDED_COLUMNS.items():
                have = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
                for name, decl in columns.items():
                    if name not in have:
                        conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
            # A profile already approved was, by definition, vouched for as it
            # then stood - so that is its confirmed snapshot.
            conn.execute(
                """
                UPDATE profiles
                   SET confirmed_org_role = org_role,
                       confirmed_education = education,
                       confirmed_work_history = work_history,
                       confirmed_skills = skills,
                       confirmed_at = updated_at
                 WHERE approved = 1 AND confirmed_at IS NULL
                """
            )

    def _connect(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, timeout=10)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            # A reader must not block on a writer; this service is read-heavy
            # (feeds, rosters) with occasional writes.
            conn.execute("PRAGMA journal_mode = WAL")
            self._local.conn = conn
        return conn

    def _rows(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        return self._connect().execute(sql, params).fetchall()

    def _row(self, sql: str, params: tuple = ()) -> Optional[sqlite3.Row]:
        return self._connect().execute(sql, params).fetchone()

    def _write(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
        conn = self._connect()
        with conn:
            return conn.execute(sql, params)

    # --- servers ---------------------------------------------------------

    def create_server(self, **fields: Any) -> dict:
        cursor = self._write(
            """
            INSERT INTO servers (name, description, kind, owner_user_id, owner_email,
                                 owner_org_id, overlay_address, overlay_kind,
                                 vram_limit_mb, ram_limit_mb, model_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fields["name"],
                fields.get("description"),
                fields.get("kind", "independent"),
                fields["owner_user_id"],
                fields.get("owner_email"),
                fields.get("owner_org_id"),
                fields.get("overlay_address"),
                fields.get("overlay_kind"),
                int(fields.get("vram_limit_mb") or 0),
                int(fields.get("ram_limit_mb") or 0),
                fields.get("model_id"),
                time.time(),
            ),
        )
        return self.get_server(cursor.lastrowid)

    def get_server(self, server_id: int) -> Optional[dict]:
        row = self._row("SELECT * FROM servers WHERE id = ?", (server_id,))
        return dict(row) if row else None

    def update_server(self, server_id: int, **fields: Any) -> Optional[dict]:
        allowed = {
            "overlay_address",
            "overlay_kind",
            "vram_limit_mb",
            "ram_limit_mb",
            "model_id",
            "description",
        }
        sets = {k: v for k, v in fields.items() if k in allowed and v is not None}
        if sets:
            assignments = ", ".join(f"{key} = ?" for key in sets)
            self._write(
                f"UPDATE servers SET {assignments} WHERE id = ?",
                (*sets.values(), server_id),
            )
        return self.get_server(server_id)

    def servers_for(self, user_id: int, trusted_only: bool = True) -> list[dict]:
        sql = """
            SELECT s.*, m.role AS my_role, m.trusted AS my_trusted
            FROM servers s
            JOIN members m ON m.server_id = s.id
            WHERE m.user_id = ?
        """
        if trusted_only:
            sql += " AND m.trusted = 1"
        sql += " ORDER BY s.created_at DESC"
        return [dict(row) for row in self._rows(sql, (user_id,))]

    def trusted_member_count(self, server_id: int) -> int:
        row = self._row(
            "SELECT COUNT(*) AS n FROM members WHERE server_id = ? AND trusted = 1",
            (server_id,),
        )
        return int(row["n"]) if row else 0

    # --- members ---------------------------------------------------------

    def add_member(self, **fields: Any) -> dict:
        self._write(
            """
            INSERT OR IGNORE INTO members
                (server_id, user_id, email, display_name, org_id, role, trusted, joined_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fields["server_id"],
                fields["user_id"],
                fields.get("email"),
                fields.get("display_name"),
                fields.get("org_id"),
                fields.get("role", "member"),
                1 if fields.get("trusted") else 0,
                time.time(),
            ),
        )
        return self.membership(fields["server_id"], fields["user_id"])

    def membership(self, server_id: int, user_id: int) -> Optional[dict]:
        row = self._row(
            "SELECT * FROM members WHERE server_id = ? AND user_id = ?", (server_id, user_id)
        )
        return dict(row) if row else None

    def set_trusted(self, server_id: int, user_id: int, trusted: bool) -> Optional[dict]:
        self._write(
            "UPDATE members SET trusted = ? WHERE server_id = ? AND user_id = ?",
            (1 if trusted else 0, server_id, user_id),
        )
        return self.membership(server_id, user_id)

    def members_of(self, server_id: int) -> list[dict]:
        return [
            dict(row)
            for row in self._rows(
                "SELECT * FROM members WHERE server_id = ? ORDER BY joined_at", (server_id,)
            )
        ]

    def connections_for(self, user_id: int) -> list[dict]:
        """Everyone this account shares a server with, and where.

        One row per person, not per membership: someone in three of your
        servers is one connection who appears in three places, and a list that
        repeats them is a list nobody can read.
        """
        rows = self._rows(
            """
            SELECT other.user_id, other.email, other.display_name, other.org_id,
                   other.role, s.id AS server_id, s.name AS server_name
            FROM members mine
            JOIN members other ON other.server_id = mine.server_id
            JOIN servers s ON s.id = mine.server_id
            WHERE mine.user_id = ? AND mine.trusted = 1
              AND other.trusted = 1 AND other.user_id != ?
            ORDER BY other.display_name, other.user_id
            """,
            (user_id, user_id),
        )

        people: dict[int, dict] = {}
        for row in rows:
            person = people.setdefault(
                row["user_id"],
                {
                    "user_id": row["user_id"],
                    "email": row["email"],
                    "display_name": row["display_name"],
                    "org_id": row["org_id"],
                    "servers": [],
                },
            )
            person["servers"].append({"id": row["server_id"], "name": row["server_name"]})
        return list(people.values())

    # --- profiles --------------------------------------------------------

    def get_profile(self, user_id: int) -> Optional[dict]:
        row = self._row("SELECT * FROM profiles WHERE user_id = ?", (user_id,))
        return dict(row) if row else None

    def save_profile(self, user_id: int, approved: bool, **fields: Any) -> dict:
        """Write what somebody says about themselves, canonicalised into entries.

        Saving always succeeds - a person may describe themselves whenever they
        like. What an admin controls is whether that description is CONFIRMED,
        which is a different thing from whether it was written down, and
        conflating the two would mean an org member could not correct a typo
        without asking permission.

        The confirmed snapshot is left alone unless this writer confirms their
        own profile. That is what makes editing an already-vouched-for profile
        safe: the new text queues for review while everyone else keeps seeing
        the version an admin actually approved.
        """
        entries = {field: join_entries(fields.get(field)) for field in PROFILE_ENTRY_FIELDS}
        now = time.time()
        self._write(
            """
            INSERT INTO profiles (user_id, email, display_name, org_id, org_role,
                                  education, work_history, skills,
                                  confirmed_org_role, confirmed_education,
                                  confirmed_work_history, confirmed_skills,
                                  confirmed_at, approved, approved_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                email = excluded.email,
                display_name = excluded.display_name,
                org_id = excluded.org_id,
                org_role = excluded.org_role,
                education = excluded.education,
                work_history = excluded.work_history,
                skills = excluded.skills,
                confirmed_org_role = CASE WHEN excluded.approved = 1
                    THEN excluded.org_role ELSE profiles.confirmed_org_role END,
                confirmed_education = CASE WHEN excluded.approved = 1
                    THEN excluded.education ELSE profiles.confirmed_education END,
                confirmed_work_history = CASE WHEN excluded.approved = 1
                    THEN excluded.work_history ELSE profiles.confirmed_work_history END,
                confirmed_skills = CASE WHEN excluded.approved = 1
                    THEN excluded.skills ELSE profiles.confirmed_skills END,
                confirmed_at = CASE WHEN excluded.approved = 1
                    THEN excluded.updated_at ELSE profiles.confirmed_at END,
                approved = excluded.approved,
                approved_by = CASE WHEN excluded.approved = 1
                    THEN excluded.approved_by ELSE profiles.approved_by END,
                updated_at = excluded.updated_at
            """,
            (
                user_id,
                fields.get("email"),
                fields.get("display_name"),
                fields.get("org_id"),
                entries["org_role"],
                entries["education"],
                entries["work_history"],
                entries["skills"],
                entries["org_role"] if approved else None,
                entries["education"] if approved else None,
                entries["work_history"] if approved else None,
                entries["skills"] if approved else None,
                now if approved else None,
                1 if approved else 0,
                fields.get("approved_by"),
                now,
            ),
        )
        return self.get_profile(user_id)

    def approve_profile(self, user_id: int, approved_by: int) -> Optional[dict]:
        """Confirm a profile: what was written becomes what everyone is shown."""
        self._write(
            """
            UPDATE profiles
               SET approved = 1,
                   approved_by = ?,
                   confirmed_at = ?,
                   confirmed_org_role = org_role,
                   confirmed_education = education,
                   confirmed_work_history = work_history,
                   confirmed_skills = skills
             WHERE user_id = ?
            """,
            (approved_by, time.time(), user_id),
        )
        return self.get_profile(user_id)

    def profiles_awaiting_approval(self, admin_user_id: int) -> list[dict]:
        """Unconfirmed profiles belonging to people this admin shares a server with.

        Scoped to shared servers rather than to an organization: an admin
        vouches for the people in their own servers, which is exactly the set
        they can be expected to know something about, and it keeps a global
        admin from being handed a queue of strangers.
        """
        rows = self._rows(
            """
            SELECT DISTINCT p.*
            FROM profiles p
            JOIN members other ON other.user_id = p.user_id AND other.trusted = 1
            JOIN members mine ON mine.server_id = other.server_id
            JOIN servers s ON s.id = other.server_id
            WHERE mine.user_id = ? AND mine.trusted = 1
              AND (mine.role = 'admin' OR s.owner_user_id = ?)
              AND p.approved = 0 AND p.user_id != ?
            ORDER BY p.updated_at
            """,
            (admin_user_id, admin_user_id, admin_user_id),
        )
        return [dict(row) for row in rows]

    def profiles_for(self, user_ids: list[int]) -> dict[int, dict]:
        if not user_ids:
            return {}
        marks = ",".join("?" for _ in user_ids)
        rows = self._rows(f"SELECT * FROM profiles WHERE user_id IN ({marks})", tuple(user_ids))
        return {row["user_id"]: dict(row) for row in rows}

    # --- invites ---------------------------------------------------------

    def create_invite(self, server_id: int, created_by: int, max_uses: int, ttl_days: int) -> str:
        code = new_code()
        self._write(
            """
            INSERT INTO invites (server_id, code_hash, code, created_by, max_uses, use_count,
                                 expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                server_id,
                hash_code(code),
                # Kept readable on purpose - see _ADDED_COLUMNS. The hash stays
                # because redemption looks the code up by it.
                code,
                created_by,
                max(1, int(max_uses)),
                time.time() + ttl_days * 86400,
                time.time(),
            ),
        )
        return code

    def invite_by_code(self, code: str) -> Optional[dict]:
        row = self._row("SELECT * FROM invites WHERE code_hash = ?", (hash_code(code),))
        return dict(row) if row else None

    def spend_invite(self, invite_id: int) -> None:
        self._write("UPDATE invites SET use_count = use_count + 1 WHERE id = ?", (invite_id,))

    def invites_for(self, server_id: int) -> list[dict]:
        """Every invite this server still has, newest first.

        Includes spent and expired ones so an admin can see why a code somebody
        is quoting no longer works, rather than being told only that it is
        invalid. Revoked ones are gone from here entirely.
        """
        rows = self._rows(
            """
            SELECT id, code, max_uses, use_count, expires_at, created_at
              FROM invites
             WHERE server_id = ? AND revoked_at IS NULL
             ORDER BY created_at DESC
            """,
            (server_id,),
        )
        return [dict(row) for row in rows]

    def revoke_invite(self, server_id: int, invite_id: int) -> bool:
        """Turn a code off. Scoped to the server so one cannot revoke another's."""
        before = self._row(
            "SELECT id FROM invites WHERE id = ? AND server_id = ? AND revoked_at IS NULL",
            (invite_id, server_id),
        )
        if before is None:
            return False
        self._write("UPDATE invites SET revoked_at = ? WHERE id = ?", (time.time(), invite_id))
        return True

    # --- cudaweb administrators ------------------------------------------
    #
    # WHAT THIS IS, AND WHAT IT IS NOT
    # --------------------------------
    # A cudaweb administrator is cudaweb's OWN designation: who may approve
    # nodes, confirm profiles, create servers and moderate feeds. It is not an
    # organization role on the control plane, and granting it changes nothing
    # about seats, billing, or who belongs to the organization. Those are the
    # control plane's, and this service deliberately does not reach into them.
    #
    # The org_id stored with a grant is the granting admin's own. A grant made
    # for somebody who turns out not to be in that organization simply never
    # applies, because the check below matches on the org the control plane
    # reports for THAT person when they sign in. So this service does not need
    # a roster it has no way to hold.

    def grant_org_admin(
        self, org_id: int, user_id: int, granted_by: int, email: str = None, display_name: str = None
    ) -> dict:
        self._write(
            """
            INSERT INTO org_admins (org_id, user_id, email, display_name, granted_by, granted_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(org_id, user_id) DO UPDATE SET
                email = excluded.email,
                display_name = excluded.display_name,
                granted_by = excluded.granted_by,
                granted_at = excluded.granted_at
            """,
            (org_id, user_id, email, display_name, granted_by, time.time()),
        )
        return self.org_admin(org_id, user_id)

    def revoke_org_admin(self, org_id: int, user_id: int) -> bool:
        cursor = self._write(
            "DELETE FROM org_admins WHERE org_id = ? AND user_id = ?", (org_id, user_id)
        )
        return cursor.rowcount > 0

    def org_admin(self, org_id: int, user_id: int) -> Optional[dict]:
        row = self._row(
            "SELECT * FROM org_admins WHERE org_id = ? AND user_id = ?", (org_id, user_id)
        )
        return dict(row) if row else None

    def is_org_admin(self, org_id: Optional[int], user_id: int) -> bool:
        if org_id is None:
            return False
        return self.org_admin(org_id, user_id) is not None

    def org_admins(self, org_id: Optional[int]) -> list[dict]:
        if org_id is None:
            return []
        return [
            dict(row)
            for row in self._rows(
                "SELECT * FROM org_admins WHERE org_id = ? ORDER BY granted_at", (org_id,)
            )
        ]

    # --- feed ------------------------------------------------------------

    def add_post(
        self,
        server_id: int,
        user_id: int,
        author: str,
        body: str,
        kind: str = "message",
        evaluation: Optional[str] = None,
        model: Optional[str] = None,
    ) -> dict:
        cursor = self._write(
            """
            INSERT INTO posts (server_id, user_id, author, body, kind, evaluation, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (server_id, user_id, author, body, kind, evaluation, model, time.time()),
        )
        row = self._row("SELECT * FROM posts WHERE id = ?", (cursor.lastrowid,))
        return dict(row)

    def get_post(self, post_id: int) -> Optional[dict]:
        row = self._row("SELECT * FROM posts WHERE id = ?", (post_id,))
        return dict(row) if row else None

    def posts_of(self, server_id: int, limit: int = 50) -> list[dict]:
        posts = [
            dict(row)
            for row in self._rows(
                "SELECT * FROM posts WHERE server_id = ? ORDER BY created_at DESC LIMIT ?",
                (server_id, max(1, min(limit, 200))),
            )
        ]
        by_post = self.attachments_for_posts([p["id"] for p in posts])
        for post in posts:
            post["attachments"] = by_post.get(post["id"], [])
        return posts

    def delete_post(self, post_id: int) -> list[str]:
        """Remove a post and hand back the files that went with it.

        The rows go in one statement; the BYTES are returned for the caller to
        unlink, because deleting a file is not something to do inside a
        transaction that might still roll back - and a post that is gone from
        the feed while its attachment is still downloadable is not deleted in
        any sense a person would accept.
        """
        stored = [row["stored_name"] for row in self._rows(
            "SELECT stored_name FROM attachments WHERE post_id = ?", (post_id,)
        )]
        self._write("DELETE FROM attachments WHERE post_id = ?", (post_id,))
        self._write("DELETE FROM posts WHERE id = ?", (post_id,))
        return stored

    def clear_feed(self, server_id: int) -> tuple[int, list[str]]:
        """Empty a server's feed entirely, and say what has to leave the disk.

        One statement per table rather than a post at a time: an admin clearing
        a feed of several hundred posts should not be deleting them one round
        trip at a time, and a half-cleared feed is a worse state than either
        end of the operation.
        """
        stored = [
            row["stored_name"]
            for row in self._rows(
                "SELECT a.stored_name FROM attachments a "
                "JOIN posts p ON p.id = a.post_id WHERE p.server_id = ?",
                (server_id,),
            )
        ]
        removed = self._write(
            "DELETE FROM posts WHERE server_id = ?", (server_id,)
        ).rowcount
        # Attachments of those posts go with them; staged files, which belong to
        # whoever uploaded them and are in nobody's feed, deliberately do not.
        self._write(
            "DELETE FROM attachments WHERE server_id = ? AND post_id IS NOT NULL", (server_id,)
        )
        return removed, stored

    # --- attachments -----------------------------------------------------

    def add_attachment(
        self, server_id: int, user_id: int, name: str, content_type: str, size: int, stored_name: str
    ) -> dict:
        cursor = self._write(
            """
            INSERT INTO attachments (server_id, post_id, user_id, name, content_type,
                                     size, stored_name, created_at)
            VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
            """,
            (server_id, user_id, name, content_type, size, stored_name, time.time()),
        )
        return self.get_attachment(cursor.lastrowid)

    def get_attachment(self, attachment_id: int) -> Optional[dict]:
        row = self._row("SELECT * FROM attachments WHERE id = ?", (attachment_id,))
        return dict(row) if row else None

    def attachments_for_posts(self, post_ids: list[int]) -> dict[int, list[dict]]:
        if not post_ids:
            return {}
        marks = ",".join("?" for _ in post_ids)
        rows = self._rows(
            f"SELECT * FROM attachments WHERE post_id IN ({marks}) ORDER BY id", tuple(post_ids)
        )
        out: dict[int, list[dict]] = {}
        for row in rows:
            out.setdefault(row["post_id"], []).append(dict(row))
        return out

    def staged_attachments(self, server_id: int, user_id: int) -> list[dict]:
        """Files this person uploaded to this server and has not posted yet."""
        return [
            dict(row)
            for row in self._rows(
                """
                SELECT * FROM attachments
                 WHERE server_id = ? AND user_id = ? AND post_id IS NULL
                 ORDER BY id
                """,
                (server_id, user_id),
            )
        ]

    def attach_to_post(self, attachment_ids: list[int], post_id: int, user_id: int) -> int:
        """Bind staged files to a post, and only ones the poster staged.

        The user_id in the WHERE clause is the check, not a filter for tidiness:
        without it, naming somebody else's attachment id in a post body would
        pull their file into your post.
        """
        if not attachment_ids:
            return 0
        marks = ",".join("?" for _ in attachment_ids)
        cursor = self._write(
            f"""
            UPDATE attachments SET post_id = ?
             WHERE id IN ({marks}) AND post_id IS NULL AND user_id = ?
            """,
            (post_id, *attachment_ids, user_id),
        )
        return cursor.rowcount

    def delete_attachment(self, attachment_id: int) -> Optional[str]:
        row = self.get_attachment(attachment_id)
        if row is None:
            return None
        self._write("DELETE FROM attachments WHERE id = ?", (attachment_id,))
        return row["stored_name"]

    # --- files on disk ---------------------------------------------------

    def file_path(self, stored_name: str) -> str:
        """Where a stored file lives. Names are this service's own, never a
        caller's, but the check is here anyway because the cost of being wrong
        once is reading any file on the machine."""
        if not re.fullmatch(r"[0-9a-f]{32}", stored_name or ""):
            raise ValueError("not a stored file name")
        return os.path.join(self.files_dir, stored_name)

    def new_stored_name(self) -> str:
        return secrets.token_hex(16)

    def remove_files(self, stored_names: list[str]) -> None:
        for name in stored_names:
            try:
                os.remove(self.file_path(name))
            except (OSError, ValueError):
                # Already gone, or never written. Either way there is nothing
                # left to remove and nothing worth failing a delete over.
                pass
