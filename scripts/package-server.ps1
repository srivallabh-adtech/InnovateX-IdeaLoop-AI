# Build a self-contained, offline Nexus server package:   .\scripts\package-server.ps1 [-OutDir deploy] [-Zip]
#
# Run on a machine with internet after setup.ps1. The result, deploy\nexus-server\, runs on any 64-bit
# Windows 10/11 or Server 2019+ machine with NOTHING installed and NO internet:
#   python\     Python (official embeddable build, same version as this machine's)
#   packages\   every Python package the server needs (FastAPI, faster-whisper, ...)
#   server\     the API code + server\runtime (llama.cpp + Qwen3-4B, MiniLM, Whisper small.en)
#   web\        the web portal as a self-contained Next.js server
#   node\       node.exe to run the web portal
#   run-api.ps1, run-web.ps1, install-server.cmd/.ps1, README.txt
# Copy the folder to the server, then run install-server.cmd there as administrator.
param([string]$OutDir = "deploy", [switch]$Zip)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$py = "$root\server\.venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw "Run scripts\setup.ps1 first (no server\.venv found)." }
$out = Join-Path (Resolve-Path -LiteralPath (New-Item -ItemType Directory -Force $OutDir)).Path "nexus-server"
$cache = Join-Path (Split-Path $out) "cache"
New-Item -ItemType Directory -Force $cache | Out-Null

