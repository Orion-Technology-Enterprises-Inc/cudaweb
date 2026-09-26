#!/bin/bash

# Script to view app logs from a running or previously run app
# Usage: ./scripts/view-app-logs.sh [follow]

FOLLOW="${1:-}"

# Get app's userData directory (where logs are stored)
# Default location: ~/Library/Application Support/CudaWeb/logs
LOG_DIR="$HOME/Library/Application Support/CudaWeb/logs"

if [ ! -d "$LOG_DIR" ]; then
  echo "❌ Log directory not found: $LOG_DIR"
  echo "   App may not have run yet, or logs are in a different location"
  exit 1
fi

echo "📁 Log directory: $LOG_DIR"
echo ""

# List all log files
LOG_FILES=$(ls -t "$LOG_DIR"/*.log 2>/dev/null)

if [ -z "$LOG_FILES" ]; then
  echo "❌ No log files found"
  exit 1
fi

echo "📄 Available log files:"
ls -lh "$LOG_DIR"/*.log | awk '{print "   " $9 " (" $5 ")"}'
echo ""

# Show most recent log file
LATEST_LOG=$(ls -t "$LOG_DIR"/*.log | head -1)
echo "📊 Latest log: $(basename "$LATEST_LOG")"
echo ""

if [ "$FOLLOW" == "follow" ] || [ "$FOLLOW" == "-f" ]; then
  echo "👀 Following log file (Ctrl+C to stop)..."
  echo ""
  tail -f "$LATEST_LOG"
else
  echo "📋 Last 50 lines:"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  tail -n 50 "$LATEST_LOG"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo ""
  echo "💡 Tip: Use '$0 follow' to follow the log in real-time"
fi
