# Nexus one-time setup (Windows, PowerShell 5.1+). Run from the nexus folder:  .\scripts\setup.ps1
# Option: -SkipModels (don't pre-download AI models now; the API downloads them on first start)
# Everything is open source and local: llama.cpp + the models in server/runtime/manifest.json. No API keys, no .env.
# Deploying elsewhere: package-server.ps1 (offline server bundle), install-server.ps1, build-desktop.ps1 -Server ...
param([switch]$SkipModels)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if ($root.Length -gt 80) {
  Write-Warning "Project path is $($root.Length) chars long. Windows can fail to load native Python/Node modules from long paths. Move the folder somewhere short such as C:\nexus if setup or startup fails."
}

function Need($cmd, $hint) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd not found. $hint" } }
Need python "Install Python 3.12+ from https://www.python.org/downloads/ (tick 'Add to PATH')."
Need node   "Install Node.js 22 LTS from https://nodejs.org/."

Write-Host "`n[1/4] Python API (FastAPI, SQLite, faster-whisper)..." -ForegroundColor Cyan
python -m venv server\.venv
& server\.venv\Scripts\python.exe -m pip install --upgrade pip -q
& server\.venv\Scripts\python.exe -m pip install -r server\requirements.txt -q

Write-Host "`n[2/4] Web admin (Next.js)..." -ForegroundColor Cyan
Push-Location web; npm install --no-audit --no-fund; npm run build; Pop-Location

Write-Host "`n[3/4] Desktop app (Electron)..." -ForegroundColor Cyan
Push-Location desktop; npm install --no-audit --no-fund; Pop-Location

Write-Host "`n[4/4] Built-in AI (llama.cpp + models, SHA-256 verified)..." -ForegroundColor Cyan
if ($SkipModels) {
  Write-Host "Skipped. The API downloads llama.cpp (25 MB), Qwen3-4B (2.5 GB), all-MiniLM (25 MB) and Whisper small.en (465 MB) on first start."
} else {
  Push-Location server
  & .venv\Scripts\python.exe -m app.runtime fetch
  Pop-Location
}
Write-Host "`nDone. Start everything with:  .\scripts\start.ps1" -ForegroundColor Green
