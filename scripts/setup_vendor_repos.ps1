#Requires -Version 5.1
# 按 locks/vendor-commits.json 的提交号取上游源码（只读锁定，不改上游，不自动升级）
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
$lock = Get-Content locks/vendor-commits.json -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($p in $lock.PSObject.Properties) {
  $dest = "vendor/$($p.Name)"
  if (-not (Test-Path "$dest/.git")) { git init -q $dest }
  git -C $dest config remote.origin.url $p.Value.url
  $filter = @()
  if ($p.Value.paths) {  # 大仓库只取用到的目录
    git -C $dest sparse-checkout set $p.Value.paths
    $filter = @("--filter=blob:none")
  }
  git -C $dest fetch -q --depth 1 $filter origin $p.Value.commit
  if ($LASTEXITCODE -ne 0) { throw "fetch $($p.Name) failed" }
  git -C $dest checkout -q --detach FETCH_HEAD
  if ($LASTEXITCODE -ne 0) { throw "checkout $($p.Name) failed" }
  Write-Host "[VENDOR] $($p.Name) @ $(git -C $dest rev-parse HEAD)"
}
