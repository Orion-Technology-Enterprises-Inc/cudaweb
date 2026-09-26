#!/bin/bash

# Script to open DMG and launch app with visible logs
# Usage: ./scripts/open-dmg-with-logs.sh [path-to-dmg]

DMG_PATH="${1:-dist/mac/*.dmg}"

# Find the first DMG file if path contains wildcard
if [[ "$DMG_PATH" == *"*"* ]]; then
  DMG_PATH=$(ls -t $DMG_PATH 2>/dev/null | head -1)
fi

if [ ! -f "$DMG_PATH" ]; then
  echo "❌ DMG not found: $DMG_PATH"
  echo "Usage: $0 [path-to-dmg]"
  exit 1
fi

echo "📦 Opening DMG: $DMG_PATH"

# Mount the DMG
MOUNT_POINT=$(hdiutil attach "$DMG_PATH" -nobrowse -noverify -noautoopen | grep -E '^/dev/' | awk '{print $3}')

if [ -z "$MOUNT_POINT" ]; then
  echo "❌ Failed to mount DMG"
  exit 1
fi

echo "✅ DMG mounted at: $MOUNT_POINT"

# Find the .app bundle
APP_PATH=$(find "$MOUNT_POINT" -name "*.app" -type d | head -1)

if [ -z "$APP_PATH" ]; then
  echo "❌ No .app bundle found in DMG"
  hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1
  exit 1
fi

echo "📱 Found app: $APP_PATH"
echo ""
echo "🚀 Launching app with logs visible..."
echo "   (Logs will appear in this terminal)"
echo "   Press Ctrl+C to stop"
echo ""

# Launch the app with visible console output
# This redirects stdout/stderr to terminal
echo "🚀 Launching: $APP_PATH"
open -a "$APP_PATH"

# Wait a moment for app to start
sleep 3

# Monitor system logs for the app
APP_NAME=$(basename "$APP_PATH" .app)
echo "📊 Monitoring logs for: $APP_NAME"
echo "   (Also check Console.app for system logs)"
echo "   Press Ctrl+C to stop monitoring"
echo ""

# Stream logs from Console.app (macOS unified logging)
# Filter by process name and show all levels
log stream --predicate 'processImagePath contains "$APP_NAME" OR process == "$APP_NAME"' --level debug --style compact 2>/dev/null || \
log stream --predicate 'process == "$APP_NAME"' --level debug 2>/dev/null || \
echo "⚠️  Could not stream logs. Check Console.app manually or view log files:"
echo "   ~/Library/Application Support/CudaWeb/logs/"
echo ""
echo "💡 Alternative: Run the app from terminal to see logs:"
echo "   \"$APP_PATH/Contents/MacOS/$APP_NAME\""
