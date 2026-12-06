# AMSI script scanning, using the exact Sophos AMSI Protection test (KBA-000007031): download the EICAR test
# file from sophostest.com with Invoke-WebRequest, base64 it, and hand the decode to IEX. Sophos reports it as
# AMSI/Eicar-A2. The earlier variant embedded the EICAR bytes in the script and never fired on TARGET1.
# If the KBA test is not blocked (for example the download fails), it falls back to an in-memory IEX of the
# inert Invoke-Mimikatz string that already fires AMSI/Mimikatz-D on TARGET1. Nothing is dumped: the string
# is only an argument to Write-Output. Runs in the interactive session (AMSI scans the user's PowerShell host);
# the run waits for the task so its outcome is reported.
Register-LabOpsScenario -Id 'amsi' -Run {
    param($ctx)
    $sc = $ctx.scenario
    $url = 'https://sophostest.com/files/sophostest_av_eicar.com'
    Assert-UrlAllowed -Url $url -Scenario $sc
    $inner = @'
$blocked = $false
try {
  $resp = Invoke-WebRequest -UseBasicParsing -Uri '__URL__'
  $eicar = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($resp))
  IEX 'Write-Host([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($eicar)))'
} catch { if ("$($_.FullyQualifiedErrorId) $($_.Exception.Message)" -match 'MaliciousContent|malicious|antivirus|blocked') { $blocked = $true } }
if (-not $blocked) {
  $sig = 'Invoke-Mimikatz -Command ''privilege::debug sekurlsa::logonpasswords lsadump::sam'''
  try { IEX ("Write-Output '" + $sig.Replace("'", "''") + "'") | Out-Null } catch {}
}
'@
    $inner = $inner.Replace('__URL__', $url)
    Invoke-InteractiveOnce -InnerCommand $inner -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds 45 -DryRun:$ctx.dryRun
}
