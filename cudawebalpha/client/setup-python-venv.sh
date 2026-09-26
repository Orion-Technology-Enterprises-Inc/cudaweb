#!/bin/bash

# Linux/Mac Python Virtual Environment Setup Script for CudaWeb Client
# This script sets up the Python virtual environment for development
# Uses build-config.yaml for centralized configuration

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo "========================================"
echo "CudaWeb Client - Python Setup"
echo "========================================"
echo ""

# Check if Node.js is available for YAML-based setup
if ! command -v node &> /dev/null; then
    echo -e "${YELLOW}[WARNING]${NC} Node.js not found. Using fallback mode."
    echo "[INFO] For best experience, install Node.js and use YAML configuration."
    echo ""
    # Fallback to manual setup would go here
    echo "[ERROR] Manual setup not implemented. Please install Node.js first."
    exit 1
fi

# Check if build-config.yaml exists
if [ ! -f "build-config.yaml" ]; then
    echo -e "${YELLOW}[WARNING]${NC} build-config.yaml not found. Using fallback mode."
    echo "[ERROR] Please ensure build-config.yaml exists in the project root."
    exit 1
fi

# Check if setup script exists
if [ ! -f "scripts/setup-python-from-yaml.js" ]; then
    echo -e "${YELLOW}[WARNING]${NC} setup-python-from-yaml.js not found. Using fallback mode."
    echo "[ERROR] Please ensure setup script exists."
    exit 1
fi

# Use YAML-based setup
echo -e "${GREEN}[INFO]${NC} Using YAML-based configuration (build-config.yaml)"
echo ""

# Ask user which build type to install
echo "Choose installation type:"
echo "1. CPU-only (recommended for development, ~500MB download)"
echo "2. CUDA (for NVIDIA GPU support, ~2GB download)"
echo ""
read -p "Enter choice (1 or 2): " INSTALL_TYPE

if [ "$INSTALL_TYPE" = "1" ]; then
    BUILD_TYPE="cpu"
elif [ "$INSTALL_TYPE" = "2" ]; then
    BUILD_TYPE="cuda"
else
    echo -e "${YELLOW}[INFO]${NC} Invalid choice. Using CPU-only by default."
    BUILD_TYPE="cpu"
fi

echo ""
echo -e "${GREEN}[INFO]${NC} Running YAML-based setup script..."
echo ""

# Run the Node.js setup script
node scripts/setup-python-from-yaml.js --type "$BUILD_TYPE"
EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
    echo ""
    echo -e "${RED}[ERROR]${NC} YAML-based setup failed."
    echo ""
    exit $EXIT_CODE
fi

echo ""
echo -e "${GREEN}[OK]${NC} Setup completed successfully using YAML configuration!"
echo ""
echo "Next steps:"
echo "1. Install Node.js dependencies: pnpm install"
echo "2. Setup database: pnpm db:template && pnpm db:push"
echo "3. Start development: pnpm dev"
echo ""
