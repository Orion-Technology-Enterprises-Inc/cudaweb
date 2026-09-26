# Development Environment Setup Script for Windows (PowerShell)
# This script installs and configures all prerequisites for CudaWeb development on Windows

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "CudaWeb Development Environment Setup" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

# Check if running as Administrator
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin) {
    Write-Host "⚠️  Some installations require Administrator privileges." -ForegroundColor Yellow
    Write-Host "   Please run PowerShell as Administrator for full functionality." -ForegroundColor Yellow
    Write-Host ""
    $continue = Read-Host "Continue anyway? (y/n)"
    if ($continue -ne "y") {
        exit 1
    }
}

# Function to check if command exists
function Test-Command {
    param([string]$Command)
    $null = Get-Command $Command -ErrorAction SilentlyContinue
    return $?
}

# Function to install Chocolatey (Windows package manager)
function Install-Chocolatey {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing Chocolatey Package Manager" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "choco") {
        $chocoVersion = choco --version
        Write-Host "✓ Chocolatey already installed: v$chocoVersion" -ForegroundColor Green
        return $true
    }
    
    Write-Host "Installing Chocolatey..." -ForegroundColor Yellow
    try {
        Set-ExecutionPolicy Bypass -Scope Process -Force
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072
        iex ((New-Object System.Net.WebClient).DownloadString('https://community.chocolatey.org/install.ps1'))
        Write-Host "✓ Chocolatey installed successfully" -ForegroundColor Green
        return $true
    } catch {
        Write-Host "✗ Failed to install Chocolatey: $_" -ForegroundColor Red
        Write-Host "  Please install manually from: https://chocolatey.org/install" -ForegroundColor Yellow
        return $false
    }
}

# Function to install Git
function Install-Git {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing Git" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "git") {
        $gitVersion = git --version
        Write-Host "✓ Git already installed: $gitVersion" -ForegroundColor Green
        return $true
    }
    
    if (Test-Command "choco") {
        Write-Host "Installing Git via Chocolatey..." -ForegroundColor Yellow
        choco install git -y
        Write-Host "✓ Git installed" -ForegroundColor Green
        return $true
    } else {
        Write-Host "⚠️  Chocolatey not available. Please install Git manually:" -ForegroundColor Yellow
        Write-Host "   Download from: https://git-scm.com/download/win" -ForegroundColor Yellow
        Write-Host "   IMPORTANT: Use default options (Git Bash, etc.)" -ForegroundColor Yellow
        return $false
    }
}

# Function to install Python
function Install-Python {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing Python 3.8+" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "python") {
        $pythonVersion = python --version 2>&1
        $versionMatch = $pythonVersion -match "Python (\d+)\.(\d+)"
        if ($versionMatch) {
            $major = [int]$matches[1]
            $minor = [int]$matches[2]
            if ($major -ge 3 -and $minor -ge 8) {
                Write-Host "✓ Python already installed: $pythonVersion" -ForegroundColor Green
                
                # Check for venv
                $venvCheck = python -m venv --help 2>&1
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "✓ Python venv module available" -ForegroundColor Green
                } else {
                    Write-Host "⚠️  Python venv module not available" -ForegroundColor Yellow
                }
                return $true
            }
        }
    }
    
    if (Test-Command "choco") {
        Write-Host "Installing Python via Chocolatey..." -ForegroundColor Yellow
        Write-Host "  This will install Python 3.11 with pip and add to PATH" -ForegroundColor Yellow
        choco install python3 --params '/InstallDir:C:\Python311 /AddToPath' -y
        Write-Host "✓ Python installed" -ForegroundColor Green
        Write-Host "  Please restart PowerShell/terminal for PATH changes to take effect" -ForegroundColor Yellow
        return $true
    } else {
        Write-Host "⚠️  Chocolatey not available. Please install Python manually:" -ForegroundColor Yellow
        Write-Host "   Download from: https://www.python.org/downloads/" -ForegroundColor Yellow
        Write-Host "   IMPORTANT: Check 'Add Python to PATH' during installation!" -ForegroundColor Yellow
        return $false
    }
}

# Function to install Node.js
function Install-NodeJS {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing Node.js 18+" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "node") {
        $nodeVersion = node --version
        $versionMatch = $nodeVersion -match "v(\d+)"
        if ($versionMatch) {
            $major = [int]$matches[1]
            if ($major -ge 18) {
                Write-Host "✓ Node.js already installed: $nodeVersion" -ForegroundColor Green
                
                if (Test-Command "npm") {
                    $npmVersion = npm --version
                    Write-Host "✓ npm already installed: v$npmVersion" -ForegroundColor Green
                }
                return $true
            }
        }
    }
    
    if (Test-Command "choco") {
        Write-Host "Installing Node.js LTS via Chocolatey..." -ForegroundColor Yellow
        choco install nodejs-lts -y
        Write-Host "✓ Node.js installed" -ForegroundColor Green
        return $true
    } else {
        Write-Host "⚠️  Chocolatey not available. Please install Node.js manually:" -ForegroundColor Yellow
        Write-Host "   Download from: https://nodejs.org/" -ForegroundColor Yellow
        Write-Host "   Choose LTS version (18+)" -ForegroundColor Yellow
        return $false
    }
}

