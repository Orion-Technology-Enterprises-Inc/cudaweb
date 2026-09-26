# PowerShell script to build Windows installer using Docker
# 
# Prerequisites:
#   - Windows 10/11 Pro or Windows Server with Docker Desktop
#   - Docker Desktop configured for Windows containers
#   - At least 20GB free disk space
#
# Usage:
#   .\docker-build-windows.ps1              # CPU-only build
#   .\docker-build-windows.ps1 -Cuda         # CUDA build
#   .\docker-build-windows.ps1 -Both         # Build both variants

param(
    [switch]$Cuda,
    [switch]$Both
)

$ErrorActionPreference = "Stop"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "CudaWeb Windows Docker Build" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

$validationErrors = @()
$validationWarnings = @()

# Validation function
function Test-Validation {
    param(
        [string]$Name,
        [scriptblock]$Test,
        [bool]$Required = $true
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
            } else {
                Write-Host "⚠️  $Name" -ForegroundColor Yellow
                $script:validationWarnings += $Name
            }
            return $false
        }
    } catch {
        if ($Required) {
            Write-Host "❌ $Name - Error: $_" -ForegroundColor Red
            $script:validationErrors += "$Name - $_"
        } else {
            Write-Host "⚠️  $Name - Error: $_" -ForegroundColor Yellow
            $script:validationWarnings += "$Name - $_"
        }
        return $false
    }
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Pre-Build Validation" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# 1. Check Docker installation and status
Write-Host "[1/8] Docker Installation..." -ForegroundColor Yellow
$dockerInstalled = Test-Validation "Docker is installed" {
    $null = Get-Command docker -ErrorAction Stop
    return $true
}

if ($dockerInstalled) {
    # Check Docker is running
    $dockerRunning = Test-Validation "Docker is running" {
        docker version 2>&1 | Out-Null
        return $LASTEXITCODE -eq 0
    }
    
    if ($dockerRunning) {
        # Check Windows containers
        $windowsContainers = Test-Validation "Windows containers are enabled" {
            $info = docker info 2>&1 | Out-String
            $isWindows = ($info | Select-String "OSType.*windows") -ne $null
            if (-not $isWindows) {
                # Check if we're on a non-Windows host
                $hostOS = $PSVersionTable.Platform
                if ($hostOS -ne "Win32NT" -and $hostOS -ne "Unix") {
                    Write-Host "   ❌ Cannot build Windows containers on non-Windows host" -ForegroundColor Red
                    Write-Host "   💡 Use standalone build scripts or GitHub Actions Windows runners" -ForegroundColor Yellow
                } else {
                    Write-Host "   💡 Fix: Right-click Docker Desktop tray icon > Switch to Windows containers" -ForegroundColor Yellow
                }
            }
            return $isWindows
        }
        
        # Check Docker daemon
        Test-Validation "Docker daemon is accessible" {
            docker ps 2>&1 | Out-Null
            return $LASTEXITCODE -eq 0
        } | Out-Null
    }
}

Write-Host ""

# 2. Check required files
Write-Host "[2/8] Required Files..." -ForegroundColor Yellow
Test-Validation "Dockerfile.electron-windows exists" {
    return Test-Path "Dockerfile.electron-windows"
} | Out-Null

Test-Validation "package.json exists" {
    return Test-Path "package.json"
} | Out-Null

Test-Validation "python/requirements.txt exists" {
    return Test-Path "python/requirements.txt"
} | Out-Null

Test-Validation "python/requirements-cuda.txt exists (for CUDA builds)" {
    return Test-Path "python/requirements-cuda.txt"
} -Required:$false | Out-Null

Test-Validation "prisma/schema.prisma exists" {
    return Test-Path "prisma/schema.prisma"
} | Out-Null

Write-Host ""

# 3. Check disk space
Write-Host "[3/8] Disk Space..." -ForegroundColor Yellow
$diskSpace = Test-Validation "At least 20GB free disk space" {
    $drive = (Get-Location).Drive
    $freeSpace = (Get-PSDrive $drive.Name).Free
    $requiredSpace = 20GB
    $freeGB = [math]::Round($freeSpace / 1GB, 2)
    $requiredGB = [math]::Round($requiredSpace / 1GB, 2)
    
    if ($freeSpace -lt $requiredSpace) {
        Write-Host "   ⚠️  Available: $freeGB GB, Required: $requiredGB GB" -ForegroundColor Yellow
        return $false
    }
    Write-Host "   ✅ Available: $freeGB GB" -ForegroundColor Green
    return $true
}

Write-Host ""

