# Bootstrap script for first-run Python runtime setup on Windows
# This script is executed on first app launch to set up the Python environment
# Uses bootstrap-core.js for core functionality

$ErrorActionPreference = "Stop"

# Application name
$APP_NAME = "cudaweb"

# Directory this script lives in.
#
# Both call sites previously used:
#     Split-Path -Parent $MyInvocation.MyCommand.Path
# which is wrong INSIDE A FUNCTION: there $MyInvocation describes the function's
# own invocation, and .Path is null, so Split-Path threw
# "Cannot bind argument to parameter 'Path' because it is null" and bootstrap
# aborted before it could create the venv.
#
# $PSScriptRoot is function-safe (PS 3+). The fallbacks cover being invoked
# through -Command or a pipe, where PSScriptRoot is empty.
function Get-BootstrapScriptDir {
    if ($PSScriptRoot) { return $PSScriptRoot }
    if ($PSCommandPath) { return (Split-Path -Parent $PSCommandPath) }
    if ($MyInvocation.PSCommandPath) { return (Split-Path -Parent $MyInvocation.PSCommandPath) }
    return (Get-Location).Path
}

# Resolve something that can execute a .js file.
#
# Priority:
#   1. ELECTRON_NODE_PATH   - a real node binary, when the platform ships one
#   2. system node          - developer machines
#   3. ELECTRON_EXEC_PATH   - the app's own electron.exe with
#                             ELECTRON_RUN_AS_NODE=1, which makes it behave as
#                             a Node interpreter
#
# (3) is the one that matters for shipping. Electron does not ship a standalone
# node binary on Windows, and an end user has no reason to have Node installed,
# so without it bootstrap failed with "bootstrap-core.js not found" on every
# clean machine. runtime-manager.js has always set ELECTRON_EXEC_PATH and
# ELECTRON_RUN_AS_NODE; this script simply never looked at them.
function Get-NodeCommand {
    # Electron first, deliberately.
    #
    # Only Electron's fs can read inside app.asar. A machine with Node
    # installed system-wide used to win this race, and plain Node sees
    # app.asar as an opaque FILE - so every node_modules path inside it
    # simply does not exist, and bootstrap-core.js died with
    #   Error: Cannot find module 'js-yaml'
    # on exactly the machines that had Node installed, while working
    # everywhere else. That is why this order is not the obvious one.
    #
    # js-yaml is also unpacked via asarUnpack now, so a plain Node fallback
    # can find it at app.asar.unpacked/node_modules. Both halves matter:
    # this ordering fixes the shipped path, the unpack fixes anyone running
    # this script by hand.
    #
    # Requires ELECTRON_RUN_AS_NODE=1, which runtime-manager.js sets
    # unconditionally before invoking this script.
    if ($env:ELECTRON_EXEC_PATH -and (Test-Path $env:ELECTRON_EXEC_PATH)) {
        return $env:ELECTRON_EXEC_PATH
    }
    if ($env:ELECTRON_NODE_PATH -and (Test-Path $env:ELECTRON_NODE_PATH)) {
        return $env:ELECTRON_NODE_PATH
    }
    $sysNode = Get-Command node -ErrorAction SilentlyContinue
    if ($sysNode) { return $sysNode.Source }
    return $null
}

