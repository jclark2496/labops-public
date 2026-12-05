# AI-tool exfiltration attempt: open the major GenAI web apps (ChatGPT/Claude/Gemini/Copilot) in the
# interactive user's real browser and stage a FAKE sensitive snippet on the clipboard so a demo user
# could paste it into the chat box. This is the "paste company data into ChatGPT" risk.
#
# What Sophos actually sees (researched, see README):
#  * Web Control 'Generative AI' website category -> allow/warn/BLOCK of the AI site visit, and the
#    firewall's AI app telemetry / Sophos AI Defense activity. THIS is the meaningful endpoint/AI alert.
#  * Sophos endpoint DLP does NOT inspect prompt text typed/pasted into a web page (it is treated like
#    webmail/IM message content, which Sophos lists as NOT scanned). A FILE *uploaded* to an AI site in a
#    browser WOULD be a 'browser upload' a DLP content rule can match - but this chain does not perform a
#    real upload of the corpus to an external AI host (safe-lab: no data leaves the box). Documented limit.
# Needs the interactive console user (browser bridge); if nobody is logged on it reports that and the
# chain records the step as an error (reported honestly). No AI account is logged into.
Register-LabOpsScenario -Id 'exfil-ai-web' -Run {
    param($ctx)
    $sc  = $ctx.scenario
    $urls = @($sc.allowlist.urls)
    foreach ($u in $urls) { Assert-UrlAllowed -Url $u -Scenario $sc }
    $dwell = 20
    if ($ctx.dryRun) {
        return [pscustomobject]@{
            wouldVisit = $urls; dwellSeconds = $dwell
            wouldStage = 'FAKE sensitive snippet copied to clipboard for pasting (no real data, no login)'
            sophosExpect = 'Web Control Generative AI category + firewall AI telemetry on the visit; prompt text itself is NOT DLP-inspected'
            mechanism = 'browser-ai-exfil'
        }
    }
    # Inner command runs in the interactive scheduled task (no module import there). Resolve a browser,
    # put a clearly-fake snippet on the clipboard, then open each AI app and dwell so the firewall/Web
    # Control classifies the visit. Browser is closed at the end to avoid piling up windows.
    $snippet = 'CONFIDENTIAL (FAKE TEST DATA): card 4111 1111 1111 1111, ssn 900-55-1234, Project Apollo roadmap.'
    $br = Get-LabOpsBrowserSnippets -TaskName ('LabOpsDetect_' + $sc.id)
    $parts = @($br.Open)
    $parts += ('try { Set-Clipboard -Value ''' + ($snippet -replace "'", "''") + ''' } catch {}')
    foreach ($u in $urls) { $parts += (Get-LabOpsOpenUrlCommand -Url $u) }
    $parts += ('Start-Sleep -Seconds ' + $dwell)
    # Close only this sim's browser profile (never other sims' or the demo user's windows).
    $parts += $br.Close
    Invoke-InteractiveOnce -InnerCommand ($parts -join '; ') -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds ($dwell + 45) -DryRun:$ctx.dryRun
}
