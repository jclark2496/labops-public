# Credential access (signature only): spawn a benign process whose command line carries well-known
# credential-dumping strings (Mimikatz / sekurlsa / lsadump). NOTHING is dumped - the strings are inert
# arguments to Write-Output, so Sophos behavioural / AMSI / Taegis watchlist flags the signature while no
# LSASS memory is ever read and no artifact is written. Fully safe; no cleanup needed.
Register-LabOpsScenario -Id 'cred-dump-signature' -Run {
    param($ctx)
    $sig = "Invoke-Mimikatz -Command 'privilege::debug sekurlsa::logonpasswords lsadump::sam'"
    $inner = "Write-Output '" + $sig.Replace("'", "''") + "'"
    $argv = @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command', $inner)
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldRun = 'powershell.exe'; signature = $sig; note = 'inert string on the command line; no LSASS access'; mechanism = 'credential-access-signature' } }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argv -WindowStyle Hidden
    [pscustomobject]@{ ran = 'powershell.exe'; signature = $sig; mechanism = 'credential-access-signature' }
}
