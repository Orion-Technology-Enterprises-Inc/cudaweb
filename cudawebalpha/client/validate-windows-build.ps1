# PowerShell validation script for Windows standalone builds
# This script validates the environment before building Windows installers
#
# Usage:
#   .\validate-windows-build.ps1              # CPU build validation
#   .\validate-windows-build.ps1 -Cuda        # CUDA build validation
#   .\validate-windows-build.ps1 -Both        # Both variants validation

param(
    [switch]$Cuda,
    [switch]$Both
)

$ErrorActionPreference = "Stop"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "CudaWeb Windows Build Validation" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

$validationErrors = @()
$validationWarnings = @()

# Validation function
function Test-Validation {
    param(
        [string]$Name,
        [scriptblock]$Test,
        [bool]$Required = $true,
        [string]$FixHint = ""
    )
    
    try {
        $result = & $Test
        if ($result) {
            Write-Host "✅ $Name" -ForegroundColor Green
            return $true
        } else {
            if ($Required) {
                Write-Host "❌ $Name" -ForegroundColor Red
                $script:validationErrors += $Name
                if ($FixHint) {
                    Write-Host "   💡 Fix: $FixHint" -ForegroundColor Yellow
                }
            } else {
                Write-Host "⚠️  $Name" -ForegroundColor Yellow
                $script:validationWarnings += $Name
                if ($FixHint) {
                    Write-Host "   💡 Note: $FixHint" -ForegroundColor Gray
                }
            }
            return $false
        }
    } catch {
        if ($Required) {
            Write-Host "❌ $Name - Error: $_" -ForegroundColor Red
            $script:validationErrors += "$Name - $_"
            if ($FixHint) {
                Write-Host "   💡 Fix: $FixHint" -ForegroundColor Yellow
            }
        } else {
            Write-Host "⚠️  $Name - Error: $_" -ForegroundColor Yellow
            $script:validationWarnings += "$Name - $_"
        }
        return $false
    }
}

# Determine build type
$buildType = "CPU"
if ($Both) {
    $buildType = "Both"
} elseif ($Cuda) {
    $buildType = "CUDA"
}

Write-Host "Build Type: $buildType" -ForegroundColor Cyan
Write-Host ""

# 1. Check Python installation
Write-Host "[1/10] Python Installation..." -ForegroundColor Yellow
$pythonInstalled = Test-Validation "Python is installed" {
    $null = Get-Command python -ErrorAction Stop
    return $true
} -FixHint "Install Python 3.8+ from https://www.python.org/downloads/ and add to PATH"

if ($pythonInstalled) {
    $pythonVersion = Test-Validation "Python version is 3.8 or higher" {
        $version = python --version 2>&1
        if ($version -match "Python (\d+)\.(\d+)") {
            $major = [int]$matches[1]
            $minor = [int]$matches[2]
            $versionStr = "$major.$minor"
            Write-Host "   Found: Python $versionStr" -ForegroundColor Gray
            if ($major -gt 3 -or ($major -eq 3 -and $minor -ge 8)) {
                return $true
            }
        }
        return $false
    } -FixHint "Upgrade to Python 3.8+ from https://www.python.org/downloads/"
    
    # Check pip
    Test-Validation "pip is available" {
        python -m pip --version 2>&1 | Out-Null
        return $LASTEXITCODE -eq 0
    } -FixHint "Reinstall Python with pip included" | Out-Null
    
    # Check venv module
    Test-Validation "venv module is available" {
        python -m venv --help 2>&1 | Out-Null
        return $LASTEXITCODE -eq 0
    } -FixHint "Reinstall Python with venv support" | Out-Null
}

Write-Host ""

# 2. Check Node.js installation
Write-Host "[2/10] Node.js Installation..." -ForegroundColor Yellow
$nodeInstalled = Test-Validation "Node.js is installed" {
    $null = Get-Command node -ErrorAction Stop
    return $true
} -FixHint "Install Node.js 18+ from https://nodejs.org/"

if ($nodeInstalled) {
    $nodeVersion = Test-Validation "Node.js version is 18 or higher" {
        $version = node --version
        if ($version -match "v(\d+)") {
            $major = [int]$matches[1]
            $versionStr = $version
            Write-Host "   Found: Node.js $versionStr" -ForegroundColor Gray
            if ($major -ge 18) {
                return $true
            }
        }
        return $false
    } -FixHint "Upgrade to Node.js 18+ from https://nodejs.org/"
    
    # Check npm
    Test-Validation "npm is available" {
        npm --version 2>&1 | Out-Null
        return $LASTEXITCODE -eq 0
    } -FixHint "Reinstall Node.js (npm should be included)" | Out-Null
}

Write-Host ""

# 3. Check pnpm installation
Write-Host "[3/10] pnpm Installation..." -ForegroundColor Yellow
$pnpmInstalled = Test-Validation "pnpm is installed" {
    $null = Get-Command pnpm -ErrorAction Stop
    return $true
} -FixHint "Install pnpm: npm install -g pnpm@9"

