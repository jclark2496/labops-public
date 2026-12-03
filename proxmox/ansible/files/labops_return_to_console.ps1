# LabOps: return a disconnected interactive session to the console so a desktop is always present.
# Runs as SYSTEM from the LabOpsReturnToConsole scheduled task (RDP-disconnect event + a 2-minute
# watchdog). tscon needs SYSTEM. Does nothing when a session is already Active. Holds no secrets.
$ErrorActionPreference = 'SilentlyContinue'
$root = Join-Path $env:ProgramData 'LabOps'
$log  = Join-Path $root 'return-to-console.log'
function Write-Log([string] $m) {
    try {
        if ((Test-Path $log) -and ((Get-Item $log).Length -gt 65536)) { Remove-Item $log -Force }
        ('{0} {1}' -f (Get-Date -Format s), $m) | Add-Content -Path $log
    } catch {}
}
$want = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').DefaultUserName
$rows = @()
foreach ($line in (& query user 2>$null)) {
    if ($line -match '^\s*>?(?<u>\S+)\s+(?:(?<s>\S+)\s+)?(?<id>\d+)\s+(?<st>Active|Disc)\b') {
        $rows += [pscustomobject]@{ User = $Matches['u']; Id = [int]$Matches['id']; State = $Matches['st'] }
    }
}
if ($rows | Where-Object { $_.State -eq 'Active' }) { exit 0 }
$pick = $rows | Where-Object { $_.State -eq 'Disc' -and $_.User -eq $want } | Select-Object -First 1
if (-not $pick) { $pick = $rows | Where-Object { $_.State -eq 'Disc' } | Select-Object -First 1 }
if (-not $pick) { exit 0 }
& tscon.exe $pick.Id /dest:console 2>$null
Write-Log ("tscon session {0} ({1}) -> console, exit {2}" -f $pick.Id, $pick.User, $LASTEXITCODE)
exit 0
