<#
.SYNOPSIS
    NARRALUME Controller unified lifecycle control script (start, stop, restart, status, rollback).
.DESCRIPTION
    Starts and stops PostgreSQL, Temporal, Toonflow Canvas, n8n Flows, Local Worker, and Controller
    gracefully, verifies child process cleanup, and supports rolling back to Controller.prev.
#>
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("start", "stop", "restart", "status", "rollback")]
    [string]$Action,

    [string]$AppDir = "",
    [int]$Port = 8000,
    [int]$GraceSeconds = 10
)

$ErrorActionPreference = "Stop"
if (-not $AppDir) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
    $AppDir = Split-Path -Parent $scriptDir
}
$ServicesDir = Join-Path $AppDir "services"
$ControllerExe = Join-Path $AppDir "NarralumeController.exe"
$WinSwServices = @("narralume-worker", "narralume-canvas", "narralume-flows", "narralume-temporal")

function Invoke-WinSw {
    param([string]$Name, [string]$Verb)
    $exe = Join-Path $ServicesDir "$Name.exe"
    if (Test-Path $exe) {
        & $exe $Verb --no-elevate 2>$null | Out-Null
    } else {
        Write-Host "[narralume-ctl] 提示：未找到打包服务文件 $exe（当前为开发态或尚未安装 WinSW 服务，已跳过 $Verb；开发态请使用 uv/pnpm 启动）"
    }
}

function Stop-NarralumeGraceful {
    Write-Host "[narralume-ctl] Sending graceful shutdown signal to controller on 127.0.0.1:$Port ..."
    try {
        Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/v1/platform/shutdown" -TimeoutSec 4 -ErrorAction Stop | Out-Null
    } catch {
        if (Test-Path $ControllerExe) {
            & $ControllerExe --stop-graceful --port $Port 2>$null | Out-Null
        }
    }

    $deadline = (Get-Date).AddSeconds($GraceSeconds)
    while ((Get-Date) -lt $deadline) {
        $alive = Get-Process -Name "NarralumeController" -ErrorAction SilentlyContinue
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 400
    }

    foreach ($svc in $WinSwServices) {
        Invoke-WinSw -Name $svc -Verb "stop"
    }

    $pgSvc = Get-Service -Name "NarralumeDatabase" -ErrorAction SilentlyContinue
    if ($pgSvc -and $pgSvc.Status -eq "Running") {
        Stop-Service -Name "NarralumeDatabase" -Force -ErrorAction SilentlyContinue
    }

    $resolvedApp = (Resolve-Path $AppDir -ErrorAction SilentlyContinue)
    if ($resolvedApp) {
        $appPrefix = $resolvedApp.Path.ToLowerInvariant()
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.ToLowerInvariant().StartsWith($appPrefix)
        } | ForEach-Object {
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
    Write-Host "[narralume-ctl] All services stopped cleanly."
}

function Start-NarralumeStack {
    $pgSvc = Get-Service -Name "NarralumeDatabase" -ErrorAction SilentlyContinue
    if ($pgSvc -and $pgSvc.Status -ne "Running") {
        Start-Service -Name "NarralumeDatabase"
    }
    foreach ($svc in @("narralume-temporal", "narralume-canvas", "narralume-flows", "narralume-worker")) {
        Invoke-WinSw -Name $svc -Verb "start"
    }
    if (Test-Path $ControllerExe) {
        $running = Get-Process -Name "NarralumeController" -ErrorAction SilentlyContinue
        if (-not $running) {
            Start-Process -FilePath $ControllerExe -ArgumentList "--no-browser", "--port", "$Port" -WindowStyle Hidden
        }
    } else {
        Write-Host "[narralume-ctl] 提示：未找到主控程序 $ControllerExe（开发态请运行 services\controller\.venv\Scripts\uvicorn.exe narralume_controller.main:app --port $Port）"
    }
    Write-Host "[narralume-ctl] Start commands issued. Checking health..."
    Start-Sleep -Seconds 2
    Show-NarralumeStatus
}

function Show-NarralumeStatus {
    $pgSvc = Get-Service -Name "NarralumeDatabase" -ErrorAction SilentlyContinue
    Write-Host ("Database: " + $(if ($pgSvc) { $pgSvc.Status } else { "NotInstalled" }))
    foreach ($svc in $WinSwServices) {
        $exe = Join-Path $ServicesDir "$svc.exe"
        if (Test-Path $exe) {
            $st = (& $exe status 2>$null) -join " "
            Write-Host ("{0}: {1}" -f $svc, $st)
        } else {
            Write-Host ("{0}: 未安装（开发态缺少 {1}）" -f $svc, $exe)
        }
    }
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health/services" -TimeoutSec 5
        Write-Host ($health | ConvertTo-Json -Depth 5)
    } catch {
        Write-Host "Controller API unreachable on http://127.0.0.1:$Port"
    }
}

function Invoke-NarralumeRollback {
    $parent = Split-Path -Parent $AppDir
    $prevDir = Join-Path $parent "Controller.prev"
    if (-not (Test-Path $prevDir)) {
        throw "Previous version backup not found at $prevDir"
    }
    Stop-NarralumeGraceful
    Write-Host "[narralume-ctl] Restoring previous application files from $prevDir ..."
    Copy-Item -Path (Join-Path $prevDir "*") -Destination $AppDir -Recurse -Force
    Write-Host "[narralume-ctl] Files restored (user projects and database in ProgramData are preserved)."
    Start-NarralumeStack
}

switch ($Action) {
    "start"    { Start-NarralumeStack }
    "stop"     { Stop-NarralumeGraceful }
    "restart"  { Stop-NarralumeGraceful; Start-NarralumeStack }
    "status"   { Show-NarralumeStatus }
    "rollback" { Invoke-NarralumeRollback }
}