# Run a native executable and capture stdout+stderr without PowerShell turning
# stderr into errors.
#
# Windows PowerShell 5.1 wraps every stderr line from a NATIVE command in a
# NativeCommandError ErrorRecord whenever the stream passes through the
# pipeline. Under $ErrorActionPreference = "Stop" that is terminating; even
# under "Continue" it still prints a noisy wrapper. bootstrap-core.js writes an
# informational "[Bootstrap Core] Script started ..." line to stderr, which was
# enough to abort the whole bootstrap and, later, to litter the log with
#   FullyQualifiedErrorId : NativeCommandError
# while everything was actually fine.
#
# Start-Process with file redirection hands the streams to the OS instead of the
# PowerShell pipeline, so no ErrorRecord is ever created.
#
# Returns @{ Output = <string>; StdOut = <string>; Error = <string>; ExitCode = <int> }
#
# Output is stdout+stderr merged and is only ever safe to LOG. Anything that
# parses a VALUE out of a command must read StdOut, never Output: a crashing
# node process writes a stack trace to stderr whose first line is
#   <path>\read-yaml-config.js:85
# and that line was being mistaken for a directory path.
# Quote one argument the way the Windows command line actually parses them.
#
# Start-Process -ArgumentList JOINS ITS ITEMS WITH SPACES AND QUOTES NOTHING.
# So the moment any argument contains a space the child sees two arguments
# instead of one - and the argument that always can is the runtime path, which
# for anyone whose Windows account is "John Smith" is
# C:\Users\John Smith\AppData\Roaming\cudaweb\runtime. Their bootstrap died
# immediately with "Cannot find module 'C:\Users\John'", before a single
# package was fetched.
#
# Backslashes immediately before the closing quote have to be doubled or they
# escape the quote itself - the CommandLineToArgvW rule.
function ConvertTo-NativeArgument {
    param([string]$Value)

    if ($Value -eq "") { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }

    $escaped = $Value -replace '(\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\+)$', '$1$1'
    return '"' + $escaped + '"'
}

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )

    $outFile = [System.IO.Path]::GetTempFileName()
    $errFile = [System.IO.Path]::GetTempFileName()
    $outReader = $null
    $errReader = $null
    try {
        $startArgs = @{
            FilePath               = $FilePath
            NoNewWindow            = $true
            PassThru               = $true
            RedirectStandardOutput = $outFile
            RedirectStandardError  = $errFile
        }
        if ($Arguments -and $Arguments.Count -gt 0) {
            $startArgs["ArgumentList"] = @($Arguments | ForEach-Object { ConvertTo-NativeArgument $_ })
        }

        # NOT -Wait. THIS IS THE WHOLE POINT.
        #
        # With -Wait, nothing was read out of those temp files until the child
        # had already exited, so the parent Electron process received ZERO
        # BYTES for the entire install. Two things followed, and the second one
        # is why first-time installs "stalled":
        #
        #   1. The bootstrap log recorded a start line, a finish line, and
        #      nothing in between - useless for the one question anyone asks.
        #   2. runtime-manager arms a 15-minute NO-OUTPUT watchdog, and every
        #      chunk of child output pushes it back. No output ever arrived, so
        #      on any machine where the CUDA wheels take longer than fifteen
        #      minutes the watchdog killed a download that was progressing
        #      perfectly well and reported "appears to have stalled".
        #
        # So the process is started WITHOUT -Wait and its two files are tailed
        # while it runs. bootstrap-core already prints a heartbeat every 60s
        # naming pip's last line, which now actually reaches the parent - the
        # watchdog goes back to meaning "the installer itself is wedged", which
        # is what it was for.
        #
        # Start-Process with file redirection is kept rather than the pipeline
        # because PowerShell 5.1 turns a native command's stderr into
        # ErrorRecords (NativeCommandError), which is what this function was
        # written to avoid in the first place.
        $proc = Start-Process @startArgs

        # Touch .Handle immediately, and do not remove this line.
        #
        # Start-Process -PassThru without -Wait hands back a Process object
        # that has not cached the OS handle, and once the child exits the
        # handle is gone - so .ExitCode reads back as $null however long you
        # wait on it. A bootstrap that failed with code 3 therefore reported
        # success. Reading .Handle here makes .NET keep the handle open, which
        # is what keeps .ExitCode readable afterwards.
        $null = $proc.Handle

        $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
        $outReader = New-Object System.IO.StreamReader(
            (New-Object System.IO.FileStream($outFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)))
        $errReader = New-Object System.IO.StreamReader(
            (New-Object System.IO.FileStream($errFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)))

        $outBuf = New-Object System.Text.StringBuilder
        $errBuf = New-Object System.Text.StringBuilder

        # Written straight to the console handle rather than through
        # Write-Output: the pipeline is what manufactures ErrorRecords, and
        # this has to be able to relay a child's stderr without that.
        $pump = {
            param($reader, $buffer)
            while ($null -ne ($line = $reader.ReadLine())) {
                [void]$buffer.AppendLine($line)
                [Console]::Out.WriteLine($line)
            }
            [Console]::Out.Flush()
        }

        while (-not $proc.HasExited) {
            & $pump $outReader $outBuf
            & $pump $errReader $errBuf
            Start-Sleep -Milliseconds 400
        }
        # The child has exited; whatever it wrote last is still unread.
        & $pump $outReader $outBuf
        & $pump $errReader $errBuf

        # WaitForExit() before reading ExitCode, even though HasExited is
        # already true. Without -Wait, PowerShell hands back a Process object
        # whose ExitCode is not populated until the process is waited on, and
        # it comes back EMPTY - which the caller compares with `-ne 0` and
        # therefore treats every successful bootstrap as a failure. Caught by
        # the harness in scratchpad, not by reading the docs.
        $proc.WaitForExit()
        $exitCode = $proc.ExitCode
        if ($null -eq $exitCode) {
            # Never silently call an unknown result success - that is how a
            # failed install becomes a "ready" runtime that breaks later, a
            # long way from here.
            $exitCode = 1
        }

        $stdout = $outBuf.ToString()
        $stderr = $errBuf.ToString()

        return @{
            Output   = "$stdout$stderr"
            StdOut   = $stdout
            Error    = $stderr
            ExitCode = $exitCode
        }
    } finally {
        if ($outReader) { $outReader.Dispose() }
        if ($errReader) { $errReader.Dispose() }
        Remove-Item $outFile, $errFile -Force -ErrorAction SilentlyContinue
    }
}