# 4. Check network connectivity
Write-Host "[4/8] Network Connectivity..." -ForegroundColor Yellow
Test-Validation "Internet connectivity (Docker Hub)" {
    $result = Test-NetConnection -ComputerName registry-1.docker.io -Port 443 -WarningAction SilentlyContinue -InformationLevel Quiet
    return $result
} -Required:$false | Out-Null

Test-Validation "Internet connectivity (npm registry)" {
    $result = Test-NetConnection -ComputerName registry.npmjs.org -Port 443 -WarningAction SilentlyContinue -InformationLevel Quiet
    return $result
} -Required:$false | Out-Null

Write-Host ""

# 5. Check Docker resources
Write-Host "[5/8] Docker Resources..." -ForegroundColor Yellow
if ($dockerRunning) {
    Test-Validation "Docker has sufficient memory (4GB+ recommended)" {
        # Try to get Docker stats (may not work on all systems)
        try {
            $dockerInfo = docker info 2>&1 | Out-String
            # Docker Desktop usually shows memory info
            if ($dockerInfo -match "Total Memory.*(\d+\.?\d*)\s*GiB") {
                $memGB = [double]$matches[1]
                if ($memGB -lt 4) {
                    Write-Host "   ⚠️  Docker memory: $memGB GB (4GB+ recommended)" -ForegroundColor Yellow
                    return $false
                }
                Write-Host "   ✅ Docker memory: $memGB GB" -ForegroundColor Green
                return $true
            }
            # If we can't determine, assume OK
            return $true
        } catch {
            # Can't determine, but not critical
            return $true
        }
    } -Required:$false | Out-Null
}

Write-Host ""

# 6. Check system resources
Write-Host "[6/8] System Resources..." -ForegroundColor Yellow
Test-Validation "System has sufficient RAM (8GB+ recommended)" {
    $totalRAM = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    $ramGB = [math]::Round($totalRAM / 1GB, 2)
    if ($ramGB -lt 8) {
        Write-Host "   ⚠️  System RAM: $ramGB GB (8GB+ recommended)" -ForegroundColor Yellow
        return $false
    }
    Write-Host "   ✅ System RAM: $ramGB GB" -ForegroundColor Green
    return $true
} -Required:$false | Out-Null

Write-Host ""

# 7. Check for conflicting containers/images
Write-Host "[7/8] Docker Environment..." -ForegroundColor Yellow
Test-Validation "No conflicting containers" {
    $conflictingContainers = docker ps -a --filter "name=cudaweb-temp" --format "{{.Names}}" 2>&1
    if ($conflictingContainers) {
        Write-Host "   ⚠️  Found existing containers: $conflictingContainers" -ForegroundColor Yellow
        Write-Host "   💡 These will be cleaned up automatically" -ForegroundColor Gray
    }
    return $true
} -Required:$false | Out-Null

# Check Docker disk usage
Test-Validation "Docker has reasonable disk usage" {
    try {
        $dockerSystem = docker system df 2>&1 | Out-String
        # Just check if command succeeds
        return $LASTEXITCODE -eq 0
    } catch {
        return $true  # Non-critical
    }
} -Required:$false | Out-Null

Write-Host ""

# 8. Check build context
Write-Host "[8/8] Build Context..." -ForegroundColor Yellow
Test-Validation "Current directory is project root" {
    return (Test-Path "package.json") -and (Test-Path "Dockerfile.electron-windows")
} | Out-Null

# Check if .dockerignore exists (optional but recommended)
if (Test-Path ".dockerignore") {
    Write-Host "✅ .dockerignore exists (good for build performance)" -ForegroundColor Green
} else {
    Write-Host "⚠️  .dockerignore not found (build may be slower)" -ForegroundColor Yellow
    $validationWarnings += ".dockerignore not found"
}

Write-Host ""

# Summary
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Validation Summary" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

if ($validationErrors.Count -eq 0 -and $validationWarnings.Count -eq 0) {
    Write-Host "✅ All validations passed!" -ForegroundColor Green
    Write-Host ""
} elseif ($validationErrors.Count -eq 0) {
    Write-Host "✅ All required validations passed" -ForegroundColor Green
    Write-Host "⚠️  Warnings: $($validationWarnings.Count)" -ForegroundColor Yellow
    foreach ($warning in $validationWarnings) {
        Write-Host "   - $warning" -ForegroundColor Yellow
    }
    Write-Host ""
    Write-Host "💡 You can proceed, but some issues may occur during build" -ForegroundColor Yellow
    Write-Host ""
} else {
    Write-Host "❌ Validation failed with $($validationErrors.Count) error(s):" -ForegroundColor Red
    foreach ($error in $validationErrors) {
        Write-Host "   - $error" -ForegroundColor Red
    }
    Write-Host ""
    Write-Host "Please fix the errors above before proceeding with the build." -ForegroundColor Red
    Write-Host ""
    exit 1
}

