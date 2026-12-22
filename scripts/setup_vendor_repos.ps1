#Requires -Version 5.1
# NARRALUME · 叙光 — Windows 拉取并锁定高星活跃上游开源源码仓（严禁修改上游源码）
$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$VendorDir = Join-Path $RootDir "vendor"
$LockDir = Join-Path $RootDir "locks"
New-Item -ItemType Directory -Force -Path $VendorDir, $LockDir | Out-Null

$Repos = @(
  @{ Name = "openreel-video";       Url = "https://github.com/Augani/openreel-video.git" },
  @{ Name = "rea-video";            Url = "https://github.com/JuneYaooo/rea-video.git" },
  @{ Name = "hypit";                Url = "https://github.com/hypit-ai/hypit.git" },
  @{ Name = "screenwriting-skills"; Url = "https://github.com/jtydhr88/screenwriting-skills.git" }
)

$Locked = @{}
foreach ($r in $Repos) {
  $dest = Join-Path $VendorDir $r.Name
  if (-not (Test-Path (Join-Path $dest ".git"))) {
    Write-Host "[VENDOR] Cloning $($r.Name) from $($r.Url) ..."
    git clone --depth 1 $r.Url $dest
  } else {
    Write-Host "[VENDOR] Already present: $($r.Name)"
  }
  $sha = (git -C $dest rev-parse HEAD).Trim()
  $Locked[$r.Name] = @{
    url = $r.Url
    commit = $sha
    checkout = "vendor/$($r.Name)"
  }
}

$LockFile = Join-Path $LockDir "vendor-commits.json"
$Locked | ConvertTo-Json -Depth 4 | Set-Content -Path $LockFile -Encoding UTF8
Write-Host "[VENDOR] Locked commits written to $LockFile"
