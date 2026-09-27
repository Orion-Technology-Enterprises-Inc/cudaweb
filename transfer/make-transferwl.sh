#!/usr/bin/env bash
#
# Build "linux update.zip" / "linux update.tar.gz" - the Linux handoff - from the
# COMMITTED tree. Run from the repository root (Git Bash on Windows works):
#
#   ./transfer/make-transferwl.sh [output-dir]      (default: repository root)
#
# Built from git, never by copying the working folder: `git archive` with
# core.eol=lf gives Linux-correct line endings and only committed files, so
# no stray build output, database or uncommitted edit can leak into it.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
OUT="${1:-$ROOT}"
# Git Bash on Windows: GNU tar reads "C:/..." as a remote host called C, and
# Windows' tar.exe wants C:\... - so keep a POSIX form and a native form.
if command -v cygpath >/dev/null 2>&1; then
    OUT="$(cygpath -u "$OUT")"
fi
mkdir -p "$OUT"
cd "$ROOT"

if [ -n "$(git status --porcelain)" ]; then
    echo "ERROR: uncommitted changes. Commit first - the transfer is built from HEAD." >&2
    git status --short >&2
    exit 1
fi

COMMIT="$(git rev-parse --short HEAD)"
VERSION="$(node -p "require('./cudawebalpha/client/package.json').version" 2>/dev/null || echo unknown)"
STAGE="$(mktemp -d)"
PKG="$STAGE/linux update"
mkdir -p "$PKG/source"

echo "==> cudaweb $VERSION at $COMMIT"

# The repository, as a bundle git can clone from.
git bundle create "$PKG/cudaweb.bundle" HEAD main >/dev/null 2>&1
git bundle verify "$PKG/cudaweb.bundle" >/dev/null 2>&1

# The same code as plain files, LF endings.
git -c core.eol=lf -c core.autocrlf=false archive HEAD -- cudawebalpha cudawebalphaL | tar -x -C "$PKG/source"

# Guides at the top level.
git -c core.eol=lf -c core.autocrlf=false archive HEAD -- \
    transferwl.txt "Hello cudaworld.txt" "cudaweb 2.1 evaluation.txt" "engineering overview" \
    | tar -x -C "$PKG"
git -c core.eol=lf -c core.autocrlf=false archive HEAD -- transfer \
    | tar -x -C "$STAGE"
for f in "README - START HERE.txt" "FIRST MESSAGE FOR CLAUDE.txt" "linux coordination.txt"; do
    mv "$STAGE/transfer/$f" "$PKG/"
done
rm -rf "$STAGE/transfer"

BUNDLE_SHA="$(sha256sum "$PKG/cudaweb.bundle" | cut -d' ' -f1)"
cat > "$PKG/VERSION.txt" <<EOF
cudaweb $VERSION
commit  $(git rev-parse HEAD)
date    $(git log -1 --format=%cI)
built   $(date -u +%Y-%m-%dT%H:%M:%SZ)
bundle  sha256 $BUNDLE_SHA
EOF

# Checksums of everything, relative paths, verifiable with `sha256sum -c`.
( cd "$PKG" && find . -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt )

rm -f "$OUT/linux update.zip" "$OUT/linux update.tar.gz"
if [ -x /c/Windows/System32/tar.exe ]; then
    # Windows' own tar writes zip entries with forward slashes. PowerShell's
    # Compress-Archive writes backslashes, which unzip on Linux turns into
    # literal file names - never use it for this.
    ( cd "$STAGE" && /c/Windows/System32/tar.exe -a -c -f "$(cygpath -w "$OUT/linux update.zip")" "linux update" )
elif command -v zip >/dev/null 2>&1; then
    ( cd "$STAGE" && zip -qr "$OUT/linux update.zip" "linux update" )
fi
tar --force-local -czf "$OUT/linux update.tar.gz" -C "$STAGE" "linux update"

rm -rf "$STAGE"
echo "==> $(ls -la "$OUT/linux update.zip" 2>/dev/null | awk '{print $5}') bytes  $OUT/linux update.zip"
echo "==> $(ls -la "$OUT/linux update.tar.gz" | awk '{print $5}') bytes  $OUT/linux update.tar.gz"
echo "==> bundle sha256 $BUNDLE_SHA"