# Colors for output (PowerShell 5.1+)
function Write-ColorOutput($ForegroundColor) {
    $fc = $host.UI.RawUI.ForegroundColor
    $host.UI.RawUI.ForegroundColor = $ForegroundColor
    if ($args) {
        Write-Output $args
    }
    $host.UI.RawUI.ForegroundColor = $fc
}

# Logging functions
function Write-Log {
    param([string]$Message)
    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $logMessage = "[$timestamp] $Message"

    # UTF-8, WRITTEN BY .NET RATHER THAN BY Add-Content.
    #
    # `Add-Content -Encoding utf8` does not do what it says on Windows
    # PowerShell 5.1: if the file already exists it MATCHES THE FILE'S EXISTING
    # ENCODING and ignores the parameter. Proven - seed a file with
    # `Out-File -Encoding unicode`, append with `-Encoding utf8`, and the new
    # bytes come out UTF-16 too.
    #
    # This log was created by `Tee-Object -FilePath`, which writes UTF-16LE, so
    # on every machine that has ever run an older build the "fix" to UTF-8 was
    # a no-op and the file stayed half readable and half
    # "B o o t s t r a p   c o m p l e t e d". AppendAllText writes the bytes
    # it is given whatever the file already holds; Initialize-LogFile below
    # rotates a legacy UTF-16 log out of the way so the two never mix.
    [Console]::Out.WriteLine($logMessage)
    try {
        $utf8 = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::AppendAllText($LOG_FILE, $logMessage + [Environment]::NewLine, $utf8)
    } catch {
        # A log that cannot be written is not a reason to abandon the install.
    }
}

# Start a run with a log we can actually read.
#
# A file left by an older build begins with a UTF-16 byte-order mark. Appending
# UTF-8 to it produces one file in two encodings, which no editor renders
# sensibly - so the old one is moved aside and this run starts clean.
function Initialize-LogFile {
    param([string]$Path)
    try {
        if (-not (Test-Path -LiteralPath $Path)) { return }
        $head = [System.IO.File]::ReadAllBytes($Path)
        if ($head.Length -lt 2) { return }
        $isUtf16 = ($head[0] -eq 0xFF -and $head[1] -eq 0xFE) -or ($head[0] -eq 0xFE -and $head[1] -eq 0xFF)
        if ($isUtf16) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            Move-Item -LiteralPath $Path -Destination "$Path.utf16-$stamp" -Force -ErrorAction Stop
        }
    } catch {
        # Not worth failing an install over; the worst case is the old mixed file.
    }
}

function Write-LogInfo {
    param([string]$Message)
    Write-ColorOutput Green "INFO: $Message"
    Write-Log "INFO: $Message"
}

function Write-LogWarn {
    param([string]$Message)
    Write-ColorOutput Yellow "WARN: $Message"
    Write-Log "WARN: $Message"
}

function Write-LogError {
    param([string]$Message)
    Write-ColorOutput Red "ERROR: $Message"
    Write-Log "ERROR: $Message"
}

