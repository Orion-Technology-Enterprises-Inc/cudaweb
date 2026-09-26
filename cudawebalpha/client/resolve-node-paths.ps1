# Node.js Package Manager Path Resolution Script
# This script resolves path issues for pnpm, npm, and npx on Windows

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "Node.js Package Manager Path Resolver" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

# Function to check if command exists
function Test-Command {
    param([string]$Command)
    $null = Get-Command $Command -ErrorAction SilentlyContinue
    return $?
}

# Function to find command location
function Find-CommandPath {
    param([string]$Command)
    
    try {
        $cmd = Get-Command $Command -ErrorAction Stop
        return $cmd.Source
    } catch {
        return $null
    }
}

# Function to find Node.js installation paths
function Find-NodePaths {
    $paths = @()
    
    # Common Node.js installation locations
    $commonPaths = @(
        "$env:ProgramFiles\nodejs",
        "${env:ProgramFiles(x86)}\nodejs",
        "$env:LOCALAPPDATA\Programs\nodejs",
        "$env:APPDATA\npm",
        "$env:APPDATA\npm\node_modules\pnpm\bin",
        "$env:LOCALAPPDATA\pnpm",
        "$env:ProgramFiles\nodejs\node_modules\npm\bin",
        "$env:ProgramFiles\nodejs\node_modules\pnpm\bin"
    )
    
    # Check if node is available
    $nodePath = Find-CommandPath "node"
    if ($nodePath) {
        $nodeDir = Split-Path $nodePath -Parent
        $paths += $nodeDir
        $paths += Join-Path $nodeDir "node_modules\npm\bin"
        $paths += Join-Path $nodeDir "node_modules\pnpm\bin"
    }
    
    # Add common paths that exist
    foreach ($path in $commonPaths) {
        if (Test-Path $path) {
            $paths += $path
        }
    }
    
    # Check npm global prefix
    try {
        if (Test-Command "npm") {
            $npmPrefix = npm config get prefix 2>$null
            if ($npmPrefix -and (Test-Path $npmPrefix)) {
                $paths += $npmPrefix
                $paths += Join-Path $npmPrefix "node_modules\pnpm\bin"
            }
        }
    } catch {}
    
    # Check pnpm home directory
    try {
        if (Test-Command "pnpm") {
            $pnpmHome = pnpm config get global-bin-dir 2>$null
            if ($pnpmHome -and (Test-Path $pnpmHome)) {
                $paths += $pnpmHome
            }
        }
    } catch {}
    
    # Check npm global bin directory
    try {
        if (Test-Command "npm") {
            $npmBin = npm bin -g 2>$null
            if ($npmBin -and (Test-Path $npmBin)) {
                $paths += $npmBin
            }
        }
    } catch {}
    
    return $paths | Where-Object { $_ -ne $null } | Select-Object -Unique
}

# Function to add paths to current session
function Add-ToSessionPath {
    param([string[]]$Paths)
    
    $added = @()
    $currentPath = $env:PATH -split [System.IO.Path]::PathSeparator
    
    foreach ($path in $Paths) {
        if ($path -and (Test-Path $path) -and $path -notin $currentPath) {
            $env:PATH = "$path;$env:PATH"
            $added += $path
        }
    }
    
    return $added
}

# Function to verify tool
function Test-Tool {
    param(
        [string]$ToolName,
        [string]$Command
    )
    
    Write-Host "Checking $ToolName..." -ForegroundColor Yellow
    
    if (Test-Command $Command) {
        $path = Find-CommandPath $Command
        $version = & $Command --version 2>$null
        Write-Host "  ✓ $ToolName found: $version" -ForegroundColor Green
        Write-Host "    Location: $path" -ForegroundColor Gray
        return @{
            Found = $true
            Path = $path
            Version = $version
        }
    } else {
        Write-Host "  ✗ $ToolName not found in PATH" -ForegroundColor Red
        return @{
            Found = $false
            Path = $null
            Version = $null
        }
    }
}