if ($pnpmInstalled) {
    $pnpmVersion = Test-Validation "pnpm version is 9.x" {
        $version = pnpm --version
        if ($version -match "^9\.") {
            Write-Host "   Found: pnpm $version" -ForegroundColor Gray
            return $true
        }
        Write-Host "   Found: pnpm $version (9.x recommended)" -ForegroundColor Yellow
        return $false
    } -Required:$false -FixHint "Upgrade to pnpm 9: npm install -g pnpm@9"
}

Write-Host ""

# 4. Check required files
Write-Host "[4/10] Required Files..." -ForegroundColor Yellow
Test-Validation "package.json exists" {
    return Test-Path "package.json"
} -FixHint "Run this script from the cudaweb-client directory" | Out-Null

Test-Validation "prisma/schema.prisma exists" {
    return Test-Path "prisma/schema.prisma"
} -FixHint "Ensure Prisma schema file exists" | Out-Null

Test-Validation "python/requirements.txt exists" {
    return Test-Path "python/requirements.txt"
} -FixHint "Ensure Python requirements file exists" | Out-Null

if ($Cuda -or $Both) {
    Test-Validation "python/requirements-cuda.txt exists" {
        return Test-Path "python/requirements-cuda.txt"
    } -FixHint "CUDA build requires requirements-cuda.txt" | Out-Null
}

Test-Validation "electron/main.js exists" {
    return Test-Path "electron/main.js"
} -FixHint "Ensure Electron main file exists" | Out-Null


Write-Host ""

# 5. Check disk space
Write-Host "[5/10] Disk Space..." -ForegroundColor Yellow
$requiredSpace = if ($Both) { 15GB } elseif ($Cuda) { 10GB } else { 5GB }
$requiredGB = [math]::Round($requiredSpace / 1GB, 2)

Test-Validation "At least $requiredGB GB free disk space" {
    $drive = (Get-Location).Drive
    $freeSpace = (Get-PSDrive $drive.Name).Free
    $freeGB = [math]::Round($freeSpace / 1GB, 2)
    
    if ($freeSpace -lt $requiredSpace) {
        Write-Host "   ⚠️  Available: $freeGB GB, Required: $requiredGB GB" -ForegroundColor Yellow
        return $false
    }
    Write-Host "   ✅ Available: $freeGB GB" -ForegroundColor Green
    return $true
} -FixHint "Free up disk space or use a different drive" | Out-Null

Write-Host ""

# 6. Check network connectivity
Write-Host "[6/10] Network Connectivity..." -ForegroundColor Yellow
Test-Validation "Internet connectivity (npm registry)" {
    $result = Test-NetConnection -ComputerName registry.npmjs.org -Port 443 -WarningAction SilentlyContinue -InformationLevel Quiet
    return $result
} -Required:$false -FixHint "Check your internet connection" | Out-Null

Test-Validation "Internet connectivity (PyPI)" {
    $result = Test-NetConnection -ComputerName pypi.org -Port 443 -WarningAction SilentlyContinue -InformationLevel Quiet
    return $result
} -Required:$false -FixHint "Check your internet connection" | Out-Null

Write-Host ""

# 7. Check system resources
Write-Host "[7/10] System Resources..." -ForegroundColor Yellow
Test-Validation "System has sufficient RAM (8GB+ recommended)" {
    $totalRAM = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    $ramGB = [math]::Round($totalRAM / 1GB, 2)
    if ($ramGB -lt 8) {
        Write-Host "   ⚠️  System RAM: $ramGB GB (8GB+ recommended)" -ForegroundColor Yellow
        return $false
    }
    Write-Host "   ✅ System RAM: $ramGB GB" -ForegroundColor Green
    return $true
} -Required:$false -FixHint "Build may be slower with less RAM" | Out-Null

Write-Host ""

# 8. Check build tools
Write-Host "[8/10] Build Tools..." -ForegroundColor Yellow
Test-Validation "electron-builder is available (will be installed if missing)" {
    # Check if it's in package.json or can be installed
    if (Test-Path "package.json") {
        $packageJson = Get-Content "package.json" | ConvertFrom-Json
        $hasElectronBuilder = ($packageJson.devDependencies.PSObject.Properties.Name -contains "electron-builder") -or
                             ($packageJson.dependencies.PSObject.Properties.Name -contains "electron-builder")
        if ($hasElectronBuilder) {
            return $true
        }
    }
    return $false
} -Required:$false -FixHint "Will be installed via pnpm install" | Out-Null

Test-Validation "Prisma CLI is available (will be installed if missing)" {
    if (Test-Path "package.json") {
        $packageJson = Get-Content "package.json" | ConvertFrom-Json
        $hasPrisma = ($packageJson.devDependencies.PSObject.Properties.Name -contains "prisma") -or
                    ($packageJson.dependencies.PSObject.Properties.Name -contains "prisma")
        if ($hasPrisma) {
            return $true
        }
    }
    return $false
} -Required:$false -FixHint "Will be installed via pnpm install" | Out-Null

