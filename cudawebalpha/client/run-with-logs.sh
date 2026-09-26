#!/bin/bash

# CudaWeb Runner with Full Logging
# This script runs CudaWeb and captures ALL logs including Python training output

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"
LOG_DIR="$HOME/Library/Application Support/cudaweb/logs"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
LOG_FILE="$LOG_DIR/cudaweb-terminal-${TIMESTAMP}.log"

# Create log directory if it doesn't exist
mkdir -p "$LOG_DIR"

echo "=========================================="
echo "CudaWeb Terminal Runner with Logging"
echo "=========================================="
echo ""
echo "Project directory: $PROJECT_DIR"
echo "Log file: $LOG_FILE"
echo ""
echo "All output (including Python training logs) will be:"
echo "  1. Displayed in this terminal"
echo "  2. Saved to: $LOG_FILE"
echo ""
echo "Press Ctrl+C to stop"
echo "=========================================="
echo ""

# Function to cleanup on exit
cleanup() {
    echo ""
    echo "=========================================="
    echo "CudaWeb stopped"
    echo "Logs saved to: $LOG_FILE"
    echo "=========================================="
    exit 0
}

trap cleanup SIGINT SIGTERM

# Check if Next.js dev server is needed
if [ "$1" = "--dev" ] || [ "$1" = "-d" ]; then
    echo "[INFO] Starting in DEV mode (Next.js + Electron)..."
    echo "[INFO] This will start both Next.js dev server and Electron app"
    echo ""
    
    # Run electron-dev script and capture all output
    cd "$PROJECT_DIR"
    pnpm electron-dev 2>&1 | tee "$LOG_FILE"
else
    echo "[INFO] Starting in PRODUCTION mode (Electron only)..."
    echo "[INFO] Make sure Next.js is built and running on port 1717"
    echo ""
    
    # Run electron script and capture all output
    cd "$PROJECT_DIR"
    pnpm electron 2>&1 | tee "$LOG_FILE"
fi
