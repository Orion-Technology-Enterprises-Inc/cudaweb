# PAIR relay v1

Ollama models between NVIDIA PAIR machines on different networks (e.g. over
Tailscale), between alphaweb (Mac) and cudaweb (Windows/Linux), using **stock
NVIDIA PAIR**. No PAIR build is modified or shipped.

This file is the same in both repositories. So are `lib/pair/relay-core.js` and
`lib/pair/relay-core.test.js` (cudaweb: under `cudawebalpha/client/`). Change
them together.

## Why

PAIR routes an Ollama request only to paired machines it finds over mDNS, and
mDNS does not cross Tailscale or other routed networks. PAIR can still **pair**
across them: type the other machine's address (e.g. its `100.x` Tailscale IP)
in PAIR's *Add node* and enter the PIN. Both machines then hold each other's
pinned certificate. PAIR also accepts plain requests on its router
(`127.0.0.1:11434`) from the same machine.

The relay uses both: our apps carry requests between machines, and each relay
hands them only to **its own machine's** PAIR router.

```
caller app ── signed HTTP (Tailscale / LAN) ──► peer app :1717 /api/pair-relay/v1/...
                                                  └─► peer's PAIR router 127.0.0.1:11434
                                                        └─► peer's Ollama (or its LAN PAIR peers)
```

## Protocol

All routes are on the app server port, **1717** in both apps
(`PAIR_RELAY_PORT` overrides it, e.g. 1718 for alphaweb `next dev`).

| Route | Auth | Does |
|---|---|---|
| `GET /api/pair-relay/v1/identity` | none | `{ app, relay: 1, pairUuid, clusterId }` — tells a peer this machine runs the relay |
| `GET /api/pair-relay/v1/models` | signed | this machine's PAIR router model list (OpenAI `{ data: [{ id }] }`) |
| `POST /api/pair-relay/v1/chat/completions` | signed | forwarded to this machine's PAIR router (`/v1/chat/completions`), streamed back |

### Signing

The caller signs, with its PAIR private key (`<PAIR data>/cluster/node.key`,
Ed25519, no prehash), these lines joined with `\n`:

```
pair-relay/v1
<METHOD>
<path>            e.g. /api/pair-relay/v1/chat/completions
<PAIR cluster id>
<caller PAIR uuid>
<callee PAIR uuid>
<unix time ms>
<nonce>           18 random bytes, base64url
<sha256 hex of the request body>   (empty body hashes as empty)
```

Headers: `x-pair-relay-from`, `-to`, `-cluster`, `-time`, `-nonce`, `-signature`
(base64).

The callee accepts only when **all** hold:

1. it is in a PAIR cluster, the request names **its** PAIR uuid, and the same cluster;
2. the caller is a confirmed, non-tombstoned member in PAIR's `members.json`;
3. the time is within 60 s of the callee's clock;
4. the nonce was not used in the last 2 minutes;
5. the signature verifies against the certificate **PAIR pinned** for the caller
   (`cluster/trusted/<uuid>.json`, checked against its recorded fingerprint).

Errors are `{ "error": { "message", "type": "pair_relay" } }` with 401/403/503.

### Rules

- PAIR's files are **read, never written**. The private key is read only to sign;
  it is never logged, returned or sent.
- A relay forwards **only to its own machine's PAIR router** and never onward,
  so requests cannot loop between sites.
- Responses are not signed: run the relay over Tailscale (WireGuard) or a LAN you trust.

### Discovery and models

- Peers: members of the PAIR cluster (`members.json`, at the address PAIR
  recorded when pairing) whose `identity` answers with `relay: 1` and the same
  PAIR uuid and cluster. Cached 20 s.
- Relay-only models: each peer's models **minus** the models this machine's own
  PAIR router already reaches. Machines on the same network come through PAIR
  directly and are never listed twice.

## In each app

| | alphaweb (Mac) | cudaweb (Windows/Linux) |
|---|---|---|
| Serve | `app/api/pair-relay/v1/*` | `app/api/pair-relay/v1/*` |
| Use | Distributed Compute model picker, *Through NVIDIA PAIR* group (`<machine> · other network`); provider `pair-relay` | Provider **NVIDIA PAIR (other networks)** → loopback endpoint `http://127.0.0.1:1717/api/pair-relay/local/v1` (`/models`, `/chat/completions`; `model@machine` pins one) |
| Status | PAIR panel: machines with a *Relay* badge, relay models | — |

## Setting up two machines

1. Both machines: NVIDIA PAIR (official build) running, Tailscale connected,
   alphaweb or cudaweb running.
2. On one machine, PAIR → *Add node* → the other machine's Tailscale IP → PIN.
3. Allow inbound TCP **1717** on the Tailscale interface (Windows Firewall:
   the Tailscale adapter is often on the *Public* profile).
4. alphaweb: the other machine appears in the PAIR panel with a *Relay* badge,
   and its Ollama models in the model picker. cudaweb: choose the
   *NVIDIA PAIR (other networks)* provider.

Check from a terminal (no signature needed):

```
curl http://<other machine>:1717/api/pair-relay/v1/identity
```

## Tests

`node --test lib/pair/relay-core.test.js` (needs `openssl`): signing, every
refusal (tampered body/path/method/target, replay, stale time, unsigned,
unpinned, foreign cluster, non-member, forged signature), and discovery + chat
through a stand-in PAIR router.

## Not covered

- Machines that run only PAIR (no alphaweb/cudaweb) on another network are not
  reachable this way; PAIR itself cannot route to them.
- One-hop only by design: a site's own LAN PAIR peers are reachable because the
  remote PAIR router routes to them, but relays never chain.
