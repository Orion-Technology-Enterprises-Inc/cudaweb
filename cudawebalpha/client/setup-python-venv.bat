@echo off
setlocal enabledelayedexpansion
REM Windows Python Virtual Environment Setup Script for CudaWeb Client
REM This script sets up the Python virtual environment for development
REM Uses build-config.yaml for centralized configuration

echo ========================================
echo CudaWeb Client - Python Setup
echo ========================================
echo.

REM Check if Node.js is available for YAML-based setup
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found. YAML-based setup requires Node.js.
    echo.
    echo Please install Node.js from: https://nodejs.org/
    echo Then run this script again.
    echo.
    pause
    exit /b 1
)

REM Check if build-config.yaml exists
if not exist "build-config.yaml" (
    echo [ERROR] build-config.yaml not found.
    echo.
    echo This script requires build-config.yaml for configuration.
    echo Please ensure you're in the cudaweb-client directory.
    echo.
    pause
    exit /b 1
)

REM Check if setup script exists
if not exist "scripts\setup-python-from-yaml.js" (
    echo [ERROR] setup-python-from-yaml.js not found.
    echo.
    echo This script requires the YAML setup script.
    echo Please ensure you're in the cudaweb-client directory.
    echo.
    pause
    exit /b 1
)

REM Use YAML-based setup
echo [INFO] Using YAML-based configuration (build-config.yaml)
echo.

REM Ask user which build type to install
echo Choose installation type:
echo 1. CPU-only (recommended for development, ~500MB download)
echo 2. CUDA (for NVIDIA GPU support, ~2GB download)
echo.
set /p INSTALL_TYPE="Enter choice (1 or 2): "

if "!INSTALL_TYPE!"=="1" (
    set BUILD_TYPE=cpu
) else if "!INSTALL_TYPE!"=="2" (
    set BUILD_TYPE=cuda
) else (
    echo [INFO] Invalid choice. Using CPU-only by default.
    set BUILD_TYPE=cpu
)

echo.
echo [INFO] Running YAML-based setup script...
echo.

REM Run the Node.js setup script
node scripts\setup-python-from-yaml.js --type !BUILD_TYPE!
if errorlevel 1 (
    echo.
    echo [ERROR] YAML-based setup failed.
    echo.
    echo Please check the error messages above.
    echo You can also run the setup script directly:
    echo   node scripts\setup-python-from-yaml.js --type !BUILD_TYPE! --verbose
    echo.
    pause
    exit /b 1
)

echo.
echo [OK] Setup completed successfully using YAML configuration!
echo.
echo Next steps:
echo 1. Install Node.js dependencies: pnpm install
echo 2. Setup database: pnpm db:template ^&^& pnpm db:push
echo 3. Start development: pnpm dev
echo.
pause
exit /b 0
