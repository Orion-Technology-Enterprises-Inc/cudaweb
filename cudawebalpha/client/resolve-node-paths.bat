@echo off
setlocal enabledelayedexpansion
REM Node.js Package Manager Path Resolution Script (Batch)
REM This script resolves path issues for pnpm, npm, and npx on Windows

echo ========================================
echo Node.js Package Manager Path Resolver
echo ========================================
echo.

REM Check Node.js
echo [1/4] Checking Node.js...
where node >nul 2>&1
if errorlevel 1 (
    REM Try to find Node.js in common installation locations
    set NODE_FOUND=0
    set NODE_DIR=
    
    REM Check common Node.js paths
    if exist "%ProgramFiles%\nodejs\node.exe" (
        set "NODE_DIR=%ProgramFiles%\nodejs"
        set NODE_FOUND=1
    ) else if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
        set "NODE_DIR=%ProgramFiles(x86)%\nodejs"
        set NODE_FOUND=1
    ) else if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" (
        set "NODE_DIR=%LOCALAPPDATA%\Programs\nodejs"
        set NODE_FOUND=1
    )
    
    if !NODE_FOUND!==1 (
        REM Add to PATH for this session
        set "PATH=!NODE_DIR!;!PATH!"
        echo   [OK] Node.js found in: !NODE_DIR!
        for /f "tokens=*" %%i in ('"!NODE_DIR!\node.exe" --version 2^>nul') do set NODE_VERSION=%%i
        echo     Version: !NODE_VERSION!
        echo     Added to PATH for this session
    ) else (
        echo   [ERROR] Node.js is not installed or not in PATH
        echo   Please install Node.js from: https://nodejs.org/
        echo   After installation, restart Command Prompt and run this script again.
        echo.
        pause
        exit /b 1
    )
) else (
    for /f "tokens=*" %%i in ('node --version 2^>nul') do set NODE_VERSION=%%i
    echo   [OK] Node.js found: !NODE_VERSION!
    for /f "tokens=*" %%i in ('where node') do echo     Location: %%i
)
echo.

REM Check npm
echo [2/4] Checking npm...
where npm >nul 2>&1
if errorlevel 1 (
    echo   [ERROR] npm not found in PATH
    set NPM_FOUND=0
) else (
    for /f "tokens=*" %%i in ('npm --version 2^>nul') do set NPM_VERSION=%%i
    echo   [OK] npm found: v!NPM_VERSION!
    for /f "tokens=*" %%i in ('where npm') do echo     Location: %%i
    set NPM_FOUND=1
)
echo.

REM Check npx
echo [3/4] Checking npx...
where npx >nul 2>&1
if errorlevel 1 (
    echo   [ERROR] npx not found in PATH
    set NPX_FOUND=0
) else (
    for /f "tokens=*" %%i in ('npx --version 2^>nul') do set NPX_VERSION=%%i
    echo   [OK] npx found: v!NPX_VERSION!
    for /f "tokens=*" %%i in ('where npx') do echo     Location: %%i
    set NPX_FOUND=1
)
echo.

REM Check pnpm
echo [4/4] Checking pnpm...
where pnpm >nul 2>&1
if errorlevel 1 (
    echo   [ERROR] pnpm not found in PATH
    set PNPM_FOUND=0
) else (
    for /f "tokens=*" %%i in ('pnpm --version 2^>nul') do set PNPM_VERSION=%%i
    echo   [OK] pnpm found: v!PNPM_VERSION!
    for /f "tokens=*" %%i in ('where pnpm') do echo     Location: %%i
    set PNPM_FOUND=1
)
echo.

REM If all found, exit
if !NPM_FOUND!==1 if !NPX_FOUND!==1 if !PNPM_FOUND!==1 (
    echo ========================================
    echo [OK] All tools are available!
    echo ========================================
    echo.
    echo You can now use:
    echo   - npm: v!NPM_VERSION!
    echo   - npx: v!NPX_VERSION!
    echo   - pnpm: v!PNPM_VERSION!
    echo.
    pause
    exit /b 0
)

REM Try to find and add paths
echo ========================================
echo Attempting to resolve path issues...
echo ========================================
echo.

REM Find Node.js installation directory
set NODE_DIR=
for /f "tokens=*" %%i in ('where node 2^>nul') do (
    set NODE_PATH=%%i
    for %%j in ("!NODE_PATH!") do set NODE_DIR=%%~dpj
)

