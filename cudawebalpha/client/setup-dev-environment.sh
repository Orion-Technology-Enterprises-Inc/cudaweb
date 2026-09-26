#!/bin/bash
# Development Environment Setup Script
# This script installs and configures all prerequisites for CudaWeb development
# Works on: Linux, macOS, WSL (Windows Subsystem for Linux), Git Bash

set -e  # Exit on error

echo "========================================="
echo "CudaWeb Development Environment Setup"
echo "========================================="
echo ""

# Detect OS
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    OS="linux"
    PACKAGE_MANAGER=""
    # Detect package manager
    if command -v apt-get &> /dev/null; then
        PACKAGE_MANAGER="apt"
    elif command -v yum &> /dev/null; then
        PACKAGE_MANAGER="yum"
    elif command -v dnf &> /dev/null; then
        PACKAGE_MANAGER="dnf"
    elif command -v pacman &> /dev/null; then
        PACKAGE_MANAGER="pacman"
    fi
elif [[ "$OSTYPE" == "darwin"* ]]; then
    OS="macos"
    PACKAGE_MANAGER="brew"
elif [[ "$OSTYPE" == "msys" || "$OSTYPE" == "cygwin" ]]; then
    OS="windows"
    echo "⚠️  Windows detected. For best results, use PowerShell script: setup-dev-environment.ps1"
    echo "   Or use WSL (Windows Subsystem for Linux) for native bash support."
    echo ""
    read -p "Continue with Git Bash? (y/n): " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
    PACKAGE_MANAGER="choco"  # Chocolatey for Windows
else
    OS="unknown"
    echo "⚠️  Unknown OS: $OSTYPE"
    echo "   Proceeding with generic installation..."
fi

echo "Detected OS: $OS"
echo "Package Manager: $PACKAGE_MANAGER"
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Function to check if command exists
command_exists() {
    command -v "$1" >/dev/null 2>&1
}

# Function to print status
print_status() {
    if [ $? -eq 0 ]; then
        echo -e "${GREEN}✓${NC} $1"
    else
        echo -e "${RED}✗${NC} $1"
    fi
}

# Function to install Git
install_git() {
    echo ""
    echo "========================================="
    echo "Installing Git"
    echo "========================================="
    
    if command_exists git; then
        GIT_VERSION=$(git --version | cut -d' ' -f3)
        echo "✓ Git already installed: $GIT_VERSION"
        return 0
    fi
    
    case $OS in
        linux)
            case $PACKAGE_MANAGER in
                apt)
                    sudo apt-get update
                    sudo apt-get install -y git
                    ;;
                yum|dnf)
                    sudo $PACKAGE_MANAGER install -y git
                    ;;
                pacman)
                    sudo pacman -S --noconfirm git
                    ;;
            esac
            ;;
        macos)
            if command_exists brew; then
                brew install git
            else
                echo "⚠️  Homebrew not found. Please install Git manually from: https://git-scm.com/download/mac"
                return 1
            fi
            ;;
        windows)
            echo "⚠️  Please install Git for Windows from: https://git-scm.com/download/win"
            echo "   Or use: choco install git"
            return 1
            ;;
    esac
    
    print_status "Git installed"
}

