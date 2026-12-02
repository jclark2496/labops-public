# Lateral movement: remote service creation (sc / PsExec pattern) and a WMI process-create, both aimed at
# localhost only - no real remote movement. The dummy service runs a harmless echo and is deleted at once
# and by cleanup. Sophos behavioural flags the service-install / WMI-spawn lateral-movement pattern.
Register-LabOpsScenario -Id 'lm-remote-service' -Run {
    param($ctx)
    $svc = 'LabOpsTestSvc'
    if ($ctx.dryRun) {
        return [pscustomobject]@{ wouldRun = @(
            "sc.exe \\localhost create $svc binPath= `"cmd /c echo labops-test`" start= demand",
            "sc.exe \\localhost delete $svc",
            'wmic /node:localhost process call create "cmd /c echo labops-test"'
        ); service = $svc; note = 'localhost only; dummy service deleted immediately'; mechanism = 'remote-service-wmi' }
    }
    try { & cmd.exe /c "sc.exe \\localhost create $svc binPath= `"cmd /c echo labops-test`" start= demand" 2>&1 | Out-Null } catch {}
    Start-Sleep -Milliseconds 500
    try { & cmd.exe /c "sc.exe \\localhost delete $svc" 2>&1 | Out-Null } catch {}
    try { & cmd.exe /c 'wmic /node:localhost process call create "cmd /c echo labops-test"' 2>&1 | Out-Null } catch {}
    [pscustomobject]@{ ran = @('sc create/delete (localhost)','wmic process create (localhost)'); service = $svc; mechanism = 'remote-service-wmi' }
} -Cleanup {
    try { & cmd.exe /c 'sc.exe delete LabOpsTestSvc' 2>&1 | Out-Null } catch {}
}
