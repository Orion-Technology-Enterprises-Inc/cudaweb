#!/bin/bash

# Bootstrap script for first-run Python runtime setup
# Cross-platform: macOS, Linux, Windows (via Git Bash/WSL)
# This script is executed on first app launch to set up the Python environment
# Uses bootstrap-core.js for core functionality

set -e  # Exit on error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Application name
APP_NAME="cudaweb"

# Find bootstrap core script
# When RESOURCES_PATH is set (packaged app), check there first so DMG/launch context works
find_bootstrap_core() {
    local script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    local candidates=(
        "$script_dir/scripts/bootstrap-core.js"
        "$script_dir/bootstrap-core.js"
        "$script_dir/../scripts/bootstrap-core.js"
        "$script_dir/../../scripts/bootstrap-core.js"
        "./scripts/bootstrap-core.js"
    )
    if [ -n "$RESOURCES_PATH" ]; then
        candidates=(
            "$RESOURCES_PATH/scripts/bootstrap-core.js"
            "$RESOURCES_PATH/bootstrap-core.js"
            "${candidates[@]}"
        )
    fi
    for alt_path in "${candidates[@]}"; do
        # Check if script exists and we have a way to run it (Electron as Node, framework node, or system Node.js)
        if [ -f "$alt_path" ]; then
            if [ -n "$ELECTRON_EXEC_PATH" ] && [ -f "$ELECTRON_EXEC_PATH" ]; then
                echo "$alt_path"
                return 0
            elif [ -n "$ELECTRON_NODE_PATH" ] && [ -f "$ELECTRON_NODE_PATH" ]; then
                echo "$alt_path"
                return 0
            elif command -v node >/dev/null 2>&1; then
                echo "$alt_path"
                return 0
            fi
        fi
    done
    return 1
}

# Logging functions
log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "${LOG_FILE:-/dev/null}"
}

log_info() {
    log "${GREEN}INFO:${NC} $1"
}

log_warn() {
    log "${YELLOW}WARN:${NC} $1"
}

log_error() {
    log "${RED}ERROR:${NC} $1"
}

# Detect platform and set runtime directory
detect_platform() {
    # Load YAML config to get runtime directory
    local script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    local yaml_reader=""
    
    for alt_path in \
        "$script_dir/scripts/read-yaml-config.js" \
        "$script_dir/../scripts/read-yaml-config.js" \
        "./scripts/read-yaml-config.js"; do
        # Check if script exists and we have a way to run it
        if [ -f "$alt_path" ]; then
            if [ -n "$ELECTRON_EXEC_PATH" ] && [ -f "$ELECTRON_EXEC_PATH" ] || [ -n "$ELECTRON_NODE_PATH" ] && [ -f "$ELECTRON_NODE_PATH" ] || command -v node >/dev/null 2>&1; then
                yaml_reader="$alt_path"
                break
            fi
        fi
    done
    
    if [ -n "$yaml_reader" ]; then
        export RESOURCES_PATH="${RESOURCES_PATH:-}"
        # Use Electron as Node, framework node, or system Node.js
        local node_cmd=""
        local use_electron_as_node=""
        if [ -n "$ELECTRON_EXEC_PATH" ] && [ -f "$ELECTRON_EXEC_PATH" ]; then
            node_cmd="$ELECTRON_EXEC_PATH"
            use_electron_as_node="1"
        elif [ -n "$ELECTRON_NODE_PATH" ] && [ -f "$ELECTRON_NODE_PATH" ]; then
            node_cmd="$ELECTRON_NODE_PATH"
        elif command -v node >/dev/null 2>&1; then
            node_cmd="node"
        fi
        
        if [ -n "$node_cmd" ]; then
            local runtime_venv_path
            if [ -n "$use_electron_as_node" ]; then
                runtime_venv_path=$(ELECTRON_RUN_AS_NODE=1 "$node_cmd" "$yaml_reader" "platforms.$(if [[ "$OSTYPE" == "darwin"* ]]; then echo "darwin"; elif [[ "$OSTYPE" == "linux-gnu"* ]]; then echo "linux"; else echo "windows"; fi).runtime_venv_path" 2>/dev/null)
            else
                runtime_venv_path=$("$node_cmd" "$yaml_reader" "platforms.$(if [[ "$OSTYPE" == "darwin"* ]]; then echo "darwin"; elif [[ "$OSTYPE" == "linux-gnu"* ]]; then echo "linux"; else echo "windows"; fi).runtime_venv_path" 2>/dev/null)
            fi
            
            if [ -n "$runtime_venv_path" ]; then
                # Expand ~ to home directory
                if [[ "$runtime_venv_path" == ~* ]]; then
                    RUNTIME_DIR="${runtime_venv_path/#\~/$HOME}"
                else
                    RUNTIME_DIR="$runtime_venv_path"
                fi
                # Remove /venv suffix if present
                RUNTIME_DIR="${RUNTIME_DIR%/venv}"
            fi
        fi
    fi
    
    # Fallback to platform-specific defaults if YAML not loaded
    if [ -z "$RUNTIME_DIR" ]; then
        if [[ "$OSTYPE" == "darwin"* ]]; then
            RUNTIME_DIR="$HOME/Library/Application Support/$APP_NAME/runtime"
        elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
            XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
            RUNTIME_DIR="$XDG_CONFIG_HOME/$APP_NAME/runtime"
        elif [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "cygwin" ]]; then
            APPDATA="${APPDATA:-$HOME/AppData/Roaming}"
            RUNTIME_DIR="$APPDATA/$APP_NAME/runtime"
        else
            log_error "Unsupported platform: $OSTYPE"
            exit 1
        fi
    fi
}

