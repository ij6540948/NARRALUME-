param(
 [Parameter(Mandatory=$true)][string]$ProjectRoot,
 [Parameter(Mandatory=$true)][string]$TrustedOriginalBaseline,
 [Parameter(Mandatory=$true)][string]$OriginalState,
 [Parameter(Mandatory=$true)][string]$Approval,
 [Parameter(Mandatory=$true)][string]$ReuseReport,
 [Parameter(Mandatory=$true)][string]$OverlayEvidence,
 [Parameter(Mandatory=$true)][string]$TrustedPlanDigest,
 [Parameter(Mandatory=$true)][string]$VerifiedCommit,
 [Parameter(Mandatory=$true)][string]$EvidenceRoot,
 [Parameter(Mandatory=$true)][string]$IndependentReceipts,
 [Parameter(Mandatory=$true)][string]$IndependentKeyFile
)
$ErrorActionPreference = 'Stop'
# Run only in an independent verifier that owns a sealed, isolated checkout.
$actualCommit = & git -C $ProjectRoot rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or ([string]$actualCommit).Trim() -ne $VerifiedCommit) { throw 'Candidate checkout mismatch' }
$changes = & git -C $ProjectRoot -c core.fsmonitor=false status --porcelain --untracked-files=all --ignore-submodules=none
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Candidate checkout is not clean; re-test required' }
$overlay = Join-Path $PSScriptRoot 'verify_overlay.py'
& python $overlay
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$reuse = Join-Path (Split-Path $PSScriptRoot -Parent) 'reuse_gate/verify_release.ps1'
& $reuse -ProjectRoot $ProjectRoot -TrustedOriginalBaseline $TrustedOriginalBaseline -OriginalState $OriginalState -Approval $Approval -Report $ReuseReport
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& python $overlay --project $ProjectRoot --evidence $OverlayEvidence --expected-commit $VerifiedCommit
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$root = Split-Path $PSScriptRoot -Parent
& python (Join-Path $root 'specialist/verify_specialist.py')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& python (Join-Path $root 'review/release_guard.py') --plan-digest $TrustedPlanDigest --commit $VerifiedCommit --evidence-root $EvidenceRoot --receipts $IndependentReceipts --key-file $IndependentKeyFile --final
exit $LASTEXITCODE
