# AMSI script scanning. Uses the test Sophos documents for AMSI Protection (KBA-000007031): the EICAR test
# string decoded at run time and handed to Invoke-Expression, which Sophos reports as AMSI/Eicar-A2. The EICAR
# bytes are embedded as base64 (no download, and the script file on disk never holds the EICAR string, so the
# on-access scanner does not fire first and steal the detection). A second, direct in-memory evaluation runs
# only if the first was not blocked. Runs in the interactive session (AMSI scans the user's PowerShell host);
# the run waits for the task so its outcome is reported.
Register-LabOpsScenario -Id 'amsi' -Run {
    param($ctx)
    $sc = $ctx.scenario
    $inner = @'
$b = 'WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo='
$blocked = $false
try { IEX 'Write-Host([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)))' } catch { $blocked = $true }
if (-not $blocked) {
  try { Invoke-Expression ("'" + [System.Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($b)) + "'") | Out-Null } catch {}
}
'@
    Invoke-InteractiveOnce -InnerCommand $inner -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds 45 -DryRun:$ctx.dryRun
}