if defined NODE_DIR (
    echo Found Node.js directory: !NODE_DIR!
    echo.
    
    REM Add Node.js directory to PATH for this session
    set "PATH=!NODE_DIR!;!PATH!"
    echo Added to PATH: !NODE_DIR!
    
    REM Check npm global prefix
    if !NPM_FOUND!==1 (
        for /f "tokens=*" %%i in ('npm config get prefix 2^>nul') do set NPM_PREFIX=%%i
        if defined NPM_PREFIX (
            if exist "!NPM_PREFIX!" (
                set "PATH=!NPM_PREFIX!;!PATH!"
                echo Added to PATH: !NPM_PREFIX!
            )
            if exist "!NPM_PREFIX!\node_modules\pnpm\bin" (
                set "PATH=!NPM_PREFIX!\node_modules\pnpm\bin;!PATH!"
                echo Added to PATH: !NPM_PREFIX!\node_modules\pnpm\bin
            )
        )
    )
    
    REM Check common pnpm locations
    if exist "%APPDATA%\npm\node_modules\pnpm\bin" (
        set "PATH=%APPDATA%\npm\node_modules\pnpm\bin;!PATH!"
        echo Added to PATH: %APPDATA%\npm\node_modules\pnpm\bin
    )
    if exist "%LOCALAPPDATA%\pnpm" (
        set "PATH=%LOCALAPPDATA%\pnpm;!PATH!"
        echo Added to PATH: %LOCALAPPDATA%\pnpm
    )
    
    echo.
    echo Re-checking tools...
    echo.
    
    REM Re-check npm
    where npm >nul 2>&1
    if errorlevel 1 (
        set NPM_FOUND=0
    ) else (
        for /f "tokens=*" %%i in ('npm --version 2^>nul') do set NPM_VERSION=%%i
        echo   [OK] npm: v!NPM_VERSION!
        set NPM_FOUND=1
    )
    
    REM Re-check npx
    where npx >nul 2>&1
    if errorlevel 1 (
        set NPX_FOUND=0
    ) else (
        for /f "tokens=*" %%i in ('npx --version 2^>nul') do set NPX_VERSION=%%i
        echo   [OK] npx: v!NPX_VERSION!
        set NPX_FOUND=1
    )
    
    REM Re-check pnpm
    where pnpm >nul 2>&1
    if errorlevel 1 (
        set PNPM_FOUND=0
    ) else (
        for /f "tokens=*" %%i in ('pnpm --version 2^>nul') do set PNPM_VERSION=%%i
        echo   [OK] pnpm: v!PNPM_VERSION!
        set PNPM_FOUND=1
    )
    echo.
)

REM Final check
if !NPM_FOUND!==1 if !NPX_FOUND!==1 if !PNPM_FOUND!==1 (
    echo ========================================
    echo [OK] Path issues resolved!
    echo ========================================
    echo.
    echo All tools are now available in this session:
    echo   - npm: v!NPM_VERSION!
    echo   - npx: v!NPX_VERSION!
    echo   - pnpm: v!PNPM_VERSION!
    echo.
    echo NOTE: These changes are only for this Command Prompt session.
    echo To make them permanent, add the paths to your system PATH.
    echo.
) else (
    echo ========================================
    echo [WARNING] Some tools are still missing
    echo ========================================
    echo.
    
    if !NPM_FOUND!==0 (
        echo [ERROR] npm is missing
        echo   Solution: Reinstall Node.js (npm comes with Node.js)
        echo   Download from: https://nodejs.org/
        echo.
    )
    
    if !NPX_FOUND!==0 (
        echo [ERROR] npx is missing
        echo   Solution: Reinstall Node.js (npx comes with Node.js)
        echo   Download from: https://nodejs.org/
        echo.
    )
    
    if !PNPM_FOUND!==0 (
        echo [ERROR] pnpm is missing
        if !NPM_FOUND!==1 (
            echo   Solution: Install pnpm using npm:
            echo     npm install -g pnpm@9
            echo.
            set /p INSTALL_PNPM="Would you like to install pnpm now? (y/n): "
            if /i "!INSTALL_PNPM!"=="y" (
                echo.
                echo Installing pnpm...
                npm install -g pnpm@9
                if errorlevel 1 (
                    echo [ERROR] Failed to install pnpm
                ) else (
                    echo [OK] pnpm installed successfully
                    echo.
                    REM Refresh PATH
                    if exist "%APPDATA%\npm\node_modules\pnpm\bin" (
                        set "PATH=%APPDATA%\npm\node_modules\pnpm\bin;!PATH!"
                    )
                    where pnpm >nul 2>&1
                    if not errorlevel 1 (
                        echo [OK] pnpm is now available!
                    )
                )
            )
        ) else (
            echo   Solution: First install Node.js, then run:
            echo     npm install -g pnpm@9
        )
        echo.
    )
)

echo ========================================
echo Making PATH Changes Permanent
echo ========================================
echo.
echo To make these path changes permanent:
echo   1. Open System Properties:
echo      - Press Win + R, type: sysdm.cpl, press Enter
echo      - Or: Settings ^> System ^> About ^> Advanced system settings
echo   2. Click 'Environment Variables'
echo   3. Under 'User variables', find 'Path' and click 'Edit'
echo   4. Add the Node.js installation directory
echo   5. Click OK and restart Command Prompt
echo.
echo NOTE: After making permanent changes, restart Command Prompt.
echo.
pause
