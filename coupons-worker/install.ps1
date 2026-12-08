# One-time setup on the Windows PC (run in this folder, as Administrator):
#   powershell -ExecutionPolicy Bypass -File install.ps1
# Installs Playwright + Chromium next to the code and schedules run.cmd every 12 hours
# (and once 5 minutes after boot), running as SYSTEM so no one needs to be logged in.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $PSScriptRoot 'browsers'
npm ci --omit=dev
npx playwright install chromium
New-Item -ItemType Directory -Force logs | Out-Null
if (-not (Test-Path config.json)) { Write-Warning 'Create config.json from config.example.json' }

$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$PSScriptRoot\run.cmd`"" -WorkingDirectory $PSScriptRoot
$every6h = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddHours(7) -RepetitionInterval (New-TimeSpan -Hours 12)
$boot = New-ScheduledTaskTrigger -AtStartup
$boot.Delay = 'PT5M'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew -RunOnlyIfNetworkAvailable
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'Oikonomika coupons' -Action $action -Trigger @($every6h, $boot) `
  -Settings $settings -Principal $principal -Force | Out-Null
"Done. Node: $node - task 'Oikonomika coupons' runs every 12 hours."
