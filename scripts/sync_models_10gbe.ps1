#Requires -Version 5.1
<#
NARRALUME 叙光 — 10Gbps 内网主力大模型一键分发脚本（文件服务器母库 -> 本机 GPU NVMe SSD）
特点：
- 使用 Windows 原生 robocopy /MT:16 /XO 增量同步，仅复制新增或更新的模型，已存在的模型零重复拷贝；
- 默认仅同步核心主力视频/生图模型目录（diffusion_models/checkpoints/text_encoders/vae），体积小的 LoRA/ControlNet 可保留映射或按需加上 -IncludeLoras。
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$SourceModelsRoot,
    [string]$LocalComfyModelsRoot = "C:\Studio-Next\ComfyUI\models",
    [switch]$IncludeLoras,
    [switch]$DryRun
)
$ErrorActionPreference = "Stop"

if (-not (Test-Path $SourceModelsRoot)) {
    throw "未找到文件服务器模型母库路径：$SourceModelsRoot"
}

$subdirs = @("diffusion_models", "unet", "checkpoints", "text_encoders", "clip", "vae", "upscale_models")
if ($IncludeLoras) {
    $subdirs += @("loras", "controlnet", "ipadapter")
}

Write-Host "=== NARRALUME 10Gbps Model Sync: $SourceModelsRoot -> $LocalComfyModelsRoot ===" -ForegroundColor Cyan
foreach ($sub in $subdirs) {
    $src = Join-Path $SourceModelsRoot $sub
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $LocalComfyModelsRoot $sub
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    $argsList = @("`"$src`"", "`"$dst`"", "/E", "/XO", "/MT:16", "/R:2", "/W:2", "/NP")
    if ($DryRun) { $argsList += "/L" }
    Write-Host "[SYNC] $sub ..." -ForegroundColor Gray
    $p = Start-Process -FilePath "robocopy.exe" -ArgumentList ($argsList -join " ") -NoNewWindow -Wait -PassThru
    if ($p.ExitCode -ge 8) {
        throw "robocopy 同步 $sub 失败 (exit=$($p.ExitCode))"
    }
}
Write-Host "10Gbps 增量同步完成！仅更新了新增/变更权重，本机 ComfyUI 可立即以本地 NVMe 满速加载。" -ForegroundColor Green