# Check Node.js first
Write-Host "[1/4] Checking Node.js..." -ForegroundColor Cyan
$nodeInfo = Test-Tool "Node.js" "node"
if (-not $nodeInfo.Found) {
    Write-Host ""
    Write-Host "✗ Node.js is not installed or not in PATH" -ForegroundColor Red
    Write-Host "  Please install Node.js from: https://nodejs.org/" -ForegroundColor Yellow
    Write-Host "  After installation, restart PowerShell and run this script again." -ForegroundColor Yellow
    Write-Host ""
    exit 1
}

Write-Host ""

# Check npm
Write-Host "[2/4] Checking npm..." -ForegroundColor Cyan
$npmInfo = Test-Tool "npm" "npm"
Write-Host ""

# Check npx
Write-Host "[3/4] Checking npx..." -ForegroundColor Cyan
$npxInfo = Test-Tool "npx" "npx"
Write-Host ""

# Check pnpm
Write-Host "[4/4] Checking pnpm..." -ForegroundColor Cyan
$pnpmInfo = Test-Tool "pnpm" "pnpm"
Write-Host ""

# If all tools are found, we're done
if ($npmInfo.Found -and $npxInfo.Found -and $pnpmInfo.Found) {
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host "✓ All tools are available!" -ForegroundColor Green
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "You can now use:" -ForegroundColor White
    Write-Host "  - npm: $($npmInfo.Version)" -ForegroundColor Gray
    Write-Host "  - npx: $($npxInfo.Version)" -ForegroundColor Gray
    Write-Host "  - pnpm: $($pnpmInfo.Version)" -ForegroundColor Gray
    Write-Host ""
    exit 0
}

# If some tools are missing, try to find and add them
Write-Host "=========================================" -ForegroundColor Yellow
Write-Host "Attempting to resolve path issues..." -ForegroundColor Yellow
Write-Host "=========================================" -ForegroundColor Yellow
Write-Host ""

# Find potential paths
Write-Host "Searching for Node.js installation paths..." -ForegroundColor Yellow
$nodePaths = Find-NodePaths

if ($nodePaths.Count -eq 0) {
    Write-Host "  ✗ No additional Node.js paths found" -ForegroundColor Red
} else {
    Write-Host "  Found $($nodePaths.Count) potential path(s):" -ForegroundColor Green
    foreach ($path in $nodePaths) {
        Write-Host "    - $path" -ForegroundColor Gray
    }
}

Write-Host ""

# Add paths to current session
Write-Host "Adding paths to current session..." -ForegroundColor Yellow
$addedPaths = Add-ToSessionPath $nodePaths

if ($addedPaths.Count -gt 0) {
    Write-Host "  ✓ Added $($addedPaths.Count) path(s) to current session:" -ForegroundColor Green
    foreach ($path in $addedPaths) {
        Write-Host "    - $path" -ForegroundColor Gray
    }
} else {
    Write-Host "  ℹ No new paths added (already in PATH or don't exist)" -ForegroundColor Yellow
}

Write-Host ""

# Re-check tools after adding paths
Write-Host "Re-checking tools..." -ForegroundColor Yellow
Write-Host ""

$npmInfoAfter = Test-Tool "npm" "npm"
$npxInfoAfter = Test-Tool "npx" "npx"
$pnpmInfoAfter = Test-Tool "pnpm" "pnpm"

Write-Host ""

# Summary
$allFound = $npmInfoAfter.Found -and $npxInfoAfter.Found -and $pnpmInfoAfter.Found

