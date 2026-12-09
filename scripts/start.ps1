# Start Nexus on this PC: API (8000) + web portal (3000) + desktop app.   .\scripts\start.ps1 [-NoDesktop] [-Lan]
# -NoDesktop  start only the server side (for example when the desktop app is already open).
# -Lan        listen on the network so other PCs can connect (their desktop app uses http://<this-pc>:8000).
# -SessionHours N   how long a sign-in lasts before web and desktop ask to sign in again (default 1).
# For a real server that starts at boot and restarts by itself, use package-server.ps1 + install-server.ps1.
param([switch]$NoDesktop, [switch]$Lan, [double]$SessionHours = 1)
$root = Split-Path -Parent $PSScriptRoot
$bind = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }
if ($SessionHours -le 0) { throw "-SessionHours must be greater than 0" }
$env:NEXUS_SESSION_HOURS = "$SessionHours"   # read by the API when it starts

Start-Process -FilePath "$root\server\.venv\Scripts\python.exe" -WorkingDirectory "$root\server" `
  -ArgumentList "-m", "uvicorn", "app.main:app", "--host", $bind, "--port", "8000" -WindowStyle Minimized
Start-Process -FilePath "npm.cmd" -WorkingDirectory "$root\web" -ArgumentList "run", "start", "--", "-H", $bind -WindowStyle Minimized

Write-Host "Waiting for the API..." -NoNewline
for ($i = 0; $i -lt 40; $i++) {
  try { Invoke-RestMethod http://127.0.0.1:8000/api/health -TimeoutSec 1 | Out-Null; Write-Host " up"; break } catch { Start-Sleep -Milliseconds 500; Write-Host "." -NoNewline }
}
if (-not $NoDesktop) {
  # the built app (npm run dist / build-desktop.ps1) if there is one, otherwise the desktop app from source
  $built = Join-Path $root "desktop\dist\win-unpacked\Nexus Desktop.exe"
  if (Test-Path $built) { Start-Process -FilePath $built }
  else { Start-Process -FilePath "npm.cmd" -WorkingDirectory "$root\desktop" -ArgumentList "start" -WindowStyle Hidden }
}
Start-Process "http://localhost:3000"
Write-Host "Web portal: http://localhost:3000   API docs: http://localhost:8000/docs" -ForegroundColor Green
Write-Host "Demo sign-in: nisha@nexus.demo (admin) or any demo person, password Adtech@2026 (unless NEXUS_DEMO_PASSWORD is set)" -ForegroundColor Yellow
if ($Lan) { $ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.PrefixOrigin -ne "WellKnown" } | Select-Object -First 1).IPAddress; Write-Host "Desktop apps on other PCs: server URL http://${ip}:8000" }
