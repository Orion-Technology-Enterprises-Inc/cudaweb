# LinkdOut

Servers, membership and feeds for cudaweb. A **separate service** from the
alphaweb control plane, so it can be deployed, upgraded and reasoned about on
its own.

A LinkdOut *server* is a cudawebDC swarm seen from the social side: someone
hosts it, people are invited into it, and the host decides how much of their
machine it may use.

## Why it keeps no accounts

It borrows them. Every request carries the bearer token the desktop app already
holds, and this service asks alphaweb `/auth/me` who that is. Two reasons that
is worth a network hop:

- **No shared signing key.** LinkdOut can be run by someone who is not trusted
  with alphaweb's token secret, which is most of the point of separating it.
- **Roles stay current.** Losing an organization role takes effect here within
  a minute, because the answer comes from the service that knows. A locally
  cached "is an admin" is exactly the thing that goes stale in the direction
  that hurts.

Identities are cached for `LINKDOUT_IDENTITY_TTL_S` (60s by default).

## Account levels

Derived per request, never stored:

| level | may create servers | how it is derived |
|---|---|---|
| `org_admin` | yes | `org_role` is owner or admin, or a global admin |
| `personal_pro` | yes | email listed in `LINKDOUT_PERSONAL_PRO_EMAILS` |
| `org_user` | no | belongs to an organization |
| `personal` | no | everything else |

`personal_pro` is an explicit list on purpose. A level has to be derived from
something the account holder cannot set — billing state, or a hardware
attestation for a provider tier — and until Personal Pro is billable there is
nothing to derive it from. A list is honest about that; a database flag anyone
could flip would not be.

## Trusted is the gate

A membership row is trusted or it is not, and untrusted grants nothing: no
feed, no roster, and no overlay address — so an untrusted member cannot point
cudawebDC at the server. Requests from a stranger get `404`, not `403`: that a
private server exists is itself something its members have not agreed to
publish.

## Tailscale

A server stores the overlay address of the machine hosting it, which on a
Tailscale network is its `100.x` address with the coordinator port. Two
machines in different buildings have no other way to find each other, so this
field is what makes a server joinable at all. The desktop app fills it in from
cudawebDC rather than asking anyone to type it.

## Run it

```bash
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8100
```

Or `docker build -t linkdout . && docker run -p 8100:8100 linkdout`.

| variable | default | meaning |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./linkdout.db` | Postgres URL in production |
| `LINKDOUT_ALPHAWEB_API` | `https://api.alphaweb.space/api/v1` | where identities are verified |
| `LINKDOUT_PERSONAL_PRO_EMAILS` | empty | comma-separated Personal Pro accounts |
| `LINKDOUT_IDENTITY_TTL_S` | `60` | identity cache lifetime |
| `LINKDOUT_CORS_ORIGINS` | `*` | comma-separated origins |

The desktop app reaches it through its own proxy route and needs
`LINKDOUT_API_URL` set to this service's `/api/v1` base — it defaults to
`http://127.0.0.1:8100/api/v1`.

## Tests

```bash
pip install pytest
python -m pytest tests/ -q
```

They stub the one call that leaves this service and drive everything else for
real, against a real database. What they check is not CRUD but the two rules
the design rests on: who may create a server, and what an untrusted member can
see.
