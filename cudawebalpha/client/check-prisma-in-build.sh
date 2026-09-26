#!/bin/bash

# Script to check if Prisma client is included in packaged app bundles

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_PATH="$PROJECT_ROOT/dist"
PRODUCT_NAME="CudaWeb"
APP_NAME="${PRODUCT_NAME}.app"

echo "=========================================="
echo "Checking Prisma Client in Build"
echo "=========================================="
echo ""

if [ ! -d "$DIST_PATH" ]; then
    echo "❌ Dist directory not found: $DIST_PATH"
    echo "   Run a build first: npm run build-mac"
    exit 1
fi

# Find all app bundles
APP_BUNDLES=$(find "$DIST_PATH" -name "$APP_NAME" -type d 2>/dev/null)

if [ -z "$APP_BUNDLES" ]; then
    echo "❌ No app bundles found in: $DIST_PATH"
    echo "   Available files:"
    ls -la "$DIST_PATH" | head -10
    exit 1
fi

echo "Found app bundles:"
echo "$APP_BUNDLES" | while read -r bundle; do
    echo "  - $bundle"
done
echo ""

# Check each bundle
FOUND_COUNT=0
MISSING_COUNT=0

echo "$APP_BUNDLES" | while read -r bundle; do
    echo "Checking: $bundle"
    echo "----------------------------------------"
    
    NODE_MODULES="$bundle/Contents/Resources/app/node_modules"
    
    if [ ! -d "$NODE_MODULES" ]; then
        echo "  ❌ node_modules directory not found"
        echo ""
        continue
    fi
    
    # Check for .prisma
    PRISMA_PATH="$NODE_MODULES/.prisma/client/default.js"
    PRISMA_CLIENT_PATH="$NODE_MODULES/prisma-client/client/default.js"
    
    if [ -f "$PRISMA_PATH" ]; then
        SIZE=$(stat -f%z "$PRISMA_PATH" 2>/dev/null || stat -c%s "$PRISMA_PATH" 2>/dev/null || echo "unknown")
        echo "  ✓ .prisma/client/default.js found (${SIZE} bytes)"
        FOUND_COUNT=$((FOUND_COUNT + 1))
    else
        echo "  ❌ .prisma/client/default.js NOT FOUND"
    fi
    
    if [ -f "$PRISMA_CLIENT_PATH" ]; then
        SIZE=$(stat -f%z "$PRISMA_CLIENT_PATH" 2>/dev/null || stat -c%s "$PRISMA_CLIENT_PATH" 2>/dev/null || echo "unknown")
        echo "  ✓ prisma-client/client/default.js found (${SIZE} bytes)"
        FOUND_COUNT=$((FOUND_COUNT + 1))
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
done

echo "=========================================="
echo "Summary"
echo "=========================================="
TOTAL_BUNDLES=$(echo "$APP_BUNDLES" | wc -l | tr -d ' ')
echo "Total app bundles checked: $TOTAL_BUNDLES"
echo ""
echo "To check a specific bundle:"
echo "  ls -la \"\$BUNDLE_PATH/Contents/Resources/app/node_modules/.prisma/client/\""
echo "  ls -la \"\$BUNDLE_PATH/Contents/Resources/app/node_modules/prisma-client/client/\""
