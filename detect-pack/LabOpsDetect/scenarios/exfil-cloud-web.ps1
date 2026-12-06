# Personal-cloud exfiltration attempt: open a personal file-sharing / cloud-storage site in the
# interactive user's browser - the "upload company data to my personal Dropbox/WeTransfer" risk.
#
# What Sophos actually sees (researched, see README):
#  * Web Control category control (file storage / online-storage / personal network storage) can
#    allow/warn/BLOCK the visit, and the firewall logs the destination. THIS is the meaningful alert.
#  * A real FILE upload of a CCL-matching file through the browser would also be a DLP 'browser upload'
#    event. This chain deliberately does NOT upload the staged corpus to an external host (safe-lab: no
#    data leaves the box); the network-exfil signal is represented by the fw-data-exfil container lane.
# Needs the interactive console user; reports honestly if nobody is logged on. No account is logged into.
Register-LabOpsScenario -Id 'exfil-cloud-web' -Run {
    param($ctx)
    $sc  = $ctx.scenario
    $urls = @($sc.allowlist.urls)
    foreach ($u in $urls) { Assert-UrlAllowed -Url $u -Scenario $sc }
    $dwell = 15
    if ($ctx.dryRun) {
        return [pscustomobject]@{
            wouldVisit = $urls; dwellSeconds = $dwell
            note = 'Opens personal file-sharing sites only; no real upload of the corpus (no data leaves the box)'
            sophosExpect = 'Web Control file-storage/sharing category + firewall destination logging on the visit'
            mechanism = 'browser-cloud-exfil'
        }
    }
    $br = Get-LabOpsBrowserSnippets -TaskName ('LabOpsDetect_' + $sc.id)
    $parts = @($br.Open)
    foreach ($u in $urls) { $parts += (Get-LabOpsOpenUrlCommand -Url $u) }
    $parts += ('Start-Sleep -Seconds ' + $dwell)
    # Close only this sim's browser profile (never other sims' or the demo user's windows).
    $parts += $br.Close
    Invoke-InteractiveOnce -InnerCommand ($parts -join '; ') -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds ($dwell + 45) -DryRun:$ctx.dryRun
}
