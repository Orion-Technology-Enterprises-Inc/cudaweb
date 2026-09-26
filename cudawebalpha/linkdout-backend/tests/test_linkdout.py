"""The rules LinkdOut has to hold, driven over real HTTP.

Identity is the only thing stubbed - it is the one call that leaves this
service - and everything else runs for real: a live server on a loopback port,
a real sqlite database, real JSON over the wire.

What is worth testing here is not CRUD. It is the rules the design rests on:
who may create a server, what a stranger can see, whether an invite behaves
like a credential, and whether the connections list distinguishes people inside
your organization from people outside it.
"""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request

import pytest

from app.identity import AuthError, Identity, IdentityVerifier
from app.service import make_server
from app.store import Store, split_entries

# Four accounts, one per level, keyed by the bearer token they present.
ACCOUNTS = {
    "tok-orgadmin": {"id": 1, "email": "admin@corp.com", "username": "admin", "org_id": 7, "org_role": "owner"},
    "tok-orguser": {"id": 2, "email": "member@corp.com", "username": "member", "org_id": 7, "org_role": "member"},
    "tok-pro": {"id": 3, "email": "pro@example.com", "username": "pro", "org_id": None, "org_role": None},
    "tok-outsider": {"id": 4, "email": "someone@example.com", "username": "someone", "org_id": 99, "org_role": "member"},
}


class StubVerifier(IdentityVerifier):
    """Stands in for the control plane, so no network is involved."""

    def __init__(self):
        super().__init__(alphaweb_api="http://stub", personal_pro_emails=["pro@example.com"])

    def identify(self, authorization: str) -> Identity:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or token.strip() not in ACCOUNTS:
            raise AuthError("Sign in to use LinkdOut")
        payload = ACCOUNTS[token.strip()]
        return Identity(
            user_id=payload["id"],
            email=payload["email"],
            username=payload["username"],
            org_id=payload["org_id"],
            org_role=payload["org_role"],
            level=self.level_for(payload),
        )


@pytest.fixture
def api(tmp_path):
    store = Store(str(tmp_path / "linkdout.db"))
    httpd = make_server(store, StubVerifier(), host="127.0.0.1", port=0)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    host, port = httpd.server_address[:2]
    base = f"http://{host}:{port}/api/v1/linkdout"

    def call(method, path, body=None, token=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(f"{base}/{path}", data=data, method=method)
        request.add_header("Content-Type", "application/json")
        if token:
            request.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.loads(response.read().decode())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode() or "{}")

    call.address = (host, port)

    try:
        yield call
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_account_levels_are_derived_from_the_control_plane(api):
    levels = {token: api("GET", "me", token=token)[1]["level"] for token in ACCOUNTS}
    assert levels == {
        "tok-orgadmin": "org_admin",
        "tok-orguser": "org_user",
        "tok-pro": "personal_pro",
        "tok-outsider": "org_user",
    }


def test_only_admins_and_pro_accounts_may_create_a_server(api):
    for token in ("tok-orgadmin", "tok-pro"):
        status, _ = api("POST", "servers", {"name": f"by {token}"}, token=token)
        assert status == 201, token

    for token in ("tok-orguser", "tok-outsider"):
        status, body = api("POST", "servers", {"name": "nope"}, token=token)
        assert status == 403, body


def test_an_org_admins_server_is_corporate_and_a_pros_is_not(api):
    _, corporate = api("POST", "servers", {"name": "Corp"}, token="tok-orgadmin")
    _, independent = api("POST", "servers", {"name": "Indie"}, token="tok-pro")
    assert corporate["kind"] == "corporate"
    assert independent["kind"] == "independent"


def test_a_stranger_cannot_see_a_server_at_all(api):
    _, created = api(
        "POST",
        "servers",
        {"name": "Private", "overlay_address": "100.64.1.2:31330"},
        token="tok-orgadmin",
    )

    for path in ("", "/members", "/feed"):
        status, _ = api("GET", f"servers/{created['id']}{path}", token="tok-outsider")
        assert status == 404, path

    assert api("GET", "servers", token="tok-outsider")[1]["servers"] == []