if ($allFound) {
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host "✓ Path issues resolved!" -ForegroundColor Green
    Write-Host "=========================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "All tools are now available in this session:" -ForegroundColor White
    Write-Host "  - npm: $($npmInfoAfter.Version)" -ForegroundColor Gray
    Write-Host "  - npx: $($npxInfoAfter.Version)" -ForegroundColor Gray
    Write-Host "  - pnpm: $($pnpmInfoAfter.Version)" -ForegroundColor Gray
    Write-Host ""
    Write-Host "Note: These changes are only for this PowerShell session." -ForegroundColor Yellow
    Write-Host "   To make them permanent, see instructions below." -ForegroundColor Yellow
    Write-Host ""
} else {
    Write-Host "=========================================" -ForegroundColor Red
    Write-Host "Warning: Some tools are still missing" -ForegroundColor Yellow
    Write-Host "=========================================" -ForegroundColor Red
    Write-Host ""
    
    # Check what's missing and provide solutions
    if (-not $npmInfoAfter.Found) {
        Write-Host "✗ npm is missing" -ForegroundColor Red
        Write-Host "  Solution: Reinstall Node.js (npm comes with Node.js)" -ForegroundColor Yellow
        Write-Host "  Download from: https://nodejs.org/" -ForegroundColor Yellow
        Write-Host ""
    }
    
    if (-not $npxInfoAfter.Found) {
        Write-Host "✗ npx is missing" -ForegroundColor Red
        Write-Host "  Solution: Reinstall Node.js (npx comes with Node.js)" -ForegroundColor Yellow
        Write-Host "  Download from: https://nodejs.org/" -ForegroundColor Yellow
        Write-Host ""
    }
    
    if (-not $pnpmInfoAfter.Found) {
        Write-Host "✗ pnpm is missing" -ForegroundColor Red
        if ($npmInfoAfter.Found) {
            Write-Host "  Solution: Install pnpm using npm:" -ForegroundColor Yellow
            Write-Host "    npm install -g pnpm@9" -ForegroundColor White
            Write-Host ""
            $installPnpm = Read-Host "Would you like to install pnpm now? (y/n)"
            if ($installPnpm -eq "y") {
                Write-Host ""
                Write-Host "Installing pnpm..." -ForegroundColor Yellow
                npm install -g pnpm@9
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "✓ pnpm installed successfully" -ForegroundColor Green
                    Write-Host ""
                    # Refresh PATH and check again
                    $pnpmPaths = Find-NodePaths
                    Add-ToSessionPath $pnpmPaths | Out-Null
                    $pnpmInfoFinal = Test-Tool "pnpm" "pnpm"
                    if ($pnpmInfoFinal.Found) {
                        Write-Host "✓ pnpm is now available!" -ForegroundColor Green
                    }
                } else {
                    Write-Host "✗ Failed to install pnpm" -ForegroundColor Red
                }
            }
        } else {
            Write-Host "  Solution: First install Node.js, then run:" -ForegroundColor Yellow
            Write-Host "    npm install -g pnpm@9" -ForegroundColor White
        }
        Write-Host ""
    }
}

# Instructions for permanent PATH fix
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "Making PATH Changes Permanent" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "To make these path changes permanent:" -ForegroundColor White
Write-Host ""
Write-Host "Option 1: Add paths manually (Recommended)" -ForegroundColor Yellow
Write-Host "  1. Open System Properties:" -ForegroundColor White
Write-Host "     - Press Win + R, type: sysdm.cpl, press Enter" -ForegroundColor Gray
Write-Host "     - Or: Settings -> System -> About -> Advanced system settings" -ForegroundColor Gray
Write-Host "  2. Click Environment Variables" -ForegroundColor White
Write-Host "  3. Under User variables, find Path and click Edit" -ForegroundColor White
Write-Host "  4. Add these paths (if they exist):" -ForegroundColor White
foreach ($path in $addedPaths) {
    Write-Host "     - $path" -ForegroundColor Gray
}
Write-Host "  5. Click OK and restart PowerShell" -ForegroundColor White
Write-Host ""
Write-Host "Option 2: Use PowerShell (Run as Administrator)" -ForegroundColor Yellow
Write-Host "  Run this command to add paths permanently:" -ForegroundColor White
Write-Host ""
foreach ($path in $addedPaths) {
    $cmd = "[Environment]::SetEnvironmentVariable(`"Path`", [Environment]::GetEnvironmentVariable(`"Path`", `"User`") + `";$path`", `"User`")"
    Write-Host "  $cmd" -ForegroundColor Gray
}
Write-Host ""
Write-Host "Note: After making permanent changes, restart PowerShell for them to take effect." -ForegroundColor Yellow
Write-Host ""
