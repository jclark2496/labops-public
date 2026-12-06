# AMSI script scanning, reusing the credential-dump step that reliably fires AMSI/Mimikatz-D on TARGET1.
# The EICAR download tests (KBA-000007031) were tried and Sophos did not flag them on this host (the text parsed as
# an ordinary PowerShell error), so this sim now runs the SAME scenario and the SAME execution form as the
# ransomware-intrusion chain's credential-dump step: the registered 'cred-dump-signature' scenario, run through
# Invoke-LabOpsIsolatedScenario (own short-lived child PowerShell importing this module, exactly as a chain step).
# That scenario launches powershell.exe with an inert Write-Output of a credential-dumping signature string;
# nothing is dumped and no LSASS memory is read. No code is duplicated here, so the string and launch form
# stay in cred-dump-signature.ps1.
# Progress markers (cmd /c rem LABOPS-AMSI-T <n> <what>) before and after the step and a final LABOPS-AMSI summary
# show up in Fusion process events; they carry no credential-dump words.
Register-LabOpsScenario -Id 'amsi' -Run {
    param($ctx)
    if ($ctx.dryRun) {
        return [pscustomobject]@{ wouldRun = 'cred-dump-signature through Invoke-LabOpsIsolatedScenario (same as the chain step)'; note = 'inert string; no LSASS access'; mechanism = 'amsi-chain-content' }
    }
    $script:amsiN = 0
    $mark = {
        param([string]$what, [string]$prefix = 'LABOPS-AMSI-T')
        $script:amsiN++
        $t = ($what -replace '[^A-Za-z0-9 _:.=,/-]', '_')
        if ($t.Length -gt 200) { $t = $t.Substring(0, 200) }
        $text = if ($prefix -eq 'LABOPS-AMSI-T') { 'rem ' + $prefix + ' ' + $script:amsiN + ' ' + $t } else { 'rem ' + $prefix + ' ' + $t }
        try { Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', $text) -WindowStyle Hidden -Wait } catch {}
    }
    & $mark 'pack-start'
    & $mark 'chain-form-before'
    $r = $null
    try { $r = Invoke-LabOpsIsolatedScenario -Id 'cred-dump-signature' -TestLabAck }
    catch { $r = [pscustomobject]@{ status = 'error'; error = $_.Exception.Message } }
    $status = if ($r -and $r.status) { [string]$r.status } else { 'unknown' }
    & $mark ('chain-form-after status=' + $status + ' exit=' + $r.childExit)
    Start-Sleep -Seconds 3
    & $mark ('pack-done status=' + $status) 'LABOPS-AMSI'
    [pscustomobject]@{ ran = 'cred-dump-signature (chain form)'; status = $status; childExit = $r.childExit; detail = $r.detail; error = $r.error; note = $r.note; mechanism = 'amsi-chain-content' }
} -Cleanup {
    # Earlier builds of this sim left a debug folder and a fallback script; remove them if present.
    $d = Join-Path (Get-LabOpsDataRoot) 'debug'
    if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    $f = Join-Path (Join-Path (Get-LabOpsDataRoot) 'chain-tmp') 'labops-amsi-fallback.ps1'
    if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
}
