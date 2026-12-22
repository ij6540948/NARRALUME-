param(
 [Parameter(Mandatory=$true)][string]$ProjectRoot,
 [Parameter(Mandatory=$true)][string]$TrustedOriginalBaseline,
 [Parameter(Mandatory=$true)][string]$OriginalState,
 [Parameter(Mandatory=$true)][string]$Approval,
 [Parameter(Mandatory=$true)][string]$Report
)
$ErrorActionPreference = 'Stop'
$plan = Join-Path $TrustedOriginalBaseline 'tools/planctl.py'
if (!(Test-Path -LiteralPath $plan)) { throw 'Trusted baseline missing' }
& python $plan --state $OriginalState verify-release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& python (Join-Path $PSScriptRoot 'reuse_gate.py') release --root $ProjectRoot --approval $Approval --report $Report
exit $LASTEXITCODE