# Function to install Python
install_python() {
    echo ""
    echo "========================================="
    echo "Installing Python 3.8+"
    echo "========================================="
    
    if command_exists python3; then
        PYTHON_VERSION=$(python3 --version | cut -d' ' -f2)
        PYTHON_MAJOR=$(echo $PYTHON_VERSION | cut -d'.' -f1)
        PYTHON_MINOR=$(echo $PYTHON_VERSION | cut -d'.' -f2)
        
        if [ "$PYTHON_MAJOR" -ge 3 ] && [ "$PYTHON_MINOR" -ge 8 ]; then
            echo "✓ Python already installed: $PYTHON_VERSION"
            
            # Check for venv module
            if python3 -m venv --help &> /dev/null; then
                echo "✓ Python venv module available"
            else
                echo "⚠️  Python venv module not available. Installing python3-venv..."
                case $OS in
                    linux)
                        case $PACKAGE_MANAGER in
                            apt)
                                sudo apt-get install -y python3-venv
                                ;;
                            yum|dnf)
                                sudo $PACKAGE_MANAGER install -y python3-venv
                                ;;
                            pacman)
                                sudo pacman -S --noconfirm python-venv
                                ;;
                        esac
                        ;;
                esac
            fi
            return 0
        else
            echo "⚠️  Python version too old: $PYTHON_VERSION (need 3.8+)"
        fi
    fi
    
    case $OS in
        linux)
            case $PACKAGE_MANAGER in
                apt)
                    sudo apt-get update
                    sudo apt-get install -y python3 python3-pip python3-venv
                    ;;
                yum|dnf)
                    sudo $PACKAGE_MANAGER install -y python3 python3-pip python3-venv
                    ;;
                pacman)
                    sudo pacman -S --noconfirm python python-pip
                    ;;
            esac
            ;;
        macos)
            if command_exists brew; then
                brew install python@3.11
            else
                echo "⚠️  Homebrew not found. Please install Python manually from: https://www.python.org/downloads/macos/"
                return 1
            fi
            ;;
        windows)
            echo "⚠️  Please install Python from: https://www.python.org/downloads/"
            echo "   IMPORTANT: Check 'Add Python to PATH' during installation"
            echo "   Or use: choco install python3"
            return 1
            ;;
    esac
    
    print_status "Python installed"
}

# Function to install Node.js
install_nodejs() {
    echo ""
    echo "========================================="
    echo "Installing Node.js 18+"
    echo "========================================="
    
    if command_exists node; then
        NODE_VERSION=$(node --version | cut -d'v' -f2)
        NODE_MAJOR=$(echo $NODE_VERSION | cut -d'.' -f1)
        
        if [ "$NODE_MAJOR" -ge 18 ]; then
            echo "✓ Node.js already installed: v$NODE_VERSION"
            
            if command_exists npm; then
                NPM_VERSION=$(npm --version)
                echo "✓ npm already installed: v$NPM_VERSION"
            fi
            return 0
        else
            echo "⚠️  Node.js version too old: v$NODE_VERSION (need 18+)"
        fi
    fi
    
    case $OS in
        linux)
            # Use NodeSource repository for latest LTS
            if [ ! -f /etc/apt/sources.list.d/nodesource.list ]; then
                echo "Adding NodeSource repository..."
                curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
            fi
            sudo apt-get install -y nodejs
            ;;
        macos)
            if command_exists brew; then
                brew install node@18
            else
                echo "⚠️  Homebrew not found. Please install Node.js manually from: https://nodejs.org/"
                return 1
            fi
            ;;
        windows)
            echo "⚠️  Please install Node.js from: https://nodejs.org/"
            echo "   Or use: choco install nodejs-lts"
            return 1
            ;;
    esac
    
    print_status "Node.js installed"
}

# Function to install pnpm
install_pnpm() {
    echo ""
    echo "========================================="
    echo "Installing pnpm"
    echo "========================================="
    
    if command_exists pnpm; then
        PNPM_VERSION=$(pnpm --version)
        echo "✓ pnpm already installed: v$PNPM_VERSION"
        return 0
    fi
    
    if ! command_exists npm; then
        echo "⚠️  npm not found. Cannot install pnpm."
        return 1
    fi
    
    echo "Installing pnpm via npm..."
    npm install -g pnpm@9
    
    print_status "pnpm installed"
}

# Function to install Cursor (editor)
install_cursor() {
    echo ""
    echo "========================================="
    echo "Installing Cursor Editor"
    echo "========================================="
    
    case $OS in
        linux)
            echo "Downloading Cursor for Linux..."
            CURSOR_URL="https://downloader.cursor.sh/linux/appImage/x64"
            CURSOR_FILE="cursor.AppImage"
            
            if [ ! -f "$CURSOR_FILE" ]; then
                curl -L -o "$CURSOR_FILE" "$CURSOR_URL"
                chmod +x "$CURSOR_FILE"
                echo "✓ Cursor downloaded to: $(pwd)/$CURSOR_FILE"
                echo "  Run with: ./$CURSOR_FILE"
            else
                echo "✓ Cursor already downloaded"
            fi
            
            # Optional: Add to PATH
            read -p "Add Cursor to PATH? (y/n): " -n 1 -r
            echo
            if [[ $REPLY =~ ^[Yy]$ ]]; then
                mkdir -p ~/bin
                cp "$CURSOR_FILE" ~/bin/cursor
                echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc
                echo "✓ Cursor added to PATH. Restart terminal or run: source ~/.bashrc"
            fi
            ;;
        macos)
            if command_exists brew; then
                brew install --cask cursor
            else
                echo "⚠️  Homebrew not found. Please install Cursor manually from: https://cursor.sh/"
                return 1
            fi
            ;;
        windows)
            echo "⚠️  Please install Cursor from: https://cursor.sh/"
            echo "   Or use: choco install cursor"
            return 1
            ;;
    esac
    
    print_status "Cursor installed"
}

