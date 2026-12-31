#Requires -Version 5.1
<#
  SONORA one-command launcher for Windows.

  First run: creates .venv, installs backend/frontend dependencies, builds the
  React frontend, starts the local FastAPI server and opens the browser.
  Later runs: reuses everything and just starts the server.

  Usage:
    .\start.ps1                set up (if needed) and start on http://127.0.0.1:8000
    .\start.ps1 -Rebuild       force a fresh frontend production build
    .\start.ps1 -WithModels    also install the optional Python runtimes for
                               Speech Lab and Sound Classification (the model
                               weights themselves are downloaded from Settings)
    .\start.ps1 -NoBrowser     do not open the browser automatically
    .\start.ps1 -Port 8010     serve on another port
#>
param(
    [switch]$Rebuild,
    [switch]$WithModels,
    [switch]$NoBrowser,
    [int]$Port = 8000
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$Backend = Join-Path $Root "backend"
$Frontend = Join-Path $Root "frontend"
$VenvPython = Join-Path $Root ".venv\Scripts\python.exe"
$Url = "http://127.0.0.1:$Port"

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Note([string]$Message) { Write-Host "    $Message" -ForegroundColor DarkGray }
function Fail([string]$Message) { Write-Host "ERROR: $Message" -ForegroundColor Red; exit 1 }

function Test-PortInUse([int]$PortNumber) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect("127.0.0.1", $PortNumber, $null, $null)
        if ($async.AsyncWaitHandle.WaitOne(300)) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Test-SonoraRunning([string]$BaseUrl) {
    try {
        $response = Invoke-WebRequest -Uri "$BaseUrl/api/health" -UseBasicParsing -TimeoutSec 2
        return ($response.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# --- 1. Python virtual environment ------------------------------------------
if (-not (Test-Path $VenvPython)) {
    Write-Step "Creating the Python virtual environment in .venv"
    $py = $null
    foreach ($name in @("python", "py")) {
        if (Get-Command $name -ErrorAction SilentlyContinue) { $py = $name; break }
    }
    if (-not $py) {
        Fail "Python 3.11+ was not found on PATH. Install it from https://www.python.org/downloads/ and run this script again."
    }
    $venvArgs = @()
    if ($py -eq "py") { $venvArgs += "-3" }
    $venvArgs += @("-m", "venv", ".venv")
    & $py @venvArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPython)) {
        Fail "Could not create .venv. Check that Python 3.11+ is installed and on PATH."
    }
}

# --- 2. Backend dependencies (only when requirements.txt changes) ------------
$reqFile = Join-Path $Backend "requirements.txt"
$reqHash = (Get-FileHash -Path $reqFile -Algorithm SHA256).Hash
$reqMarker = Join-Path $Root ".venv\sonora-requirements.hash"
$needInstall = $true
if (Test-Path $reqMarker) {
    if (((Get-Content $reqMarker -ErrorAction SilentlyContinue) -join "").Trim() -eq $reqHash) { $needInstall = $false }
}
if ($needInstall) {
    Write-Step "Installing backend dependencies (backend\requirements.txt)"
    & $VenvPython -m pip install --disable-pip-version-check -r $reqFile
    if ($LASTEXITCODE -ne 0) { Fail "pip install failed. Check your internet connection and Python version (3.11+)." }
    Set-Content -Path $reqMarker -Value $reqHash -Encoding ASCII
}

# --- 3. Optional model runtimes (only with -WithModels) ---------------------
if ($WithModels) {
    $optFile = Join-Path $Backend "requirements-optional.txt"
    $optHash = (Get-FileHash -Path $optFile -Algorithm SHA256).Hash
    $optMarker = Join-Path $Root ".venv\sonora-optional.hash"
    $needOpt = $true
    if (Test-Path $optMarker) {
        if (((Get-Content $optMarker -ErrorAction SilentlyContinue) -join "").Trim() -eq $optHash) { $needOpt = $false }
    }
    if ($needOpt) {
        Write-Step "Installing optional Speech Lab / Sound Classification runtimes"
        & $VenvPython -m pip install --disable-pip-version-check -r $optFile
        if ($LASTEXITCODE -ne 0) { Fail "pip install of backend\requirements-optional.txt failed." }
        Set-Content -Path $optMarker -Value $optHash -Encoding ASCII
    } else {
        Write-Note "Optional model runtimes are already installed."
    }
}

# --- 4. Frontend production build -------------------------------------------
$distIndex = Join-Path $Frontend "dist\index.html"
if ($Rebuild -or -not (Test-Path $distIndex)) {
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        Fail "Node.js / npm was not found on PATH. Install Node.js 20 or newer and run this script again."
    }
    if (-not (Test-Path (Join-Path $Frontend "node_modules"))) {
        Write-Step "Installing frontend dependencies (npm ci)"
        Push-Location $Frontend
        try {
            & npm ci
            if ($LASTEXITCODE -ne 0) { Fail "npm ci failed." }
        } finally { Pop-Location }
    }
    Write-Step "Building the frontend (npm run build)"
    Push-Location $Frontend
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { Fail "Frontend build failed." }
    } finally { Pop-Location }
} else {
    Write-Note "Using the existing frontend build in frontend\dist (pass -Rebuild to refresh it)."
}

# --- 5. Port check ------------------------------------------------------------
if (Test-PortInUse $Port) {
    if (Test-SonoraRunning $Url) {
        Write-Host "SONORA is already running at $Url"
        if (-not $NoBrowser) { Start-Process $Url }
        exit 0
    }
    Fail "Port $Port is already in use by another program. Close it or run: .\start.ps1 -Port 8010"
}

# --- 6. Open the browser once the server answers -------------------------------
if (-not $NoBrowser) {
    $waiter = "for ($i = 0; $i -lt 120; $i++) { try { $r = Invoke-WebRequest -Uri '$Url/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process '$Url'; break } } catch { }; Start-Sleep -Milliseconds 500 }"
    Start-Process -FilePath "powershell" -ArgumentList @("-NoProfile", "-WindowStyle", "Hidden", "-Command", $waiter) -WindowStyle Hidden
}

Write-Step "Starting SONORA at $Url  (press Ctrl+C to stop)"
Write-Note "Data directory: $(Join-Path $Root 'data')"
Push-Location $Backend
try {
    & $VenvPython -m uvicorn app.main:app --host 127.0.0.1 --port $Port
    $exitCode = $LASTEXITCODE
} finally { Pop-Location }
if ($exitCode -ne 0) {
    Write-Host "The SONORA server exited with code $exitCode." -ForegroundColor Red
    exit $exitCode
}
