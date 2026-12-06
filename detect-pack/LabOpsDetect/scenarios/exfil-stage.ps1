# Data staging / archive: compress the fake "confidential" corpus into a single archive in a staging
# folder - the "collect-then-compress-before-exfil" pattern (T1074.001 / T1560.001) - then copy the archive to
# the temp folder and extract it there with the built-in tar.exe, launched from PowerShell. That last step is
# the pattern the Taegis watchlist detector "PowerShell Extracting Archive into Temp Directory" keys on
# (PowerShell -> tar.exe -xf <temp>\x.zip -C <temp>); it has fired on TARGET1 before. Expected result is
# best-effort: Fusion has no detector for the compress step itself. If the corpus does not exist yet (step run
# standalone), a minimal fake placeholder is created first. Only touches <DataRoot>\exfil-lab and
# %TEMP%\labops-stage; cleanup removes both the staged archive and the temp copy.
Register-LabOpsScenario -Id 'exfil-stage' -Run {
    param($ctx)
    $root   = Join-Path (Get-LabOpsDataRoot) 'exfil-lab'
    $docs   = Join-Path $root 'docs'
    $staged = Join-Path $root 'staged'
    $tmp    = Join-Path $(if ($env:TEMP) { $env:TEMP } else { [IO.Path]::GetTempPath() }) 'labops-stage'
    if ($ctx.dryRun) {
        return [pscustomobject]@{
            wouldArchive = $docs; wouldWrite = (Join-Path $staged 'exfil-<timestamp>.zip'); wouldExtractTo = $tmp
            action = 'Compress-Archive the fake confidential corpus into one staged zip, then extract a copy into %TEMP% with tar.exe from PowerShell'
            mechanism = 'archive-staging'
        }
    }
    if (-not (Test-Path -LiteralPath $docs) -or -not @(Get-ChildItem -LiteralPath $docs -File -ErrorAction SilentlyContinue).Count) {
        New-Item -ItemType Directory -Force -Path $docs | Out-Null
        Set-Content -LiteralPath (Join-Path $docs 'CONFIDENTIAL-placeholder.txt') -Value @('CONFIDENTIAL (FAKE / TEST ONLY)','card 4111 1111 1111 1111 ssn 900-55-1234') -Encoding Ascii
    }
    New-Item -ItemType Directory -Force -Path $staged | Out-Null
    $stamp = Get-Date -Format yyyyMMddTHHmmss
    $zip = Join-Path $staged ('exfil-' + $stamp + '.zip')
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
    Compress-Archive -Path (Join-Path $docs '*') -DestinationPath $zip -Force
    $size = (Get-Item -LiteralPath $zip).Length
    # Encode the staged archive with certutil, a common pre-exfiltration LOLBin step (T1140/T1027).
    try { & certutil.exe -f -encode $zip ($zip + '.b64') 2>&1 | Out-Null } catch {}
    # Copy to %TEMP% and extract there with tar.exe in a child PowerShell, so the process tree is
    # powershell.exe -> tar.exe -xf <temp zip> -C <temp dir> (the detector's pattern).
    $out = Join-Path $tmp ('x-' + $stamp)
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    $tzip = Join-Path $tmp ('exfil-' + $stamp + '.zip')
    Copy-Item -LiteralPath $zip -Destination $tzip -Force
    $extracted = $false
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path -LiteralPath $tar) {
        $cmd = "& '" + $tar + "' -xf '" + $tzip + "' -C '" + $out + "'"
        try {
            $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command', $cmd) -WindowStyle Hidden -Wait -PassThru
            $extracted = ($p.ExitCode -eq 0)
        } catch {}
    }
    [pscustomobject]@{
        archive = $zip; bytes = $size; sourced = $docs; extractedTo = $out; extracted = $extracted
        note = 'FAKE test corpus compressed for staging (T1074.001/T1560.001), then extracted into %TEMP% with tar.exe from PowerShell'
        mechanism = 'archive-staging'
    }
} -Cleanup {
    $staged = Join-Path (Join-Path (Get-LabOpsDataRoot) 'exfil-lab') 'staged'
    if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force -ErrorAction SilentlyContinue }
    $tmp = Join-Path $(if ($env:TEMP) { $env:TEMP } else { [IO.Path]::GetTempPath() }) 'labops-stage'
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
