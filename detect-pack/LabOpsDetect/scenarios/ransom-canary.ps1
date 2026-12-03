# Ransomware-like behaviour (CryptoGuard canary): the pack creates a throwaway folder of dummy files, then
# rapidly overwrites them with random bytes and renames them to a lock extension - the mass-encrypt pattern
# Sophos Intercept X CryptoGuard detects. Only ever touches <DataRoot>\ransom-canary; real files are never
# involved, and cleanup removes the folder (CryptoGuard rollback, if it fires, is harmless here).
Register-LabOpsScenario -Id 'ransom-canary' -Run {
    param($ctx)
    $root  = Join-Path (Get-LabOpsDataRoot) 'ransom-canary'
    $count = 60
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldCreate = $root; files = $count; action = 'overwrite with random bytes + rename to .labopslock'; note = 'throwaway canary folder only'; mechanism = 'cryptoguard-canary' } }
    if (Test-Path $root) { Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    for ($i = 0; $i -lt $count; $i++) { Set-Content -Path (Join-Path $root "doc$i.txt") -Value ('canary ' * 50) -Encoding Ascii }
    $rng = New-Object System.Random
    $changed = 0
    foreach ($f in Get-ChildItem -Path $root -Filter *.txt) {
        $bytes = New-Object byte[] 4096
        $rng.NextBytes($bytes)
        [IO.File]::WriteAllBytes($f.FullName, $bytes)
        Rename-Item -Path $f.FullName -NewName ($f.Name + '.labopslock') -ErrorAction SilentlyContinue
        $changed++
    }
    [pscustomobject]@{ folder = $root; filesEncrypted = $changed; mechanism = 'cryptoguard-canary' }
} -Cleanup {
    $root = Join-Path (Get-LabOpsDataRoot) 'ransom-canary'
    if (Test-Path $root) { Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue }
}
