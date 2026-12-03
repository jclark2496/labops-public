#requires -Version 5.1
<#
  Idempotent installer for the LabOps Detection Pack. Copies the pack's runtime files to a stable
  install root (default C:\ProgramData\LabOpsDetect) and verifies the module loads. Holds no secrets and
  runs nothing on the host beyond importing the module to read its version. Emits a JSON evidence object.

  Usage:
    .\install.ps1 -Source <dir>            # install/update from a staged copy, verify, report
    .\install.ps1 -Source <dir> -Verify    # verify only (no copy)
#>
[CmdletBinding()]
param(
    [string] $Source = $PSScriptRoot,
    [string] $Dest = (Join-Path $env:ProgramData 'LabOpsDetect'),
    [switch] $Verify
)
$ErrorActionPreference = 'Stop'
function Copy-PackItem([string] $Rel) {
    $src = Join-Path $Source $Rel
    if (-not (Test-Path -LiteralPath $src)) { throw "missing pack item: $Rel" }
    $dst = Join-Path $Dest $Rel
    $dstDir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dstDir)) { New-Item -ItemType Directory -Force -Path $dstDir | Out-Null }
    Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
}
$changed = $false
if (-not $Verify) {
    New-Item -ItemType Directory -Force -Path $Dest | Out-Null
    foreach ($item in @('manifest.json', 'labops-detect.ps1', 'README.md', 'LabOpsDetect')) {
        if (Test-Path -LiteralPath (Join-Path $Source $item)) { Copy-PackItem $item; $changed = $true }
    }
}
Import-Module (Join-Path $Dest 'LabOpsDetect/LabOpsDetect.psd1') -Force
$v = Get-LabOpsDetectVersion
$report = [ordered]@{
    status        = if ($Verify) { 'verified' } elseif ($changed) { 'installed' } else { 'unchanged' }
    installRoot   = $Dest
    packVersion   = $v.packVersion
    schemaVersion = $v.schemaVersion
    scenarioCount = $v.scenarioCount
}
# Match the repo's guest-evidence convention: compact JSON for the caller to parse.
Write-Output (ConvertTo-Json -Compress -InputObject $report)
