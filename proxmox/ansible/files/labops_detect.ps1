# LabOps Detection Pack guest helper. Two entry points, each returning a hashtable the playbook base64s
# into $Ansible.Result. Holds no secrets. The pack itself is staged to $InstallRoot by win_copy first.
#
# The run path imports the module and calls its functions DIRECTLY -- it does NOT shell out to the on-disk
# labops-detect.ps1 CLI shim, which Sophos tends to convict by name. Before importing, it self-heals: if the
# module is missing (quarantined), it restores the pack from the on-disk backup ($InstallRoot\.pack-backup)
# created at install time. Attack-chain runs are process-isolated inside the pack (each step = its own child).
$InstallRoot = Join-Path $env:ProgramData 'LabOpsDetect'
$BackupRoot  = Join-Path $InstallRoot '.pack-backup'
$Psd1        = Join-Path $InstallRoot 'LabOpsDetect/LabOpsDetect.psd1'

# Copy the staged pack into the backup dir so a later quarantine can be self-healed without a redeploy.
function Update-LabOpsBackup {
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot 'LabOpsDetect'))) { return }
        if (Test-Path -LiteralPath $BackupRoot) { Remove-Item -LiteralPath $BackupRoot -Recurse -Force -ErrorAction SilentlyContinue }
        New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
        foreach ($item in @('manifest.json','labops-detect.ps1','LabOpsDetect')) {
            $src = Join-Path $InstallRoot $item
            if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $BackupRoot -Recurse -Force -ErrorAction SilentlyContinue }
        }
    } catch {}
}

# Restore any missing pack files from the backup (cross-process self-heal; no module needed). Returns count.
function Restore-LabOpsFromBackup {
    $n = 0
    if (-not (Test-Path -LiteralPath $BackupRoot)) { return 0 }
    foreach ($f in Get-ChildItem -LiteralPath $BackupRoot -Recurse -File -ErrorAction SilentlyContinue) {
        $rel = $f.FullName.Substring($BackupRoot.Length).TrimStart('\','/')
        $dst = Join-Path $InstallRoot $rel
        if (Test-Path -LiteralPath $dst) { continue }
        try { $dd = Split-Path $dst -Parent; if (-not (Test-Path -LiteralPath $dd)) { New-Item -ItemType Directory -Force -Path $dd | Out-Null }; Copy-Item -LiteralPath $f.FullName -Destination $dst -Force; $n++ } catch {}
    }
    return $n
}

function Import-LabOpsModuleHealed {
    $healed = 0
    if (-not (Test-Path -LiteralPath $Psd1)) { $healed = Restore-LabOpsFromBackup }
    if (-not (Test-Path -LiteralPath $Psd1)) { return @{ ok = $false; healed = $healed } }
    Import-Module $Psd1 -Force
    return @{ ok = $true; healed = $healed }
}

function Invoke-LabOpsDetectInstall {
    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path -LiteralPath $Psd1)) { return @{ status = 'missing'; installRoot = $InstallRoot } }
    Import-Module $Psd1 -Force
    Update-LabOpsBackup   # refresh the self-heal backup on every (re)install
    $v = Get-LabOpsDetectVersion
    return @{ status = 'installed'; installRoot = $InstallRoot; packVersion = $v.packVersion;
        schemaVersion = $v.schemaVersion; scenarioCount = $v.scenarioCount; chainCount = $v.chainCount;
        chainIsolation = $v.chainIsolation }
}

# Run one verb of the pack and return its JSON as evidence. $Verb in list|run|status|cleanup|version.
# For 'run': $ScenarioId selects one scenario (or 'all'); or $ChainId runs an attack chain (process-isolated,
# one runId) -- with $Step to run a single 1-based chain step, or $FromStep to resume from one. $TestLabAck
# must be $true for a real run.
function Invoke-LabOpsDetectJob {
    param(
        [ValidateSet('list','categories','chains','run','status','cleanup','version')] [string] $Verb = 'list',
        [string] $ScenarioId = 'all',
        [string] $RunId = '',
        [string] $ChainId = '',
        [int]    $Step = 0,
        [int]    $FromStep = 0,
        [bool]   $TestLabAck = $false,
        [bool]   $All = $false
    )
    $ErrorActionPreference = 'Stop'
    $imp = Import-LabOpsModuleHealed
    if (-not $imp.ok) { return @{ status = 'module-missing'; installRoot = $InstallRoot; selfHealRestored = $imp.healed } }
    try {
        switch ($Verb) {
            'version'    { $res = Get-LabOpsDetectVersion }
            'list'       { $res = Get-LabOpsDetectCatalog }
            'categories' { $res = Get-LabOpsDetectCategories }
            'chains'     { $res = if ($ChainId) { Get-LabOpsDetectChains -Id $ChainId } else { Get-LabOpsDetectChains } }
            'status'     { $res = if ($RunId) { Get-LabOpsDetectStatus -RunId $RunId } else { Get-LabOpsDetectStatus } }
            'cleanup'    { $res = if ($All) { Clear-LabOpsDetect -All } elseif ($RunId) { Clear-LabOpsDetect -RunId $RunId } else { Clear-LabOpsDetect } }
            'run' {
                if ($ChainId) {
                    $p = @{ Chain = $ChainId }
                    if ($RunId)        { $p.RunId = $RunId }
                    if ($TestLabAck)   { $p.TestLabAck = $true }
                    if ($Step -gt 0)   { $p.Step = $Step }
                    if ($FromStep -gt 0) { $p.FromStep = $FromStep }
                    $res = Invoke-LabOpsDetectChain @p
                } else {
                    $p = @{ Id = $ScenarioId }
                    if ($RunId)      { $p.RunId = $RunId }
                    if ($TestLabAck) { $p.TestLabAck = $true }
                    $res = Invoke-LabOpsDetect @p
                }
            }
        }
        $json = ($res | ConvertTo-Json -Depth 10 -Compress)
        return @{ status = 'ok'; verb = $Verb; selfHealed = ([bool]$imp.healed); result = $json }
    } catch {
        return @{ status = 'error'; verb = $Verb; error = $_.Exception.Message }
    }
}
