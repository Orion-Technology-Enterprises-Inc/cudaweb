#!/bin/bash

# Script to check Prisma in DMG file

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_PATH="$PROJECT_ROOT/dist"
PRODUCT_NAME="CudaWeb"
APP_NAME="${PRODUCT_NAME}.app"

echo "=========================================="
echo "Checking Prisma Client in DMG"
echo "=========================================="
echo ""

# Find DMG files
DMG_FILES=$(find "$DIST_PATH" -name "*.dmg" -not -name "*.blockmap" 2>/dev/null)

if [ -z "$DMG_FILES" ]; then
    echo "❌ No DMG files found in: $DIST_PATH"
    exit 1
fi

echo "Found DMG files:"
echo "$DMG_FILES" | while read -r dmg; do
    echo "  - $dmg"
done
echo ""

# Check if DMG is mounted
MOUNT_POINT=$(hdiutil info | grep -A 1 "$(basename "$(echo "$DMG_FILES" | head -1)")" | grep "/Volumes" | awk '{print $3}' | head -1)

if [ -z "$MOUNT_POINT" ]; then
    echo "DMG is not mounted. Mounting first DMG..."
    FIRST_DMG=$(echo "$DMG_FILES" | head -1)
    MOUNT_POINT=$(hdiutil attach "$FIRST_DMG" | grep "/Volumes" | awk '{print $3}' | head -1)
    
    if [ -z "$MOUNT_POINT" ]; then
        echo "❌ Failed to mount DMG"
        exit 1
    fi
    
    echo "✓ Mounted at: $MOUNT_POINT"
    AUTO_UNMOUNT=true
else
    echo "✓ DMG already mounted at: $MOUNT_POINT"
    AUTO_UNMOUNT=false
fi

# Check app bundle in DMG
APP_BUNDLE="$MOUNT_POINT/$APP_NAME"

if [ ! -d "$APP_BUNDLE" ]; then
    echo "❌ App bundle not found in DMG: $APP_BUNDLE"
    echo "   Available files:"
    ls -la "$MOUNT_POINT" | head -10
    if [ "$AUTO_UNMOUNT" = true ]; then
        hdiutil detach "$MOUNT_POINT" > /dev/null 2>&1
    fi
    exit 1
fi

echo ""
echo "Checking app bundle in DMG: $APP_BUNDLE"
echo "----------------------------------------"

NODE_MODULES="$APP_BUNDLE/Contents/Resources/app/node_modules"

if [ ! -d "$NODE_MODULES" ]; then
    echo "  ❌ node_modules directory not found"
    if [ "$AUTO_UNMOUNT" = true ]; then
        hdiutil detach "$MOUNT_POINT" > /dev/null 2>&1
    fi
    exit 1
fi

# Check for .prisma
PRISMA_PATH="$NODE_MODULES/.prisma/client/default.js"
PRISMA_CLIENT_PATH="$NODE_MODULES/prisma-client/client/default.js"

if [ -f "$PRISMA_PATH" ]; then
    SIZE=$(stat -f%z "$PRISMA_PATH" 2>/dev/null || echo "unknown")
    echo "  ✓ .prisma/client/default.js found (${SIZE} bytes)"
else
    echo "  ❌ .prisma/client/default.js NOT FOUND"
fi

if [ -f "$PRISMA_CLIENT_PATH" ]; then
    SIZE=$(stat -f%z "$PRISMA_CLIENT_PATH" 2>/dev/null || echo "unknown")
    echo "  ✓ prisma-client/client/default.js found (${SIZE} bytes)"
else
    echo "  ❌ prisma-client/client/default.js NOT FOUND"
fi

# Check @prisma/client package
PRISMA_PACKAGE="$NODE_MODULES/@prisma/client"
if [ -d "$PRISMA_PACKAGE" ]; then
    echo "  ✓ @prisma/client package found"
else
    echo "  ❌ @prisma/client package NOT FOUND"
fi

echo ""
echo "=========================================="
echo "Comparison with dist/ app bundles"
echo "=========================================="

DIST_BUNDLES=$(find "$DIST_PATH" -name "$APP_NAME" -type d 2>/dev/null)
if [ -n "$DIST_BUNDLES" ]; then
    echo "App bundles in dist/:"
    echo "$DIST_BUNDLES" | while read -r bundle; do
        DIST_PRISMA="$bundle/Contents/Resources/app/node_modules/.prisma/client/default.js"
        if [ -f "$DIST_PRISMA" ]; then
            echo "  ✓ $bundle - HAS Prisma"
        else
            echo "  ❌ $bundle - MISSING Prisma"
        fi
    done
else
    echo "  No app bundles found in dist/"
fi

if [ "$AUTO_UNMOUNT" = true ]; then
    echo ""
    echo "Unmounting DMG..."
    hdiutil detach "$MOUNT_POINT" > /dev/null 2>&1
    echo "✓ Unmounted"
fi