# Find bootstrap core script
function Find-BootstrapCore {
    $scriptDir = Get-BootstrapScriptDir
    $altPaths = @(
        (Join-Path $scriptDir "scripts\bootstrap-core.js"),
        (Join-Path $scriptDir "..\scripts\bootstrap-core.js"),
        (Join-Path $scriptDir "..\..\scripts\bootstrap-core.js"),
        ".\scripts\bootstrap-core.js"
    )
    
    foreach ($altPath in $altPaths) {
        if (Test-Path $altPath) {
            # Only useful if we also have something that can run it.
            if (Get-NodeCommand) {
                return $altPath
            }
        }
    }
    
    return $null
}

# Is this string usable as a Windows directory path?
#
# Guards the runtime directory against garbage picked up from a failed helper
# process. The specific failure this catches: a node stack-trace header line
# such as "C:\...\resources\scripts\read-yaml-config.js:85" was being used
# as $RUNTIME_DIR, and New-Item threw
#   NotSupportedException: The given path's format is not supported
# on the ":85". The exception surfaced 200 lines away from the real cause, so
# reject the value here where the origin is still obvious.
function Test-UsableDirectoryPath {
    param([string]$Path)

    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }

    # Reject anything with invalid path characters.
    $invalid = [System.IO.Path]::GetInvalidPathChars()
    foreach ($c in $invalid) {
        if ($Path.IndexOf($c) -ge 0) { return $false }
    }

    # A colon is legal ONLY as the drive separator at index 1 ("C:\...").
    # Anywhere else it is either an alternate data stream or, far more likely
    # here, a "file.js:85" line reference.
    $firstColon = $Path.IndexOf(':')
    if ($firstColon -ge 0) {
        if ($firstColon -ne 1) { return $false }
        if ($Path.IndexOf(':', 2) -ge 0) { return $false }
    }

    # Must be a rooted path; a bare relative string would silently create a
    # runtime directory next to whatever the current working directory is.
    try {
        if (-not [System.IO.Path]::IsPathRooted($Path)) { return $false }
        [System.IO.Path]::GetFullPath($Path) | Out-Null
    } catch {
        return $false
    }

    return $true
}

# Load YAML configuration to get runtime directory
function Load-YamlConfig {
    $scriptDir = Get-BootstrapScriptDir
    $yamlReader = $null
    
    $altPaths = @(
        (Join-Path $scriptDir "scripts\read-yaml-config.js"),
        (Join-Path $scriptDir "..\scripts\read-yaml-config.js"),
        ".\scripts\read-yaml-config.js"
    )
    
    foreach ($altPath in $altPaths) {
        if (Test-Path $altPath) {
            $yamlReader = $altPath
            break
        }
    }
    
    # Check if we have a way to run the yaml reader
    $nodeCmd = Get-NodeCommand
    
    if (-not $yamlReader -or -not $nodeCmd) {
        return $false
    }
    
    try {
        $yamlResult = Invoke-Native -FilePath $nodeCmd -Arguments @($yamlReader, "platforms.windows.runtime_venv_path")

        # A non-zero exit means the reader crashed (most commonly it could not
        # resolve js-yaml inside the packaged app). Its stderr is a stack
        # trace, not a config value - do not try to salvage anything from it.
        if ($yamlResult.ExitCode -ne 0) {
            return $false
        }

        # StdOut only. Previously this read .Output, which has stderr appended,
        # and the "-notmatch 'Error'" filter happily selected the stack-trace
        # header line "<path>\read-yaml-config.js:85" as the runtime path.
        $script:RUNTIME_VENV_PATH = ($yamlResult.StdOut -split "`r?`n" | Where-Object { $_ -and $_.Trim() } | Select-Object -First 1).Trim()

        if ($script:RUNTIME_VENV_PATH) {
            # Expand %VAR% style placeholders coming out of build-config.yaml.
            #
            # This was:
            #     -replace '%([^%]+)%', { $env:($matches[1]) }
            # which is a PARSE error, not a runtime one - `$env:` cannot be
            # followed by a parenthesised expression. Because it fails at parse
            # time the whole script was rejected, so bootstrap.ps1 has never run
            # on Windows and the Python venv was never created.
            #
            # -replace with a script block also requires PowerShell 6+; this
            # runs under Windows PowerShell 5.1. [regex]::Replace with a
            # MatchEvaluator works on both.
            $script:RUNTIME_VENV_PATH = [regex]::Replace(
                $script:RUNTIME_VENV_PATH,
                '%([^%]+)%',
                {
                    param($m)
                    $value = [Environment]::GetEnvironmentVariable($m.Groups[1].Value)
                    if ($null -eq $value) { $m.Value } else { $value }
                }
            )

            # If the expansion did not produce a real path (unexpanded %VAR%,
            # or junk), fall back rather than carrying it forward.
            if (-not (Test-UsableDirectoryPath $script:RUNTIME_VENV_PATH)) {
                $script:RUNTIME_VENV_PATH = $null
                return $false
            }

            return $true
        }
    } catch {
        # Ignore
    }
    
    return $false
}

