<#
    Collect everything needed to diagnose a cudaweb install that will not finish.

    WHAT THIS IS FOR
    ----------------
    An install that stalls looks the same from the outside whatever the cause:
    a spinner reading "Checking Python environment". The difference between a
    slow download, a venv that cannot be deleted, a missing Python, and a
    runtime that built and then failed to import lives entirely in files spread
    across four directories, one of which nobody would guess at.

    This gathers them into one text file that can be handed to Claude Code on
    the affected machine. It only reads; it changes nothing.

        powershell -ExecutionPolicy Bypass -File collect-install-diagnostics.ps1

    The file is written to the Desktop and its path is printed at the end.
#>

param(
    [string]$OutFile = ""
)

$ErrorActionPreference = "Continue"

$appData    = $env:APPDATA
$runtimeDir = Join-Path $appData "cudaweb\runtime"
$venvDir    = Join-Path $runtimeDir "venv"
$venvPython = Join-Path $venvDir "Scripts\python.exe"
$installDir = Join-Path $env:LOCALAPPDATA "Programs\cudaweb"
$bootLogs   = Join-Path $runtimeDir "logs"

if (-not $OutFile) {
    $desktop = [Environment]::GetFolderPath("Desktop")
    $stamp   = Get-Date -Format "yyyyMMdd-HHmmss"
    $OutFile = Join-Path $desktop "cudaweb-install-diagnostics-$stamp.txt"
}

$lines = New-Object System.Collections.Generic.List[string]

function Add-Line {
    param([string]$Text = "")
    $lines.Add($Text) | Out-Null
}

function Add-Section {
    param([string]$Title)
    Add-Line ""
    Add-Line ("=" * 78)
    Add-Line "  $Title"
    Add-Line ("=" * 78)
}

# Lines PowerShell adds around a native command that wrote to stderr.
#
# On 5.1 any stderr from an exe becomes an ErrorRecord, and Out-String then
# renders a four-line "NativeCommandError" banner around it. torch prints a
# harmless triton warning to stderr, so a runtime that is PERFECTLY HEALTHY
# came out of this collector looking like a crash - in the one file whose
# whole job is to tell somebody what is actually wrong. The stderr text is
# kept; only the decoration is dropped.
$script:NoiseParts = @(
    "+ CategoryInfo",
    "+ FullyQualifiedErrorId",
    "NativeCommandError"
)

function Test-IsNoise {
    param([string]$Line)
    $t = $Line.Trim()
    foreach ($p in $script:NoiseParts) {
        if ($t.StartsWith($p) -or $t.Contains($p)) { return $true }
    }
    if ($t.StartsWith("At ") -and $t.Contains(".ps1:")) { return $true }
    if ($t.StartsWith("+ ")) { return $true }
    if ($t.StartsWith("+") -and ($t -replace "[+~ ]", "") -eq "") { return $true }
    return $false
}

function Add-Run {
    param([string]$Label, [scriptblock]$Body)
    Add-Line "--- $Label"
    try {
        $out = & $Body 2>&1 | Out-String
        if ([string]::IsNullOrWhiteSpace($out)) {
            Add-Line "    (no output)"
        } else {
            foreach ($l in ($out -split "`r?`n")) {
                if ($l -ne "" -and -not (Test-IsNoise $l)) { Add-Line "    $l" }
            }
        }
    } catch {
        Add-Line "    FAILED: $($_.Exception.Message)"
    }
}

# Tail a file without reading a gigabyte of it into memory - one app log here
# reached 1.2 GB, and a collector that dies on it is no use to anyone.
function Add-Tail {
    param([string]$Path, [int]$Count = 60, [string]$Label = "")
    if (-not $Label) { $Label = $Path }
    Add-Line "--- $Label"
    if (-not (Test-Path -LiteralPath $Path)) {
        Add-Line "    (not present)"
        return
    }
    $item = Get-Item -LiteralPath $Path -Force
    Add-Line ("    size {0:N0} bytes, modified {1}" -f $item.Length, $item.LastWriteTime)
    try {
        foreach ($l in (Get-Content -LiteralPath $Path -Tail $Count -ErrorAction Stop)) {
            Add-Line "    $l"
        }
    } catch {
        Add-Line "    could not read: $($_.Exception.Message)"
    }
}

Add-Line "cudaweb install diagnostics"
Add-Line "collected $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Add-Line "machine $env:COMPUTERNAME   user $env:USERNAME"

