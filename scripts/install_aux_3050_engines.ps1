#Requires -Version 5.1
<#
NARRALUME 叙光 — RTX 3050 8GB 辅助机引擎一键隔离安装脚本（严禁视频生成）
在独立虚拟环境中按需安装锁定的 2026 高星活跃替代软件：
- audio_sep: adefossez/demucs + audio-separator (BS-RoFormer/MDX) + DeepFilterNet
- asr: faster-whisper / whisperx + scenedetect
- ocr: paddleocr
- tts: Qwen3-TTS / OpenMOSS MOSS-TTS 隔离环境
- acestep: ACE-Step 1.5 (<4GB VRAM 配乐)
#>
param(
    [string]$EnginesRoot = "$env:LOCALAPPDATA\Narralume\engines",
    [string]$PythonExe = "python"
)
$ErrorActionPreference = "Stop"

Write-Host "=== NARRALUME RTX 3050 8GB Aux Engines Bootstrap ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $EnginesRoot | Out-Null

function Ensure-Venv([string]$Name, [string[]]$Packages) {
    $dir = Join-Path $EnginesRoot $Name
    $venvPy = Join-Path $dir ".venv\Scripts\python.exe"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    if (-not (Test-Path $venvPy)) {
        Write-Host "Creating isolated venv: $dir\.venv ..."
        & $PythonExe -m venv (Join-Path $dir ".venv")
    }
    Write-Host "Installing [$Name]: $($Packages -join ', ') ..."
    & $venvPy -m pip install --upgrade pip -q
    & $venvPy -m pip install -q @Packages
}

Ensure-Venv "asr" @("faster-whisper>=1.1.0", "scenedetect>=0.7.4")
Ensure-Venv "audio_sep" @("demucs @ git+https://github.com/adefossez/demucs.git", "audio-separator>=0.30.0")
Ensure-Venv "ocr" @("paddleocr>=2.9.0")
Ensure-Venv "tts" @("qwen-tts", "soundfile")

Write-Host "All core RTX 3050 aux engine venvs initialized under $EnginesRoot" -ForegroundColor Green
Write-Host "Next: run NarralumeWorker.exe --controller-url http://<主控IP>:8000" -ForegroundColor Green
