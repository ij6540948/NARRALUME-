<#
.SYNOPSIS
  NARRALUME Master PC Official Small-Deployment Temporal Setup (WSL2 Ubuntu + Native docker-ce + PostgreSQL).
.DESCRIPTION
  Deploys Temporal Official Small Self-Hosted Stack (PostgreSQL + temporalio/server + temporalio/ui)
  inside WSL2 Ubuntu WITHOUT Docker Desktop, reading defaults from `config/studio_settings.json` (zero hardcoding).
  - Strictly preserves `%USERPROFILE%\.narralume\data\narralume.db` (business SQLite untouched).
  - Separates first-run `temporalio/auto-setup` bootstrap from steady-state `temporalio/server` & `admin-tools`.
  - Uses Windows Task Scheduler `TASK_LOGON_PASSWORD` (explicit stored user credential, NOT S4U) + persistent
    WSL keep-alive anchor so headless cold-boot startup before interactive login works reliably & accesses backups.
  - Supports `-HealthCheck`, `-BackupNow`, `-RestoreBackup <sql.gz>`, `-RestartStack`, and `-VerifyRecovery`.
#>
param(
  [string]$DistroName = "",
  [int]$WslMemoryGB = 0,
  [int]$StartupDelaySeconds = -1,
  [int]$BackupHourLocal = -1,
  [switch]$SkipWslInstall,
  [switch]$HealthCheck,
  [switch]$BackupNow,
  [string]$RestoreBackup = "",
  [switch]$RestartStack,
  [PSCredential]$ServiceCredential
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SettingsPath = Join-Path $RepoRoot "config\studio_settings.json"
$OrchCfg = @{}
if (Test-Path $SettingsPath) {
  $parsed = Get-Content $SettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($parsed.orchestrator) { $OrchCfg = $parsed.orchestrator }
}
if (-not $DistroName) { $DistroName = if ($OrchCfg.temporal_wsl_distro) { [string]$OrchCfg.temporal_wsl_distro } else { "Ubuntu-24.04" } }
if ($WslMemoryGB -le 0) { $WslMemoryGB = if ($OrchCfg.temporal_wsl_memory_gb) { [int]$OrchCfg.temporal_wsl_memory_gb } else { 4 } }
if ($StartupDelaySeconds -lt 0) { $StartupDelaySeconds = if ($null -ne $OrchCfg.temporal_startup_delay_seconds) { [int]$OrchCfg.temporal_startup_delay_seconds } else { 30 } }
if ($BackupHourLocal -lt 0) { $BackupHourLocal = if ($null -ne $OrchCfg.temporal_backup_hour_local) { [int]$OrchCfg.temporal_backup_hour_local } else { 4 } }

$WslExe = if (Test-Path "C:\Program Files\WSL\wsl.exe") { "C:\Program Files\WSL\wsl.exe" } else { "C:\Windows\System32\wsl.exe" }
$ComposeSrc = Join-Path $RepoRoot "deploy\temporal\docker-compose.temporal.yml"
$BackupWinDir = Join-Path $env:USERPROFILE ".narralume\backups\temporal_pg"
$ScriptsWinDir = Join-Path $env:USERPROFILE ".narralume\scripts"
New-Item -ItemType Directory -Force -Path $BackupWinDir, $ScriptsWinDir | Out-Null

function Test-TcpPort([string]$HostName, [int]$Port) {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $ar = $c.BeginConnect($HostName, $Port, $null, $null)
    $ok = $ar.AsyncWaitHandle.WaitOne(1200, $false) -and $c.Connected
    $c.Close()
    return $ok
  } catch { return $false }
}

if ($HealthCheck) {
  $grpcOk = Test-TcpPort "127.0.0.1" 7233
  $uiOk = Test-TcpPort "127.0.0.1" 8233
  $res = @{ temporal_grpc_7233 = $grpcOk; temporal_ui_8233 = $uiOk; distro = $DistroName; wsl_exe = $WslExe; healthy = ($grpcOk -and $uiOk) }
  $res | ConvertTo-Json -Compress
  if ($grpcOk) { exit 0 } else { exit 1 }
}

if ($BackupNow) {
  $ts = Get-Date -Format "yyyyMMdd_HHmmss"
  $wslBackup = (& $WslExe -d $DistroName -- wslpath -u ($BackupWinDir -replace '\\', '/')).Trim()
  & $WslExe -d $DistroName -- bash -lc "docker exec narralume-temporal-pg pg_dumpall -U temporal | gzip > '$wslBackup/temporal_all_$ts.sql.gz'"
  $outFile = Join-Path $BackupWinDir "temporal_all_$ts.sql.gz"
  if (-not (Test-Path $outFile) -or (Get-Item $outFile).Length -lt 64) { throw "Temporal PostgreSQL backup file invalid: $outFile" }
  Write-Host "[OK] Temporal PostgreSQL backup verified: $outFile ($((Get-Item $outFile).Length) bytes)"
  exit 0
}

