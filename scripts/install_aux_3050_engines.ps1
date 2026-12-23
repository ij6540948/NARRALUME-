#Requires -Version 5.1
<#
NARRALUME 叙光 — RTX 3050 8GB 辅助机全套引擎按需隔离安装脚本（严禁视频生成）
铁律：
1. 先检查每个隔离环境是否已存在，已存在跳过不重复下载；
2. 每个引擎（含 -AllOptional）都真正创建隔离 .venv 并安装完整依赖，绝不止做 git clone！
覆盖全部辅助引擎：
- asr: faster-whisper + whisperx + scenedetect
- audio_sep: adefossez/demucs + audio-separator (BS-RoFormer/MDX) + DeepFilterNet
- ocr: paddleocr + paddlepaddle
- tts: Qwen3-TTS (qwen-tts + soundfile + torch)
- moss_tts: OpenMOSS/MOSS-TTS (含隔离 .venv + 依赖安装)
- acestep: ACE-Step 1.5 (<4GB VRAM 配乐，含隔离 .venv + -e .)
- mmaudio: hkchengrex/MMAudio (视频同步音效，含隔离 .venv + -e .)
- musetalk: TMElyralab/MuseTalk (人物口型同步，含隔离 .venv + requirements.txt)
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
        return $venvPy
    }
    Write-Host "[INSTALL] Creating isolated venv [$Name]: $($Packages -join ', ') ..."
    & $PythonExe -m venv (Join-Path $dir ".venv")
    & $venvPy -m pip install --upgrade pip -q
    if ($Packages.Count -gt 0) {
        & $venvPy -m pip install -q @Packages
    }
    return $venvPy
}

function Ensure-RepoVenv([string]$Name, [string]$Url, [string[]]$ExtraPkgs = @()) {
    $dest = Join-Path $EnginesRoot $Name
    if (-not (Test-Path (Join-Path $dest ".git"))) {
        Write-Host "[CLONE] $Name -> $dest ..."
        git clone --depth 1 $Url $dest
    } else {
        Write-Host "[SKIP] Repo already exists: $Name" -ForegroundColor Green
    }
    $venvPy = Join-Path $dest ".venv\Scripts\python.exe"
    if (Test-Path $venvPy) {
        Write-Host "[SKIP] Repo venv already exists: $Name" -ForegroundColor Green
        return
    }
    Write-Host "[INSTALL] Building isolated venv & installing dependencies for [$Name] ..."
    & $PythonExe -m venv (Join-Path $dest ".venv")
    & $venvPy -m pip install --upgrade pip -q
    if ($ExtraPkgs.Count -gt 0) {
        & $venvPy -m pip install -q @ExtraPkgs
    }
    $req = Join-Path $dest "requirements.txt"
    $pyproj = Join-Path $dest "pyproject.toml"
    if (Test-Path $req) {
        & $venvPy -m pip install -q -r $req
    } elseif (Test-Path $pyproj) {
        & $venvPy -m pip install -q -e $dest
    }
}

Ensure-Venv "asr" @("faster-whisper>=1.1.0", "scenedetect>=0.7.4") | Out-Null
Ensure-Venv "audio_sep" @("demucs @ git+https://github.com/adefossez/demucs.git", "audio-separator>=0.30.0", "deepfilternet>=0.5.6") | Out-Null
Ensure-Venv "ocr" @("paddlepaddle>=2.6.0", "paddleocr>=2.9.0") | Out-Null
Ensure-Venv "tts" @("qwen-tts", "soundfile") | Out-Null

if ($AllOptional) {
    Ensure-RepoVenv "moss_tts" "https://github.com/OpenMOSS/MOSS-TTS.git" @("soundfile")
    Ensure-RepoVenv "acestep" "https://github.com/ACE-Music/ACE-Step-1.5.git" @("soundfile")
    Ensure-RepoVenv "mmaudio" "https://github.com/hkchengrex/MMAudio.git" @("soundfile")
    Ensure-RepoVenv "musetalk" "https://github.com/TMElyralab/MuseTalk.git" @("pyyaml")
}

Write-Host "RTX 3050 aux engine setup complete under $EnginesRoot" -ForegroundColor Green