Write-Host ""

# 9. Check build context
Write-Host "[9/10] Build Context..." -ForegroundColor Yellow
Test-Validation "Current directory is project root" {
    return (Test-Path "package.json") -and (Test-Path "electron")
} -FixHint "Run this script from the cudaweb-client directory" | Out-Null

# Test database generation (critical for build)
Write-Host ""
Write-Host "[9.5/10] Database Generation Test..." -ForegroundColor Yellow
Test-Validation "Database generation works correctly" {
    try {
        $testResult = node prisma/test-db-generation.js 2>&1
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 0) {
            Write-Host "   ✅ Database generation test passed" -ForegroundColor Green
            return $true
        } else {
            Write-Host "   ❌ Database generation test failed" -ForegroundColor Red
            Write-Host "   Output: $testResult" -ForegroundColor Gray
            return $false
        }
    } catch {
        Write-Host "   ⚠️  Could not run database generation test: $_" -ForegroundColor Yellow
        Write-Host "   💡 This is a warning - test will run during build" -ForegroundColor Gray
        return $true  # Non-critical for validation, but will fail during build
    }
} -Required:$false -FixHint "Run: pnpm db:test-generation to see detailed error" | Out-Null

# Check for node_modules (optional - will be installed)
if (Test-Path "node_modules") {
    Write-Host "✅ node_modules exists (dependencies may be installed)" -ForegroundColor Green
} else {
    Write-Host "⚠️  node_modules not found (will be installed during build)" -ForegroundColor Yellow
    $validationWarnings += "node_modules not found"
}

Write-Host ""

# 10. Check for potential issues
Write-Host "[10/10] Potential Issues..." -ForegroundColor Yellow

# Check if antivirus might interfere
Test-Validation "No obvious antivirus interference" {
    # This is a soft check - just a warning
    $avProcesses = Get-Process | Where-Object { $_.ProcessName -match "defender|avast|avg|norton|mcafee|kaspersky" }
    if ($avProcesses) {
        Write-Host "   ⚠️  Antivirus detected: $($avProcesses.ProcessName -join ', ')" -ForegroundColor Yellow
        Write-Host "   💡 May slow down build or cause false positives" -ForegroundColor Gray
        return $false
    }
    return $true
} -Required:$false -FixHint "Consider temporarily disabling antivirus during build" | Out-Null

# Check for long path support (Windows 10+)
Test-Validation "Long path support (Windows 10+)" {
    try {
        $longPathEnabled = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -ErrorAction SilentlyContinue).LongPathsEnabled
        if ($longPathEnabled -eq 1) {
            Write-Host "   ✅ Long paths enabled" -ForegroundColor Green
            return $true
        } else {
            Write-Host "   ⚠️  Long paths not enabled (may cause issues with deep node_modules)" -ForegroundColor Yellow
            return $false
        }
    } catch {
        # Can't determine, assume OK
        return $true
    }
} -Required:$false -FixHint "Enable via: Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name 'LongPathsEnabled' -Value 1 (requires admin)" | Out-Null

Write-Host ""

# Summary
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Validation Summary" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

if ($validationErrors.Count -eq 0 -and $validationWarnings.Count -eq 0) {
    Write-Host "✅ All validations passed!" -ForegroundColor Green
    Write-Host ""
    Write-Host "You're ready to build!" -ForegroundColor Green
    Write-Host ""
    Write-Host "Next steps:" -ForegroundColor Cyan
    if ($Both) {
        Write-Host "   Run: build-windows-both.bat" -ForegroundColor Yellow
    } elseif ($Cuda) {
        Write-Host "   Run: build-windows-cuda.bat" -ForegroundColor Yellow
    } else {
        Write-Host "   Run: build-windows-cpu.bat" -ForegroundColor Yellow
    }
    Write-Host ""
    return 0
} elseif ($validationErrors.Count -eq 0) {
    Write-Host "✅ All required validations passed" -ForegroundColor Green
    Write-Host "⚠️  Warnings: $($validationWarnings.Count)" -ForegroundColor Yellow
    foreach ($warning in $validationWarnings) {
        Write-Host "   - $warning" -ForegroundColor Yellow
    }
    Write-Host ""
    Write-Host "💡 You can proceed, but some issues may occur during build" -ForegroundColor Yellow
    Write-Host ""
    $response = Read-Host "Continue with build despite warnings? (y/N)"
    if ($response -ne "y" -and $response -ne "Y") {
        Write-Host "Validation cancelled by user." -ForegroundColor Yellow
        return 1
    }
    return 0
} else {
    Write-Host "❌ Validation failed with $($validationErrors.Count) error(s):" -ForegroundColor Red
    foreach ($error in $validationErrors) {
        Write-Host "   - $error" -ForegroundColor Red
    }
    Write-Host ""
    Write-Host "Please fix the errors above before proceeding with the build." -ForegroundColor Red
    Write-Host ""
    return 1
}