# Function to install pnpm
function Install-pnpm {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing pnpm" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "pnpm") {
        $pnpmVersion = pnpm --version
        Write-Host "✓ pnpm already installed: v$pnpmVersion" -ForegroundColor Green
        return $true
    }
    
    if (Test-Command "npm") {
        Write-Host "Installing pnpm via npm..." -ForegroundColor Yellow
        npm install -g pnpm@9
        Write-Host "✓ pnpm installed" -ForegroundColor Green
        return $true
    } else {
        Write-Host "✗ npm not found. Cannot install pnpm." -ForegroundColor Red
        return $false
    }
}

# Function to install Cursor
function Install-Cursor {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Installing Cursor Editor" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    
    if (Test-Command "choco") {
        Write-Host "Installing Cursor via Chocolatey..." -ForegroundColor Yellow
        choco install cursor -y
        Write-Host "✓ Cursor installed" -ForegroundColor Green
        return $true
    } else {
        Write-Host "⚠️  Chocolatey not available. Please install Cursor manually:" -ForegroundColor Yellow
        Write-Host "   Download from: https://cursor.sh/" -ForegroundColor Yellow
        return $false
    }
}

# Function to verify installations
function Verify-Installations {
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Verifying Installations" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host ""
    
    # Git
    if (Test-Command "git") {
        $gitVersion = git --version
        Write-Host "✓ Git: $gitVersion" -ForegroundColor Green
    } else {
        Write-Host "✗ Git: Not installed" -ForegroundColor Red
    }
    
    # Python
    if (Test-Command "python") {
        $pythonVersion = python --version 2>&1
        Write-Host "✓ Python: $pythonVersion" -ForegroundColor Green
        $venvCheck = python -m venv --help 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-Host "✓ Python venv: Available" -ForegroundColor Green
        } else {
            Write-Host "⚠ Python venv: Not available" -ForegroundColor Yellow
        }
    } else {
        Write-Host "✗ Python: Not installed" -ForegroundColor Red
    }
    
    # Node.js
    if (Test-Command "node") {
        $nodeVersion = node --version
        Write-Host "✓ Node.js: $nodeVersion" -ForegroundColor Green
    } else {
        Write-Host "✗ Node.js: Not installed" -ForegroundColor Red
    }
    
    # npm
    if (Test-Command "npm") {
        $npmVersion = npm --version
        Write-Host "✓ npm: v$npmVersion" -ForegroundColor Green
    } else {
        Write-Host "✗ npm: Not installed" -ForegroundColor Red
    }
    
    # pnpm
    if (Test-Command "pnpm") {
        $pnpmVersion = pnpm --version
        Write-Host "✓ pnpm: v$pnpmVersion" -ForegroundColor Green
    } else {
        Write-Host "✗ pnpm: Not installed" -ForegroundColor Red
    }
    
    # Cursor
    if (Test-Command "cursor") {
        Write-Host "✓ Cursor: Installed" -ForegroundColor Green
    } else {
        Write-Host "⚠ Cursor: Not installed (optional)" -ForegroundColor Yellow
    }
    
    Write-Host ""
}

# Main installation flow
function Main {
    Write-Host "This script will install:" -ForegroundColor Yellow
    Write-Host "  - Chocolatey (Windows package manager)" -ForegroundColor White
    Write-Host "  - Git" -ForegroundColor White
    Write-Host "  - Python 3.8+ (with venv)" -ForegroundColor White
    Write-Host "  - Node.js 18+" -ForegroundColor White
    Write-Host "  - pnpm" -ForegroundColor White
    Write-Host "  - Cursor Editor (optional)" -ForegroundColor White
    Write-Host ""
    $continue = Read-Host "Continue? (y/n)"
    if ($continue -ne "y") {
        Write-Host "Installation cancelled." -ForegroundColor Yellow
        exit 0
    }
    
    Install-Chocolatey
    Install-Git
    Install-Python
    Install-NodeJS
    Install-pnpm
    
    $installCursor = Read-Host "Install Cursor Editor? (y/n)"
    if ($installCursor -eq "y") {
        Install-Cursor
    }
    
    Verify-Installations
    
    Write-Host ""
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host "Setup Complete!" -ForegroundColor Cyan
    Write-Host "=========================================" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "Next steps for CudaWeb:" -ForegroundColor Yellow
    Write-Host "  1. Navigate to cudaweb-client directory" -ForegroundColor White
    Write-Host "  2. Run: .\setup-python-venv.bat" -ForegroundColor White
    Write-Host "  3. Run: pnpm install" -ForegroundColor White
    Write-Host "  4. Run: pnpm db:template && pnpm db:push" -ForegroundColor White
    Write-Host "  5. Run: pnpm dev" -ForegroundColor White
    Write-Host ""
    Write-Host "⚠️  If Python/Node.js were just installed, restart PowerShell/terminal" -ForegroundColor Yellow
    Write-Host "   for PATH changes to take effect." -ForegroundColor Yellow
    Write-Host ""
}

# Run main function
Main