# The runtime directory to fall back to when config is unavailable or unusable.
# Mirrors platforms.windows.runtime_venv_path from build-config.yaml, minus the
# trailing \venv.
function Get-DefaultRuntimeDir {
    $appData = [Environment]::GetFolderPath("ApplicationData")
    return (Join-Path (Join-Path $appData $APP_NAME) "runtime")
}

# Set runtime directory (use YAML config if available)
$RUNTIME_DIR = $null
if ((Load-YamlConfig) -and $script:RUNTIME_VENV_PATH) {
    $RUNTIME_DIR = $script:RUNTIME_VENV_PATH -replace '\\venv$', ''
}

# Last line of defence. Load-YamlConfig validates its own result, but
# $RUNTIME_DIR is the one value that takes the entire bootstrap down if it is
# wrong, with an exception that names neither the config nor the reader.
if (-not (Test-UsableDirectoryPath $RUNTIME_DIR)) {
    $RUNTIME_DIR = Get-DefaultRuntimeDir
}

$LOG_FILE = Join-Path $RUNTIME_DIR "bootstrap.log"
Initialize-LogFile -Path $LOG_FILE

# Create runtime directory.
#
# If creation fails for a reason validation cannot predict - permissions, a
# file sitting where the directory should be, a redirected AppData - retry once
# against the default location rather than aborting the install.
if (-not (Test-Path $RUNTIME_DIR)) {
    try {
        New-Item -ItemType Directory -Path $RUNTIME_DIR -Force -ErrorAction Stop | Out-Null
    } catch {
        $fallbackDir = Get-DefaultRuntimeDir
        if ($fallbackDir -ne $RUNTIME_DIR) {
            Write-Warning "Could not create runtime directory '$RUNTIME_DIR': $($_.Exception.Message)"
            Write-Warning "Falling back to '$fallbackDir'"
            $RUNTIME_DIR = $fallbackDir
            $LOG_FILE = Join-Path $RUNTIME_DIR "bootstrap.log"
            if (-not (Test-Path $RUNTIME_DIR)) {
                New-Item -ItemType Directory -Path $RUNTIME_DIR -Force -ErrorAction Stop | Out-Null
            }
        } else {
            throw
        }
    }
}

Write-LogInfo "Starting bootstrap process..."
Write-LogInfo "Platform: Windows"
Write-LogInfo "Runtime directory: $RUNTIME_DIR"

# Attempt to automatically install Python
function Install-Python {
    Write-LogInfo "Attempting to automatically install Python 3.8+..."
    
    # Check if Chocolatey is available
    if (Get-Command choco -ErrorAction SilentlyContinue) {
        Write-LogInfo "Found Chocolatey, installing Python via Chocolatey..."
        try {
            choco install python3 --version=3.11.0 -y
            if ($LASTEXITCODE -eq 0) {
                # Refresh PATH
                $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
                
                # Try to find the installed Python
                $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
                if ($pythonCmd) {
                    Write-LogInfo "Python installed successfully via Chocolatey: $($pythonCmd.Source)"
                    return $pythonCmd.Source
                }
            }
        } catch {
            Write-LogWarn "Chocolatey installation failed: $_"
        }
    } else {
        Write-LogWarn "Chocolatey not found. Cannot auto-install Python."
        Write-LogInfo "Please install Python manually:"
        Write-LogInfo "  1. Download from: https://www.python.org/downloads/"
        Write-LogInfo "  2. IMPORTANT: Check 'Add Python to PATH' during installation"
        Write-LogInfo "  Or install Chocolatey: https://chocolatey.org/install"
        Write-LogInfo "  Then run: choco install python3"
    }
    
    return $null
}

