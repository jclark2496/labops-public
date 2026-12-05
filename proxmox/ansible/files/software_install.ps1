# Take an installer (downloaded over https, or already copied here by LabOps), check its SHA-256 when there is one,
# run it and report the exit code.
# The values arrive as parameters, never as text that is run. The report is one object: status, exitCode, reason.
# 0 means installed and 3010 means installed with a restart needed. LabOps does not restart the machine.
param([string]$Url, [string]$Sha256, [string]$Kind, [string]$InstallArgs, [string]$StagedFile)
$ErrorActionPreference = 'Stop'
function New-InstallReport([string]$Status, $ExitCode, [string]$Reason) {
  $report = [ordered]@{ status = $Status }
  if ($null -ne $ExitCode) { $report.exitCode = [int64]$ExitCode }
  if ($Reason) { $report.reason = $Reason }
  return $report
}
function Invoke-LabOpsInstall {
  param([string]$Url, [string]$Sha256, [string]$Kind, [string]$InstallArgs, [string]$StagedFile)
  # A web address may come with no checksum. A file LabOps copied here always has one.
  $hashOk = [string]::IsNullOrEmpty($Sha256) -or $Sha256 -match '^[0-9a-fA-F]{64}$'
  $sourceOk = if ($StagedFile) { (-not $Url) -and (-not [string]::IsNullOrEmpty($Sha256)) } else { $Url -match '^https://' }
  if (-not $sourceOk -or -not $hashOk -or @('msi', 'exe', 'ps1') -notcontains $Kind) {
    return New-InstallReport 'failed' $null 'unsupported'
  }
  $root = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'LabOps\installers'
  if ($StagedFile) {
    # Only LabOps' own folder is accepted, and it is removed afterwards whatever happens.
    $full = [IO.Path]::GetFullPath($StagedFile)
    if (-not $full.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -or $full -notmatch ('\\installer\.' + $Kind + '$')) { return New-InstallReport 'failed' $null 'unsupported' }
    $staging = Split-Path -Parent $full
  } else {
    $staging = Join-Path $root ([guid]::NewGuid().ToString('N'))
  }
  try {
    if ($StagedFile) {
      $file = $full
      if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return New-InstallReport 'failed' $null 'download' }
    } else {
      New-Item -ItemType Directory -Path $staging -Force | Out-Null
      $file = Join-Path $staging ('installer.' + $Kind)
      try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $Url -OutFile $file -UseBasicParsing -TimeoutSec 900
      } catch { return New-InstallReport 'failed' $null 'download' }
    }
    if ($Sha256) {
      $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
      if ($actual -ne $Sha256.ToLowerInvariant()) { return New-InstallReport 'failed' $null 'checksum' }
    }
    $process = $null
    try {
      if ($Kind -eq 'msi') {
        $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList @('/i', ('"{0}"' -f $file), '/qn', '/norestart') -Wait -PassThru -WindowStyle Hidden
      } elseif ($Kind -eq 'exe') {
        if ($InstallArgs) { $process = Start-Process -FilePath $file -ArgumentList $InstallArgs -Wait -PassThru -WindowStyle Hidden }
        else { $process = Start-Process -FilePath $file -Wait -PassThru -WindowStyle Hidden }
      } else {
        $line = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" {1}' -f $file, $InstallArgs
        $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $line.Trim() -Wait -PassThru -WindowStyle Hidden
      }
    } catch { return New-InstallReport 'failed' $null 'start' }
    $code = [int]$process.ExitCode
    if ($code -eq 0) { return New-InstallReport 'installed' 0 '' }
    if ($code -eq 3010) { return New-InstallReport 'reboot-required' 3010 '' }
    return New-InstallReport 'failed' $code 'exit-code'
  } catch {
    return New-InstallReport 'failed' $null 'start'
  } finally {
    try { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  }
}
