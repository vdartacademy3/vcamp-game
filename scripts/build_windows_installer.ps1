<#
.SYNOPSIS
Builds the production cloud-connected VCamp Windows x64 Setup Installer:
  1) React + Vite Desktop Bundle (desktop/dist) configured for https://vdart-comp.onrender.com/api
     with all 3D GLB characters (sheru_bhai, Athletic_man, Athletic_women)
  2) Electron Windows x64 NSIS Installer (release/VCompanion-Setup.exe + release/win-unpacked/VCompanion.exe + release/SHA256SUMS.txt)
Does NOT bundle a local Python/FastAPI backend or duplicate PostgreSQL/SQLite database.
#>
param(
    [string]$ApiBaseUrl = ""
)

if (-not $ApiBaseUrl) {
    $ApiBaseUrl = ($env:VITE_API_BASE_URL, $env:VCAMP_API_BASE_URL, "https://vdart-comp.onrender.com/api" | Where-Object { $_ } | Select-Object -First 1)
}

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DesktopDir = Join-Path $RepoRoot "desktop"
$ReleaseDir = Join-Path $RepoRoot "release"
$TempDir = Join-Path $env:LOCALAPPDATA "VCompanionBuildTmp"

$env:VITE_API_BASE_URL = $ApiBaseUrl
$env:VITE_BACKEND_URL = $ApiBaseUrl
$env:VCAMP_API_BASE_URL = $ApiBaseUrl

Write-Host "[1/3] Building VCompanion React + Vite desktop production bundle (API=$ApiBaseUrl)..."
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
$env:TEMP = $TempDir
$env:TMP = $TempDir
$env:ELECTRON_BUILDER_CACHE = (Join-Path $env:LOCALAPPDATA "VCompanionElectronBuilderCache")

$SetupDest = Join-Path $ReleaseDir "VCompanion-Setup.exe"
if (Test-Path $SetupDest) { Remove-Item $SetupDest -Force -ErrorAction SilentlyContinue }

Push-Location $DesktopDir
try {
    if (-not (Test-Path (Join-Path $DesktopDir "node_modules"))) {
        npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE" }
    }

    node ..\scripts\node-mem-safe.mjs electron:build:win
    if ($LASTEXITCODE -ne 0) { throw "Desktop Electron build/packaging failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
    Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue
}

Write-Host "[2/3] Verifying unpacked win-unpacked resources & asset integrity..."
$UnpackedResources = Join-Path $ReleaseDir "win-unpacked\resources"
if (-not (Test-Path (Join-Path $UnpackedResources "app.asar"))) {
    throw "Packaged app.asar missing in win-unpacked!"
}
if (Test-Path (Join-Path $UnpackedResources "backend")) {
    throw "Unexpected bundled backend folder found in win-unpacked resources!"
}

Write-Host "[3/3] Publishing release/VCompanion-Setup.exe & SHA-256 checksums..."
if (-not (Test-Path $SetupDest)) {
    throw "Expected installer not found at $SetupDest"
}

$hash = (Get-FileHash $SetupDest -Algorithm SHA256).Hash.ToLower()
"$hash  VCompanion-Setup.exe" | Set-Content (Join-Path $ReleaseDir "SHA256SUMS.txt") -Encoding UTF8
Write-Host "Release build complete! Installer: $SetupDest (SHA256: $hash)"