def test_an_invite_admits_someone_and_reveals_the_overlay_address(api):
    _, created = api(
        "POST",
        "servers",
        {"name": "Shared", "overlay_address": "100.64.1.2:31330", "overlay_kind": "tailscale"},
        token="tok-orgadmin",
    )
    assert created["overlay_address"] == "100.64.1.2:31330"

    _, invite = api("POST", f"servers/{created['id']}/invites", {"max_uses": 2}, token="tok-orgadmin")
    assert invite["code"]

    status, joined = api("POST", "servers/join", {"code": invite["code"]}, token="tok-outsider")
    assert status == 200, joined
    # Trusted now, so the address they need for cudawebDC is theirs.
    assert joined["overlay_address"] == "100.64.1.2:31330"

    listed = api("GET", "servers", token="tok-outsider")[1]["servers"]
    assert [s["name"] for s in listed] == ["Shared"]


def test_an_invite_runs_out(api):
    _, created = api("POST", "servers", {"name": "Limited"}, token="tok-pro")
    _, invite = api("POST", f"servers/{created['id']}/invites", {"max_uses": 1}, token="tok-pro")

    assert api("POST", "servers/join", {"code": invite["code"]}, token="tok-outsider")[0] == 200
    status, body = api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    assert status == 410, body


def test_an_admin_can_read_a_code_back_after_leaving_the_page(api):
    """The code has to outlive the screen that minted it.

    It was returned once and stored only as a hash, so the single copy lived in
    a React state variable. Navigating to another tab destroyed it, and the
    server stayed up and joinable with nobody able to say how to join it - the
    code was not turned off, it was simply unknowable.
    """
    _, created = api("POST", "servers", {"name": "Readable"}, token="tok-orgadmin")
    _, minted = api("POST", f"servers/{created['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")

    status, listing = api("GET", f"servers/{created['id']}/invites", token="tok-orgadmin")
    assert status == 200, listing
    codes = [i["code"] for i in listing["invites"]]
    assert minted["code"] in codes

    shown = next(i for i in listing["invites"] if i["code"] == minted["code"])
    assert shown["maxUses"] == 5
    assert shown["useCount"] == 0
    assert shown["expired"] is False
    assert shown["exhausted"] is False


def test_the_use_count_an_admin_sees_is_the_real_one(api):
    _, created = api("POST", "servers", {"name": "Counted"}, token="tok-orgadmin")
    _, minted = api("POST", f"servers/{created['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": minted["code"]}, token="tok-outsider")

    _, listing = api("GET", f"servers/{created['id']}/invites", token="tok-orgadmin")
    assert listing["invites"][0]["useCount"] == 1


def test_only_an_admin_may_read_the_codes(api):
    """A member of the server is not entitled to hand out membership."""
    _, created = api("POST", "servers", {"name": "Private"}, token="tok-orgadmin")
    _, minted = api("POST", f"servers/{created['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": minted["code"]}, token="tok-outsider")

    status, _ = api("GET", f"servers/{created['id']}/invites", token="tok-outsider")
    assert status in (403, 404)


def test_a_code_works_until_an_admin_turns_it_off(api):
    """Revoking is the ONLY thing that stops a code early.

    The whole point of keeping it readable is that it stays valid and visible
    until somebody decides otherwise.
    """
    _, created = api("POST", "servers", {"name": "Revocable"}, token="tok-orgadmin")
    _, minted = api("POST", f"servers/{created['id']}/invites", {"max_uses": 99}, token="tok-orgadmin")

    assert api("POST", "servers/join", {"code": minted["code"]}, token="tok-outsider")[0] == 200

    _, listing = api("GET", f"servers/{created['id']}/invites", token="tok-orgadmin")
    invite_id = listing["invites"][0]["id"]
    assert api("DELETE", f"servers/{created['id']}/invites/{invite_id}", token="tok-orgadmin")[0] == 200

    status, body = api("POST", "servers/join", {"code": minted["code"]}, token="tok-orguser")
    assert status == 410, body
    assert "turned off" in str(body)

    # And it is gone from the admin's list rather than lingering as clutter.
    _, after = api("GET", f"servers/{created['id']}/invites", token="tok-orgadmin")
    assert after["invites"] == []


