# Endpoint web control block. Opens Sophos's own web-filter test URL in the interactive session.
Register-LabOpsScenario -Id 'web-filter-block' -Run {
    param($ctx)
    $sc  = $ctx.scenario
    $url = $sc.allowlist.urls[0]
    Assert-UrlAllowed -Url $url -Scenario $sc
    Invoke-InteractiveOnce -InnerCommand (Get-LabOpsBrowseCommand -Url $url) -TaskName ('LabOpsDetect_' + $sc.id) -DryRun:$ctx.dryRun
}
