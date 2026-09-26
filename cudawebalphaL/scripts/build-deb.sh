#!/usr/bin/env bash
#
# Build the CudaWeb .deb (and AppImage) from the shared client source, for the
# architecture of THIS machine:
#
#   x86_64 Linux           -> cudaweb-<version>-amd64.deb
#   DGX Spark / arm64 Linux -> cudaweb-<version>-arm64.deb
#
# Must run on Linux. electron-builder shells out to dpkg-deb and fakeroot, and
# native modules (sharp, Prisma's engine, Electron) are installed for the host
# CPU - so the arm64 package has to be built on an arm64 machine.
#
# This calls the same scripts/build-electron.js the Windows build uses, so the
# Linux package gets the same Prisma engines, route check and GGUF-converter
# check. An earlier version called electron-builder directly and skipped all
# of them.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLIENT="$(cd "$HERE/../cudawebalpha/client" && pwd)"
OUT="$HERE/dist"

case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) echo "ERROR: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

echo "==> client source : $CLIENT"
echo "==> architecture  : $ARCH"
echo "==> artifact out  : $OUT"

missing=()
for tool in dpkg-deb fakeroot node pnpm; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if [ ${#missing[@]} -gt 0 ]; then
    echo "ERROR: missing: ${missing[*]}" >&2
    echo "  sudo apt install -y dpkg fakeroot" >&2
    echo "  Node 20+: https://nodejs.org  then  npm i -g pnpm" >&2
    exit 1
fi

PYBIN="$(command -v python3.12 || command -v python3 || true)"
if [ -z "$PYBIN" ]; then
    echo "WARNING: no python3 on PATH. The packaged app bootstraps its own venv" >&2
    echo "         and needs Python >= 3.12 with venv at runtime:" >&2
    echo "         sudo apt install -y python3 python3-venv" >&2
else
    echo "==> python        : $PYBIN ($("$PYBIN" -V 2>&1))"
fi

cd "$CLIENT"

# .env is not in git. Its values are all public (control-plane URL, local
# ports) and identical to .env.example, which is. Without it the build bakes
# no NEXT_PUBLIC_API_URL and sign-in posts to the wrong server.
if [ ! -f .env ]; then
    cp .env.example .env
    echo "==> created .env from .env.example"
fi

export DATABASE_URL="${DATABASE_URL:-file:./prisma/db.sqlite}"
export CSC_IDENTITY_AUTO_DISCOVERY=false

echo "==> installing dependencies"
pnpm install --no-frozen-lockfile

echo "==> building (prisma, next, electron-builder)"
node scripts/build-electron.js --platform=linux --arch="$ARCH"

mkdir -p "$OUT"
find "$CLIENT/dist" -maxdepth 1 \( -name '*.deb' -o -name '*.AppImage' \) -print -exec cp {} "$OUT/" \;

echo
echo "Done. Artifacts in $OUT:"
ls -la "$OUT"
echo
echo "Install with:  sudo apt install $OUT/cudaweb-*-$( [ "$ARCH" = x64 ] && echo amd64 || echo arm64 ).deb"
