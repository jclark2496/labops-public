# Lateral movement / discovery: classic host & domain reconnaissance (whoami, net, nltest, arp, ipconfig).
# Read-only; leaves nothing behind. Sophos behavioural / Taegis watchlist flags the discovery burst.
Register-LabOpsScenario -Id 'lm-recon' -Run {
    param($ctx)
    $cmds = @(
        'whoami /all',
        'net user',
        'net localgroup administrators',
        'net group "Domain Admins" /domain',
        'nltest /dclist:',
        'net view',
        'arp -a',
        'ipconfig /all'
    )
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldRun = $cmds; count = $cmds.Count; note = 'read-only discovery; no artifacts'; mechanism = 'discovery-recon' } }
    foreach ($c in $cmds) { try { & cmd.exe /c $c 2>&1 | Out-Null } catch {} }
    [pscustomobject]@{ ran = $cmds; count = $cmds.Count; mechanism = 'discovery-recon' }
}