# Initialize platform detection
detect_platform

VENV_DIR="$RUNTIME_DIR/venv"
LOG_FILE="$RUNTIME_DIR/bootstrap.log"

# Create runtime directory
mkdir -p "$RUNTIME_DIR"

# Attempt to automatically install Python (platform-specific)
install_python() {
    log_info "Attempting to automatically install Python 3.12+..." >&2
    
    if [[ "$OSTYPE" == "darwin"* ]]; then
        # macOS: Try Homebrew first
        if command -v brew > /dev/null 2>&1; then
            log_info "Found Homebrew, installing Python via Homebrew..." >&2
            if brew install python@3.11; then
                log_info "Python installed successfully via Homebrew" >&2
                for brew_python in /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3 /usr/local/bin/python3.11 /usr/local/bin/python3; do
                    if [ -x "$brew_python" ]; then
                        log_info "Found Homebrew Python at: $brew_python" >&2
                        echo "$brew_python"
                        return 0
                    fi
                done
            else
                log_warn "Homebrew installation failed" >&2
            fi
        else
            log_warn "Homebrew not found. Cannot auto-install Python." >&2
            log_info "Please install Python manually:" >&2
            log_info "  1. Install Homebrew: /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"" >&2
            log_info "  2. Then run: brew install python@3.11" >&2
            log_info "  Or download from: https://www.python.org/downloads/macos/" >&2
        fi
        
    elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
        # Linux: Try package managers
        # The app runs this with no terminal attached, so `sudo` can never ask
        # for a password - it would sit on the prompt until the watchdog killed
        # the install. `sudo -n` succeeds only when no password is needed
        # (root, or NOPASSWD), and otherwise fails at once so the manual
        # instructions are shown instead.
        if [ "$(id -u)" -eq 0 ]; then
            SUDO=""
        elif sudo -n true 2>/dev/null; then
            SUDO="sudo -n"
        else
            log_warn "Installing Python needs administrator rights, and there is no terminal to ask for a password." >&2
            log_info "Run this in a terminal, then restart cudaweb:" >&2
            log_info "  sudo apt-get install -y python3 python3-venv python3-pip   (Ubuntu / DGX OS)" >&2
            return 1
        fi

        if command -v apt-get > /dev/null 2>&1; then
            log_info "Found apt-get, attempting to install Python..." >&2
            # python3-venv is what Ubuntu 24.04 / DGX OS 7 leave out: python3
            # exists but `python3 -m venv` fails without it.
            if $SUDO apt-get update && $SUDO apt-get install -y python3 python3-pip python3-venv; then
                log_info "Python installed successfully via apt-get" >&2
                if command -v python3 > /dev/null 2>&1; then
                    echo "python3"
                    return 0
                fi
            else
                log_warn "apt-get installation failed or was cancelled" >&2
            fi
        elif command -v yum > /dev/null 2>&1; then
            log_info "Found yum, attempting to install Python..." >&2
            if $SUDO yum install -y python3 python3-pip; then
                log_info "Python installed successfully via yum" >&2
                if command -v python3 > /dev/null 2>&1; then
                    echo "python3"
                    return 0
                fi
            else
                log_warn "yum installation failed or was cancelled" >&2
            fi
        elif command -v dnf > /dev/null 2>&1; then
            log_info "Found dnf, attempting to install Python..." >&2
            if $SUDO dnf install -y python3 python3-pip; then
                log_info "Python installed successfully via dnf" >&2
                if command -v python3 > /dev/null 2>&1; then
                    echo "python3"
                    return 0
                fi
            else
                log_warn "dnf installation failed or was cancelled" >&2
            fi
        else
            log_warn "No supported package manager found (apt-get/yum/dnf)" >&2
            log_info "Please install Python manually:" >&2
            log_info "  Ubuntu/Debian: sudo apt-get install python3 python3-pip python3-venv" >&2
            log_info "  RHEL/CentOS: sudo yum install python3 python3-pip" >&2
            log_info "  Fedora: sudo dnf install python3 python3-pip" >&2
        fi
        
    else
        # Windows (Git Bash/Cygwin) - harder to auto-install
        log_warn "Windows detected - automatic Python installation not supported" >&2
        log_info "Please install Python manually:" >&2
        log_info "  1. Download from: https://www.python.org/downloads/" >&2
        log_info "  2. IMPORTANT: Check 'Add Python to PATH' during installation" >&2
        log_info "  3. Or use Chocolatey: choco install python3" >&2
    fi
    
    return 1
}