Add-Section "1. Machine"
Add-Run "windows" {
    Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture
}
Add-Run "memory and disk" {
    $os = Get-CimInstance Win32_OperatingSystem
    $drive = Get-PSDrive -Name ($env:SystemDrive.Substring(0, 1))
    "RAM free  : {0:N1} GB" -f ($os.FreePhysicalMemory / 1MB)
    "Disk free : {0:N1} GB" -f ($drive.Free / 1GB)
}
Add-Run "nvidia driver" {
    & "$env:WINDIR\System32\nvidia-smi.exe" --query-gpu=name,driver_version,memory.total --format=csv,noheader
}

Add-Section "2. The installed application"
Add-Run "install directory" {
    if (Test-Path $installDir) {
        Get-ChildItem $installDir -Filter "cudaweb.exe" | Select-Object FullName, Length, LastWriteTime
        Get-ChildItem (Join-Path $installDir "resources") -Filter "app.asar" -ErrorAction SilentlyContinue |
            Select-Object Name, Length, LastWriteTime
    } else {
        "NOT INSTALLED at $installDir"
    }
}
Add-Run "is it running" {
    Get-Process cudaweb -ErrorAction SilentlyContinue | Select-Object Id, StartTime
}

Add-Section "3. The Python runtime"
Add-Line "runtime dir : $runtimeDir"
Add-Line "venv python : $venvPython"
Add-Line "exists      : $(Test-Path $venvPython)"
Add-Run "runtime directory contents" {
    Get-ChildItem $runtimeDir -Force -ErrorAction Stop | Select-Object Name, Mode, LastWriteTime
}
Add-Run "venv size" {
    if (Test-Path $venvDir) {
        $m = Get-ChildItem $venvDir -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum
        "{0:N0} files, {1:N1} MB" -f $m.Count, ($m.Sum / 1MB)
    } else {
        "no venv"
    }
}
Add-Run "venv python version" {
    if (Test-Path $venvPython) { & $venvPython --version } else { "no venv python" }
}
Add-Run "THE IMPORT PROBE - this is exactly what the app calls ready" {
    if (Test-Path $venvPython) {
        & $venvPython -c "import torch; from transformers import AutoConfig, AutoTokenizer, AutoModelForCausalLM; from safetensors.torch import load_file; import accelerate; import peft; torch.zeros(1); print('runtime-probe-ok', torch.__version__, 'cuda', torch.cuda.is_available())"
    } else {
        "no venv python to probe"
    }
}
Add-Run "installed packages" {
    if (Test-Path $venvPython) { & $venvPython -m pip list --disable-pip-version-check } else { "no venv python" }
}

Add-Section "4. System Pythons the bootstrap could use"
Add-Run "py launcher" { & py -0p }
Add-Run "python on PATH" { (Get-Command python -ErrorAction SilentlyContinue).Source }

Add-Section "5. Is anything holding the venv open"
Add-Run "binaries that refuse an exclusive open - a lock is why a venv will not delete" {
    if (-not (Test-Path $venvDir)) {
        "no venv"
    } else {
        $checked = 0
        $locked = 0
        Get-ChildItem $venvDir -Recurse -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Extension -eq ".dll" -or $_.Extension -eq ".pyd" -or $_.Extension -eq ".exe" } |
            Select-Object -First 400 |
            ForEach-Object {
                $checked = $checked + 1
                try {
                    $fs = [System.IO.File]::Open($_.FullName, 'Open', 'ReadWrite', 'None')
                    $fs.Close()
                } catch {
                    $locked = $locked + 1
                    "LOCKED: $($_.FullName)"
                }
            }
        "checked $checked binaries, $locked locked"
    }
}
Add-Run "stray python or pip processes" {
    Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pip.exe'" |
        Select-Object ProcessId, Name
}

Add-Section "6. Bootstrap logs"
Add-Run "per-attempt logs" {
    Get-ChildItem $bootLogs -Filter "bootstrap-*.log" -ErrorAction Stop |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 6 Name, Length, LastWriteTime
}
Get-ChildItem $bootLogs -Filter "bootstrap-*.log" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 2 |
    ForEach-Object { Add-Tail $_.FullName 80 "latest attempt: $($_.Name)" }
Add-Tail (Join-Path $runtimeDir "bootstrap.log") 80 "cumulative bootstrap.log"

Add-Section "7. Application logs"
foreach ($name in @("cudaweb", "cudaweb-client")) {
    $logDir = Join-Path $appData "$name\logs"
    if (-not (Test-Path $logDir)) { continue }
    Add-Run "$name log directory" {
        Get-ChildItem $logDir -File | Sort-Object LastWriteTime -Descending |
            Select-Object -First 8 Name, Length, LastWriteTime
    }
    Get-ChildItem $logDir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like "*.log" -and $_.Length -lt 50MB } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1 |
        ForEach-Object { Add-Tail $_.FullName 100 "newest $name log: $($_.Name)" }
}

