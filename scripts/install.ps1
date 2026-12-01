param(
  [string]$KeyPath = "",
  [ValidateSet("antigravity", "claude", "cursor", "all")]
  [string]$Client = "antigravity",
  [switch]$PickKey
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "=== Google Play Console MCP One-Click Installer ===" -ForegroundColor Cyan

# 1. Verify Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "ERROR: Node.js 20+ was not found in PATH. Install Node.js LTS from https://nodejs.org/ and re-run." -ForegroundColor Red
  exit 1
}

$nodeVerRaw = (& $nodeCmd.Source -v).Trim().TrimStart("v")
$nodeMajor = [int]($nodeVerRaw.Split(".")[0])
if ($nodeMajor -lt 20) {
  Write-Host "ERROR: Node.js v$nodeVerRaw detected, but v20+ is required." -ForegroundColor Red
  exit 1
}
Write-Host "[OK] Node.js v$nodeVerRaw ($($nodeCmd.Source))" -ForegroundColor Green

# 2. Install dependencies & build if needed
if (-not (Test-Path (Join-Path $ProjectRoot "node_modules"))) {
  Write-Host "Installing npm dependencies..." -ForegroundColor Yellow
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not (Test-Path (Join-Path $ProjectRoot "dist\index.js"))) {
  Write-Host "Building TypeScript output..." -ForegroundColor Yellow
  npm run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "[OK] Server build ready" -ForegroundColor Green

# 3. Resolve Service Account JSON key (auto-detect existing or open native file picker)
if (-not $KeyPath) {
  $antigravityCfg = Join-Path $env:USERPROFILE ".gemini\antigravity\mcp_config.json"
  if ((-not $PickKey) -and (Test-Path $antigravityCfg)) {
    try {
      $cfg = Get-Content $antigravityCfg -Raw | ConvertFrom-Json
      $existingKey = $cfg.mcpServers.'google-play-console'.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY
      if ($existingKey -and (Test-Path $existingKey)) {
        $KeyPath = $existingKey
        Write-Host "[OK] Detected existing Service Account key: $KeyPath" -ForegroundColor Green
      }
    } catch { }
  }
}

if (-not $KeyPath) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.Title = "Select Google Play Service Account JSON Key"
    $dialog.Filter = "Service Account JSON (*.json)|*.json"
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
      $KeyPath = $dialog.FileName
    }
  } catch {
    $KeyPath = Read-Host "Enter full path to Google Play Service Account JSON key"
  }
}

if (-not $KeyPath -or -not (Test-Path $KeyPath)) {
  Write-Host "ERROR: No valid Service Account JSON key selected." -ForegroundColor Red
  exit 1
}

# 4. Run built-in setup + live Play Console verification
& $nodeCmd.Source (Join-Path $ProjectRoot "dist\index.js") --setup --client $Client --key $KeyPath
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ""
Write-Host "Setup finished! Click 'Reload MCP Servers' (or restart Antigravity) to start using all 12 tools." -ForegroundColor Cyan