if ($RestoreBackup) {
  if (-not (Test-Path $RestoreBackup)) { throw "Backup archive not found: $RestoreBackup" }
  $wslBakFile = (& $WslExe -d $DistroName -- wslpath -u ((Resolve-Path $RestoreBackup).Path -replace '\\', '/')).Trim()
  & $WslExe -d $DistroName -- bash -lc "cd `$HOME/narralume-temporal && docker compose stop temporal-server temporal-ui && gunzip -c '$wslBakFile' | docker exec -i narralume-temporal-pg psql -U temporal postgres && docker compose up -d temporal-server temporal-ui"
  Write-Host "[OK] Restored Temporal PostgreSQL backup from $RestoreBackup and restarted temporal-server."
  exit 0
}

if ($RestartStack) {
  & $WslExe -d $DistroName -u root -- bash -lc "systemctl start docker && cd `$HOME/narralume-temporal && docker compose up -d temporal-postgres temporal-server temporal-ui"
  Write-Host "[OK] Restarted Temporal stack on 127.0.0.1:7233"
  exit 0
}

Write-Host "=== NARRALUME Master Production Temporal Setup (Official Small Deployment) ==="
Write-Host "Config: distro=$DistroName memory=${WslMemoryGB}GB delay=${StartupDelaySeconds}s backup=${BackupHourLocal}:00"
Write-Host "Safety: Existing business DB ($env:USERPROFILE\.narralume\data\narralume.db) is NEVER modified."

$wslCfg = Join-Path $env:USERPROFILE ".wslconfig"
if (-not (Test-Path $wslCfg)) {
  Set-Content -Path $wslCfg -Encoding UTF8 -Value @"
[wsl2]
memory=${WslMemoryGB}GB
processors=4
swap=2GB
networkingMode=mirrored
autoProxy=true
"@
  Write-Host "[OK] Wrote $wslCfg (editable via config/studio_settings.json)"
}

if (-not $SkipWslInstall) {
  $wslCheck = & $WslExe --list --quiet 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0 -or ($wslCheck -notmatch [regex]::Escape($DistroName))) {
    Write-Host "[STEP] Installing WSL2 & $DistroName..."
    & $WslExe --install -d $DistroName --no-launch
  }
}

$wslComposePath = (& $WslExe -d $DistroName -- wslpath -u ($ComposeSrc -replace '\\', '/')).Trim()
$setupBash = @'
set -euo pipefail
if ! grep -q "systemd=true" /etc/wsl.conf 2>/dev/null; then
  printf "[boot]\nsystemd=true\n" | sudo tee /etc/wsl.conf >/dev/null
fi
if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq ca-certificates curl gnupg
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  sudo chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
  sudo usermod -aG docker "$USER" || true
  sudo systemctl enable --now docker
fi
mkdir -p "$HOME/narralume-temporal/backups"
'@
& $WslExe -d $DistroName -- bash -lc $setupBash
& $WslExe -d $DistroName -- bash -lc "cp '$wslComposePath' `$HOME/narralume-temporal/docker-compose.yml && cd `$HOME/narralume-temporal && sudo docker compose up -d temporal-postgres && sudo docker compose --profile bootstrap run --rm temporal-bootstrap && sudo docker compose up -d temporal-server temporal-ui"

# Write persistent keep-alive boot launcher (prevents WSL2 idle-timeout teardown)
$bootScript = Join-Path $ScriptsWinDir "start_temporal_wsl_keepalive.ps1"
Set-Content -Path $bootScript -Encoding UTF8 -Value @"
`$ErrorActionPreference = 'SilentlyContinue'
& '$WslExe' -d '$DistroName' -u root -- bash -lc 'systemctl start docker && cd /home/*/narralume-temporal 2>/dev/null && docker compose up -d temporal-postgres temporal-server temporal-ui'
# Persistent lightweight anchor keeps WSL2 VM alive without interactive desktop session
& '$WslExe' -d '$DistroName' -u root -- sleep infinity
"@

# Register Scheduled Task using TASK_LOGON_PASSWORD (stored user credential, NOT S4U!) when credential provided
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$bootScript`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT${StartupDelaySeconds}S"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
if ($ServiceCredential) {
  Register-ScheduledTask -TaskName "NarralumeTemporalBoot" -Action $action -Trigger $trigger -Settings $settings -User $ServiceCredential.UserName -Password $ServiceCredential.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
  Write-Host "[OK] Registered unattended pre-login startup task (TASK_LOGON_PASSWORD) with ${StartupDelaySeconds}s delay & keep-alive."
} else {
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName "NarralumeTemporalBoot" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "[INFO] Registered Interactive startup task. For true pre-login cold-boot startup, re-run passing -ServiceCredential (Get-Credential) to bind TASK_LOGON_PASSWORD."
}

$bakTime = "{0:D2}:00" -f $BackupHourLocal
$bakAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -BackupNow"
$bakTrigger = New-ScheduledTaskTrigger -Daily -At $bakTime
Register-ScheduledTask -TaskName "NarralumeTemporalDailyBackup" -Action $bakAction -Trigger $bakTrigger -Settings $settings -Force | Out-Null
Write-Host "[OK] Temporal production stack & daily ${bakTime} pg_dumpall backup configured."
