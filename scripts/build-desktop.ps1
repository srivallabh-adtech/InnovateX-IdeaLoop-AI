# Build the desktop app to hand out to employees:   .\scripts\build-desktop.ps1 -Server http://nexus-server:8000
#
# Produces desktop\dist\Nexus-Desktop-<version>-win-x64-offline.zip: the app, llama.cpp and the
# Qwen2.5-Coder-3B model, all inside. Employees unzip it anywhere and run "Nexus Desktop.exe":
# no install, no download, no admin rights. The login screen is pre-filled with -Server
# (they can still change it there). Without -Server it stays http://localhost:8000.
param([string]$Server = "http://localhost:8000")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if ($Server -notmatch '^https?://[^/\s]+') { throw "-Server must look like http://nexus-server:8000" }
$Server = $Server.TrimEnd("/")
Set-Location "$root\desktop"
if (-not (Test-Path node_modules\electron)) { npm install; if ($LASTEXITCODE) { throw "npm install failed" } }
[IO.File]::WriteAllText("$root\desktop\server.json", (@{ server = $Server } | ConvertTo-Json))   # UTF-8 without BOM
Write-Host "Building the desktop app with server $Server (the first build fills desktop\runtime, ~2.1 GB)..." -ForegroundColor Cyan
npm run dist
if ($LASTEXITCODE) { throw "desktop build failed" }
$zip = Get-ChildItem dist\*.zip | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Write-Host "`nDone: $($zip.FullName) ($([math]::Round($zip.Length / 1GB, 2)) GB)" -ForegroundColor Green
Write-Host "Give this zip to employees: unzip, run 'Nexus Desktop.exe', sign in with the email and password from their welcome email. Server preset: $Server"
