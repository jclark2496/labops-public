#requires -Version 5.1
# Thin CLI shim: labops-detect <list|categories|chains|run|status|cleanup|version> [options]. run -Chain <id> runs an attack chain. JSON on stdout for every verb.
[CmdletBinding()]
param(
    [Parameter(Position=0)] [ValidateSet('list','categories','chains','run','status','cleanup','version')] [string] $Verb = 'list',
    [string] $Id = 'all',
    [string] $Category,
    [string] $Phase,
    [string] $RunId,
    [string] $Chain,
    [switch] $DryRun,
    [switch] $TestLabAck,
    [switch] $All,
    [int]    $Depth = 8
)
Import-Module (Join-Path $PSScriptRoot 'LabOpsDetect/LabOpsDetect.psd1') -Force
try {
    $out = switch ($Verb) {
        'list'       { Get-LabOpsDetectCatalog }
        'categories' { Get-LabOpsDetectCategories }
        'chains'     { if ($Chain) { Get-LabOpsDetectChains -Id $Chain } else { Get-LabOpsDetectChains } }
        'version' { Get-LabOpsDetectVersion }
        'status'  { if ($RunId) { Get-LabOpsDetectStatus -RunId $RunId } else { Get-LabOpsDetectStatus } }
        'cleanup' { if ($All) { Clear-LabOpsDetect -All } elseif ($RunId) { Clear-LabOpsDetect -RunId $RunId } else { Clear-LabOpsDetect } }
        'run'     {
            $p = @{ Id = $Id }
            if ($Category)   { $p.Category = $Category }
            if ($Phase)      { $p.Phase = $Phase }
            if ($RunId)      { $p.RunId = $RunId }
            if ($Chain)      { $p.Chain = $Chain }
            if ($DryRun)     { $p.DryRun = $true }
            if ($TestLabAck) { $p.TestLabAck = $true }
            Invoke-LabOpsDetect @p
        }
    }
    $out | ConvertTo-Json -Depth $Depth
    exit 0
} catch {
    [pscustomobject]@{ error = $_.Exception.Message; verb = $Verb } | ConvertTo-Json -Depth 4
    exit 1
}
