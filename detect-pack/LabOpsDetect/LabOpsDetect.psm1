#requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# LabOpsDetect - portable Windows endpoint/AI detection pack.
# Benign test artifacts only. Allowlist-enforced. One file per scenario + single JSON manifest.

$script:ModuleRoot   = $PSScriptRoot
$script:ManifestPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'manifest.json'
$script:Registry     = @{}   # id -> @{ Run = [scriptblock]; Cleanup = [scriptblock] }

function Get-LabOpsDataRoot {
    if ($env:LABOPSDETECT_DATA) { return $env:LABOPSDETECT_DATA }
    if ($env:ProgramData) { return (Join-Path $env:ProgramData 'LabOpsDetect') }
    return (Join-Path ([IO.Path]::GetTempPath()) 'LabOpsDetect')
}

function Get-LabOpsManifest {
    if (-not (Test-Path $script:ManifestPath)) { throw "manifest.json not found at $script:ManifestPath" }
    return Get-Content -Raw -Path $script:ManifestPath | ConvertFrom-Json
}

# Scenario files call this at import time to register themselves.
function Register-LabOpsScenario {
    param(
        [Parameter(Mandatory)] [string] $Id,
        [Parameter(Mandatory)] [scriptblock] $Run,
        [scriptblock] $Cleanup
    )
    $script:Registry[$Id] = @{ Run = $Run; Cleanup = $Cleanup }
}

function Import-LabOpsScenarios {
    $dir = Join-Path $script:ModuleRoot 'scenarios'
    if (-not (Test-Path $dir)) { return }
    foreach ($f in Get-ChildItem -Path $dir -Filter *.ps1 | Sort-Object Name) {
        . $f.FullName
    }
}

function Assert-UrlAllowed {
    param([string] $Url, [object] $Scenario)
    $allowed = @($Scenario.allowlist.urls)
    if ($allowed -notcontains $Url) { throw "URL not in scenario allowlist: $Url" }
}

# Find the active interactive console user (the signed-in desktop session).
function Get-ActiveConsoleUser {
    try {
        $raw = (& query user) 2>$null
        foreach ($line in $raw) {
            if ($line -match '^\s*>?(\S+)\s+\S+\s+\d+\s+Active') { return $Matches[1] }
            if ($line -match '^\s*>?(\S+)\s+(rdp-tcp#\d+|console)\s+\d+\s+Active') { return $Matches[1] }
        }
    } catch {}
    return $null
}

# Parse `query user` output into session rows (user, id, state Active|Disc). Pure, so it is unit-testable.
function ConvertFrom-LabOpsQueryUser {
    param([string[]] $Lines)
    $rows = @()
    foreach ($line in $Lines) {
        if ($line -match '^\s*>?(?<u>\S+)\s+(?:(?<s>\S+)\s+)?(?<id>\d+)\s+(?<st>Active|Disc)\b') {
            $rows += [pscustomobject]@{ user = $Matches['u']; id = [int]$Matches['id']; state = $Matches['st'] }
        }
    }
    return $rows
}
function Get-LabOpsSessions { try { return @(ConvertFrom-LabOpsQueryUser -Lines @((& query user) 2>$null)) } catch { return @() } }

# Self-heal: when the signed-in user's session is Disconnected (RDP closed), reconnect it to the console so
# an interactive desktop exists. tscon needs SYSTEM, so use the "Always signed in" SYSTEM task when it is
# installed, else a one-shot SYSTEM task. Returns the active user name, or $null if it could not.
function Restore-LabOpsConsoleSession {
    $disc = @(Get-LabOpsSessions) | Where-Object { $_.state -eq 'Disc' } | Select-Object -First 1
    if (-not $disc) { return $null }
    $started = $false
    try {
        if (Get-ScheduledTask -TaskName 'LabOpsReturnToConsole' -ErrorAction SilentlyContinue) { Start-ScheduledTask -TaskName 'LabOpsReturnToConsole'; $started = $true }
    } catch {}
    if (-not $started) {
        try {
            & schtasks /Create /TN 'LabOpsConsoleReconnect' /SC ONCE /ST 00:00 /RU SYSTEM /RL HIGHEST /F /TR ("tscon.exe " + $disc.id + " /dest:console") 2>$null | Out-Null
            & schtasks /Run /TN 'LabOpsConsoleReconnect' 2>$null | Out-Null
        } catch {}
    }
    $u = $null
    for ($i = 0; $i -lt 15 -and -not $u; $i++) { Start-Sleep -Seconds 1; $u = Get-ActiveConsoleUser }
    try { & schtasks /Delete /TN 'LabOpsConsoleReconnect' /F 2>$null | Out-Null } catch {}
    return $u
}