# Main bootstrap function
function Main {
    # Check if bootstrap core script is available
    $BOOTSTRAP_CORE = Find-BootstrapCore
    if (-not $BOOTSTRAP_CORE) {
        Write-LogError "bootstrap-core.js not found"
        Write-LogError "This script requires Node.js and bootstrap-core.js"
        Write-LogError "Please ensure Node.js is installed and the script is in the correct location"
        exit 1
    }
    
    # Determine which Node.js to use
    # Priority: 1) Electron's Node.js (from env), 2) System Node.js (fallback)
    $NODE_CMD = Get-NodeCommand
    if (-not $NODE_CMD) {
        Write-LogError "No JavaScript runtime available to run bootstrap-core.js"
        Write-LogError "Tried ELECTRON_NODE_PATH, system node, and ELECTRON_EXEC_PATH"
        Write-LogError "Please run this from within the cudaweb app, or install Node.js"
        exit 1
    }
    if ($NODE_CMD -eq $env:ELECTRON_EXEC_PATH) {
        # electron.exe only behaves as a Node interpreter with this set. It is
        # exported by runtime-manager.js, but set it here too so the script also
        # works when run by hand for debugging.
        $env:ELECTRON_RUN_AS_NODE = "1"
        Write-LogInfo "Using the app's Electron binary as Node: $NODE_CMD"
    } else {
        Write-LogInfo "Using Node.js: $NODE_CMD"
    }
    
    # Export RESOURCES_PATH for bootstrap-core.js
    $env:RESOURCES_PATH = $env:RESOURCES_PATH
    
    # Try to run bootstrap using Node.js core module
    Write-LogInfo "Using shared bootstrap core module..."
    
    # Run bootstrap core
    $bootstrapResult = Invoke-Native -FilePath $NODE_CMD -Arguments @($BOOTSTRAP_CORE, "--log-file", $LOG_FILE)
    $BOOTSTRAP_OUTPUT = $bootstrapResult.Output
    $BOOTSTRAP_EXIT = $bootstrapResult.ExitCode
    if ($BOOTSTRAP_OUTPUT) { Write-Output $BOOTSTRAP_OUTPUT }
    
    # Check if error is about Python not found
    if ($BOOTSTRAP_EXIT -ne 0 -and $BOOTSTRAP_OUTPUT -match "No suitable Python") {
        # Python not found, try auto-installation
        Write-LogWarn "Python not found. Attempting automatic installation..."
        
        $PYTHON_CMD = Install-Python
        
        if (-not $PYTHON_CMD) {
            Write-LogError "Failed to automatically install Python"
            Write-LogError ""
            Write-LogError "Please install Python 3.8+ manually:"
            Write-LogError "  1. Download from: https://www.python.org/downloads/"
            Write-LogError "  2. IMPORTANT: Check 'Add Python to PATH' during installation"
            Write-LogError "  3. Or use Chocolatey: choco install python3"
            Write-LogError ""
            Write-LogError "After installing Python, please restart the application."
            exit 1
        } else {
            Write-LogInfo "Python auto-installation successful: $PYTHON_CMD"
            # Verify the installed Python version
            $versionResult = Invoke-Native -FilePath $PYTHON_CMD -Arguments @("--version")
            $versionOutput = $versionResult.Output
            if ($versionResult.ExitCode -ne 0) {
                Write-LogError "Installed Python is not working correctly"
                exit 1
            }
            
            # Now try bootstrap again
            Write-LogInfo "Retrying bootstrap with installed Python..."
            # Was a bare `node`, which fails whenever we are running through
            # the app's Electron binary instead of a system Node install.
            $retryResult = Invoke-Native -FilePath $NODE_CMD -Arguments @($BOOTSTRAP_CORE, "--log-file", $LOG_FILE)
            if ($retryResult.Output) { Write-Output $retryResult.Output }
            $EXIT_CODE = $retryResult.ExitCode
            
            if ($EXIT_CODE -eq 0) {
                Write-LogInfo "Bootstrap completed successfully!"
                exit 0
            } else {
                Write-LogError "Bootstrap failed (exit code: $EXIT_CODE)"
                exit 1
            }
        }
    } elseif ($BOOTSTRAP_EXIT -eq 0) {
        # Bootstrap succeeded
        Write-Output $BOOTSTRAP_OUTPUT
        Write-LogInfo "Bootstrap completed successfully!"
        exit 0
    } else {
        # Other error
        Write-Output $BOOTSTRAP_OUTPUT
        Write-LogError "Bootstrap failed (exit code: $BOOTSTRAP_EXIT)"
        exit 1
    }
}

# Run main function
Main