# Ask for confirmation if there are warnings
if ($validationWarnings.Count -gt 0) {
    $response = Read-Host "Continue with build despite warnings? (y/N)"
    if ($response -ne "y" -and $response -ne "Y") {
        Write-Host "Build cancelled by user." -ForegroundColor Yellow
        exit 0
    }
    Write-Host ""
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Starting Build Process" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Clean up any existing containers
Write-Host "[1/4] Cleaning up old containers..." -ForegroundColor Yellow
docker rm -f cudaweb-temp-cpu 2>$null
docker rm -f cudaweb-temp-cuda 2>$null
Write-Host "✅ Cleanup complete" -ForegroundColor Green
Write-Host ""

# Build function
function Build-Variant {
    param(
        [string]$Variant,
        [string]$Tag,
        [string]$ContainerName,
        [string]$BuildArg = ""
    )
    
    Write-Host "========================================" -ForegroundColor Cyan
    Write-Host "Building $Variant variant..." -ForegroundColor Cyan
    Write-Host "========================================" -ForegroundColor Cyan
    Write-Host ""
    
    Write-Host "[2/4] Building Docker image ($Tag)..." -ForegroundColor Yellow
    $buildCmd = "docker build -f Dockerfile.electron-windows -t $Tag"
    if ($BuildArg) {
        $buildCmd += " $BuildArg"
    }
    $buildCmd += " ."
    
    Write-Host "Command: $buildCmd" -ForegroundColor Gray
    Invoke-Expression $buildCmd
    
    if ($LASTEXITCODE -ne 0) {
        Write-Host "❌ Docker build failed" -ForegroundColor Red
        exit 1
    }
    
    Write-Host "✅ Docker image built successfully" -ForegroundColor Green
    Write-Host ""
    
    Write-Host "[3/4] Creating container and extracting artifacts..." -ForegroundColor Yellow
    docker create --name $ContainerName $Tag
    
    if ($LASTEXITCODE -ne 0) {
        Write-Host "❌ Failed to create container" -ForegroundColor Red
        exit 1
    }
    
    # Create dist directory if it doesn't exist
    if (-not (Test-Path "dist")) {
        New-Item -ItemType Directory -Path "dist" | Out-Null
    }
    
    # Copy artifacts from container
    docker cp "$ContainerName`:/app/dist" ./dist-$Variant
    
    if ($LASTEXITCODE -ne 0) {
        Write-Host "❌ Failed to copy artifacts" -ForegroundColor Red
        docker rm $ContainerName
        exit 1
    }
    
    # Move files to main dist directory
    if (Test-Path "dist-$Variant") {
        Copy-Item -Path "dist-$Variant\*" -Destination "dist\" -Force -Recurse
        Remove-Item -Path "dist-$Variant" -Recurse -Force
    }
    
    Write-Host "✅ Artifacts extracted to dist/" -ForegroundColor Green
    Write-Host ""
    
    Write-Host "[4/4] Cleaning up container..." -ForegroundColor Yellow
    docker rm $ContainerName
    Write-Host "✅ Cleanup complete" -ForegroundColor Green
    Write-Host ""
}

# Build based on parameters
if ($Both) {
    Build-Variant -Variant "CPU" -Tag "cudaweb:windows-cpu" -ContainerName "cudaweb-temp-cpu"
    Build-Variant -Variant "CUDA" -Tag "cudaweb:windows-cuda" -ContainerName "cudaweb-temp-cuda" -BuildArg "--build-arg ENABLE_CUDA=1"
} elseif ($Cuda) {
    Build-Variant -Variant "CUDA" -Tag "cudaweb:windows-cuda" -ContainerName "cudaweb-temp-cuda" -BuildArg "--build-arg ENABLE_CUDA=1"
} else {
    Build-Variant -Variant "CPU" -Tag "cudaweb:windows-cpu" -ContainerName "cudaweb-temp-cpu"
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Build Complete!" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Output: dist\CudaWeb-*.exe" -ForegroundColor Green
Write-Host ""

if (Test-Path "dist") {
    Get-ChildItem -Path "dist" -Filter "*.exe" | ForEach-Object {
        $size = [math]::Round($_.Length / 1GB, 2)
        Write-Host "  - $($_.Name) ($size GB)" -ForegroundColor Cyan
    }
}

Write-Host ""
