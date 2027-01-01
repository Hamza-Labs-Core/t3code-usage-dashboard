# Agent Gauge installer for Windows (PowerShell 5.1+ / PowerShell 7+).
# Usage:
#   irm https://<your-site>/install.ps1 | iex
# Optional env vars:
#   AGENT_GAUGE_HOME         Install directory (default: $env:LOCALAPPDATA\agent-gauge)
#   AGENT_GAUGE_REPO         GitHub owner/repo (default: Hamza-Labs-Core/t3code-usage-dashboard)
#   AGENT_GAUGE_REF          Branch or tag (default: main)
#   AGENT_GAUGE_ZIP_URL      Direct zip URL (https://)
#   AGENT_GAUGE_CONNECT_URL  Dashboard URL to pair immediately after install (runs `gauge connect`)

$ErrorActionPreference = "Stop"

$InstallHome = if ($env:AGENT_GAUGE_HOME) { $env:AGENT_GAUGE_HOME } else { Join-Path $env:LOCALAPPDATA "agent-gauge" }
$Repo = if ($env:AGENT_GAUGE_REPO) { $env:AGENT_GAUGE_REPO } else { "Hamza-Labs-Core/t3code-usage-dashboard" }
$Ref = if ($env:AGENT_GAUGE_REF) { $env:AGENT_GAUGE_REF } else { "main" }
$ZipUrl = $env:AGENT_GAUGE_ZIP_URL
$ConnectUrl = $env:AGENT_GAUGE_CONNECT_URL
$TotalSteps = if ($ConnectUrl) { 6 } else { 5 }

function Write-Step([int]$Num, [string]$Message) {
  Write-Host "[$Num/$TotalSteps] $Message" -ForegroundColor Cyan
}

Write-Step 1 "Checking Node.js and npm..."
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js >= 22.13.0 is required. Install from https://nodejs.org"
}
$NodeVer = (& node -p "process.versions.node").Trim()
$Parts = $NodeVer.Split(".")
if ([int]$Parts[0] -lt 22 -or ([int]$Parts[0] -eq 22 -and [int]$Parts[1] -lt 13)) {
  throw "Node.js >= 22.13.0 is required (found v$NodeVer)."
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw "npm is required."
}
Write-Host "  Found Node.js v$NodeVer"

if (-not $ZipUrl) {
  if ($Ref.StartsWith("v")) {
    $ZipUrl = "https://github.com/$Repo/archive/refs/tags/$Ref.zip"
  } else {
    $ZipUrl = "https://github.com/$Repo/archive/refs/heads/$Ref.zip"
  }
}

$Uri = [Uri]$ZipUrl
if ($Uri.Scheme -ne "https") {
  throw "Refusing insecure download URL: $ZipUrl"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agent-gauge-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $ZipPath = Join-Path $TempDir "agent-gauge.zip"
  Write-Step 2 "Downloading Agent Gauge ($Ref)..."
  $PrevProgress = $ProgressPreference
  $ProgressPreference = "SilentlyContinue"
  try {
    Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipPath -UseBasicParsing
  } finally {
    $ProgressPreference = $PrevProgress
  }
  $SizeKb = [Math]::Max(1, [Math]::Round((Get-Item $ZipPath).Length / 1024))
  Write-Host "  Downloaded $SizeKb KB"

  Write-Step 3 "Extracting files..."
  $ExtractDir = Join-Path $TempDir "extract"
  Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
  $SrcDir = (Get-ChildItem -Path $ExtractDir -Directory | Select-Object -First 1).FullName
  if (-not $SrcDir -or -not (Test-Path (Join-Path $SrcDir "bin\gauge.js"))) {
    throw "Archive did not contain Agent Gauge sources."
  }

  Write-Step 4 "Installing runtime dependencies..."
  Push-Location $SrcDir
  try {
    & npm install --omit=dev --no-audit --no-fund | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
  } finally {
    Pop-Location
  }

  Write-Step 5 "Installing gauge CLI..."
  $AppDir = Join-Path $InstallHome "app"
  $BinDir = Join-Path $InstallHome "bin"
  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

  if (Test-Path $AppDir) {
    Remove-Item -Path $AppDir -Recurse -Force
  }
  Move-Item -Path $SrcDir -Destination $AppDir
  Copy-Item -Path (Join-Path $AppDir "install.ps1") -Destination (Join-Path $InstallHome "install.ps1") -Force -ErrorAction SilentlyContinue

  @{ home = $InstallHome; binDir = $BinDir; repo = $Repo; ref = $Ref; updatedAt = (Get-Date).ToString("o") } |
    ConvertTo-Json | Set-Content -Path (Join-Path $InstallHome "install.json") -Encoding UTF8

  $GaugeScript = Join-Path $AppDir "bin\gauge.js"
  foreach ($Name in @("gauge", "agent-gauge")) {
    $CmdPath = Join-Path $BinDir "$Name.cmd"
    "@echo off`r`nREM managed-by-agent-gauge-installer`r`nset AGENT_GAUGE_MANAGED_INSTALL=1`r`nset AGENT_GAUGE_HOME=$InstallHome`r`nnode `"$GaugeScript`" %*`r`n" | Set-Content -Path $CmdPath -Encoding ASCII
  }

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $PathEntries = if ($UserPath) { $UserPath -split ";" } else { @() }
  if ($PathEntries -notcontains $BinDir) {
    $NewPath = if ($UserPath) { "$UserPath;$BinDir" } else { $BinDir }
    [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
    $env:Path = "$env:Path;$BinDir"
    Write-Host "  Added $BinDir to your User PATH."
  }

  Write-Host ""
  Write-Host "Installed Agent Gauge to $AppDir" -ForegroundColor Green

  if ($ConnectUrl) {
    Write-Host ""
    Write-Step 6 "Connecting this machine to $ConnectUrl..."
    & (Join-Path $BinDir "gauge.cmd") connect $ConnectUrl
  } else {
    Write-Host ""
    Write-Host "Quick commands:"
    Write-Host "  gauge connect https://<your-dashboard>  # Pair this machine in one click"
    Write-Host "  gauge start                             # Local dashboard at http://127.0.0.1:4789"
    Write-Host "  gauge host                              # 1-command self-host on Cloudflare + sync + agent skill"
    Write-Host "  gauge best                              # Check which AI providers have quota headroom right now"
  }
} finally {
  Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
