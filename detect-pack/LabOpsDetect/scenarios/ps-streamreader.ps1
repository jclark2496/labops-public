# Remote StreamReader download pattern against a Sophos benign test URL (no live payload).
Register-LabOpsScenario -Id 'ps-streamreader' -Run {
    param($ctx)
    $sc  = $ctx.scenario
    $url = $sc.allowlist.urls[0]
    Assert-UrlAllowed -Url $url -Scenario $sc
    $cmd = "`$sr=New-Object IO.StreamReader([Net.HttpWebRequest]::Create('$url').GetResponse().GetResponseStream());`$null=`$sr.ReadToEnd();`$sr.Close()"
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldRun = 'powershell.exe -Command <StreamReader>'; url = $url; mechanism = 'powershell-lolbin' } }
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-Command',$cmd) -WindowStyle Hidden
    [pscustomobject]@{ ran = 'powershell.exe -Command <StreamReader>'; url = $url; mechanism = 'powershell-lolbin' }
}
