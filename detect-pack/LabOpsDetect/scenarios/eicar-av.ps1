# On-access AV: write the EICAR test file. String assembled from parts so this file holds no full literal.
Register-LabOpsScenario -Id 'eicar-av' -Run {
    param($ctx)
    $p1 = 'X5O!P%@AP[4\PZX54(P^)7CC)7}'
    $p2 = ('$' + 'EICAR') + '-STANDARD-ANTIVIRUS-' + 'TEST-FILE!' + ('$' + 'H+H*')
    $eicar = $p1 + $p2
    $dst = Join-Path ([IO.Path]::GetTempPath()) 'labops-eicar.com'
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldWrite = $dst; bytes = $eicar.Length; mechanism = 'onaccess-av' } }
    Set-Content -Path $dst -Value $eicar -Encoding Ascii -NoNewline
    Start-Sleep -Seconds 5
    [pscustomobject]@{ wrote = $dst; existsAfter = (Test-Path $dst); mechanism = 'onaccess-av' }
} -Cleanup {
    $dst = Join-Path ([IO.Path]::GetTempPath()) 'labops-eicar.com'
    if (Test-Path $dst) { Remove-Item $dst -Force -ErrorAction SilentlyContinue }
}