def test_only_an_admin_may_change_the_allocation(api):
    _, created = api("POST", "servers", {"name": "Alloc"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{created['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")

    status, updated = api(
        "PUT",
        f"servers/{created['id']}/allocation",
        {"vram_limit_mb": 6144, "ram_limit_mb": 16384, "model_id": "Qwen/Qwen3-4B"},
        token="tok-orgadmin",
    )
    assert status == 200, updated
    assert updated["vram_limit_mb"] == 6144
    assert updated["model_id"] == "Qwen/Qwen3-4B"

    refused, _ = api(
        "PUT", f"servers/{created['id']}/allocation", {"vram_limit_mb": 1}, token="tok-orguser"
    )
    assert refused == 403


def test_the_feed_is_for_trusted_members_only(api):
    _, created = api("POST", "servers", {"name": "Feed"}, token="tok-orgadmin")
    assert api("POST", f"servers/{created['id']}/feed", {"body": "first"}, token="tok-orgadmin")[0] == 201
    assert api("POST", f"servers/{created['id']}/feed", {"body": "sneak"}, token="tok-outsider")[0] == 404

    feed = api("GET", f"servers/{created['id']}/feed", token="tok-orgadmin")[1]
    assert [p["body"] for p in feed["posts"]] == ["first"]


def test_connections_separate_people_inside_and_outside_the_organization(api):
    _, created = api("POST", "servers", {"name": "Pool"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{created['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")

    # One colleague, one person from another organization entirely - which is
    # the case LinkdOut exists for.
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-outsider")

    status, body = api("GET", "connections", token="tok-orgadmin")
    assert status == 200, body
    assert body["in_org"] == 1
    assert body["outside_org"] == 1

    by_id = {c["user_id"]: c for c in body["connections"]}
    assert by_id[2]["same_org"] is True
    assert by_id[4]["same_org"] is False
    # Everyone is listed with the servers they are shared with, once each.
    assert [s["name"] for s in by_id[2]["servers"]] == ["Pool"]


def test_a_person_in_two_servers_appears_once(api):
    _, first = api("POST", "servers", {"name": "One"}, token="tok-orgadmin")
    _, second = api("POST", "servers", {"name": "Two"}, token="tok-orgadmin")
    for server in (first, second):
        _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
        api("POST", "servers/join", {"code": invite["code"]}, token="tok-outsider")

    connections = api("GET", "connections", token="tok-orgadmin")[1]["connections"]
    assert len(connections) == 1, "the same person must not be listed twice"
    assert sorted(s["name"] for s in connections[0]["servers"]) == ["One", "Two"]


def test_an_unknown_token_is_refused(api):
    assert api("GET", "me", token="tok-nonsense")[0] == 401
    assert api("GET", "me")[0] == 401


# --- profiles ---------------------------------------------------------------


PROFILE = {
    "org_role": "Head of Research",
    "education": "MSc, somewhere",
    "work_history": "Ten years of this and that",
    "skills": "CUDA, distributed systems",
}


def test_an_admin_confirms_their_own_profile_as_they_save_it(api):
    status, saved = api("PUT", "profile", PROFILE, token="tok-orgadmin")
    assert status == 200, saved
    assert saved["approved"] is True
    assert saved["org_role"] == ["Head of Research"]
    assert saved["self_approves"] is True
    # Confirming their own means it is immediately what others are shown.
    assert saved["confirmed"]["skills"] == ["CUDA", "distributed systems"]


def test_a_members_profile_waits_for_an_admin(api):
    status, saved = api("PUT", "profile", PROFILE, token="tok-orguser")
    assert status == 200, saved
    # Saving is never refused - a person may describe themselves whenever they
    # like. What waits is whether anyone has vouched for it.
    assert saved["org_role"] == ["Head of Research"]
    assert saved["approved"] is False
    assert saved["pending_changes"] is True
    assert saved["self_approves"] is False
    # Nothing is confirmed yet, so there is nothing for anyone else to see.
    assert saved["confirmed"] == {
        "org_role": [], "education": [], "work_history": [], "skills": []
    }


def test_a_comma_separates_entries_in_every_profile_field(api):
    _, saved = api(
        "PUT",
        "profile",
        {
            "org_role": "Head of Research, Advisor",
            "education": "BSc Physics, MSc Computer Science",
            "work_history": "Acme, Globex",
            "skills": "Data Science, Computational Science, cuda, CUDA",
        },
        token="tok-orgadmin",
    )
    assert saved["org_role"] == ["Head of Research", "Advisor"]
    assert saved["education"] == ["BSc Physics", "MSc Computer Science"]
    assert saved["work_history"] == ["Acme", "Globex"]
    # Duplicates collapse case-insensitively; a skill listed twice is one skill.
    assert saved["skills"] == ["Data Science", "Computational Science", "cuda"]
    # And a reload reads back the same entries, not a re-joined string.
    assert api("GET", "profile", token="tok-orgadmin")[1]["skills"] == saved["skills"]


def test_a_list_may_be_sent_instead_of_typed_text(api):
    # The Profile tab holds entries, the LinkdOut tab holds the typed line;
    # neither should have to know which form the other uses.
    _, saved = api("PUT", "profile", {"skills": ["CUDA", "PyTorch"]}, token="tok-orgadmin")
    assert saved["skills"] == ["CUDA", "PyTorch"]


def test_editing_a_confirmed_profile_queues_the_edit_without_hiding_it(api):
    _, server = api("POST", "servers", {"name": "Team"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    api("PUT", "profile", PROFILE, token="tok-orguser")
    api("POST", "profiles/2/approve", token="tok-orgadmin")

    # An edit later - from the Profile tab or from LinkdOut, same endpoint.
    _, edited = api("PUT", "profile", {**PROFILE, "skills": "CUDA, Triton"}, token="tok-orguser")
    assert edited["skills"] == ["CUDA", "Triton"]
    assert edited["approved"] is False, "an edit has to be confirmed again"
    # But what an admin already vouched for is still what everyone sees. A
    # typo fix must not blank someone out of the directory while it queues.
    assert edited["confirmed"]["skills"] == ["CUDA", "distributed systems"]
    person = api("GET", "connections", token="tok-orgadmin")[1]["connections"][0]
    assert person["profile"]["skills"] == ["CUDA", "distributed systems"]
    assert person["profile_pending"] is True

    # Confirming the edit promotes it.
    api("POST", "profiles/2/approve", token="tok-orgadmin")
    person = api("GET", "connections", token="tok-orgadmin")[1]["connections"][0]
    assert person["profile"]["skills"] == ["CUDA", "Triton"]
    assert person["profile_pending"] is False


def test_a_reviewer_is_shown_what_an_edit_replaces(api):
    _, server = api("POST", "servers", {"name": "Team"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")

    api("PUT", "profile", PROFILE, token="tok-orguser")
    first = api("GET", "profiles/pending", token="tok-orgadmin")[1]["profiles"][0]
    assert first["is_update"] is False
    assert first["skills"] == ["CUDA", "distributed systems"]

    api("POST", "profiles/2/approve", token="tok-orgadmin")
    api("PUT", "profile", {**PROFILE, "skills": "CUDA, Triton"}, token="tok-orguser")
    second = api("GET", "profiles/pending", token="tok-orgadmin")[1]["profiles"][0]
    assert second["is_update"] is True
    assert second["skills"] == ["CUDA", "Triton"]
    assert second["confirmed"]["skills"] == ["CUDA", "distributed systems"]


def test_an_admin_approves_a_member_they_share_a_server_with(api):
    _, server = api("POST", "servers", {"name": "Team"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    api("PUT", "profile", PROFILE, token="tok-orguser")

    pending = api("GET", "profiles/pending", token="tok-orgadmin")[1]["profiles"]
    assert [p["user_id"] for p in pending] == [2]

    status, result = api("POST", "profiles/2/approve", token="tok-orgadmin")
    assert status == 200, result
    assert result["approved"] is True

    assert api("GET", "profiles/pending", token="tok-orgadmin")[1]["profiles"] == []
    assert api("GET", "profile", token="tok-orguser")[1]["approved"] is True


def test_an_admin_cannot_approve_a_stranger(api):
    api("PUT", "profile", PROFILE, token="tok-outsider")
    # No shared server, so this admin has no standing to vouch for them.
    status, _ = api("POST", "profiles/4/approve", token="tok-orgadmin")
    assert status == 404


def test_a_member_cannot_approve_anyone(api):
    api("PUT", "profile", PROFILE, token="tok-orguser")
    assert api("GET", "profiles/pending", token="tok-orguser")[0] == 403
    assert api("POST", "profiles/2/approve", token="tok-orguser")[0] == 403


def test_connections_show_confirmed_profiles_only(api):
    _, server = api("POST", "servers", {"name": "Shared"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    api("PUT", "profile", PROFILE, token="tok-orguser")

    person = api("GET", "connections", token="tok-orgadmin")[1]["connections"][0]
    # Unconfirmed is what somebody typed about themselves and nobody vouched
    # for; presenting it as established is what approval exists to prevent.
    assert person["profile"] is None
    assert person["profile_pending"] is True

    api("POST", "profiles/2/approve", token="tok-orgadmin")
    person = api("GET", "connections", token="tok-orgadmin")[1]["connections"][0]
    assert person["profile"]["skills"] == ["CUDA", "distributed systems"]
    assert person["profile_pending"] is False



def test_an_existing_database_gains_the_confirmed_snapshot(tmp_path):
    """A copy already installed on someone's machine has to come forward.

    CREATE TABLE IF NOT EXISTS does nothing to a table that exists, so without
    the migration an upgraded service would fail on every profile read - and
    the people whose profiles were already confirmed would silently vanish
    from every directory.
    """
    import sqlite3

    path = str(tmp_path / "old.db")
    old = sqlite3.connect(path)
    old.executescript(
        """
        CREATE TABLE profiles (
            user_id INTEGER PRIMARY KEY, email TEXT, display_name TEXT,
            org_id INTEGER, org_role TEXT, education TEXT, work_history TEXT,
            skills TEXT, approved INTEGER NOT NULL DEFAULT 0,
            approved_by INTEGER, updated_at REAL NOT NULL
        );
        INSERT INTO profiles VALUES
            (1, 'a@b.com', 'A', 7, 'Lead', 'MSc', 'Acme', 'CUDA, Triton', 1, 9, 100.0),
            (2, 'c@d.com', 'C', 7, 'Member', '', '', 'Rust', 0, NULL, 101.0);
        """
    )
    old.commit()
    old.close()

    store = Store(path)
    confirmed = store.get_profile(1)
    assert confirmed["confirmed_skills"] == "CUDA, Triton"
    assert confirmed["confirmed_at"] == 100.0
    # A comma-joined string written by the old version still reads as entries.
    assert split_entries(confirmed["confirmed_skills"]) == ["CUDA", "Triton"]
    # An unapproved row has nothing confirmed to carry forward.
    assert store.get_profile(2)["confirmed_skills"] is None


def test_a_body_nobody_read_does_not_poison_the_next_request(api):
    """Every request on a kept-alive connection has to be answered on its own.

    Some POSTs carry a body their handler has no use for - confirming a
    profile is one, and the client sends "{}" on every non-GET call. Left on
    the socket, those two bytes become the next request's request line, and a
    perfectly good GET comes back 501. That is invisible over urllib, which
    opens a fresh connection each time, and unmissable from the app, whose
    fetch pools them - so it is tested the way the app talks.
    """
    import http.client

    host, port = api.address
    _, server = api("POST", "servers", {"name": "Team"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    api("PUT", "profile", PROFILE, token="tok-orguser")

    conn = http.client.HTTPConnection(host, port, timeout=10)
    headers = {"Content-Type": "application/json", "Authorization": "Bearer tok-orgadmin"}
    try:
        # A POST whose handler never calls _body(), with a body all the same.
        conn.request("POST", "/api/v1/linkdout/profiles/2/approve", body="{}", headers=headers)
        assert conn.getresponse().read() and True

        # Same connection, straight after.
        conn.request("GET", "/api/v1/linkdout/me", headers=headers)
        second = conn.getresponse()
        body = second.read()
        assert second.status == 200, f"{second.status}: {body!r}"

        # And a third, so it is the connection being reusable that is tested
        # rather than one lucky read.
        conn.request("GET", "/api/v1/linkdout/connections", headers=headers)
        third = conn.getresponse()
        third.read()
        assert third.status == 200
    finally:
        conn.close()


# --- feed: files, evaluations, and who may remove them -----------------------


@pytest.fixture
def shared(api):
    """An admin's server with one ordinary member trusted in it."""
    _, server = api("POST", "servers", {"name": "Shared"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    api("POST", "servers/join", {"code": invite["code"]}, token="tok-orguser")
    return server


def upload(api, server_id, name, data, token, content_type="application/octet-stream"):
    """Stage a file the way the app's proxy does: raw body, name in a header."""
    import http.client
    from urllib.parse import quote

    host, port = api.address
    conn = http.client.HTTPConnection(host, port, timeout=10)
    try:
        conn.request(
            "POST",
            f"/api/v1/linkdout/servers/{server_id}/files",
            body=data,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/octet-stream",
                "Content-Length": str(len(data)),
                "X-File-Name": quote(name),
                "X-File-Type": content_type,
            },
        )
        response = conn.getresponse()
        return response.status, json.loads(response.read().decode() or "{}")
    finally:
        conn.close()


def download(api, server_id, file_id, token):
    import http.client

    host, port = api.address
    conn = http.client.HTTPConnection(host, port, timeout=10)
    try:
        conn.request(
            "GET",
            f"/api/v1/linkdout/servers/{server_id}/files/{file_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
        response = conn.getresponse()
        return response.status, response.read(), dict(response.getheaders())
    finally:
        conn.close()


def test_any_file_type_can_be_shared_in_the_feed(api, shared):
    # Bytes that are not text and not a document - the point is that the feed
    # carries whatever somebody has, not only what a parser understands.
    blob = bytes(range(256)) * 8
    status, staged = upload(api, shared["id"], "capture.bin", blob, "tok-orguser")
    assert status == 201, staged
    assert staged["name"] == "capture.bin"
    assert staged["size"] == len(blob)

    status, post = api(
        "POST",
        f"servers/{shared['id']}/feed",
        {"body": "here is the capture", "attachment_ids": [staged["id"]]},
        token="tok-orguser",
    )
    assert status == 201, post
    assert [a["name"] for a in post["attachments"]] == ["capture.bin"]

    feed = api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]
    assert [a["id"] for a in feed["posts"][0]["attachments"]] == [staged["id"]]

    # And it comes back byte for byte, to whoever is in the server.
    status, body, headers = download(api, shared["id"], staged["id"], "tok-orgadmin")
    assert status == 200
    assert body == blob
    assert "attachment" in headers.get("Content-Disposition", "")


def test_a_post_may_be_a_file_with_no_words(api, shared):
    _, staged = upload(api, shared["id"], "notes.txt", b"hello", "tok-orguser")
    status, post = api(
        "POST",
        f"servers/{shared['id']}/feed",
        {"body": "", "attachment_ids": [staged["id"]]},
        token="tok-orguser",
    )
    assert status == 201, post
    # But something has to be there.
    assert api("POST", f"servers/{shared['id']}/feed", {"body": "  "}, token="tok-orguser")[0] == 400


def test_an_evaluation_is_kept_beside_the_text_not_inside_it(api, shared):
    _, post = api(
        "POST",
        f"servers/{shared['id']}/feed",
        {
            "body": "What does this contract commit us to?",
            "evaluation": "It commits you to a 12 month term.",
            "model": "Qwen/Qwen3-4B",
        },
        token="tok-orguser",
    )
    assert post["kind"] == "evaluation"
    assert post["body"] == "What does this contract commit us to?"
    assert post["evaluation"] == "It commits you to a 12 month term."
    assert post["model"] == "Qwen/Qwen3-4B"

    feed = api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]
    assert feed["posts"][0]["kind"] == "evaluation"


def test_an_admin_removes_a_post_and_its_files_leave_the_machine(api, shared, tmp_path):
    _, staged = upload(api, shared["id"], "secret.pdf", b"%PDF-1.4 whatever", "tok-orguser")
    _, post = api(
        "POST",
        f"servers/{shared['id']}/feed",
        {"body": "posted in error", "attachment_ids": [staged["id"]]},
        token="tok-orguser",
    )

    # A member cannot remove things from the feed, their own post included.
    assert api("DELETE", f"servers/{shared['id']}/feed/{post['id']}", token="tok-orguser")[0] == 403

    status, result = api(
        "DELETE", f"servers/{shared['id']}/feed/{post['id']}", token="tok-orgadmin"
    )
    assert status == 200, result
    assert result["files_removed"] == 1

    assert api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]["posts"] == []
    # Gone from the feed AND gone from disk - a post whose attachment is still
    # downloadable has not been deleted in any sense a person would accept.
    assert download(api, shared["id"], staged["id"], "tok-orgadmin")[0] == 404


def test_the_feed_says_who_may_moderate_it(api, shared):
    assert api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]["may_moderate"] is True
    assert api("GET", f"servers/{shared['id']}/feed", token="tok-orguser")[1]["may_moderate"] is False


def test_a_stranger_can_neither_upload_to_nor_read_from_a_server(api, shared):
    assert upload(api, shared["id"], "x.txt", b"x", "tok-outsider")[0] == 404
    _, staged = upload(api, shared["id"], "x.txt", b"x", "tok-orguser")
    api(
        "POST",
        f"servers/{shared['id']}/feed",
        {"body": "mine", "attachment_ids": [staged["id"]]},
        token="tok-orguser",
    )
    assert download(api, shared["id"], staged["id"], "tok-outsider")[0] == 404


def test_a_staged_file_is_private_until_it_is_posted(api, shared):
    _, staged = upload(api, shared["id"], "draft.txt", b"not ready", "tok-orguser")
    # Uploaded but not posted: even an admin of the server cannot read it yet.
    assert download(api, shared["id"], staged["id"], "tok-orgadmin")[0] == 404
    assert download(api, shared["id"], staged["id"], "tok-orguser")[0] == 200

    mine = api("GET", f"servers/{shared['id']}/files", token="tok-orguser")[1]["files"]
    assert [f["name"] for f in mine] == ["draft.txt"]
    # And the uploader may throw it away without involving anyone.
    assert api("DELETE", f"servers/{shared['id']}/files/{staged['id']}", token="tok-orguser")[0] == 200
    assert api("GET", f"servers/{shared['id']}/files", token="tok-orguser")[1]["files"] == []


def test_one_person_cannot_attach_another_persons_file(api, shared):
    _, theirs = upload(api, shared["id"], "theirs.txt", b"private", "tok-orguser")
    # The admin names a file they did not upload. It must not come along.
    _, post = api(
        "POST",
        f"servers/{shared['id']}/feed",
        {"body": "look what I found", "attachment_ids": [theirs["id"]]},
        token="tok-orgadmin",
    )
    assert post["attachments"] == []


def test_an_uploaded_name_cannot_be_a_path(api, shared):
    import urllib.parse

    evil = urllib.parse.quote("../../etc/passwd")
    import http.client

    host, port = api.address
    conn = http.client.HTTPConnection(host, port, timeout=10)
    try:
        conn.request(
            "POST",
            f"/api/v1/linkdout/servers/{shared['id']}/files",
            body=b"x",
            headers={
                "Authorization": "Bearer tok-orguser",
                "Content-Length": "1",
                "X-File-Name": evil,
            },
        )
        staged = json.loads(conn.getresponse().read().decode())
    finally:
        conn.close()
    assert staged["name"] == "passwd"


# --- cudaweb administrators --------------------------------------------------
#
# A designation of cudaweb's own: who may approve nodes, confirm profiles,
# create servers and moderate feeds. Not an organization role on the control
# plane, and nothing here touches seats, billing or membership.


def test_an_admin_makes_a_member_an_administrator(api):
    # Before: an ordinary member creates nothing.
    assert api("GET", "me", token="tok-orguser")[1]["level"] == "org_user"
    assert api("POST", "servers", {"name": "Nope"}, token="tok-orguser")[0] == 403

    status, granted = api(
        "POST", "org/admins/2", {"email": "member@corp.com", "display_name": "member"},
        token="tok-orgadmin",
    )
    assert status == 201, granted
    assert granted["user_id"] == 2
    assert granted["granted_by"] == 1

    # After: the same account is an administrator inside cudaweb, with the
    # capabilities that go with it - and nothing was asked of the control plane.
    assert api("GET", "me", token="tok-orguser")[1]["level"] == "org_admin"
    assert api("POST", "servers", {"name": "Now I can"}, token="tok-orguser")[0] == 201
    assert api("GET", "profiles/pending", token="tok-orguser")[0] == 200


def test_taking_it_back_returns_them_to_a_member(api):
    api("POST", "org/admins/2", {}, token="tok-orgadmin")
    assert api("GET", "me", token="tok-orguser")[1]["level"] == "org_admin"

    status, result = api("DELETE", "org/admins/2", token="tok-orgadmin")
    assert status == 200, result
    assert api("GET", "me", token="tok-orguser")[1]["level"] == "org_user"
    assert api("POST", "servers", {"name": "Nope"}, token="tok-orguser")[0] == 403


def test_a_granted_administrator_may_grant_others(api):
    # An organization whose only admin is away is an organization that stops.
    api("POST", "org/admins/2", {}, token="tok-orgadmin")
    assert api("POST", "org/admins/5", {}, token="tok-orguser")[0] == 201


def test_a_member_cannot_make_themselves_an_administrator(api):
    assert api("POST", "org/admins/2", {}, token="tok-orguser")[0] == 403
    assert api("GET", "me", token="tok-orguser")[1]["level"] == "org_user"


def test_nobody_edits_their_own_administrator_access(api):
    # Not even the person who already has it: an admin who revokes themselves
    # by accident may have locked the last administrator out.
    assert api("POST", "org/admins/1", {}, token="tok-orgadmin")[0] == 403
    assert api("DELETE", "org/admins/1", token="tok-orgadmin")[0] == 403


def test_standing_that_came_from_the_control_plane_cannot_be_revoked_here(api):
    # tok-orgadmin is an admin because the control plane says so. cudaweb did
    # not grant that and has no business taking it away.
    api("POST", "org/admins/2", {}, token="tok-orgadmin")
    status, body = api("DELETE", "org/admins/1", token="tok-orguser")
    # There is no grant to remove, and that is the whole answer: what the
    # control plane conferred is not cudaweb's to withdraw.
    assert status == 404, body
    assert api("GET", "me", token="tok-orgadmin")[1]["level"] == "org_admin"
    assert api("POST", "servers", {"name": "Still can"}, token="tok-orgadmin")[0] == 201


def test_a_grant_only_applies_inside_the_granting_organization(api):
    # user 4 is in org 99, not org 7. An admin of org 7 naming them changes
    # nothing for them - which is what lets this service work without holding a
    # roster it has no way to verify.
    api("POST", "org/admins/4", {}, token="tok-orgadmin")
    assert api("GET", "me", token="tok-outsider")[1]["level"] == "org_user"
    assert api("POST", "servers", {"name": "Nope"}, token="tok-outsider")[0] == 403


def test_the_admin_list_shows_who_was_granted_and_by_whom(api):
    api("POST", "org/admins/2", {"email": "member@corp.com", "display_name": "member"},
        token="tok-orgadmin")
    listed = api("GET", "org/admins", token="tok-orgadmin")[1]
    assert listed["may_grant"] is True
    assert listed["org_id"] == 7
    # The control-plane admin is not in the list: they were never granted here.
    assert [a["user_id"] for a in listed["admins"]] == [2]
    assert listed["admins"][0]["display_name"] == "member"
    assert listed["is_control_plane_admin"] is True


def test_a_personal_account_has_no_organization_to_administer(api):
    listed = api("GET", "org/admins", token="tok-pro")[1]
    assert listed["admins"] == []
    assert listed["org_id"] is None
    assert api("POST", "org/admins/2", {}, token="tok-pro")[0] == 409


def test_an_admin_can_delete_a_whole_feed(api, shared):
    _, staged = upload(api, shared["id"], "one.bin", b"aaaa", "tok-orguser")
    api("POST", f"servers/{shared['id']}/feed",
        {"body": "first", "attachment_ids": [staged["id"]]}, token="tok-orguser")
    api("POST", f"servers/{shared['id']}/feed", {"body": "second"}, token="tok-orgadmin")
    api("POST", f"servers/{shared['id']}/feed", {"body": "third"}, token="tok-orguser")
    assert len(api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]["posts"]) == 3

    # A member cannot empty a feed, their own posts included.
    assert api("DELETE", f"servers/{shared['id']}/feed", token="tok-orguser")[0] == 403

    status, result = api("DELETE", f"servers/{shared['id']}/feed", token="tok-orgadmin")
    assert status == 200, result
    assert result["posts_removed"] == 3
    assert result["files_removed"] == 1

    assert api("GET", f"servers/{shared['id']}/feed", token="tok-orgadmin")[1]["posts"] == []
    assert download(api, shared["id"], staged["id"], "tok-orgadmin")[0] == 404


def test_clearing_a_feed_leaves_files_nobody_posted_alone(api, shared):
    # Staged and never posted: it is the uploader's, in no feed, and clearing
    # the feed is not a reason to take it from them.
    _, mine = upload(api, shared["id"], "draft.txt", b"not posted", "tok-orguser")
    api("POST", f"servers/{shared['id']}/feed", {"body": "a post"}, token="tok-orguser")

    api("DELETE", f"servers/{shared['id']}/feed", token="tok-orgadmin")

    still = api("GET", f"servers/{shared['id']}/files", token="tok-orguser")[1]["files"]
    assert [f["id"] for f in still] == [mine["id"]]
    assert download(api, shared["id"], mine["id"], "tok-orguser")[0] == 200


def test_an_invite_admits_a_roomful_by_default(api):
    _, server = api("POST", "servers", {"name": "Open"}, token="tok-orgadmin")
    _, invite = api("POST", f"servers/{server['id']}/invites", {}, token="tok-orgadmin")
    # LinkdOut is the public half of cudaweb; an invite is not the thing that
    # limits a channel, the trust gate is.
    assert invite["max_uses"] == 999

def test_a_server_carries_the_model_it_was_created_with(api):
    _, server = api(
        "POST", "servers", {"name": "Modelled", "model_id": "Qwen/Qwen3-4B"}, token="tok-orgadmin"
    )
    assert server["model_id"] == "Qwen/Qwen3-4B"

    _, invite = api("POST", f"servers/{server['id']}/invites", {"max_uses": 5}, token="tok-orgadmin")
    _, joined = api("POST", "servers/join", {"code": invite["code"]}, token="tok-outsider")
    # A joining member is told which model to fetch, which is what makes the
    # automatic download possible at all.
    assert joined["model_id"] == "Qwen/Qwen3-4B"
