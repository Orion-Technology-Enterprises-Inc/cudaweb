#!/usr/bin/env bash
#
# Build the CudaWeb .deb from the shared client source.
#
# Must run on Linux (or WSL2). electron-builder shells out to dpkg-deb and
# fakeroot for the deb target; neither exists on Windows.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLIENT="$(cd "$HERE/../cudawebalpha/client" && pwd)"
OUT="$HERE/dist"

echo "==> client source : $CLIENT"
echo "==> artifact out  : $OUT"

for tool in dpkg-deb fakeroot; do
    command -v "$tool" >/dev/null 2>&1 || {
        echo "ERROR: $tool not found. Install with: sudo apt install dpkg fakeroot" >&2
        exit 1
    }
done

command -v pnpm >/dev/null 2>&1 || {
    echo "ERROR: pnpm not found. Install with: npm i -g pnpm" >&2
    exit 1
}

PYBIN="$(command -v python3.12 || command -v python3 || true)"
if [ -z "$PYBIN" ]; then
    echo "WARNING: no python3 on PATH. The packaged app bootstraps its own venv" >&2
    echo "         and needs Python >= 3.12 at runtime." >&2
else
    echo "==> python        : $PYBIN ($("$PYBIN" -V 2>&1))"
fi

cd "$CLIENT"
export DATABASE_URL="${DATABASE_URL:-file:./prisma/db.sqlite}"
export CSC_IDENTITY_AUTO_DISCOVERY=false

echo "==> installing dependencies"
pnpm install --no-frozen-lockfile

echo "==> generating prisma client (linux engines)"
pnpm exec prisma generate
pnpm run prisma:prepare

echo "==> building next"
pnpm exec next build

echo "==> packaging deb"
pnpm exec electron-builder --linux deb --x64

mkdir -p "$OUT"
find "$CLIENT/dist" -maxdepth 1 -name '*.deb' -print -exec cp {} "$OUT/" \;

echo
echo "Done. Artifacts in $OUT:"
ls -la "$OUT"
echo
echo "Install with:  sudo apt install $OUT/*.deb"
