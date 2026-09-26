#!/bin/bash

# Script to verify all dependencies needed for asarUnpack
# Run this before building to catch missing dependencies

echo "🔍 Checking dependencies for unpacked modules..."
echo ""

# Check fs-extra dependencies
echo "📦 fs-extra dependencies:"
cat node_modules/fs-extra/package.json | grep -A 5 '"dependencies"' | grep -E '"(universalify|graceful-fs|jsonfile)"' || echo "  ⚠️  Some dependencies missing"

echo ""
echo "📦 electron-updater dependencies:"
cat node_modules/electron-updater/package.json | grep -A 10 '"dependencies"' | grep -oE '"[^"]+"' | head -10

echo ""
echo "📦 builder-util-runtime dependencies:"
cat node_modules/builder-util-runtime/package.json | grep -A 5 '"dependencies"' | grep -oE '"[^"]+"' | head -5

echo ""
echo "✅ Checking if all are in package.json dependencies..."
echo ""

# Check if modules are in package.json
check_dep() {
    if grep -q "\"$1\"" package.json; then
        echo "  ✓ $1"
    else
        echo "  ✗ $1 (MISSING)"
    fi
}

check_dep "universalify"
check_dep "graceful-fs"
check_dep "jsonfile"
check_dep "builder-util-runtime"
check_dep "debug"
check_dep "sax"

echo ""
echo "✅ Checking if all are in asarUnpack..."
echo ""

check_unpack() {
    if grep -q "node_modules/$1" package.json; then
        echo "  ✓ $1"
    else
        echo "  ✗ $1 (MISSING from asarUnpack)"
    fi
}

check_unpack "universalify"
check_unpack "graceful-fs"
check_unpack "jsonfile"
check_unpack "builder-util-runtime"
check_unpack "debug"
check_unpack "sax"
check_unpack "fs-extra"
check_unpack "electron-updater"

echo ""
echo "📝 Known electron-updater dependencies that may be needed:"
echo "   - js-yaml"
echo "   - lazy-val"
echo "   - lodash.escaperegexp"
echo "   - lodash.isequal"
echo "   - semver"
echo "   - tiny-typed-emitter"
echo ""
echo "💡 If you get 'Cannot find module' errors, add the missing module:"
echo "   1. pnpm add <module-name>"
echo "   2. Add to asarUnpack: \"**/node_modules/<module-name>/**/*\""
echo "   3. Rebuild"