# Function to install additional tools
install_additional_tools() {
    echo ""
    echo "========================================="
    echo "Installing Additional Development Tools"
    echo "========================================="
    
    # Install common utilities
    case $OS in
        linux)
            case $PACKAGE_MANAGER in
                apt)
                    sudo apt-get install -y curl wget build-essential
                    ;;
                yum|dnf)
                    sudo $PACKAGE_MANAGER install -y curl wget gcc gcc-c++ make
                    ;;
                pacman)
                    sudo pacman -S --noconfirm curl wget base-devel
                    ;;
            esac
            ;;
        macos)
            if command_exists brew; then
                brew install curl wget
            fi
            ;;
    esac
    
    print_status "Additional tools installed"
}

# Function to verify installations
verify_installations() {
    echo ""
    echo "========================================="
    echo "Verifying Installations"
    echo "========================================="
    echo ""
    
    # Git
    if command_exists git; then
        echo -e "${GREEN}✓${NC} Git: $(git --version)"
    else
        echo -e "${RED}✗${NC} Git: Not installed"
    fi
    
    # Python
    if command_exists python3; then
        echo -e "${GREEN}✓${NC} Python: $(python3 --version)"
        if python3 -m venv --help &> /dev/null; then
            echo -e "${GREEN}✓${NC} Python venv: Available"
        else
            echo -e "${YELLOW}⚠${NC} Python venv: Not available"
        fi
    else
        echo -e "${RED}✗${NC} Python: Not installed"
    fi
    
    # Node.js
    if command_exists node; then
        echo -e "${GREEN}✓${NC} Node.js: $(node --version)"
    else
        echo -e "${RED}✗${NC} Node.js: Not installed"
    fi
    
    # npm
    if command_exists npm; then
        echo -e "${GREEN}✓${NC} npm: $(npm --version)"
    else
        echo -e "${RED}✗${NC} npm: Not installed"
    fi
    
    # pnpm
    if command_exists pnpm; then
        echo -e "${GREEN}✓${NC} pnpm: $(pnpm --version)"
    else
        echo -e "${RED}✗${NC} pnpm: Not installed"
    fi
    
    # Cursor (optional)
    if command_exists cursor || [ -f "cursor.AppImage" ]; then
        echo -e "${GREEN}✓${NC} Cursor: Installed"
    else
        echo -e "${YELLOW}⚠${NC} Cursor: Not installed (optional)"
    fi
    
    echo ""
}

# Main installation flow
main() {
    echo "This script will install:"
    echo "  - Git"
    echo "  - Python 3.8+ (with venv)"
    echo "  - Node.js 18+"
    echo "  - pnpm"
    echo "  - Cursor Editor (optional)"
    echo "  - Additional development tools"
    echo ""
    read -p "Continue? (y/n): " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        echo "Installation cancelled."
        exit 0
    fi
    
    install_git
    install_python
    install_nodejs
    install_pnpm
    
    read -p "Install Cursor Editor? (y/n): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        install_cursor
    fi
    
    install_additional_tools
    verify_installations
    
    echo ""
    echo "========================================="
    echo "Setup Complete!"
    echo "========================================="
    echo ""
    echo "Next steps for CudaWeb:"
    echo "  1. Navigate to cudaweb-client directory"
    echo "  2. Run: ./setup-python-venv.bat (Windows) or ./setup-python-venv.sh (Linux/Mac)"
    echo "     Or use YAML-based setup: node scripts/setup-python-from-yaml.js --type cpu"
    echo "  3. Run: pnpm install"
    echo "  4. Run: pnpm db:template && pnpm db:push"
    echo "  5. Run: pnpm dev"
    echo ""
}

# Run main function
main
