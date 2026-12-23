@echo off
cd /d "%~dp0"
powershell -NoProfile -File deployment\windows\setup.ps1 -InstallFFmpeg
pause
