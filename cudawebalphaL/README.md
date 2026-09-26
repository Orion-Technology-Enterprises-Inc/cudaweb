# cudawebalphaL — CudaWeb Linux (.deb) build workspace

This folder builds the **Linux `.deb`** of CudaWeb. It deliberately does **not**
contain a copy of the application source.

## Why there is no source here

`cudawebalpha/client` is the single codebase. Forking it into a second tree
would give you two apps that drift apart within a week, and the Windows and
Linux nodes have to speak the *same* wire protocol to peer with each other —
which is the whole point of the Linux build existing.

So this workspace holds only what is genuinely Linux-specific:

    scripts/build-deb.sh        driver: builds ../cudawebalpha/client for linux
    packaging/debian/           control-file fragments, desktop entry, systemd unit
    packaging/postinst          -> symlinked from client/build/deb/postinst
    dist/                       output: cudaweb_<version>_amd64.deb

## Building

Run on Linux (or WSL2 with a working `dpkg-deb`). Cross-building a `.deb` from
Windows is not supported — `electron-builder` needs `dpkg`/`fakeroot`.

```bash
cd cudawebalphaL
./scripts/build-deb.sh
```

The script runs, in order:

1. `pnpm install` in `../cudawebalpha/client`
2. `prisma generate` (the schema's `binaryTargets` already include
   `debian-openssl-3.0.x` and `linux-musl-openssl-3.0.x`)
3. `next build`
4. `electron-builder --linux deb --x64`
5. copies the artifact into `cudawebalphaL/dist/`

## Windows ↔ Linux interop

Both platforms ship the same node identity and transport:

| | value |
|---|---|
| coordinator | TCP **31330** |
| gateway (OpenAI-compatible) | TCP **31331** |
| block data plane | TCP **31332** |
| transport | gRPC over TLS, mutual auth |
| identity | X.509 issued by the cluster CA at enrollment |

Nothing in the node path uses a Unix socket, a named pipe, or a
platform-specific IPC mechanism, so a Linux worker and a Windows worker join
the same coordinator and route blocks to each other once both are approved.

The Windows installer opens the same three ports (`client/build/installer.nsh`)
that `postinst` opens here, so a fresh install on either OS is reachable on a
private network without further configuration.