# Main bootstrap function
main() {
    log_info "Starting bootstrap process..."
    log_info "Platform: $OSTYPE"
    log_info "Runtime directory: $RUNTIME_DIR"
    
    # Check if bootstrap core script is available (must not trigger set -e so we can log the error)
    BOOTSTRAP_CORE=$(find_bootstrap_core) || true
    if [ -z "$BOOTSTRAP_CORE" ]; then
        log_error "bootstrap-core.js not found or Node.js not available"
        log_error "This script requires Node.js and bootstrap-core.js"
        log_error "Please ensure Node.js is installed and the script is in the correct location"
        exit 1
    fi
    
    # Determine which runner to use for bootstrap-core.js
    # Priority: 1) Electron as Node (ELECTRON_EXEC_PATH), 2) Framework node, 3) System Node.js, 4) Derived from RESOURCES_PATH (macOS)
    NODE_CMD=""
    RUN_WITH_ELECTRON_AS_NODE=""
    if [ -n "$ELECTRON_EXEC_PATH" ] && [ -f "$ELECTRON_EXEC_PATH" ]; then
        NODE_CMD="$ELECTRON_EXEC_PATH"
        RUN_WITH_ELECTRON_AS_NODE="1"
        log_info "Using Electron as Node (ELECTRON_EXEC_PATH): $NODE_CMD"
    elif [ -n "$ELECTRON_NODE_PATH" ] && [ -f "$ELECTRON_NODE_PATH" ]; then
        NODE_CMD="$ELECTRON_NODE_PATH"
        log_info "Using Electron's bundled Node.js: $NODE_CMD"
    elif command -v node >/dev/null 2>&1; then
        NODE_CMD="node"
        log_info "Using system Node.js (fallback)"
    else
        # When run from DMG or packaged app, derive from RESOURCES_PATH on macOS
        if [ -n "$RESOURCES_PATH" ] && [[ "$OSTYPE" == "darwin"* ]]; then
            candidate_node="$RESOURCES_PATH/../Frameworks/Electron Framework.framework/Resources/node"
            if [ -f "$candidate_node" ]; then
                NODE_CMD="$candidate_node"
                log_info "Using Electron's Node.js (derived from RESOURCES_PATH): $NODE_CMD"
            fi
        fi
        if [ -z "$NODE_CMD" ]; then
            log_error "Node.js not found"
            log_error "This script requires Node.js to run bootstrap-core.js"
            if [ -z "$ELECTRON_EXEC_PATH" ] && [ -z "$ELECTRON_NODE_PATH" ]; then
                log_error "Electron runner not provided (ELECTRON_EXEC_PATH / ELECTRON_NODE_PATH not set)"
            fi
            log_error "Please ensure Node.js is available or run from within the Electron app"
            exit 1
        fi
    fi
    
    # Export RESOURCES_PATH and NODE_PATH for bootstrap-core.js
    export RESOURCES_PATH="${RESOURCES_PATH:-}"
    export NODE_PATH="${NODE_PATH:-}"
    
    # Diagnostic: write to stdout so it always appears in log (stderr can be lost on fast exit)
    log_info "BOOTSTRAP_CORE=$BOOTSTRAP_CORE"
    log_info "NODE_CMD=$NODE_CMD"
    log_info "RESOURCES_PATH=${RESOURCES_PATH:-'(unset)'}"
    log_info "NODE_PATH=${NODE_PATH:-'(unset)'}"
    log_info "bootstrap-core.js exists: $([ -f "$BOOTSTRAP_CORE" ] && echo yes || echo no)"
    if [ -n "$RESOURCES_PATH" ]; then
        app_nm="${RESOURCES_PATH}/app/node_modules"
        log_info "app/node_modules exists: $([ -d "$app_nm" ] && echo yes || echo no) at $app_nm"
    fi
    
    # Try to run bootstrap using Node.js core module
    log_info "Using shared bootstrap core module..."
    
    # Run bootstrap core - stream output in real-time instead of buffering
    # This allows users to see progress during long package installations
    # The output will flow: bootstrap-core.js (stdout) -> bootstrap.sh (stdout) -> runtime-manager.js -> UI
    # We capture stderr separately to check for Python errors, but still forward it for UI display
    BOOTSTRAP_STDERR=$(mktemp)
    BOOTSTRAP_EXIT=0
    
    # Run with output streaming - stdout streams through (for UI), stderr also streams but captured for error checking
    # Use unbuffered output to ensure real-time streaming. When using Electron as Node, set ELECTRON_RUN_AS_NODE=1
    #
    # `cmd || BOOTSTRAP_EXIT=$?` and NOT `if ! cmd; then BOOTSTRAP_EXIT=$?`.
    # Inside `if !`, $? is the status of the negation - always 0 - so every
    # failed install on Linux was reported as "Bootstrap completed
    # successfully" and the missing-Python branch below could never run.
    if [ -n "$RUN_WITH_ELECTRON_AS_NODE" ]; then
        ELECTRON_RUN_AS_NODE=1 "$NODE_CMD" "$BOOTSTRAP_CORE" --log-file "$LOG_FILE" 2> >(tee "$BOOTSTRAP_STDERR" >&2) || BOOTSTRAP_EXIT=$?
    else
        "$NODE_CMD" "$BOOTSTRAP_CORE" --log-file "$LOG_FILE" 2> >(tee "$BOOTSTRAP_STDERR" >&2) || BOOTSTRAP_EXIT=$?
    fi
    
    # Read captured stderr for error checking
    BOOTSTRAP_ERROR=$(cat "$BOOTSTRAP_STDERR" 2>/dev/null || echo "")
    rm -f "$BOOTSTRAP_STDERR"
    
    # Check if error is about Python not found
    if [ $BOOTSTRAP_EXIT -ne 0 ] && echo "$BOOTSTRAP_ERROR" | grep -qi "No suitable Python"; then
        # Python not found, try auto-installation
        log_warn "Python not found. Attempting automatic installation..."
        
        PYTHON_CMD=$(install_python)
        if [ -z "$PYTHON_CMD" ]; then
            log_error "Failed to automatically install Python"
            log_error ""
            log_error "Please install Python 3.12+ manually:"
            if [[ "$OSTYPE" == "darwin"* ]]; then
                log_error "  macOS: brew install python@3.11"
                log_error "  Or download from: https://www.python.org/downloads/macos/"
            elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
                log_error "  Ubuntu/Debian: sudo apt-get install python3 python3-pip python3-venv"
                log_error "  RHEL/CentOS: sudo yum install python3 python3-pip"
                log_error "  Fedora: sudo dnf install python3 python3-pip"
            else
                log_error "  Windows: Download from https://www.python.org/downloads/"
                log_error "           IMPORTANT: Check 'Add Python to PATH' during installation"
            fi
            log_error ""
            log_error "After installing Python, please restart the application."
            exit 1
        else
            log_info "Python auto-installation successful: $PYTHON_CMD"
            # Verify the installed Python version
            if ! "$PYTHON_CMD" --version > /dev/null 2>&1; then
                log_error "Installed Python is not working correctly"
                exit 1
            fi
            
            # Now try bootstrap again (use same runner as initial run: Electron as Node or NODE_CMD)
            log_info "Retrying bootstrap with installed Python..."
            # `|| EXIT_CODE=$?` so `set -e` does not exit before the result is read.
            EXIT_CODE=0
            if [ -n "$RUN_WITH_ELECTRON_AS_NODE" ]; then
                ELECTRON_RUN_AS_NODE=1 "$NODE_CMD" "$BOOTSTRAP_CORE" --log-file "$LOG_FILE" || EXIT_CODE=$?
            else
                "$NODE_CMD" "$BOOTSTRAP_CORE" --log-file "$LOG_FILE" || EXIT_CODE=$?
            fi
            
            if [ $EXIT_CODE -eq 0 ]; then
                log_info "Bootstrap completed successfully!"
                exit 0
            else
                log_error "Bootstrap failed (exit code: $EXIT_CODE)"
                exit 1
            fi
        fi
    elif [ $BOOTSTRAP_EXIT -eq 0 ]; then
        # Bootstrap succeeded (output was already streamed)
        log_info "Bootstrap completed successfully!"
        exit 0
    else
        # Other error - show captured error
        if [ -n "$BOOTSTRAP_ERROR" ]; then
            echo "$BOOTSTRAP_ERROR" >&2
        fi
        log_error "Bootstrap failed (exit code: $BOOTSTRAP_EXIT)"
        exit 1
    fi
}

# Run main function
main "$@"



