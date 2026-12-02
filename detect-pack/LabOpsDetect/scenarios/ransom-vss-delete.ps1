# Ransomware-like behaviour (inhibit recovery, T1490): the shadow-copy deletion command line that ransomware
# uses, aimed at an UNUSED drive letter so there are no shadow copies to delete. The detection keys on the
# vssadmin delete-shadows command line; nothing real is destroyed (fully reversible). Sophos CryptoGuard /
# behavioural flags the pattern.
Register-LabOpsScenario -Id 'ransom-vss-delete' -Run {
    param($ctx)
    $used = @(Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | ForEach-Object { $_.Name.ToUpper() })
    $free = $null
    foreach ($l in @('Z','Y','X','W','V')) { if ($used -notcontains $l) { $free = $l; break } }
    if (-not $free) { $free = 'Z' }
    $cmdline = "vssadmin.exe delete shadows /for=$($free): /quiet"
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldRun = $cmdline; targetDrive = "$($free):"; note = 'unused drive -> no shadow copies deleted'; mechanism = 'inhibit-recovery-vss' } }
    try { & cmd.exe /c $cmdline 2>&1 | Out-Null } catch {}
    [pscustomobject]@{ ran = $cmdline; targetDrive = "$($free):"; destroyed = $false; mechanism = 'inhibit-recovery-vss' }
}
