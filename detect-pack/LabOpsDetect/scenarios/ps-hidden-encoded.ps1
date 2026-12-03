# Suspicious PowerShell flags (hidden/bypass/-EncodedCommand). Payload decodes to a benign Write-Host.
Register-LabOpsScenario -Id 'ps-hidden-encoded' -Run {
    param($ctx)
    $payload = 'Write-Host ' + "'labops-test'"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($payload))
    $argv = @('-nologo','-noninteractive','-windowstyle','hidden','-exec','bypass','-EncodedCommand',$enc)
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldRun = 'powershell.exe'; flags = '-windowstyle hidden -exec bypass -EncodedCommand'; payloadDecoded = $payload; mechanism = 'powershell-lolbin' } }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $argv -WindowStyle Hidden
    [pscustomobject]@{ ran = 'powershell.exe'; payloadDecoded = $payload; mechanism = 'powershell-lolbin' }
}
