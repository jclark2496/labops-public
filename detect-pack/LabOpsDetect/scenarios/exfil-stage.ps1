# Data staging / archive: compress the fake "confidential" corpus into a single archive in a staging
# folder - the "collect-then-compress-before-exfil" pattern (T1074.001 / T1560.001). If the corpus does
# not exist yet (step run standalone), a minimal fake placeholder is created first. Only touches
# <DataRoot>\exfil-lab; cleanup removes the staged archive (exfil-collect's cleanup removes the tree).
Register-LabOpsScenario -Id 'exfil-stage' -Run {
    param($ctx)
    $root   = Join-Path (Get-LabOpsDataRoot) 'exfil-lab'
    $docs   = Join-Path $root 'docs'
    $staged = Join-Path $root 'staged'
    if ($ctx.dryRun) {
        return [pscustomobject]@{
            wouldArchive = $docs; wouldWrite = (Join-Path $staged 'exfil-<timestamp>.zip')
            action = 'Compress-Archive the fake confidential corpus into one staged zip'
            mechanism = 'archive-staging'
        }
    }
    if (-not (Test-Path -LiteralPath $docs) -or -not @(Get-ChildItem -LiteralPath $docs -File -ErrorAction SilentlyContinue).Count) {
        New-Item -ItemType Directory -Force -Path $docs | Out-Null
        Set-Content -LiteralPath (Join-Path $docs 'CONFIDENTIAL-placeholder.txt') -Value @('CONFIDENTIAL (FAKE / TEST ONLY)','card 4111 1111 1111 1111 ssn 900-55-1234') -Encoding Ascii
    }
    New-Item -ItemType Directory -Force -Path $staged | Out-Null
    $zip = Join-Path $staged ('exfil-' + (Get-Date -Format yyyyMMddTHHmmss) + '.zip')
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
    Compress-Archive -Path (Join-Path $docs '*') -DestinationPath $zip -Force
    $size = (Get-Item -LiteralPath $zip).Length
    # Encode the staged archive with certutil, a common pre-exfiltration LOLBin step (T1140/T1027) that endpoint
    # watchlists flag. Fake data only; the .b64 copy stays in the staged folder and cleanup removes it.
    try { & certutil.exe -f -encode $zip ($zip + '.b64') 2>&1 | Out-Null } catch {}
    [pscustomobject]@{
        archive = $zip; bytes = $size; sourced = $docs
        note = 'FAKE test corpus compressed for staging (T1074.001/T1560.001)'
        mechanism = 'archive-staging'
    }
} -Cleanup {
    $staged = Join-Path (Join-Path (Get-LabOpsDataRoot) 'exfil-lab') 'staged'
    if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force -ErrorAction SilentlyContinue }
}