Add-Section "8. Error lines found anywhere in the logs"
$patterns = "Failed to remove invalid venv|Removing invalid venv|EPERM|ModuleNotFoundError|No suitable Python|appears to have stalled|Bootstrap completed|Bootstrap failed|Uncaught exception|pip install failed|Could not find a version|No space left|WinError|Access is denied"
foreach ($dir in @($bootLogs, (Join-Path $appData "cudaweb\logs"), (Join-Path $appData "cudaweb-client\logs"))) {
    if (-not (Test-Path $dir)) { continue }
    Get-ChildItem $dir -Filter "*.log" -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Length -lt 50MB } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 4 |
        ForEach-Object {
            $hits = Select-String -LiteralPath $_.FullName -Pattern $patterns -ErrorAction SilentlyContinue |
                    Select-Object -Last 25
            if ($hits) {
                Add-Line "--- $($_.Name)"
                foreach ($h in $hits) {
                    Add-Line ("    line {0}: {1}" -f $h.LineNumber, $h.Line.Trim())
                }
            }
        }
}

Add-Section "9. Reading of the evidence"
$all = $lines -join "`n"
$verdicts = New-Object System.Collections.Generic.List[string]

if (-not (Test-Path $installDir)) {
    $verdicts.Add("The application is not installed at $installDir.") | Out-Null
}
if (-not (Test-Path $venvPython)) {
    if (Test-Path $venvDir) {
        $verdicts.Add("The venv exists but has no Scripts\python.exe - an interrupted build, or a deletion that half succeeded. Builds from 2026-08-25 move such a venv aside and rebuild automatically; if that is not happening, section 5 says what is holding it.") | Out-Null
    } else {
        $verdicts.Add("There is no venv at all: the bootstrap has not created one yet, or created and then removed it. Section 6 shows how far it got.") | Out-Null
    }
} else {
    $verdicts.Add("A venv python exists. If the import probe in section 3 FAILED, the packages are incomplete - the download did not finish - and the bootstrap needs to run again rather than the venv being deleted.") | Out-Null
}
if ($all -match "LOCKED: ") {
    $verdicts.Add("Files inside the venv are locked by another process (section 5). That is what stops a rebuild, and it is usually a virus scanner mid-scan or a python.exe still running.") | Out-Null
}
if ($all -match "No suitable Python") {
    $verdicts.Add("No usable system Python was found. The bootstrap needs one to create the venv - install Python 3.12 or 3.13 and tick 'Add Python to PATH'.") | Out-Null
}
if ($all -match "appears to have stalled") {
    $verdicts.Add("A bootstrap was killed by the no-output watchdog. Before 2026-08-25 that fired on perfectly healthy downloads because the installer's output was buffered out of sight; on a newer build it means the installer genuinely went quiet.") | Out-Null
}
if ($all -match "Could not find a version") {
    $verdicts.Add("pip could not resolve a pinned package - usually the wheel does not exist for this Python version. Check the venv python version in section 3 against python/requirements-cuda.txt.") | Out-Null
}
if ($verdicts.Count -eq 0) {
    $verdicts.Add("Nothing conclusive matched. Read sections 6 and 7 in full.") | Out-Null
}
foreach ($v in $verdicts) { Add-Line "* $v" }

Add-Line ""
Add-Line "Where things live, for whoever reads this next:"
Add-Line "  runtime and venv   $runtimeDir"
Add-Line "  bootstrap attempts $bootLogs\bootstrap-<timestamp>.log"
Add-Line "  cumulative log     $runtimeDir\bootstrap.log"
Add-Line "  application logs   $appData\cudaweb-client\logs\  (also \cudaweb\logs\)"
Add-Line "  installed app      $installDir"

# UTF-8 without a BOM, written by .NET.
#
# `Set-Content -Encoding utf8` on PowerShell 5.1 writes a BOM, and if the file
# already exists it matches the file's encoding instead of the one asked for.
# This file gets read by tools and pasted into chats; a stray BOM at the front
# is a needless puzzle.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($OutFile, ($lines -join [Environment]::NewLine), $utf8NoBom)

Write-Output ""
Write-Output "Diagnostics written to:"
Write-Output "  $OutFile"
Write-Output ""
Write-Output "Hand that file to Claude Code on this machine."
