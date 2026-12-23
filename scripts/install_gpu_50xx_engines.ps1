#Requires -Version 5.1
<#
NARRALUME 叙光 — 6×16GB RTX 50 系主力视频节点引擎就地复用与一键补全脚本
- 自动复用已有 ComfyUI（如 C:\Studio-Next\ComfyUI）及共享模型目录（C:\AI-Engines\Shared-Models），严禁删除旧模型
- 补装锁定的 2026 高星活跃替代组件：
  1. kijai/ComfyUI-KJNodes（含 Blackwell sm_120 PathchSageAttentionKJ 节点）
  2. numz/ComfyUI-SeedVR2_VideoUpscaler（替代已停更 Real-ESRGAN，ICLR 2026 时序一步扩散超分）
  3. Fannovel16/ComfyUI-Frame-Interpolation（RIFE / FILM 智能补帧）
  4. deepbeepmeep/WanGP（可选 16GB 低显存视频专优执行器）
#>
param(
    [string]$ComfyRoot = "C:\Studio-Next\ComfyUI",
    [string]$EnginesRoot = "$env:LOCALAPPDATA\Narralume\engines",
    [switch]$IncludeWanGP
)
$ErrorActionPreference = "Stop"

Write-Host "=== NARRALUME RTX 50-series Video Node Engine Bootstrap ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $EnginesRoot | Out-Null

if (-not (Test-Path $ComfyRoot)) {
    $ComfyRoot = Join-Path $EnginesRoot "ComfyUI"
    if (-not (Test-Path (Join-Path $ComfyRoot ".git"))) {
        Write-Host "[1/4] Cloning Comfy-Org/ComfyUI -> $ComfyRoot ..."
        git clone --depth 1 https://github.com/Comfy-Org/ComfyUI.git $ComfyRoot
    }
} else {
    Write-Host "[1/4] Reusing existing ComfyUI in-place -> $ComfyRoot" -ForegroundColor Green
}

$customNodes = Join-Path $ComfyRoot "custom_nodes"
New-Item -ItemType Directory -Force -Path $customNodes | Out-Null

$nodes = @(
    @{ Name = "ComfyUI-KJNodes"; Url = "https://github.com/kijai/ComfyUI-KJNodes.git" },
    @{ Name = "ComfyUI-SeedVR2_VideoUpscaler"; Url = "https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler.git" },
    @{ Name = "ComfyUI-Frame-Interpolation"; Url = "https://github.com/Fannovel16/ComfyUI-Frame-Interpolation.git" },
    @{ Name = "ComfyUI-WanVideoWrapper"; Url = "https://github.com/kijai/ComfyUI-WanVideoWrapper.git" }
)

$comfyPy = Join-Path $ComfyRoot ".venv\Scripts\python.exe"
foreach ($n in $nodes) {
    $dest = Join-Path $customNodes $n.Name
    if (-not (Test-Path (Join-Path $dest ".git"))) {
        Write-Host "[2/4] Installing custom node $($n.Name) ..."
        git clone --depth 1 $n.Url $dest
    } else {
        Write-Host "[2/4] Already installed: $($n.Name)"
    }
    $req = Join-Path $dest "requirements.txt"
    if ((Test-Path $req) -and (Test-Path $comfyPy)) {
        & $comfyPy -m pip install -q -r $req
    }
}

if ($IncludeWanGP) {
    $wangpDir = Join-Path $EnginesRoot "WanGP"
    if (-not (Test-Path (Join-Path $wangpDir ".git"))) {
        Write-Host "[3/4] Cloning deepbeepmeep/WanGP -> $wangpDir ..."
        git clone --depth 1 https://github.com/deepbeepmeep/WanGP.git $wangpDir
    }
    Write-Host "[3/4] WanGP ready at $wangpDir (set NARRALUME_WANGP_DIR=$wangpDir)" -ForegroundColor Green
}

Write-Host "[4/4] Done! Restart ComfyUI and run NarralumeWorker.exe --controller-url http://<主控IP>:8000" -ForegroundColor Green
