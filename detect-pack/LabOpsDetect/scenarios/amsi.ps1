# AMSI script-scanning test. Sophos registers an AMSI provider (SophosAmsiProvider.dll) but does not flag
# Microsoft's "AMSI Test Sample" string, so we evaluate the EICAR signature through the script engine
# (IEX of the quoted literal) instead: Sophos's content scanner recognises EICAR via the AMSI buffer.
# The string is assembled from parts so this file holds no full literal, and it only ever evaluates to a
# benign string, so if AMSI does not scan it nothing happens.
Register-LabOpsScenario -Id 'amsi' -Run {
    param($ctx)
    $sc = $ctx.scenario
    $inner = @'
$p1 = 'X5O!P%@AP[4\PZX54(P^)7CC)7}'
$p2 = ('$' + 'EICAR') + '-STANDARD-ANTIVIRUS-' + 'TEST-FILE!' + ('$' + 'H+H*')
Invoke-Expression ("'" + $p1 + $p2 + "'")
'@
    Invoke-InteractiveOnce -InnerCommand $inner -TaskName ('LabOpsDetect_' + $sc.id) -DryRun:$ctx.dryRun
}
