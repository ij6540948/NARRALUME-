<#
.SYNOPSIS
  NARRALUME Master PC Official Small-Deployment Temporal Setup (WSL2 Ubuntu + Native docker-ce + PostgreSQL).
.DESCRIPTION
  Deploys Temporal Official Small Self-Hosted Stack (PostgreSQL + temporalio/auto-setup + temporalio/ui)
  inside WSL2 Ubuntu WITHOUT Docker Desktop, reading defaults from `config/studio_settings.json` (zero hardcoding).
  - Strictly preserves `%USERPROFILE%\.narralume\data\narralume.db` (business SQLite untouched).
  - Uses fixed `/var/lib/narralume-temporal` inside WSL2 so root and default-user commands never mismatch `$HOME`.
  - Uses `pg_dump -Fc` (`temporal` + `temporal_visibility`) and `pg_restore --clean --if-exists` for clean backup/restore.
  - Uses Windows Task Scheduler `TASK_LOGON_PASSWORD` (explicit stored user credential, NOT S4U) + persistent
    WSL keep-alive anchor so headless cold-boot startup before interactive login works reliably & accesses backups.
  - Supports `-HealthCheck`, `-BackupNow`, `-RestoreBackup <tar.gz>`, and `-RestartStack`.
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
$WslStackDir = "/var/lib/narralume-temporal"
$ComposeSrc = Join-Path $RepoRoot "deploy\temporal\docker-compose.temporal.yml"
$BackupWinDir = Join-Path $env:USERPROFILE ".narralume\backups\temporal_pg"
$ScriptsWinDir = Join-Path $env:USERPROFILE ".narralume\scripts"
New-Item -ItemType Directory -Force -Path $BackupWinDir, $ScriptsWinDir | Out-Null

$PwshCmd = Get-Command pwsh.exe -ErrorAction SilentlyContinue
$PsHostExe = if ($PwshCmd) { $PwshCmd.Source } else { "powershell.exe" }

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
  $res = @{ temporal_grpc_7233 = $grpcOk; temporal_ui_8233 = $uiOk; distro = $DistroName; stack_dir = $WslStackDir; wsl_exe = $WslExe; healthy = ($grpcOk -and $uiOk) }
  $res | ConvertTo-Json -Compress
  if ($grpcOk) { exit 0 } else { exit 1 }
}

if ($BackupNow) {
  $ts = Get-Date -Format "yyyyMMdd_HHmmss"
  $wslBackup = (& $WslExe -d $DistroName -u root -- wslpath -u ($BackupWinDir -replace '\\', '/')).Trim()
  $archiveName = "temporal_backup_$ts.tar.gz"
  $bakBash = "set -euo pipefail; tmpd=`$(mktemp -d); trap 'rm -rf `"`$tmpd`"' EXIT; docker exec narralume-temporal-pg pg_dump -U temporal -Fc -d temporal > `"`$tmpd/temporal.dump`"; docker exec narralume-temporal-pg pg_dump -U temporal -Fc -d temporal_visibility > `"`$tmpd/temporal_visibility.dump`"; tar -czf '$wslBackup/$archiveName' -C `"`$tmpd`" temporal.dump temporal_visibility.dump"
  & $WslExe -d $DistroName -u root -- bash -lc $bakBash
  if ($LASTEXITCODE -ne 0) { throw "Temporal PostgreSQL pg_dump backup failed (exit=$LASTEXITCODE)" }
  $outFile = Join-Path $BackupWinDir $archiveName
  if (-not (Test-Path $outFile) -or (Get-Item $outFile).Length -lt 64) { throw "Temporal PostgreSQL backup archive invalid: $outFile" }
  Write-Host "[OK] Temporal PostgreSQL backup verified (temporal + temporal_visibility): $outFile ($((Get-Item $outFile).Length) bytes)"
  exit 0
}