function Step($n, $text) { Write-Host "`n[$n/7] $text" -ForegroundColor Cyan }
if (Test-Path $out) { Write-Host "Replacing $out"; Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force $out, "$out\logs" | Out-Null

Step 1 "Server AI files (llama.cpp + models, SHA-256 verified)"
Push-Location server; & $py -m app.runtime fetch; if ($LASTEXITCODE) { throw "model fetch failed" }; Pop-Location

Step 2 "Python (embeddable build)"
$ver = (& $py -c "import platform; print(platform.python_version())").Trim()
$tag = (& $py -c "import sys; print(f'{sys.version_info.major}{sys.version_info.minor}')").Trim()
$pyZip = Join-Path $cache "python-$ver-embed-amd64.zip"
if (-not (Test-Path $pyZip)) {
  Invoke-WebRequest "https://www.python.org/ftp/python/$ver/python-$ver-embed-amd64.zip" -OutFile "$pyZip.part" -UseBasicParsing
  Move-Item "$pyZip.part" $pyZip
}
Expand-Archive -LiteralPath $pyZip -DestinationPath "$out\python" -Force
# the ._pth file is the embeddable Python's whole import path: stdlib, the server code, the packages
Set-Content -Encoding ascii "$out\python\python$tag._pth" "python$tag.zip`r`n.`r`n..\server`r`n..\packages`r`nimport site"

Step 3 "Python packages (installed for Python $ver, no internet needed on the server)"
$req = Get-Content server\requirements.txt | Where-Object { $_ -notmatch '^\s*pytest' }
$reqFile = Join-Path $cache "requirements-server.txt"; Set-Content -Encoding ascii $reqFile $req
& $py -m pip install --disable-pip-version-check -q --only-binary=:all: --target "$out\packages" -r $reqFile
if ($LASTEXITCODE) { throw "pip install failed" }

Step 4 "Server code and AI runtime"
New-Item -ItemType Directory -Force "$out\server\runtime\llama", "$out\server\runtime\models" | Out-Null
Copy-Item -Recurse server\app "$out\server\app"
Get-ChildItem "$out\server\app" -Recurse -Directory -Filter __pycache__ | Remove-Item -Recurse -Force
Copy-Item server\requirements.txt "$out\server"
Copy-Item server\demo-users.json "$out\server"   # test users created on first start
Copy-Item server\mail.env.example "$out\server"
# email settings (server/mail.env): copied when present, so welcome and reset emails work on the server
if (Test-Path server\mail.env) { Copy-Item server\mail.env "$out\server"; Write-Host "  email settings included (server\mail.env)" }
else { Write-Host "  no server\mail.env: the server will show temporary passwords instead of emailing them" -ForegroundColor Yellow }
Copy-Item server\runtime\manifest.json "$out\server\runtime"
$keep = "llama-server.exe", "llama-server-impl.dll", "llama-common.dll", "llama.dll", "mtmd.dll", "libomp.dll"
Get-ChildItem server\runtime\llama -File | Where-Object { $keep -contains $_.Name -or $_.Name -like "ggml*.dll" -or $_.Name -like "LICENSE*" } |
  Copy-Item -Destination "$out\server\runtime\llama"
Copy-Item -Recurse server\runtime\models\* "$out\server\runtime\models"

Step 5 "Web portal (self-contained build)"
Push-Location web
$env:NEXUS_STANDALONE = "1"; npm run build; $rc = $LASTEXITCODE; Remove-Item Env:NEXUS_STANDALONE
if ($rc) { throw "web build failed" }
Pop-Location
Copy-Item -Recurse web\.next-standalone\standalone "$out\web"
Copy-Item -Recurse web\.next-standalone\static "$out\web\.next-standalone\static"
if (Test-Path web\public) { Copy-Item -Recurse web\public "$out\web\public" }

Step 6 "Node.js runtime for the web portal"
New-Item -ItemType Directory -Force "$out\node" | Out-Null
Copy-Item (Get-Command node).Source "$out\node\node.exe"

Step 7 "Start scripts"
Copy-Item scripts\install-server.ps1, scripts\install-server.cmd -Destination $out
@'
# Runs the Nexus API (port 8000) and restarts it if it stops. Started at boot by install-server.ps1.
$root = $PSScriptRoot
$bind = if ($env:NEXUS_BIND) { $env:NEXUS_BIND } else { "0.0.0.0" }
Set-Location "$root\server"
while ($true) {
  & "$root\python\python.exe" -m uvicorn app.main:app --host $bind --port 8000 *>> "$root\logs\api.log"
  Start-Sleep -Seconds 5
}
'@ | Set-Content -Encoding utf8 "$out\run-api.ps1"
@'
# Runs the Nexus web portal (port 3000) and restarts it if it stops. Started at boot by install-server.ps1.
$root = $PSScriptRoot
$env:HOSTNAME = if ($env:NEXUS_BIND) { $env:NEXUS_BIND } else { "0.0.0.0" }
$env:PORT = "3000"
$env:NODE_ENV = "production"
Set-Location "$root\web"
while ($true) {
  & "$root\node\node.exe" server.js *>> "$root\logs\web.log"
  Start-Sleep -Seconds 5
}
'@ | Set-Content -Encoding utf8 "$out\run-web.ps1"
@"
Nexus server (offline package, Python $ver)

1. Copy this whole folder to the server, e.g. C:\Nexus\nexus-server  (keep the path short).
2. Right-click install-server.cmd > Run as administrator.
   (or, in a Command Prompt/PowerShell opened as Administrator in this folder:  .\install-server.cmd -LocalOnly)
   This starts Nexus now and at every boot (restarting it if it stops), and opens ports 3000 and 8000.
3. Web portal: http://<server-name>:3000      Desktop apps: server URL http://<server-name>:8000

Data: server\nexus.db (the database) and server\.secret (login key). Back them up.
Logs: logs\api.log, logs\web.log, server\runtime\logs\.
Remove: .\install-server.cmd -Uninstall  (keeps your data)
No internet, API key or other software is needed. Everything here is open source.
"@ | Set-Content -Encoding utf8 "$out\README.txt"

$size = [math]::Round(((Get-ChildItem $out -Recurse -File | Measure-Object Length -Sum).Sum) / 1GB, 2)
Write-Host "`nDone: $out ($size GB)" -ForegroundColor Green
if ($Zip) {
  $z = "$out.zip"; if (Test-Path $z) { Remove-Item $z }
  Write-Host "Zipping to $z ..."
  tar.exe -a -c -f $z -C (Split-Path $out) (Split-Path $out -Leaf)
  if ($LASTEXITCODE) { throw "zip failed" }
  Write-Host "Done: $z" -ForegroundColor Green
}
