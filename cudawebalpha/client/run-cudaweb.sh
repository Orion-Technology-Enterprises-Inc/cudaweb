#!/bin/bash

# Quick CudaWeb Runner - Simple version
# Usage: ./run-cudaweb.sh [--dev]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"
LOG_DIR="$HOME/Library/Application Support/cudaweb/logs"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
LOG_FILE="$LOG_DIR/cudaweb-${TIMESTAMP}.log"

mkdir -p "$LOG_DIR"

echo "🚀 Starting CudaWeb..."
echo "📝 Logs: $LOG_FILE"
echo ""

cd "$PROJECT_DIR"

if [ "$1" = "--dev" ]; then
    echo "[DEV MODE] Starting Next.js + Electron..."
    pnpm electron-dev 2>&1 | tee "$LOG_FILE"
else
    echo "[PRODUCTION MODE] Starting Electron only..."
    pnpm electron 2>&1 | tee "$LOG_FILE"
fi