if ($RestoreBackup) {
  if (-not (Test-Path $RestoreBackup)) { throw "Backup archive not found: $RestoreBackup" }
  $wslBakFile = (& $WslExe -d $DistroName -u root -- wslpath -u ((Resolve-Path $RestoreBackup).Path -replace '\\', '/')).Trim()
  $restoreBash = "set -euo pipefail; tmpd=`$(mktemp -d); trap 'rm -rf `"`$tmpd`"' EXIT; tar -xzf '$wslBakFile' -C `"`$tmpd`"; cd '$WslStackDir'; docker compose stop temporal temporal-ui; docker exec narralume-temporal-pg sh -lc 'psql -U temporal -d postgres -tc `"SELECT 1 FROM pg_database WHERE datname = '\''temporal_visibility'\''`" | grep -q 1 || createdb -U temporal temporal_visibility'; docker exec -i narralume-temporal-pg pg_restore --clean --if-exists --no-owner -U temporal -d temporal < `"`$tmpd/temporal.dump`"; docker exec -i narralume-temporal-pg pg_restore --clean --if-exists --no-owner -U temporal -d temporal_visibility < `"`$tmpd/temporal_visibility.dump`"; docker compose up -d temporal temporal-ui"
  & $WslExe -d $DistroName -u root -- bash -lc $restoreBash
  if ($LASTEXITCODE -ne 0) { throw "Temporal PostgreSQL pg_restore failed (exit=$LASTEXITCODE)" }
  Write-Host "[OK] Restored Temporal PostgreSQL backup (temporal + temporal_visibility) from $RestoreBackup and restarted temporal."
  exit 0
}

if ($RestartStack) {
  & $WslExe -d $DistroName -u root -- bash -lc "set -euo pipefail; systemctl start docker; cd '$WslStackDir' && docker compose up -d temporal-postgres temporal temporal-ui"
  if ($LASTEXITCODE -ne 0) { throw "Failed to restart Temporal stack (exit=$LASTEXITCODE)" }
  Write-Host "[OK] Restarted Temporal stack on 127.0.0.1:7233 ($WslStackDir)"
  exit 0
}

Write-Host "=== NARRALUME Master Production Temporal Setup (Official Small Deployment) ==="
Write-Host "Config: distro=$DistroName memory=${WslMemoryGB}GB delay=${StartupDelaySeconds}s backup=${BackupHourLocal}:00 stackDir=$WslStackDir"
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

$wslComposePath = (& $WslExe -d $DistroName -u root -- wslpath -u ($ComposeSrc -replace '\\', '/')).Trim()
$setupBash = @'
set -euo pipefail
if ! grep -q "systemd=true" /etc/wsl.conf 2>/dev/null; then
  printf "[boot]\nsystemd=true\n" > /etc/wsl.conf
fi
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
  systemctl enable --now docker
fi
mkdir -p /var/lib/narralume-temporal/backups
chmod 0755 /var/lib/narralume-temporal /var/lib/narralume-temporal/backups
'@
& $WslExe -d $DistroName -u root -- bash -lc $setupBash
if ($LASTEXITCODE -ne 0) { throw "WSL Docker bootstrap failed (exit=$LASTEXITCODE)" }

& $WslExe -d $DistroName -u root -- bash -lc "set -euo pipefail; cp '$wslComposePath' '$WslStackDir/docker-compose.yml'; cd '$WslStackDir'; docker compose up -d temporal-postgres temporal temporal-ui"
if ($LASTEXITCODE -ne 0) { throw "Temporal docker compose up failed (exit=$LASTEXITCODE)" }

# Write persistent keep-alive boot launcher (prevents WSL2 idle-timeout teardown)
$bootScript = Join-Path $ScriptsWinDir "start_temporal_wsl_keepalive.ps1"
Set-Content -Path $bootScript -Encoding UTF8 -Value @"
`$ErrorActionPreference = 'SilentlyContinue'
& '$WslExe' -d '$DistroName' -u root -- bash -lc 'systemctl start docker && cd $WslStackDir && docker compose up -d temporal-postgres temporal temporal-ui'
# Persistent lightweight anchor keeps WSL2 VM alive without interactive desktop session
& '$WslExe' -d '$DistroName' -u root -- sleep infinity
"@

# Register Scheduled Task using TASK_LOGON_PASSWORD (stored user credential, NOT S4U!) when credential provided
$action = New-ScheduledTaskAction -Execute $PsHostExe -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$bootScript`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT${StartupDelaySeconds}S"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
if ($ServiceCredential) {
  Register-ScheduledTask -TaskName "NarralumeTemporalBoot" -Action $action -Trigger $trigger -Settings $settings -User $ServiceCredential.UserName -Password $ServiceCredential.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
  Write-Host "[OK] Registered unattended pre-login startup task (TASK_LOGON_PASSWORD) via $PsHostExe with ${StartupDelaySeconds}s delay & keep-alive."
} else {
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName "NarralumeTemporalBoot" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "[INFO] Registered Interactive startup task via $PsHostExe. For true pre-login cold-boot startup, re-run passing -ServiceCredential (Get-Credential) to bind TASK_LOGON_PASSWORD."
}

$bakTime = "{0:D2}:00" -f $BackupHourLocal
$bakAction = New-ScheduledTaskAction -Execute $PsHostExe -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -BackupNow"
$bakTrigger = New-ScheduledTaskTrigger -Daily -At $bakTime
Register-ScheduledTask -TaskName "NarralumeTemporalDailyBackup" -Action $bakAction -Trigger $bakTrigger -Settings $settings -Force | Out-Null
Write-Host "[OK] Temporal production stack ($WslStackDir) & daily ${bakTime} pg_dump backup configured."
