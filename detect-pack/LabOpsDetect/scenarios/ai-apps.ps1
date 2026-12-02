# Data-driven AI-app activity. Reads ai-apps.json (next to the module) and makes the interactive host browse
# every listed app so the firewall records Sophos AI Defense activity. Apps are opened in PARALLEL BATCHES
# (batchSize), each batch dwells for dwellSeconds, then the browser is closed (closeBetweenBatches) so tabs
# don't pile up on the VM. Adding an app is a one-line edit in ai-apps.json -- no script/manifest change.
# Scales to dozens of apps with sane runtime (~ceil(apps/batchSize) * dwell).
Register-LabOpsScenario -Id 'ai-apps' -Run {
    param($ctx)
    $sc = $ctx.scenario
    $dataPath = Join-Path $script:ModuleRoot 'ai-apps.json'
    if (-not (Test-Path -LiteralPath $dataPath)) { throw "ai-apps data file not found: $dataPath" }
    $data = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
    $apps = @($data.apps)
    if (-not $apps.Count) { throw 'ai-apps.json contains no apps' }
    $dwell = if ($data.PSObject.Properties['dwellSeconds'] -and $data.dwellSeconds) { [int]$data.dwellSeconds }
             elseif ($sc.PSObject.Properties['dwellSeconds'] -and $sc.dwellSeconds) { [int]$sc.dwellSeconds } else { 0 }
    $batchSize = if ($data.PSObject.Properties['batchSize'] -and [int]$data.batchSize -gt 0) { [int]$data.batchSize } else { 5 }
    $closeBetween = -not ($data.PSObject.Properties['closeBetweenBatches'] -and $data.closeBetweenBatches -eq $false)
    # The data file is this scenario's allowlist: only URLs listed there may be visited.
    $allowed = $apps | ForEach-Object { $_.url }
    foreach ($app in $apps) { if ($allowed -notcontains $app.url) { throw "AI app URL not allowlisted in ai-apps.json: $($app.url)" } }

    # Split into batches.
    $batches = @(); for ($i = 0; $i -lt $apps.Count; $i += $batchSize) { $batches += ,@($apps[$i..([Math]::Min($i + $batchSize - 1, $apps.Count - 1))]) }

    if ($ctx.dryRun) {
        return [pscustomobject]@{
            wouldVisit = @($apps | ForEach-Object { $_.name }); appCount = $apps.Count
            dwellSeconds = $dwell; batchSize = $batchSize; batches = $batches.Count
            closeBetweenBatches = $closeBetween; mechanism = 'browser'
        }
    }

    # Build a self-contained inner command (runs in the interactive scheduled task, which does NOT import
    # this module). Resolve the browser once, then per batch: open each app, dwell, close the browser.
    $resolve = '$c=@("$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe","${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe","$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"); $e=$c | Where-Object { Test-Path $_ } | Select-Object -First 1; if(-not $e){ try { $e=(Get-ItemProperty ''HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe'' -ErrorAction Stop).''(default)'' } catch {} }'
    $parts = @($resolve)
    foreach ($batch in $batches) {
        foreach ($app in $batch) {
            $u = $app.url -replace "'", "''"
            $parts += ('if($e){ Start-Process $e ''' + $u + ''' } else { Start-Process ''' + $u + ''' }')
        }
        if ($dwell -gt 0) { $parts += ('Start-Sleep -Seconds ' + $dwell) }
        if ($closeBetween) {
            $parts += 'Get-Process msedge,chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue'
            $parts += 'Start-Sleep -Seconds 4'
        }
    }
    Invoke-InteractiveOnce -InnerCommand ($parts -join '; ') -TaskName ('LabOpsDetect_' + $sc.id) -DryRun:$ctx.dryRun
}
