#!/bin/bash
# Quick script to run the packaged app and view console output

APP_PATH="dist/mac-arm64/CudaWeb.app/Contents/MacOS/CudaWeb"
APP_NAME="CudaWeb"

if [ ! -f "$APP_PATH" ]; then
    echo "Error: App not found at $APP_PATH"
    echo "Please build the app first: pnpm electron-build-mac"
    exit 1
fi

# Check if app is already running
if pgrep -f "$APP_NAME" > /dev/null; then
    echo "⚠️  CudaWeb is already running!"
    echo ""
    echo "Options:"
    echo "  1. Kill existing instance and start new one"
    echo "  2. Keep existing instance running (exit)"
    echo ""
    read -p "Kill existing instance? (y/N): " -n 1 -r
    echo ""
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo "Killing existing CudaWeb processes..."
        pkill -f "$APP_NAME"
        sleep 1
        echo "✓ Old instance killed"
    else
        echo "Keeping existing instance. Exiting."
        exit 0
    fi
fi

echo "Running CudaWeb and showing console output..."
echo "Press Ctrl+C to stop"
echo "----------------------------------------"
echo ""

# Run the app and show all output
"$APP_PATH" 2>&1 | tee app-console.log
