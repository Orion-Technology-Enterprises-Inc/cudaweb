#!/bin/bash

# Script to clear all Python virtual environments
# Clears both development and runtime venvs

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo "========================================"
echo "Clearing Python Virtual Environments"
echo "========================================"
echo ""

# Development venv (in project directory)
DEV_VENV="python/venv"
if [ -d "$DEV_VENV" ]; then
    echo -e "${YELLOW}Found development venv: $DEV_VENV${NC}"
    read -p "Delete development venv? (y/n): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        rm -rf "$DEV_VENV"
        echo -e "${GREEN}✓ Deleted: $DEV_VENV${NC}"
    else
        echo "Skipped: $DEV_VENV"
    fi
else
    echo -e "${GREEN}✓ No development venv found: $DEV_VENV${NC}"
fi

# Runtime venv (in Application Support)
RUNTIME_VENV="$HOME/Library/Application Support/cudaweb/runtime/venv"
if [ -d "$RUNTIME_VENV" ]; then
    echo -e "${YELLOW}Found runtime venv: $RUNTIME_VENV${NC}"
    read -p "Delete runtime venv? (y/n): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        rm -rf "$RUNTIME_VENV"
        echo -e "${GREEN}✓ Deleted: $RUNTIME_VENV${NC}"
    else
        echo "Skipped: $RUNTIME_VENV"
    fi
else
    echo -e "${GREEN}✓ No runtime venv found: $RUNTIME_VENV${NC}"
fi

# Check for any other venv directories
echo ""
echo "Searching for other venv directories..."
OTHER_VENVS=$(find . -type d -name "venv" -not -path "./node_modules/*" 2>/dev/null | grep -v "^\.$" || true)

if [ -n "$OTHER_VENVS" ]; then
    echo -e "${YELLOW}Found other venv directories:${NC}"
    echo "$OTHER_VENVS"
    read -p "Delete all found venv directories? (y/n): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo "$OTHER_VENVS" | while read -r venv; do
            rm -rf "$venv"
            echo -e "${GREEN}✓ Deleted: $venv${NC}"
        done
    fi
else
    echo -e "${GREEN}✓ No other venv directories found${NC}"
fi

echo ""
echo "========================================"
echo -e "${GREEN}Cleanup Complete!${NC}"
echo "========================================"
echo ""
echo "You can now run: ./setup-python-venv.sh"
echo "to create a fresh Python environment using YAML configuration."
