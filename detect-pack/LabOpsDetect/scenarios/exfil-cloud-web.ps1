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
    $resolve = '$c=@("$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe","${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe","$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"); $e=$c | Where-Object { Test-Path $_ } | Select-Object -First 1; if(-not $e){ try { $e=(Get-ItemProperty ''HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe'' -ErrorAction Stop).''(default)'' } catch {} }'
    $parts = @($resolve)
    foreach ($u in $urls) {
        $uu = $u -replace "'", "''"
        $parts += ('if($e){ Start-Process $e ''' + $uu + ''' } else { Start-Process ''' + $uu + ''' }')
    }
    $parts += ('Start-Sleep -Seconds ' + $dwell)
    $parts += 'Get-Process msedge,chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue'
    Invoke-InteractiveOnce -InnerCommand ($parts -join '; ') -TaskName ('LabOpsDetect_' + $sc.id) -DryRun:$ctx.dryRun
}
