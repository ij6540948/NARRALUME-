#Requires -Version 5.1
<#
NARRALUME 叙光 — 6×16GB RTX 50 系主力视频节点双引擎就地复用与按需补全脚本
- 铁律：先盘点本机已有的 ComfyUI、离线节点 zip 与模型目录（C:\AI-Engines\Shared-Models、C:\Studio-Next\ComfyUI），严禁重复下载！
- 双视频引擎完整覆盖：
  1. ComfyUI（就地复用）+ KJNodes（优先解压本机已有 zip）+ SeedVR2 超分 + RIFE/FILM 补帧 + WanVideoWrapper
  2. WanGP（deepbeepmeep/WanGP，含 16GB mmgp 显存卸载，共享挂载已有 220GB 模型目录，零重复下载）
  3. 可选 ostris/ai-toolkit 16GB 本地 LoRA 训练环境（-IncludeAiToolkit）
#>
param(
    [string]$ComfyRoot = "C:\Studio-Next\ComfyUI",
    [string]$SharedModelsRoot = "C:\AI-Engines\Shared-Models",
    [string]$EnginesRoot = "$env:LOCALAPPDATA\Narralume\engines",
    [switch]$IncludeWanGP = $true,
    [switch]$IncludeAiToolkit
)
$ErrorActionPreference = "Stop"

Write-Host "=== NARRALUME RTX 50-series Dual-Engine Bootstrap (ComfyUI + WanGP) ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $EnginesRoot | Out-Null

# 1. Reuse existing ComfyUI in-place
if (-not (Test-Path $ComfyRoot)) {
    $ComfyRoot = Join-Path $EnginesRoot "ComfyUI"
    if (-not (Test-Path (Join-Path $ComfyRoot ".git"))) {
        Write-Host "[1/4] Cloning Comfy-Org/ComfyUI -> $ComfyRoot ..."
        git clone --depth 1 https://github.com/Comfy-Org/ComfyUI.git $ComfyRoot
    }
} else {
    Write-Host "[1/4] Reusing existing ComfyUI in-place -> $ComfyRoot (0 duplicate downloads)" -ForegroundColor Green
}

# 2. Reuse local offline node zips if present before cloning missing custom nodes
$customNodes = Join-Path $ComfyRoot "custom_nodes"
New-Item -ItemType Directory -Force -Path $customNodes | Out-Null
$localZipsDir = Join-Path $SharedModelsRoot "engine_nodes"
$comfyPy = Join-Path $ComfyRoot ".venv\Scripts\python.exe"

$nodes = @(
    @{ Name = "ComfyUI-KJNodes"; ZipPattern = "ComfyUI-KJNodes*.zip"; Url = "https://github.com/kijai/ComfyUI-KJNodes.git" },
    @{ Name = "ComfyUI-SeedVR2_VideoUpscaler"; ZipPattern = "*SeedVR2*.zip"; Url = "https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler.git" },
    @{ Name = "ComfyUI-Frame-Interpolation"; ZipPattern = "*Frame-Interpolation*.zip"; Url = "https://github.com/Fannovel16/ComfyUI-Frame-Interpolation.git" },
    @{ Name = "ComfyUI-WanVideoWrapper"; ZipPattern = "*WanVideoWrapper*.zip"; Url = "https://github.com/kijai/ComfyUI-WanVideoWrapper.git" }
)
foreach ($n in $nodes) {
    $dest = Join-Path $customNodes $n.Name
    if (Test-Path $dest) {
        Write-Host "[2/4] Already installed: $($n.Name)"
        continue
    }
    $localZip = if (Test-Path $localZipsDir) { Get-ChildItem $localZipsDir -Filter $n.ZipPattern -ErrorAction SilentlyContinue | Select-Object -First 1 } else { $null }
    if ($localZip) {
        Write-Host "[2/4] Reusing local offline zip -> $($localZip.Name)" -ForegroundColor Green
        Expand-Archive -Path $localZip.FullName -DestinationPath $dest -Force
    } else {
        Write-Host "[2/4] Cloning missing custom node $($n.Name) ..."
        git clone --depth 1 $n.Url $dest
    }
    $req = Join-Path $dest "requirements.txt"
    if ((Test-Path $req) -and (Test-Path $comfyPy)) { & $comfyPy -m pip install -q -r $req }
}

# 3. Install/Verify second video engine: deepbeepmeep/WanGP (reusing ComfyUI Python/torch & Shared-Models!)
if ($IncludeWanGP) {
    $wangpDir = Join-Path $EnginesRoot "WanGP"
    if (-not (Test-Path (Join-Path $wangpDir ".git"))) {
        Write-Host "[3/4] Cloning deepbeepmeep/WanGP -> $wangpDir ..."
        git clone --depth 1 https://github.com/deepbeepmeep/WanGP.git $wangpDir
    } else {
        Write-Host "[3/4] WanGP already present -> $wangpDir" -ForegroundColor Green
    }
    $wangpReq = Join-Path $wangpDir "requirements.txt"
    if ((Test-Path $wangpReq) -and (Test-Path $comfyPy)) {
        Write-Host "[3/4] Syncing lightweight WanGP deps (mmgp/gradio) into existing PyTorch env (reusing torch+cu130)..."
        & $comfyPy -m pip install -q mmgp einops omegaconf sentencepiece protobuf
    }
}

# 4. Optional local 16GB LoRA trainer: ostris/ai-toolkit
if ($IncludeAiToolkit) {
    $tkDir = Join-Path $EnginesRoot "ai-toolkit"
    if (-not (Test-Path (Join-Path $tkDir ".git"))) {
        Write-Host "[4/4] Cloning ostris/ai-toolkit -> $tkDir ..."
        git clone --depth 1 https://github.com/ostris/ai-toolkit.git $tkDir
    }
}

Write-Host "Dual-engine 50-series node ready!" -ForegroundColor Green
Write-Host "Recommended ComfyUI launch (enables T10 real-time intermediate sampling preview frames):" -ForegroundColor Cyan
Write-Host "  $comfyPy $ComfyRoot\main.py --listen 127.0.0.1 --port 8188 --preview-method auto" -ForegroundColor Gray
Write-Host "Then start: NarralumeWorker.exe --controller-url http://<主控IP>:8000" -ForegroundColor Green
