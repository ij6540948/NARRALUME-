#Requires -Version 5.1
<#
NARRALUME 叙光 — RTX 3050 8GB 辅助机全套引擎按需隔离安装脚本（严禁视频生成）
铁律：先检查每个隔离环境是否已存在，已存在跳过不重复下载！
覆盖全部辅助引擎：
- asr: faster-whisper + whisperx + scenedetect
- audio_sep: adefossez/demucs + audio-separator (BS-RoFormer/MDX) + DeepFilterNet
- ocr: paddleocr
- tts: Qwen3-TTS
- moss_tts: OpenMOSS/MOSS-TTS
- acestep: ACE-Step 1.5 (<4GB VRAM 配乐)
- mmaudio: hkchengrex/MMAudio (视频同步音效)
- musetalk: TMElyralab/MuseTalk (人物口型同步)
#>
param(
    [string]$EnginesRoot = "$env:LOCALAPPDATA\Narralume\engines",
    [string]$PythonExe = "python",
    [switch]$AllOptional
)
$ErrorActionPreference = "Stop"

Write-Host "=== NARRALUME RTX 3050 8GB Full Aux Engines Bootstrap ===" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $EnginesRoot | Out-Null

function Ensure-Venv([string]$Name, [string[]]$Packages) {
    $dir = Join-Path $EnginesRoot $Name
    $venvPy = Join-Path $dir ".venv\Scripts\python.exe"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    if (Test-Path $venvPy) {
        Write-Host "[SKIP] Isolated venv already exists: $Name" -ForegroundColor Green
        return
    }
    Write-Host "[INSTALL] Creating isolated venv [$Name]: $($Packages -join ', ') ..."
    & $PythonExe -m venv (Join-Path $dir ".venv")
    & $venvPy -m pip install --upgrade pip -q
    & $venvPy -m pip install -q @Packages
}

Ensure-Venv "asr" @("faster-whisper>=1.1.0", "scenedetect>=0.7.4")
Ensure-Venv "audio_sep" @("demucs @ git+https://github.com/adefossez/demucs.git", "audio-separator>=0.30.0")
Ensure-Venv "ocr" @("paddleocr>=2.9.0")
Ensure-Venv "tts" @("qwen-tts", "soundfile")

if ($AllOptional) {
    $repos = @(
        @{ Name = "moss_tts"; Url = "https://github.com/OpenMOSS/MOSS-TTS.git" },
        @{ Name = "acestep"; Url = "https://github.com/ACE-Music/ACE-Step-1.5.git" },
        @{ Name = "mmaudio"; Url = "https://github.com/hkchengrex/MMAudio.git" },
        @{ Name = "musetalk"; Url = "https://github.com/TMElyralab/MuseTalk.git" }
    )
    foreach ($r in $repos) {
        $dest = Join-Path $EnginesRoot $r.Name
        if (-not (Test-Path (Join-Path $dest ".git"))) {
            Write-Host "[CLONE] $($r.Name) -> $dest ..."
            git clone --depth 1 $r.Url $dest
        } else {
            Write-Host "[SKIP] Repo already exists: $($r.Name)" -ForegroundColor Green
        }
    }
}

Write-Host "RTX 3050 aux engine setup complete under $EnginesRoot" -ForegroundColor Green
