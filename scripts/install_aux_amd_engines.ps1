#Requires -Version 5.1
<#
NARRALUME 叙光 — AMD RX 6700 10GB / RX 6600 8GB 辅助机一键引擎部署脚本（Windows AMF + Vulkan）
职责：
1. 校验本机 AMD 显卡与 FFmpeg AMF 硬件编码器（h264_amf / hevc_amf）可用性；
2. 安装/检查 Vulkan 原生 AI 补帧 (rife-ncnn-vulkan) 与开源 Vulkan 超分 (upscayl-bin)；
3. 安装隔离环境 pyscenedetect（参考剧批量切镜解码）；
4. 严格禁止视频生成模型，绝不折腾 Windows ROCm。
#>
param(
    [string]$EnginesRoot = "$env:LOCALAPPDATA\Narralume\engines",
    [string]$PythonExe = "python",
    [switch]$DownloadVulkanBinaries
)
$ErrorActionPreference = "Stop"

Write-Host "=== NARRALUME AMD RX 6700/6600 Aux Engines Setup (AMF + Vulkan) ===" -ForegroundColor Cyan
$vulkanDir = Join-Path $EnginesRoot "vulkan"
New-Item -ItemType Directory -Force -Path $EnginesRoot, $vulkanDir | Out-Null

# 1. Verify discrete AMD GPU via Windows registry (64-bit VRAM)
$amdGpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "AMD|Radeon" }
if ($amdGpus) {
    foreach ($g in $amdGpus) {
        Write-Host "[GPU] Detected: $($g.Name) | Driver=$($g.DriverVersion)" -ForegroundColor Green
    }
} else {
    Write-Host "[WARN] 未检测到 AMD Radeon 显卡（如在非 A 卡机器上预装可忽略）" -ForegroundColor Yellow
}

# 2. Verify FFmpeg + AMD AMF hardware encoder (h264_amf / hevc_amf)
$ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
if (-not $ffmpeg) {
    $cand = @(
        (Join-Path $EnginesRoot "ffmpeg\ffmpeg.exe"),
        "C:\Program Files\Shotcut\ffmpeg.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    $ffmpeg = $cand
}
if ($ffmpeg) {
    $enc = & $ffmpeg -hide_banner -encoders 2>&1 | Out-String
    $hasH264 = $enc -match "h264_amf"
    $hasHevc = $enc -match "hevc_amf"
    Write-Host "[FFMPEG] $ffmpeg | h264_amf=$hasH264 | hevc_amf=$hasHevc" -ForegroundColor Green
} else {
    Write-Host "[HINT] 未找到系统 ffmpeg，可用 winget install Gyan.FFmpeg 安装完整含 AMF 编码器的版本。" -ForegroundColor Yellow
}

# 3. Install isolated scenedetect venv for fast reference-video shot splitting
$sdDir = Join-Path $EnginesRoot "scenedetect"
$sdPy = Join-Path $sdDir ".venv\Scripts\python.exe"
if (-not (Test-Path $sdPy)) {
    Write-Host "[INSTALL] Creating isolated venv [scenedetect] ..."
    & $PythonExe -m venv (Join-Path $sdDir ".venv")
    & $sdPy -m pip install --upgrade pip -q
    & $sdPy -m pip install -q "scenedetect[opencv]>=0.7.4"
} else {
    Write-Host "[SKIP] scenedetect venv already exists." -ForegroundColor Green
}

# 4. Check/Download native Vulkan binaries (rife-ncnn-vulkan + upscayl-bin)
$rifeExe = Join-Path $vulkanDir "rife-ncnn-vulkan.exe"
$upscaylExe = Join-Path $vulkanDir "upscayl-bin.exe"

if ($DownloadVulkanBinaries) {
    if (-not (Test-Path $rifeExe)) {
        try {
            Write-Host "[DOWNLOAD] Fetching latest nihui/rife-ncnn-vulkan Windows release..."
            $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/nihui/rife-ncnn-vulkan/releases/latest" -Headers @{"User-Agent"="narralume-amd-setup"}
            $asset = $rel.assets | Where-Object { $_.name -match "windows\.zip$" } | Select-Object -First 1
            if ($asset) {
                $zip = Join-Path $env:TEMP $asset.name
                Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
                $ext = Join-Path $env:TEMP "rife_vk_extract"
                Remove-Item -Recurse -Force $ext -ErrorAction SilentlyContinue
                Expand-Archive -Path $zip -DestinationPath $ext -Force
                $found = Get-ChildItem $ext -Recurse -Filter "rife-ncnn-vulkan.exe" | Select-Object -First 1
                if ($found) {
                    Copy-Item -Path (Join-Path $found.DirectoryName "*") -Destination $vulkanDir -Recurse -Force
                    Write-Host "[OK] Installed rife-ncnn-vulkan -> $rifeExe" -ForegroundColor Green
                }
            }
        } catch {
            Write-Host "[WARN] 自动下载 rife-ncnn-vulkan 失败：$($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
    if (-not (Test-Path $upscaylExe)) {
        try {
            Write-Host "[DOWNLOAD] Fetching latest upscayl/upscayl-ncnn Windows release..."
            $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/upscayl/upscayl-ncnn/releases/latest" -Headers @{"User-Agent"="narralume-amd-setup"}
            $asset = $rel.assets | Where-Object { $_.name -match "windows.*\.zip$" } | Select-Object -First 1
            if ($asset) {
                $zip = Join-Path $env:TEMP $asset.name
                Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
                $ext = Join-Path $env:TEMP "upscayl_vk_extract"
                Remove-Item -Recurse -Force $ext -ErrorAction SilentlyContinue
                Expand-Archive -Path $zip -DestinationPath $ext -Force
                $found = Get-ChildItem $ext -Recurse -Filter "upscayl-bin.exe" | Select-Object -First 1
                if ($found) {
                    Copy-Item -Path (Join-Path $found.DirectoryName "*") -Destination $vulkanDir -Recurse -Force
                    Write-Host "[OK] Installed upscayl-bin -> $upscaylExe" -ForegroundColor Green
                }
            }
        } catch {
            Write-Host "[WARN] 自动下载 upscayl-bin 失败：$($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

Write-Host "=== Summary ===" -ForegroundColor Cyan
Write-Host "  rife-ncnn-vulkan: $(Test-Path $rifeExe) ($rifeExe)"
Write-Host "  upscayl-bin     : $(Test-Path $upscaylExe) ($upscaylExe)"
Write-Host "AMD RX 6700/6600 aux engine setup complete. Start NarralumeWorker.exe to auto-register into aux_amd pool." -ForegroundColor Green
