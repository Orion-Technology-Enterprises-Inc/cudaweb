# Fix Electron Installation Script
# This script resolves the "Electron failed to install correctly" error

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "Electron Installation Fix Script" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

# Check if pnpm is available
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    Write-Host "✗ pnpm is not found in PATH" -ForegroundColor Red
    Write-Host "  Please run resolve-node-paths.ps1 first or install pnpm" -ForegroundColor Yellow
    exit 1
}

Write-Host "[1/5] Checking current Electron installation..." -ForegroundColor Yellow
$electronPath = "node_modules\.pnpm\electron@28.3.3\node_modules\electron"
if (Test-Path $electronPath) {
    Write-Host "  Found Electron installation at: $electronPath" -ForegroundColor Gray
} else {
    Write-Host "  Electron not found in expected location" -ForegroundColor Gray
}

Write-Host ""

# Step 1: Remove problematic Electron installation
Write-Host "[2/5] Removing problematic Electron installation..." -ForegroundColor Yellow
$pathsToRemove = @(
    "node_modules\electron",
    "node_modules\.pnpm\electron@28.3.3",
    "node_modules\.bin\electron.cmd",
    "node_modules\.bin\electron"
)

foreach ($path in $pathsToRemove) {
    if (Test-Path $path) {
        Write-Host "  Removing: $path" -ForegroundColor Gray
        try {
            Remove-Item -Path $path -Recurse -Force -ErrorAction Stop
            Write-Host "    ✓ Removed" -ForegroundColor Green
        } catch {
            Write-Host "    ✗ Failed to remove: $_" -ForegroundColor Red
            Write-Host "    Try closing any applications using Electron and run this script again" -ForegroundColor Yellow
        }
    }
}

Write-Host ""

# Step 2: Clear pnpm cache for Electron (optional but recommended)
Write-Host "[3/5] Clearing pnpm cache for Electron..." -ForegroundColor Yellow
$clearCache = Read-Host "  Clear pnpm cache for Electron? This may help with corrupted downloads (y/n)"
if ($clearCache -eq "y") {
    try {
        Write-Host "  Clearing cache..." -ForegroundColor Gray
        pnpm store prune 2>&1 | Out-Null
        Write-Host "    ✓ Cache cleared" -ForegroundColor Green
    } catch {
        Write-Host "    ⚠ Cache clear had issues, continuing anyway..." -ForegroundColor Yellow
    }
} else {
    Write-Host "    Skipped" -ForegroundColor Gray
}

Write-Host ""

# Step 3: Set environment variables for Electron installation
Write-Host "[4/5] Setting up environment for Electron installation..." -ForegroundColor Yellow
$env:ELECTRON_SKIP_BINARY_DOWNLOAD = "0"
$env:ELECTRON_CACHE = "$env:LOCALAPPDATA\electron\Cache"
$env:ELECTRON_BUILDER_CACHE = "$env:LOCALAPPDATA\electron-builder\Cache"

# Ensure cache directories exist
$cacheDirs = @($env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE)
foreach ($dir in $cacheDirs) {
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        Write-Host "  Created cache directory: $dir" -ForegroundColor Gray
    }
}

Write-Host "  ✓ Environment configured" -ForegroundColor Green
Write-Host ""

# Step 4: Reinstall Electron
Write-Host "[5/5] Reinstalling Electron..." -ForegroundColor Yellow
Write-Host "  This may take a few minutes..." -ForegroundColor Gray
Write-Host ""

try {
    # First, try to install just Electron with verbose output
    Write-Host "  Installing Electron (this downloads the binary)..." -ForegroundColor Gray
    pnpm install electron@28.3.3 --force
    
    # Check if installation was successful
    if ($LASTEXITCODE -eq 0) {
        Write-Host "    ✓ Electron package installed" -ForegroundColor Green
        
        # Verify Electron binary exists
        Write-Host "  Verifying Electron binary..." -ForegroundColor Gray
        $electronBinPath = "node_modules\.pnpm\electron@28.3.3\node_modules\electron\dist\electron.exe"
        if (Test-Path $electronBinPath) {
            Write-Host "    ✓ Electron binary found at: $electronBinPath" -ForegroundColor Green
        }
        else {
            Write-Host "    ⚠ Electron binary not found, trying postinstall..." -ForegroundColor Yellow
            
            # Try to run postinstall manually
            Write-Host "  Running Electron postinstall script..." -ForegroundColor Gray
            $electronInstallPath = "node_modules\.pnpm\electron@28.3.3\node_modules\electron"
            if (Test-Path $electronInstallPath) {
                Push-Location $electronInstallPath
                try {
                    node install.js
                    if ($LASTEXITCODE -eq 0) {
                        Write-Host "    ✓ Postinstall completed" -ForegroundColor Green
                    }
                    else {
                        Write-Host "    ✗ Postinstall failed" -ForegroundColor Red
                    }
                }
                catch {
                    Write-Host "    ✗ Postinstall error: $_" -ForegroundColor Red
                }
                finally {
                    Pop-Location
                }
            }
        }
    } else {
        Write-Host "    ✗ Installation failed with exit code: $LASTEXITCODE" -ForegroundColor Red
    }
} catch {
    Write-Host "    ✗ Installation error: $_" -ForegroundColor Red
}

Write-Host ""

# Final verification
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "Verification" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

$electronCliPath = "node_modules\.pnpm\electron@28.3.3\node_modules\electron\cli.js"
$electronExePath = "node_modules\.pnpm\electron@28.3.3\node_modules\electron\dist\electron.exe"

$allGood = $true

if (Test-Path $electronCliPath) {
    Write-Host "✓ Electron CLI found" -ForegroundColor Green
} else {
    Write-Host "✗ Electron CLI not found" -ForegroundColor Red
    $allGood = $false
}

if (Test-Path $electronExePath) {
    Write-Host "✓ Electron binary found" -ForegroundColor Green
} else {
    Write-Host "✗ Electron binary not found" -ForegroundColor Red
    $allGood = $false
}

Write-Host ""

if ($allGood) {
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host "✓ Electron installation fixed!" -ForegroundColor Green
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "You can now run: pnpm electron" -ForegroundColor White
} else {
    Write-Host "=========================================" -ForegroundColor Red
    Write-Host "⚠ Some issues remain" -ForegroundColor Yellow
    Write-Host "=========================================" -ForegroundColor Red
    Write-Host ""
    Write-Host "Try these additional steps:" -ForegroundColor Yellow
    Write-Host "  1. Run as Administrator (right-click PowerShell -> Run as Administrator)" -ForegroundColor White
    Write-Host "  2. Disable antivirus temporarily and try again" -ForegroundColor White
    Write-Host "  3. Delete node_modules completely and run: pnpm install" -ForegroundColor White
    Write-Host "  4. Check your internet connection (Electron needs to download binaries)" -ForegroundColor White
    Write-Host ""
}

Write-Host ""
