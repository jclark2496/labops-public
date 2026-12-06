# Ransomware behaviour for CryptoGuard. CryptoGuard watches for a process rapidly rewriting many DOCUMENT files
# with high-entropy data in user-data locations, so this builds a throwaway folder of 200 document-type files
# (docx/xlsx/pdf/jpg/txt, 16 KB each) under the Public Documents folder, then overwrites each with random bytes
# and renames it, as ransomware does. Only the pack-created folder is touched; cleanup removes it.
Register-LabOpsScenario -Id 'ransom-canary' -Run {
    param($ctx)
    $root  = Join-Path ([Environment]::GetFolderPath('CommonDocuments')) 'LabOpsDetect-ransom-canary'
    $count = 200
    $exts  = @('docx', 'xlsx', 'pdf', 'jpg', 'txt')
    if ($ctx.dryRun) { return [pscustomobject]@{ wouldCreate = $root; files = $count; types = $exts; action = 'overwrite with random bytes + rename to .labopslock'; note = 'throwaway canary folder only'; mechanism = 'cryptoguard-canary' } }
    if (Test-Path $root) { Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $seed = [Text.Encoding]::ASCII.GetBytes(('LabOps canary document - FAKE TEST CONTENT. ' * 400))
    for ($i = 0; $i -lt $count; $i++) {
        $bytes = New-Object byte[] 16384
        [Array]::Copy($seed, $bytes, [Math]::Min($seed.Length, $bytes.Length))
        [IO.File]::WriteAllBytes((Join-Path $root ("doc{0:D3}.{1}" -f $i, $exts[$i % $exts.Count])), $bytes)
    }
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $changed = 0; $stopped = $null
    try {
        foreach ($f in Get-ChildItem -LiteralPath $root -File) {
            $bytes = New-Object byte[] 16384
            $rng.GetBytes($bytes)
            [IO.File]::WriteAllBytes($f.FullName, $bytes)
            Rename-Item -LiteralPath $f.FullName -NewName ($f.Name + '.labopslock') -ErrorAction Stop
            $changed++
        }
    } catch { $stopped = $_.Exception.Message }
    [pscustomobject]@{ folder = $root; filesEncrypted = $changed; of = $count; stoppedBy = $stopped; mechanism = 'cryptoguard-canary' }
} -Cleanup {
    $root = Join-Path ([Environment]::GetFolderPath('CommonDocuments')) 'LabOpsDetect-ransom-canary'
    if (Test-Path $root) { Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue }
    $old = Join-Path (Get-LabOpsDataRoot) 'ransom-canary'
    if (Test-Path $old) { Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }
}
