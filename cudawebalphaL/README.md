# cudawebalphaL — CudaWeb Linux build workspace

This folder builds the **Linux `.deb` and AppImage** of CudaWeb, for x86_64
Linux and for arm64 (NVIDIA DGX Spark / GB10 on DGX OS 7). It deliberately
does **not** contain a copy of the application source.

## Why there is no source here

`cudawebalpha/client` is the single codebase. The Windows and Linux nodes have
to speak exactly the same protocol to peer, and two copies of the source drift
apart within a week.

    scripts/build-deb.sh        driver: builds ../cudawebalpha/client for THIS machine's arch
    packaging/debian/           reference material only (see "Headless node" below)
    dist/                       output: cudaweb-<version>-<arch>.deb / .AppImage

The package's install/remove scripts live with the source, in
`../cudawebalpha/client/build/deb/{postinst,prerm}`.

## Building

On the Linux machine itself (x86_64 builds amd64, a DGX Spark builds arm64):

```bash
sudo apt install -y dpkg fakeroot python3 python3-venv
# Node 20+ and pnpm
cd cudawebalphaL
./scripts/build-deb.sh
```

It runs `pnpm install` then `node scripts/build-electron.js --platform=linux
--arch=<host>`, which is the same pipeline the Windows installer uses.

## Windows ↔ Linux interop — the ports that are actually used

| Port  | Bound to | Who dials it | What it carries |
|-------|----------|--------------|-----------------|
| 1717  | all interfaces | peers | the app's own server: block traffic (`/api/cudawebdc/v1/blocks/*`), documents, LinkdOut |
| 31330 | all interfaces | members | coordinator (forwarded inside the app to 31329) |
| 31329 | loopback | the app | coordinator process |
| 31331 | loopback | the app | gateway (OpenAI-compatible, tokenizer + LM head) |
| 31333 | loopback | the app | block server |
| 31334 | loopback | NVIDIA PAIR | cudaweb engine for PAIR (see `docs/PAIR-INTEGRATION.md`) |
| 8100  | loopback | the app | LinkdOut service |

Transport is plain HTTP on a private network or a Tailscale overlay; nodes
authenticate with enrollment codes and per-node tokens. Only **1717 and 31330**
need to be reachable from other machines, and `postinst` opens exactly those
(ufw or firewalld) to private ranges and `100.64.0.0/10` (Tailscale) — the
same scope as the Windows installer.

A node advertises the address the OS routes toward the coordinator it joined,
so a Docker bridge (`docker0`, 172.17.0.1 — present on DGX OS by default) is
never published as a node's address.

## Headless node

Not supported yet. The block server binds loopback and is reached through the
app's port 1717, so a node needs the desktop app running.
`packaging/debian/cudaweb-node.service` is kept only as a starting point and is
not installed by the package.
