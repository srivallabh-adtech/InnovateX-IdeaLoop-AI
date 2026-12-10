# Build the desktop app to hand out to employees:   .\scripts\build-desktop.ps1 -Server http://nexus-server:8000
#
# Standard (default): desktop\dist\Nexus-Desktop-<version>-win-x64.zip, about 150 MB. The coding agent and
# voice use the Nexus server's AI (whatever the admin set in AI Settings, e.g. Gemini; API keys stay on the
# server). If someone picks "Built-in" as the agent model, the app downloads llama.cpp and the model (~2 GB)
# once on that PC.
#
# -Offline: desktop\dist\Nexus-Desktop-<version>-win-x64-offline.zip, about 2.3 GB, with llama.cpp and the
# Qwen2.5-Coder-3B model inside, so "Built-in" works with no download at all.
#
# Employees unzip it anywhere and run "Nexus Desktop.exe": no install, no admin rights. The login screen is
# pre-filled with -Server (they can still change it there). Without -Server it stays http://localhost:8000.
param([string]$Server = "http://localhost:8000", [switch]$Offline)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if ($Server -notmatch '^https?://[^/\s]+') { throw "-Server must look like http://nexus-server:8000" }
$Server = $Server.TrimEnd("/")
Set-Location "$root\desktop"
if (-not (Test-Path node_modules\electron)) { npm install; if ($LASTEXITCODE) { throw "npm install failed" } }
[IO.File]::WriteAllText("$root\desktop\server.json", (@{ server = $Server } | ConvertTo-Json))   # UTF-8 without BOM
if ($Offline) {
  Write-Host "Building the OFFLINE desktop app with server $Server (the first build fills desktop\runtime, ~2.1 GB)..." -ForegroundColor Cyan
  npm run dist:offline
} else {
  Write-Host "Building the desktop app with server $Server..." -ForegroundColor Cyan
  npm run dist
}
if ($LASTEXITCODE) { throw "desktop build failed" }
$zip = Get-ChildItem dist\*.zip | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Write-Host "`nDone: $($zip.FullName) ($([math]::Round($zip.Length / 1MB)) MB)" -ForegroundColor Green
Write-Host "Give this zip to employees: unzip, run 'Nexus Desktop.exe', sign in with the email and password from their welcome email. Server preset: $Server"
