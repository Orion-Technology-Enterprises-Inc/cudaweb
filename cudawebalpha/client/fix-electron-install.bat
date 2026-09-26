@echo off
REM Quick fix for Electron installation issues
echo =========================================
echo Electron Installation Fix
echo =========================================
echo.

REM Check if pnpm exists
where pnpm >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo ERROR: pnpm is not found in PATH
    echo Please run resolve-node-paths.ps1 first
    pause
    exit /b 1
)

echo [1/3] Removing problematic Electron installation...
if exist "node_modules\electron" (
    echo   Removing node_modules\electron...
    rmdir /s /q "node_modules\electron" 2>nul
)
if exist "node_modules\.pnpm\electron@28.3.3" (
    echo   Removing node_modules\.pnpm\electron@28.3.3...
    rmdir /s /q "node_modules\.pnpm\electron@28.3.3" 2>nul
)
if exist "node_modules\.bin\electron.cmd" (
    echo   Removing node_modules\.bin\electron.cmd...
    del /q "node_modules\.bin\electron.cmd" 2>nul
)

echo.
echo [2/3] Reinstalling Electron...
echo   This may take a few minutes...
pnpm install electron@28.3.3 --force

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo ERROR: Installation failed
    echo Try running the PowerShell script instead: fix-electron-install.ps1
    pause
    exit /b 1
)

echo.
echo [3/3] Verifying installation...
if exist "node_modules\.pnpm\electron@28.3.3\node_modules\electron\dist\electron.exe" (
    echo   ✓ Electron binary found
    echo.
    echo =========================================
    echo ✓ Electron installation fixed!
    echo =========================================
    echo.
    echo You can now run: pnpm electron
) else (
    echo   ✗ Electron binary not found
    echo.
    echo Try running the PowerShell script for more detailed diagnostics:
    echo   powershell -ExecutionPolicy Bypass -File fix-electron-install.ps1
)

echo.
pause
