# Install the Nexus server on THIS machine so it runs by itself:   (run as Administrator)
#   powershell -ExecutionPolicy Bypass -File .\install-server.ps1 [-LocalOnly] [-Uninstall]
#
# Run it from inside the folder made by package-server.ps1 (deploy\nexus-server). It:
#   * registers two Windows scheduled tasks, "Nexus API" (port 8000) and "Nexus Web" (port 3000), that start
#     at boot (no one needs to log in), run as SYSTEM, and restart Nexus if it stops or crashes
#   * opens ports 8000 and 3000 in Windows Firewall (not with -LocalOnly)
#   * starts Nexus now and waits until the API, the AI and the web portal answer
# -LocalOnly  listen on this machine only (no other PCs). -Uninstall  remove the tasks and firewall rules (keeps data).
# -SessionHours N  how long a sign-in lasts before web and desktop ask to sign in again (default 1).
param([switch]$LocalOnly, [switch]$Uninstall, [double]$SessionHours = 1)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$tasks = "Nexus API", "Nexus Web"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw "Run this in PowerShell opened as Administrator." }

function Stop-Nexus {
  foreach ($t in $tasks) { if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue } }
  # the processes started from this package folder (API, web, and the AI the API started)
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Uninstall) {
  Stop-Nexus
  foreach ($t in $tasks) { Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue }
  Get-NetFirewallRule -DisplayName "Nexus *" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  foreach ($v in "NEXUS_BIND", "NEXUS_SESSION_HOURS", "NEXUS_APP_URL") { [Environment]::SetEnvironmentVariable($v, $null, "Machine") }
  Write-Host "Nexus removed. Your data is still in $root\server (nexus.db, .secret)." -ForegroundColor Green
  return
}

foreach ($f in "python\python.exe", "node\node.exe", "server\app\main.py", "web\server.js", "run-api.ps1", "run-web.ps1") {
  if (-not (Test-Path (Join-Path $root $f))) { throw "Missing $f. Run this from the folder made by scripts\package-server.ps1." }
}
New-Item -ItemType Directory -Force "$root\logs" | Out-Null
$bind = if ($LocalOnly) { "127.0.0.1" } else { "0.0.0.0" }
[Environment]::SetEnvironmentVariable("NEXUS_BIND", $bind, "Machine")
$env:NEXUS_BIND = $bind
if ($SessionHours -le 0) { throw "-SessionHours must be greater than 0" }
[Environment]::SetEnvironmentVariable("NEXUS_SESSION_HOURS", "$SessionHours", "Machine")   # read by the API at start
$env:NEXUS_SESSION_HOURS = "$SessionHours"
# the portal link put in welcome and reset emails: this server's address (unless already set by IT)
$appUrl = [Environment]::GetEnvironmentVariable("NEXUS_APP_URL", "Machine")
if (-not $appUrl) {
  $appUrl = "http://$(if ($LocalOnly) { 'localhost' } else { $env:COMPUTERNAME }):3000"
  [Environment]::SetEnvironmentVariable("NEXUS_APP_URL", $appUrl, "Machine")
}
$env:NEXUS_APP_URL = $appUrl

Stop-Nexus
Start-Sleep -Seconds 1
foreach ($port in 8000, 3000, 8091, 8092) {
  $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) {
    $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    throw "Port $port is already used by $($p.ProcessName) (PID $($c.OwningProcess), $($p.Path)). Close it (for example a Nexus started with start.ps1) and run this again."
  }
}
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$trigger = New-ScheduledTaskTrigger -AtStartup
foreach ($pair in @(@("Nexus API", "run-api.ps1"), @("Nexus Web", "run-web.ps1"))) {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -WorkingDirectory $root `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\$($pair[1])`""
  Register-ScheduledTask -TaskName $pair[0] -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description "Nexus innovation platform ($($pair[1])). Installed from $root" -Force | Out-Null
  Write-Host "Registered task: $($pair[0])"
}

Get-NetFirewallRule -DisplayName "Nexus *" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (-not $LocalOnly) {
  New-NetFirewallRule -DisplayName "Nexus API (8000)" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Domain,Private | Out-Null
  New-NetFirewallRule -DisplayName "Nexus Web (3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Domain,Private | Out-Null
  Write-Host "Firewall: ports 8000 and 3000 open (domain and private networks)"
}

foreach ($t in $tasks) { Start-ScheduledTask -TaskName $t }
Write-Host "Starting Nexus (the AI takes about a minute the first time)..." -NoNewline
$api = $false; $ai = $false; $web = $false
for ($i = 0; $i -lt 240 -and -not ($api -and $ai -and $web); $i++) {
  try { $s = Invoke-RestMethod http://127.0.0.1:8000/api/ai/status -TimeoutSec 2; $api = $true; $ai = [bool]$s.ready } catch {}
  try { $web = (Invoke-WebRequest http://127.0.0.1:3000/login -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch {}
  if (-not ($api -and $ai -and $web)) { Start-Sleep -Seconds 1; if ($i % 5 -eq 0) { Write-Host "." -NoNewline } }
}
Write-Host ""
Write-Host ("API {0}   AI {1}   Web {2}" -f ($(if ($api) {"up"} else {"NOT UP"}), $(if ($ai) {"ready"} else {"not ready yet"}), $(if ($web) {"up"} else {"NOT UP"})))
if (-not ($api -and $web)) { Write-Host "Check $root\logs\api.log and web.log" -ForegroundColor Yellow }
$name = if ($LocalOnly) { "localhost" } else { $env:COMPUTERNAME }
Write-Host "Web portal:        http://${name}:3000" -ForegroundColor Green
Write-Host "Desktop app server: http://${name}:8000   (build it with: scripts\build-desktop.ps1 -Server http://${name}:8000)" -ForegroundColor Green
Write-Host "Nexus now starts at every boot and restarts itself if it stops. Sign-ins last $SessionHours hour(s)."
Write-Host "Demo people sign in with password Adtech@2026 (or NEXUS_DEMO_PASSWORD, set before the first start)." -ForegroundColor Yellow
$mailEnv = Join-Path $root "server\mail.env"
$smtpHost = if (Test-Path $mailEnv) { (Select-String -Path $mailEnv -Pattern '^\s*NEXUS_SMTP_HOST\s*=\s*(\S+)' | Select-Object -First 1).Matches.Groups[1].Value } else { "" }
if ($smtpHost) { Write-Host "Email: on, through $smtpHost (server\mail.env). Links in emails point to $appUrl. Check it with Users & Access > Send test email." -ForegroundColor Green }
else { Write-Host "Email: off. Fill in server\mail.env (copy mail.env.example) to email new users their temporary password; until then the admin sees it once on screen." -ForegroundColor Yellow }