# Bridge a command into the interactive session via a single self-deleting ONLOGON scheduled task.
# WinRM/guest-agent run as a service context, so interactive scenarios must hop through here.
function Get-LabOpsBrowseCommand {
    # Returns a self-contained PowerShell snippet (runs inside the interactive scheduled task, which
    # does NOT import this module) that opens a URL in a real browser. It resolves the browser's FULL
    # path at runtime, because Start-Process with a bare exe name uses CreateProcess (PATH-only, and
    # Edge/Chrome are not on PATH) and ShellExecute of a bare URL is unsupported in some task token
    # contexts. Probes Edge then Chrome in their standard install locations, then App Paths, and only
    # falls back to ShellExecute of the URL if no browser exe is found. Portable across Windows VMs.
    param([Parameter(Mandatory)] [string] $Url)
    $tmpl = @'
$u='__URL__'; $c=@("$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe","${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe","$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"); $e=$c | Where-Object { Test-Path $_ } | Select-Object -First 1; if(-not $e){ try { $e=(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe' -ErrorAction Stop).'(default)' } catch {} }; if($e){ Start-Process $e $u } else { Start-Process $u }
'@
    return $tmpl.Replace('__URL__', $Url)
}

function Get-LabOpsBrowserSnippets {
    # Returns @{ Open; Close; ProfileTag }. Open defines $e (browser exe) and $ba (arguments for a LabOps-only
    # profile); Close stops ONLY browser processes started with that profile. Each interactive sim gets its own
    # --user-data-dir, so one sim closing its browser never kills another sim's or the demo user's browsing.
    # Both snippets run inside the interactive scheduled task (which does not import this module).
    param([Parameter(Mandatory)] [string] $TaskName)
    $profileTag = 'LabOpsBrowser_' + ($TaskName -replace '[^A-Za-z0-9_-]', '')
    $open = '$c=@("$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe","${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe","$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"); $e=$c | Where-Object { Test-Path $_ } | Select-Object -First 1; ' +
            '$pd=Join-Path $env:TEMP ''' + $profileTag + '''; New-Item -ItemType Directory -Force -Path $pd | Out-Null; ' +
            '$ba=@(''--user-data-dir='' + $pd, ''--no-first-run'', ''--no-default-browser-check'', ''--new-window'')'
    $close = 'Get-CimInstance Win32_Process -Filter "Name=''msedge.exe'' OR Name=''chrome.exe''" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like ''*' + $profileTag + '*'' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'
    return @{ Open = $open; Close = $close; ProfileTag = $profileTag }
}

function Get-LabOpsOpenUrlCommand {
    # Opens one URL in the sim's own browser profile (falls back to ShellExecute when no browser exe is found).
    param([Parameter(Mandatory)] [string] $Url)
    $u = $Url -replace "'", "''"
    return ('if($e){ Start-Process $e -ArgumentList ($ba + @(''' + $u + ''')) } else { Start-Process ''' + $u + ''' }')
}

function Wait-LabOpsTask {
    # Waits until a scheduled task has started and finished, or the timeout passes, and returns the outcome so
    # the run reports what really happened instead of "started".
    param([Parameter(Mandatory)] [string] $TaskName, [int] $TimeoutSeconds = 600)
    $t0 = Get-Date
    $deadline = $t0.AddSeconds([Math]::Max(5, $TimeoutSeconds))
    $startBy = $t0.AddSeconds(30)
    $seenRunning = $false
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 3
        $row = $null
        try { $row = (& schtasks /Query /TN $TaskName /FO CSV /V /NH 2>$null | Select-Object -First 1) } catch {}
        if (-not $row) { continue }
        $cols = $row.Trim('"') -split '","'
        $status = if ($cols.Count -gt 3) { $cols[3] } else { '' }
        $lastResult = if ($cols.Count -gt 6) { $cols[6] } else { '' }
        if ($status -match 'Running') { $seenRunning = $true; continue }
        if ($seenRunning -or (Get-Date) -gt $startBy) {
            return [pscustomobject]@{ completed = $true; waitedSeconds = [int]((Get-Date) - $t0).TotalSeconds; lastResult = $lastResult; sawRunning = $seenRunning }
        }
    }
    return [pscustomobject]@{ completed = $false; waitedSeconds = [int]((Get-Date) - $t0).TotalSeconds; lastResult = $null; sawRunning = $seenRunning; note = 'still running when the wait ended' }
}

function Invoke-InteractiveOnce {
    param(
        [Parameter(Mandatory)] [string] $InnerCommand,
        [Parameter(Mandatory)] [string] $TaskName,
        [int] $WaitSeconds = 0,
        [switch] $EndOnTimeout,
        [switch] $DryRun
    )
    $user = Get-ActiveConsoleUser
    $reconnected = $false
    if (-not $user -and -not $DryRun) { $user = Restore-LabOpsConsoleSession; if ($user) { $reconnected = $true } }
    $mech = 'scheduled-task(ONLOGON+ondemand,interactive); cleanup via Clear-LabOpsDetect'
    if ($DryRun) { return [pscustomobject]@{ wouldRunAs = $(if ($user) { $user } else { '<active-console-user-at-runtime>' }); taskName = $TaskName; mechanism = $mech } }
    if (-not $user) {
        if (@(Get-LabOpsSessions | Where-Object { $_.state -eq 'Disc' }).Count) { throw 'demo session is disconnected and could not be reconnected to the console - turn on "Always signed in for simulations" (Manage > Windows settings)' }
        throw 'demo not signed in - turn on "Always signed in for simulations" (Manage > Windows settings)'
    }
    # Point the task at a short script file (schtasks /TR is capped at 261 chars). The task runs as the
    # interactive user with a LIMITED token, so it cannot delete a root-folder task or a SYSTEM-owned
    # script file. We therefore do NOT self-delete here; removal is handled by Clear-LabOpsDetect
    # (cleanup verb), which runs in the pack's own (elevated) context and deletes the tasks + script dir.
    $taskDir = Join-Path (Get-LabOpsDataRoot) 'tasks'
    New-Item -ItemType Directory -Force -Path $taskDir | Out-Null
    $scriptPath = Join-Path $taskDir ($TaskName + '.ps1')
    Set-Content -LiteralPath $scriptPath -Value $InnerCommand -Encoding UTF8
    # -ExecutionPolicy Bypass is required: the task runs as the interactive user, whose default
    # execution policy may block an unsigned -File script (powershell would exit 1 without running it).
    $tr = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '"'
    & schtasks /Create /TN $TaskName /SC ONLOGON /RU $user /IT /RL LIMITED /F /TR $tr | Out-Null
    & schtasks /Run /TN $TaskName | Out-Null
    # By default the task is started and left running (short sims). With -WaitSeconds the run waits for the task
    # to finish, so long sims (ai-apps) report their real end and the next sim does not overlap them.
    $wait = $null
    if ($WaitSeconds -gt 0) { $wait = Wait-LabOpsTask -TaskName $TaskName -TimeoutSeconds $WaitSeconds }
    # -EndOnTimeout: a task still running when the wait ends is stopped (schtasks /End) so a hung sim does not linger.
    $ended = $false
    if ($EndOnTimeout -and $wait -and -not $wait.completed) {
        try { & schtasks /End /TN $TaskName 2>&1 | Out-Null; $ended = $true } catch {}
    }
    return [pscustomobject]@{ ranAs = $user; taskName = $TaskName; scriptPath = $scriptPath; mechanism = $mech; reconnectedConsole = $reconnected; wait = $wait; endedOnTimeout = $ended }
}

function Write-LabOpsLedger {
    param([string] $RunId, [object] $Record)
    $root = Join-Path (Get-LabOpsDataRoot) (Join-Path 'runs' $RunId)
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $path = Join-Path $root 'ledger.jsonl'
    ($Record | ConvertTo-Json -Compress -Depth 8) | Add-Content -Path $path -Encoding UTF8
}

# ---------------- public verbs ----------------

function Get-LabOpsDetectCatalog {
    [CmdletBinding()] param()
    $m = Get-LabOpsManifest
    $m.scenarios | ForEach-Object {
        [pscustomobject]@{
            id = $_.id; title = $_.title; lane = $_.lane; category = $_.category; phase = $_.phase; mechanism = $_.mechanism
            requiresInteractive = $_.requiresInteractive; cleanup = $_.cleanup; confidence = $_.confidence
            needs = $_.needs; expect = $_.expect; registered = $script:Registry.ContainsKey($_.id)
        }
    }
}

function Invoke-LabOpsDetect {
    [CmdletBinding()] param(
        [string] $Id = 'all',
        [string] $Category,
        [string] $Phase,
        [string] $RunId = ("run-" + (Get-Date -Format yyyyMMddTHHmmssfffZ)),
        [switch] $DryRun,
        [switch] $TestLabAck,     # required for a real (non-dry) run
        [string] $Chain,          # run an attack chain (ordered steps) instead of a scenario filter
        [int]    $Step = 0,       # chain only: run just this 1-based step (process-isolated)
        [int]    $FromStep = 0    # chain only: resume from this 1-based step
    )
    if ($Chain) {
        $cp = @{ Chain = $Chain; RunId = $RunId }
        if ($DryRun) { $cp.DryRun = $true }; if ($TestLabAck) { $cp.TestLabAck = $true }
        if ($Step -gt 0) { $cp.Step = $Step }; if ($FromStep -gt 0) { $cp.FromStep = $FromStep }
        return Invoke-LabOpsDetectChain @cp
    }
    $m = Get-LabOpsManifest
    $targets = $m.scenarios
    if ($Category)     { $targets = $targets | Where-Object category -eq $Category }
    if ($Id -ne 'all') { $targets = $targets | Where-Object id -eq $Id }
    if ($Phase)        { $targets = $targets | Where-Object phase -eq $Phase }
    if (-not $targets) { throw "no scenarios match id='$Id' category='$Category' phase='$Phase'" }

    if (-not $DryRun -and -not $TestLabAck -and $env:LABOPSDETECT_ALLOW -ne '1') {
        throw 'refused: real runs require -TestLabAck (or env LABOPSDETECT_ALLOW=1). Use -DryRun to preview.'
    }

    $results = foreach ($sc in $targets) {
        $rec = [ordered]@{ id = $sc.id; runId = $RunId; startedUtc = (Get-Date).ToUniversalTime().ToString('o'); status = 'queued'; dryRun = [bool]$DryRun }
        try {
            if (-not $script:Registry.ContainsKey($sc.id)) { throw "scenario not registered: $($sc.id)" }
            $ctx = [pscustomobject]@{ scenario = $sc; runId = $RunId; dryRun = [bool]$DryRun }
            $detail = & $script:Registry[$sc.id].Run $ctx
            $rec.status = if ($DryRun) { 'would-run' } else { 'ran' }
            $rec.detail = $detail
        } catch {
            $rec.status = 'error'; $rec.error = $_.Exception.Message
        }
        $obj = [pscustomobject]$rec
        if (-not $DryRun) { Write-LabOpsLedger -RunId $RunId -Record $obj }
        $obj
    }
    [pscustomobject]@{ runId = $RunId; dryRun = [bool]$DryRun; count = @($results).Count; results = @($results) }
}

# Run exactly ONE registered scenario's action and return its detail (no ledger, no filtering). This is the
# unit a process-isolated chain step runs inside a fresh child powershell, so a conviction kills only that
# child. The test-lab guard still applies to real runs.
function Invoke-LabOpsScenarioOnce {
    [CmdletBinding()] param(
        [Parameter(Mandatory)] [string] $Id,
        [switch] $DryRun,
        [switch] $TestLabAck
    )
    if (-not $DryRun -and -not $TestLabAck -and $env:LABOPSDETECT_ALLOW -ne '1') {
        throw 'refused: real runs require -TestLabAck (or env LABOPSDETECT_ALLOW=1). Use -DryRun to preview.'
    }
    if (-not $script:Registry.ContainsKey($Id)) { throw "scenario not registered: $Id" }
    $m = Get-LabOpsManifest
    $sc = $m.scenarios | Where-Object id -eq $Id | Select-Object -First 1
    if (-not $sc) { throw "scenario not in manifest: $Id" }
    $ctx = [pscustomobject]@{ scenario = $sc; runId = $env:LABOPS_CHAIN_RUN; dryRun = [bool]$DryRun; chain = $null; step = $null }
    & $script:Registry[$Id].Run $ctx
}

function Get-LabOpsDetectStatus {
    [CmdletBinding()] param([string] $RunId)
    $runsRoot = Join-Path (Get-LabOpsDataRoot) 'runs'
    if (-not (Test-Path $runsRoot)) { return [pscustomobject]@{ runs = @() } }
    $dirs = if ($RunId) { Get-ChildItem $runsRoot -Directory | Where-Object Name -eq $RunId } else { Get-ChildItem $runsRoot -Directory }
    $runs = foreach ($d in $dirs) {
        $l = Join-Path $d.FullName 'ledger.jsonl'
        $recs = if (Test-Path $l) { Get-Content $l | ForEach-Object { $_ | ConvertFrom-Json } } else { @() }
        [pscustomobject]@{ runId = $d.Name; records = @($recs); note = 'detected/pending is confirmed in Fusion by LabOps; this ledger reports queued/ran/error locally.' }
    }
    [pscustomobject]@{ runs = @($runs) }
}

function Clear-LabOpsDetect {
    [CmdletBinding()] param([string] $RunId, [switch] $All)
    $m = Get-LabOpsManifest
    $cleaned = foreach ($sc in $m.scenarios) {
        if ($script:Registry.ContainsKey($sc.id) -and $script:Registry[$sc.id].Cleanup) {
            try { & $script:Registry[$sc.id].Cleanup; [pscustomobject]@{ id = $sc.id; cleaned = $true } }
            catch { [pscustomobject]@{ id = $sc.id; cleaned = $false; error = $_.Exception.Message } }
        }
    }
    # Delete per-scenario tasks. schtasks writes to stderr + returns non-zero when a task is absent,
    # which, under this module's $ErrorActionPreference='Stop', would throw and abort cleanup. Guard each.
    foreach ($sc in $m.scenarios) {
        $tn = 'LabOpsDetect_' + $sc.id
        try { & schtasks /Delete /TN $tn /F 2>&1 | Out-Null } catch { }
    }
    $taskDir = Join-Path (Get-LabOpsDataRoot) 'tasks'
    if (Test-Path $taskDir) { Remove-Item $taskDir -Recurse -Force -ErrorAction SilentlyContinue }
    $chainTmp = Join-Path (Get-LabOpsDataRoot) 'chain-tmp'
    if (Test-Path $chainTmp) { Remove-Item $chainTmp -Recurse -Force -ErrorAction SilentlyContinue }
    $runsRoot = Join-Path (Get-LabOpsDataRoot) 'runs'
    if ($All -and (Test-Path $runsRoot)) { Remove-Item $runsRoot -Recurse -Force -ErrorAction SilentlyContinue }
    elseif ($RunId) { $p = Join-Path $runsRoot $RunId; if (Test-Path $p) { Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue } }
    [pscustomobject]@{ scenariosCleaned = @($cleaned); ledgerCleared = [bool]($All -or $RunId) }
}

# ---------------- attack chains (process-isolated) ----------------
# A chain is data (LabOpsDetect/chains/<id>.json): an ordered list of steps, each referencing a pack
# scenario (runs on this host) or a container-lane log variant (sent by LabOps, skipped here), with a
# per-step delay. All steps share one runId, one host, one resolved console user and one tight window so
# Sophos XDR can correlate them into a single case.
#
# Process isolation: each endpoint step runs in its OWN short-lived child powershell (-ExecutionPolicy
# Bypass, importing the module directly -- NOT the on-disk CLI shim). The orchestrator itself only spawns
# children, sleeps and writes the ledger, so it stays innocuous and survives even when Sophos convicts or
# kills a step. A step whose child is terminated / whose files are quarantined is recorded
# 'blocked-by-sophos' (that is a detection) and the chain CONTINUES. Self-heal: the module tree is captured
# at the start and restored before a step if it went missing (quarantined). Cleanup covers every step (each
# is a pack scenario) plus the chain-tmp scratch dir.
$script:ChainMaxStepDelaySec  = 120
$script:ChainMaxTotalDelaySec = 480   # stays well inside the 13-minute guest job timeout
$script:ChainStepTimeoutSec   = 150   # a step child that runs longer is treated as terminated
$script:ChainChildExe         = 'powershell.exe'   # the child host for an isolated step (overridable in tests)

function Get-LabOpsChainDir { Join-Path $script:ModuleRoot 'chains' }
function Get-LabOpsPackRoot { Split-Path $script:ModuleRoot -Parent }
function Get-LabOpsPackBackupDir { Join-Path (Get-LabOpsDataRoot) '.pack-backup' }

function Get-LabOpsDetectChains {
    [CmdletBinding()] param([string] $Id)
    $dir = Get-LabOpsChainDir
    if (-not (Test-Path -LiteralPath $dir)) { return @() }
    $m = Get-LabOpsManifest
    $known = @($m.scenarios | ForEach-Object { $_.id })
    $out = foreach ($f in Get-ChildItem -LiteralPath $dir -Filter *.json | Sort-Object Name) {
        $c = Get-Content -Raw -LiteralPath $f.FullName | ConvertFrom-Json
        if ($Id -and $c.id -ne $Id) { continue }
        $steps = @($c.steps)
        $unknown = @($steps | Where-Object { $_.PSObject.Properties['scenario'] -and ($known -notcontains $_.scenario) } | ForEach-Object { $_.scenario })
        $total = 0; foreach ($s in $steps) { if ($s.PSObject.Properties['delaySec']) { $total += [int]$s.delaySec } }
        [pscustomobject]@{
            id = $c.id; name = $c.name; version = $c.version; story = $c.story; description = $c.description
            mitre = @($c.mitre); sophosShouldShow = $c.sophosShouldShow
            stepCount = $steps.Count
            hostSteps = @($steps | Where-Object { $_.PSObject.Properties['scenario'] }).Count
            logSteps  = @($steps | Where-Object { $_.PSObject.Properties['logVariant'] }).Count
            totalDelaySec = $total; unknownScenarios = $unknown; steps = $steps
        }
    }
    @($out)
}

# Capture the live module tree (bytes) for in-process self-heal, and refresh the on-disk backup copy that
# the guest wrapper uses for cross-process self-heal. Never throws.
function Backup-LabOpsModule {
    $files = @{}
    try {
        $root = Get-LabOpsPackRoot
        Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -notlike (Join-Path (Get-LabOpsDataRoot) '*') } |
            ForEach-Object { $files[$_.FullName] = [IO.File]::ReadAllBytes($_.FullName) }
    } catch {}
    return $files
}

# Rewrite any missing captured files back to disk. Returns how many it restored.
function Restore-LabOpsModule {
    param([hashtable] $Files)
    $n = 0
    if (-not $Files) { return 0 }
    foreach ($k in $Files.Keys) {
        if (Test-Path -LiteralPath $k) { continue }
        try {
            $d = Split-Path $k -Parent
            if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
            [IO.File]::WriteAllBytes($k, $Files[$k]); $n++
        } catch {}
    }
    return $n
}

# Cross-process self-heal usable without the module loaded: restore the pack from its on-disk backup.
function Repair-LabOpsPack {
    [CmdletBinding()] param()
    $bak = Get-LabOpsPackBackupDir
    $root = Get-LabOpsPackRoot
    if (-not (Test-Path -LiteralPath $bak)) { return [pscustomobject]@{ repaired = $false; reason = 'no backup' } }
    $n = 0
    foreach ($f in Get-ChildItem -LiteralPath $bak -Recurse -File -ErrorAction SilentlyContinue) {
        $rel = $f.FullName.Substring($bak.Length).TrimStart('\','/')
        $dst = Join-Path $root $rel
        if (Test-Path -LiteralPath $dst) { continue }
        try { $dd = Split-Path $dst -Parent; if (-not (Test-Path -LiteralPath $dd)) { New-Item -ItemType Directory -Force -Path $dd | Out-Null }; Copy-Item -LiteralPath $f.FullName -Destination $dst -Force; $n++ } catch {}
    }
    [pscustomobject]@{ repaired = ($n -gt 0); restored = $n }
}

# Refresh the on-disk backup copy of the pack (called after install / at chain start).
function Update-LabOpsPackBackup {
    [CmdletBinding()] param()
    $bak = Get-LabOpsPackBackupDir
    $root = Get-LabOpsPackRoot
    try {
        New-Item -ItemType Directory -Force -Path $bak | Out-Null
        foreach ($f in Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue) {
            if ($f.FullName -like (Join-Path (Get-LabOpsDataRoot) '*')) { continue }
            $rel = $f.FullName.Substring($root.Length).TrimStart('\','/')
            $dst = Join-Path $bak $rel
            $dd = Split-Path $dst -Parent; if (-not (Test-Path -LiteralPath $dd)) { New-Item -ItemType Directory -Force -Path $dd | Out-Null }
            Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
        }
        return [pscustomobject]@{ backed = $true; dir = $bak }
    } catch { return [pscustomobject]@{ backed = $false; error = $_.Exception.Message } }
}

# Pure outcome classifier (unit-testable): maps the child's completion signals to a step status.
#   ran               - child completed and the scenario action succeeded
#   error             - child completed but the scenario threw
#   blocked-by-sophos - child never signalled completion (process terminated) or files were quarantined
function Get-LabOpsStepStatus {
    [CmdletBinding()] param([bool] $Done, $Payload, [bool] $Killed, $Exit, [bool] $ModuleGone)
    if ($Done -and $Payload) { if ($Payload.ok) { return 'ran' } else { return 'error' } }
    return 'blocked-by-sophos'
}

# Run ONE scenario inside a fresh, short-lived child powershell. Classify the outcome:
#   ran               - child finished and the scenario action completed
#   error             - child finished but the scenario threw
#   blocked-by-sophos - child did not complete (process terminated) or its files were quarantined mid-run
function Invoke-LabOpsIsolatedScenario {
    [CmdletBinding()] param(
        [Parameter(Mandatory)] [string] $Id,
        [string] $RunId,
        [switch] $TestLabAck,
        [int] $TimeoutSec = 0
    )
    if ($TimeoutSec -le 0) { $TimeoutSec = $script:ChainStepTimeoutSec }
    $tmp = Join-Path (Get-LabOpsDataRoot) 'chain-tmp'
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    $tag    = [guid]::NewGuid().ToString('N').Substring(0, 12)
    $psd1   = Join-Path $script:ModuleRoot 'LabOpsDetect.psd1'
    $runner = Join-Path $tmp ("step-$tag.ps1")
    $out    = Join-Path $tmp ("step-$tag.out")
    $body = @'
param([string]$Psd1,[string]$Id,[string]$Out,[string]$Ack)
$ErrorActionPreference='Stop'
$ackBool = ($Ack -eq 'True' -or $Ack -eq '1')
try {
  Import-Module $Psd1 -Force
  $d = Invoke-LabOpsScenarioOnce -Id $Id -TestLabAck:$ackBool
  ([pscustomobject]@{ ok=$true; detail=$d } | ConvertTo-Json -Depth 8 -Compress) | Set-Content -LiteralPath $Out -Encoding UTF8
} catch {
  ([pscustomobject]@{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Depth 8 -Compress) | Set-Content -LiteralPath $Out -Encoding UTF8
}
'__LABOPS_DONE__' | Add-Content -LiteralPath $Out -Encoding UTF8
'@
    Set-Content -LiteralPath $runner -Value $body -Encoding UTF8
    $ack = [bool]$TestLabAck
    $argv = @('-NoProfile','-ExecutionPolicy','Bypass','-File',$runner,'-Psd1',$psd1,'-Id',$Id,'-Out',$out,'-Ack',$ack)
    $killed = $false; $exit = $null
    # -WindowStyle is only valid on Windows PowerShell / Windows pwsh; omit it elsewhere so the engine stays
    # portable (and unit-testable off-Windows). On the VM (PS 5.1) the IsWindows variable is absent => true.
    $onWindows = (-not (Get-Variable -Name IsWindows -ErrorAction SilentlyContinue)) -or $IsWindows
    $spParams = @{ FilePath = $script:ChainChildExe; ArgumentList = $argv; PassThru = $true }
    if ($onWindows) { $spParams.WindowStyle = 'Hidden' }
    try {
        $p = Start-Process @spParams
        if (-not $p.WaitForExit($TimeoutSec * 1000)) { try { $p.Kill() } catch {}; $killed = $true }
        else { $exit = $p.ExitCode }
    } catch { return [pscustomobject]@{ status = 'error'; error = ('child launch failed: ' + $_.Exception.Message) } }
    $done = $false; $payload = $null
    if (Test-Path -LiteralPath $out) {
        $lines = Get-Content -LiteralPath $out
        if ($lines -contains '__LABOPS_DONE__') { $done = $true }
        $jsonLine = $lines | Where-Object { $_ -and $_ -ne '__LABOPS_DONE__' } | Select-Object -First 1
        if ($jsonLine) { try { $payload = $jsonLine | ConvertFrom-Json } catch {} }
    }
    foreach ($f in @($runner, $out)) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue } }
    $psd1gone = -not (Test-Path -LiteralPath $psd1)
    $status = Get-LabOpsStepStatus -Done $done -Payload $payload -Killed $killed -Exit $exit -ModuleGone $psd1gone
    if ($status -eq 'ran')   { return [pscustomobject]@{ status = 'ran'; detail = $payload.detail; childExit = $exit } }
    if ($status -eq 'error') { return [pscustomobject]@{ status = 'error'; error = $payload.error; childExit = $exit } }
    $note = if ($killed) { 'child did not exit within timeout; terminated' }
            elseif ($psd1gone) { 'module file missing after run (quarantined)' }
            else { "child exited without completing (exit=$exit); process terminated or files quarantined" }
    return [pscustomobject]@{ status = 'blocked-by-sophos'; childExit = $exit; note = $note; moduleQuarantined = $psd1gone }
}

# Execute ONE chain step (process-isolated for endpoint scenarios), write its ledger line, return the record.
function Invoke-LabOpsChainStep {
    [CmdletBinding()] param(
        [Parameter(Mandatory)] $Step,
        [Parameter(Mandatory)] [int] $Index,
        [Parameter(Mandatory)] [string] $RunId,
        [Parameter(Mandatory)] $Story,
        [int] $Offset = 0,
        [int] $DelaySec = 0,
        [switch] $DryRun,
        [switch] $TestLabAck,
        [hashtable] $Backup
    )
    $rec = [ordered]@{
        chainId = $Story.chainId; runId = $RunId; step = $Index; stepId = $Step.id; phase = $Step.phase
        mitre = @($Step.mitre); delaySec = $DelaySec; plannedOffsetSec = $Offset
        startedUtc = (Get-Date).ToUniversalTime().ToString('o'); host = $Story.host; user = $Story.user
        dryRun = [bool]$DryRun; isolation = 'child-process'; status = 'queued'
    }
    if ($Step.PSObject.Properties['logVariant']) {
        $rec.lane = 'container'; $rec.logVariant = $Step.logVariant; $rec.isolation = 'log-lane'
        $rec.status = if ($DryRun) { 'would-send-log' } else { 'log-lane' }
        $rec.note = 'container-lane log step: delivered by LabOps (HTTP Ingest), not executed on this host'
    } else {
        $rec.lane = 'endpoint'; $rec.id = $Step.scenario
        if ($DryRun) {
            try {
                if (-not $script:Registry.ContainsKey($Step.scenario)) { throw "scenario not registered: $($Step.scenario)" }
                $rec.detail = Invoke-LabOpsScenarioOnce -Id $Step.scenario -DryRun
                $rec.status = 'would-run'
            } catch { $rec.status = 'error'; $rec.error = $_.Exception.Message }
        } else {
            $psd1 = Join-Path $script:ModuleRoot 'LabOpsDetect.psd1'
            if (-not (Test-Path -LiteralPath $psd1)) {
                $restored = Restore-LabOpsModule -Files $Backup
                if ($restored -eq 0) { $restored = (Repair-LabOpsPack).restored }
                $rec.selfHealed = $true; $rec.selfHealRestored = [int]$restored
            }
            $r = Invoke-LabOpsIsolatedScenario -Id $Step.scenario -RunId $RunId -TestLabAck:$TestLabAck
            $rec.status = $r.status
            foreach ($prop in 'detail','error','childExit','note','moduleQuarantined') {
                if ($r.PSObject.Properties[$prop]) { $rec[$prop] = $r.$prop }
            }
        }
    }
    $rec.endedUtc = (Get-Date).ToUniversalTime().ToString('o')
    $obj = [pscustomobject]$rec
    if (-not $DryRun) { Write-LabOpsLedger -RunId $RunId -Record $obj }
    $obj
}

function Invoke-LabOpsDetectChain {
    [CmdletBinding()] param(
        [Parameter(Mandatory)] [string] $Chain,
        [string] $RunId = ("chain-" + (Get-Date -Format yyyyMMddTHHmmssfffZ)),
        [switch] $DryRun,
        [switch] $TestLabAck,
        [switch] $NoDelay,
        [int] $Step = 0,        # run only this 1-based step (process-isolated; no inter-step sleep)
        [int] $FromStep = 0     # resume from this 1-based step onward
    )
    $c = @(Get-LabOpsDetectChains -Id $Chain) | Select-Object -First 1
    if (-not $c) { throw "unknown chain: $Chain" }
    if (@($c.unknownScenarios).Count) { throw "chain '$Chain' references unknown scenarios: $(@($c.unknownScenarios) -join ', ')" }
    if ($c.totalDelaySec -gt $script:ChainMaxTotalDelaySec) { throw "chain '$Chain' total delay $($c.totalDelaySec)s exceeds $($script:ChainMaxTotalDelaySec)s" }
    if (-not $DryRun -and -not $TestLabAck -and $env:LABOPSDETECT_ALLOW -ne '1') {
        throw 'refused: real runs require -TestLabAck (or env LABOPSDETECT_ALLOW=1). Use -DryRun to preview.'
    }
    $story = [pscustomobject]@{
        chainId = $c.id; runId = $RunId; host = [Environment]::MachineName
        user = $(Get-ActiveConsoleUser); startedUtc = (Get-Date).ToUniversalTime().ToString('o')
    }
    $prevChain = $env:LABOPS_CHAIN_ID; $prevRun = $env:LABOPS_CHAIN_RUN
    $env:LABOPS_CHAIN_ID = $c.id; $env:LABOPS_CHAIN_RUN = $RunId   # inherited by child processes
    $backup = $null
    if (-not $DryRun) { $backup = Backup-LabOpsModule; Update-LabOpsPackBackup | Out-Null }
    $single = ($Step -gt 0)
    $offset = 0; $i = 0
    $results = New-Object System.Collections.ArrayList
    try {
        foreach ($st in @($c.steps)) {
            $i++
            $delay = if ($st.PSObject.Properties['delaySec']) { [Math]::Min([int]$st.delaySec, $script:ChainMaxStepDelaySec) } else { 0 }
            $offset += $delay
            if ($single -and $i -ne $Step) { continue }
            if ($FromStep -gt 0 -and $i -lt $FromStep) { continue }
            if ($delay -gt 0 -and -not $DryRun -and -not $NoDelay -and -not $single) { Start-Sleep -Seconds $delay }
            $rec = Invoke-LabOpsChainStep -Step $st -Index $i -RunId $RunId -Story $story -Offset $offset -DelaySec $delay -DryRun:$DryRun -TestLabAck:$TestLabAck -Backup $backup
            [void]$results.Add($rec)
        }
    } finally { $env:LABOPS_CHAIN_ID = $prevChain; $env:LABOPS_CHAIN_RUN = $prevRun }
    $res = @($results)
    [pscustomobject]@{
        runId = $RunId; chainId = $c.id; name = $c.name; dryRun = [bool]$DryRun; story = $story; isolation = 'child-process'
        startedUtc = $story.startedUtc; endedUtc = (Get-Date).ToUniversalTime().ToString('o')
        count = $res.Count
        ran = @($res | Where-Object { $_.status -eq 'ran' }).Count
        blocked = @($res | Where-Object { $_.status -eq 'blocked-by-sophos' }).Count
        errors = @($res | Where-Object { $_.status -eq 'error' }).Count
        results = $res
    }
}

function Get-LabOpsDetectCategories {
    [CmdletBinding()] param()
    $m = Get-LabOpsManifest
    $cats = if ($m.PSObject.Properties['categories']) { @($m.categories) } else { @() }
    $cats | ForEach-Object {
        $cid = $_.id
        $scn = @($m.scenarios | Where-Object { $_.category -eq $cid })
        # The ai-apps category is data-driven: its "count" is the number of apps in ai-apps.json.
        $count = @($scn).Count
        if ($cid -eq 'ai-apps') {
            $ap = Join-Path $script:ModuleRoot 'ai-apps.json'
            if (Test-Path -LiteralPath $ap) { try { $count = @((Get-Content -Raw -LiteralPath $ap | ConvertFrom-Json).apps).Count } catch {} }
        }
        [pscustomobject]@{ id = $cid; label = $_.label; lane = $_.lane; count = $count; scenarioIds = @($scn | ForEach-Object { $_.id }) }
    }
}

function Get-LabOpsDetectVersion {
    [CmdletBinding()] param()
    $m = Get-LabOpsManifest
    # $PSVersionTable.Platform exists on PowerShell 7 but not Windows PowerShell 5.1 (the VM default),
    # where reading a missing property throws under Set-StrictMode. Guard it so version works on both.
    $platform = if ($PSVersionTable.PSObject.Properties['Platform']) { $PSVersionTable.Platform } else { 'Win32NT' }
    [pscustomobject]@{ packName = $m.packName; packVersion = $m.packVersion; schemaVersion = $m.schemaVersion; scenarioCount = @($m.scenarios).Count; chainCount = @(Get-LabOpsDetectChains).Count; chainIsolation = 'child-process'; platform = $platform; psVersion = $PSVersionTable.PSVersion.ToString() }
}

Import-LabOpsScenarios

Export-ModuleMember -Function ConvertFrom-LabOpsQueryUser, Get-LabOpsSessions, Restore-LabOpsConsoleSession, Get-LabOpsDetectCatalog, Get-LabOpsDetectCategories, Get-LabOpsDetectChains, Invoke-LabOpsDetectChain, Invoke-LabOpsChainStep, Invoke-LabOpsIsolatedScenario, Invoke-LabOpsScenarioOnce, Get-LabOpsStepStatus, Repair-LabOpsPack, Update-LabOpsPackBackup, Invoke-LabOpsDetect, Get-LabOpsDetectStatus, Clear-LabOpsDetect, Get-LabOpsDetectVersion, Get-LabOpsManifest, Register-LabOpsScenario, Invoke-InteractiveOnce, Assert-UrlAllowed, Get-ActiveConsoleUser, Get-LabOpsBrowseCommand
