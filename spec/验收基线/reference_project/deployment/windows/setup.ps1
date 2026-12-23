param([switch]$InstallFFmpeg)
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
if (-not (Get-Command py -ErrorAction SilentlyContinue)) { throw "Install 64-bit Python 3.11+ first." }
py -3 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) {throw "Dependency install failed."}
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue) -or -not (Get-Command ffprobe -ErrorAction SilentlyContinue)) {
 if ($InstallFFmpeg) {winget install --id Gyan.FFmpeg --exact --accept-package-agreements --accept-source-agreements; if ($LASTEXITCODE -ne 0) {throw "FFmpeg installation failed."}; Write-Host "Restart terminal to load FFmpeg PATH."}
 else {throw "Install FFmpeg (with ffprobe, libx264, drawtext) or rerun setup.ps1 -InstallFFmpeg."}
}
Write-Host "Controller/worker Python runtime ready. GPU engines require verified workflows and model weights."
