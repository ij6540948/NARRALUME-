#Requires -Version 5.1
# 叙光 NARRALUME — 一键推送到您的 GitHub 私有仓库
param(
  [string]$RepoUrl
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

if (-not $RepoUrl) {
  $RepoUrl = Read-Host "请粘贴您新建的空 GitHub 仓库地址（例如 https://github.com/你的用户名/narralume.git）"
}
if (-not $RepoUrl) {
  Write-Error "未输入仓库地址，已取消。"
  exit 1
}

$existing = git remote 2>$null
if ($existing -contains "origin") {
  git remote set-url origin $RepoUrl
} else {
  git remote add origin $RepoUrl
}

git branch -M main
Write-Host "正在推送叙光全云端工程种子仓库到 $RepoUrl ..."
git push -u origin main
Write-Host "`n推送成功！下一步请打开 Antigravity -> New Project -> Remote -> From GitHub repo 选中该仓库即可全云端自动施工。"
