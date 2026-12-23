# Read-only Windows machine inventory. No installations, firewall edits, network scans, credentials or connection attempts.
param([string]$OutputFile = ".\filmforge-inventory.json")
$ErrorActionPreference = "Stop"
$os = Get-CimInstance Win32_OperatingSystem
$sys = Get-CimInstance Win32_ComputerSystem
$cpu = @(Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors)
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,FileSystem,Size,FreeSpace)
$physical = @()
try {$physical = @(Get-PhysicalDisk | Select-Object FriendlyName,MediaType,BusType,Size,HealthStatus)} catch {}
$nets=@()
try {$nets=@(Get-NetAdapter -Physical | Select-Object Name,Status,LinkSpeed,InterfaceDescription)} catch {}
$gpu = @()
$nv = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
if ($nv) {
  $gpu = @(& $nv.Source --query-gpu=uuid,name,memory.total,memory.free,driver_version,temperature.gpu,power.draw --format=csv,noheader,nounits)
}
$video = @(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,VideoProcessor)
$result = [ordered]@{ schema_version="1"; retrieved_utc=[DateTime]::UtcNow.ToString("o"); machine=$env:COMPUTERNAME; os=@{name=$os.Caption;version=$os.Version;build=$os.BuildNumber;architecture=$os.OSArchitecture}; ram_bytes=$sys.TotalPhysicalMemory; cpus=$cpu;logical_disks=$disks;physical_disks=$physical;net_adapters=$nets;video_adapters=$video;nvidia_smi_raw=$gpu;note="nvidia_smi_raw memory units MiB; unknown AMD VRAM must be separately verified. No IP address discovery or credential collection." }
$json = $result | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText([System.IO.Path]::GetFullPath($OutputFile),$json,(New-Object System.Text.UTF8Encoding($false)))
Write-Output $json
