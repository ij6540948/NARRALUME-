param([Parameter(Mandatory=$true)][string]$Controller,[Parameter(Mandatory=$true)][string]$TokenFile,[Parameter(Mandatory=$true)][string]$Config,[string]$Node=$env:COMPUTERNAME)
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
if (-not (Test-Path .\.venv\Scripts\python.exe)) {throw "Run setup.ps1 first."}
& .\.venv\Scripts\python.exe -m services.worker --controller $Controller --token-file $TokenFile --config $Config --id $Node
