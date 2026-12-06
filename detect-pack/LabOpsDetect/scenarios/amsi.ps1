# AMSI script scanning, based on the Sophos AMSI Protection test (KBA-000007031): download the EICAR test file
# from sophostest.com with Invoke-WebRequest and hand the decoded text to IEX, so AMSI scans a script whose content
# IS the EICAR string (Sophos reports AMSI/Eicar-A2). Attempt 1 decodes the response bytes and IEXes the text itself.
# Attempt 2 is the KBA's exact form (base64 of the response object, IEX of a Write-Host wrapper). If neither is
# blocked, a fallback runs the inert Invoke-Mimikatz string from a .ps1 FILE under chain-tmp (-File), the form that
# fires AMSI/Mimikatz-D on TARGET1. Nothing is dumped: the string is only an argument to Write-Output.
# Debug output: a transcript in <data root>\debug, plus a `cmd /c rem LABOPS-AMSI <summary>` marker (visible in
# Fusion process events) from the task and one from the pack. The transcript and fallback file are removed after.
# Every web call is -UseBasicParsing with -TimeoutSec 20 (an earlier build without them stalled after the DNS lookup),
# the task emits a progress marker (cmd /c rem LABOPS-AMSI-T <n> <what>) before and after the download, after each IEX
# and after the fallback, and the pack ends the scheduled task if its wait times out.
# Runs in the interactive session (AMSI scans the user's PowerShell host) and waits so the outcome is reported.
Register-LabOpsScenario -Id 'amsi' -Run {
    param($ctx)
    $sc = $ctx.scenario
    $url = 'https://sophostest.com/files/sophostest_av_eicar.com'
    Assert-UrlAllowed -Url $url -Scenario $sc
    $root = Get-LabOpsDataRoot
    $dbg  = Join-Path $root 'debug'
    $tmp  = Join-Path $root 'chain-tmp'
    $fb   = Join-Path $tmp 'labops-amsi-fallback.ps1'
    $log  = Join-Path $dbg 'amsi-transcript.txt'
    $inner = @'
$ErrorActionPreference = 'Continue'
$dbg = '__DBG__'
$log = '__LOG__'
$fb  = '__FB__'
$url = '__URL__'
$steps = New-Object System.Collections.ArrayList
$script:tx = $false
function Start-Tx { try { Start-Transcript -Path $log -Append -Force | Out-Null; $script:tx = $true } catch {} }
function Stop-Tx { if ($script:tx) { try { Stop-Transcript | Out-Null } catch {}; $script:tx = $false } }
function Clean([string]$s) { if (-not $s) { return '' }; $t = ($s -replace '[^A-Za-z0-9 _:.=,/-]', '_'); if ($t.Length -gt 80) { $t = $t.Substring(0, 80) }; return $t }
$script:n = 0
function Mark([string]$m) {
  $script:n++
  $t = (($m -replace '[^A-Za-z0-9 _:.=,/-]', '_'))
  if ($t.Length -gt 200) { $t = $t.Substring(0, 200) }
  try { Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', ('rem LABOPS-AMSI-T ' + $script:n + ' ' + $t)) -WindowStyle Hidden -Wait } catch {}
}
function Step([string]$m) { [void]$steps.Add($m); try { Write-Output ('[LABOPS-AMSI] ' + $m) } catch {} }
function IsBlocked($e) { return (("$($e.FullyQualifiedErrorId) $($e.Exception.Message)") -match 'MaliciousContent|malicious|antivirus|blocked') }
$blocked = $false
try {
  try { New-Item -ItemType Directory -Force -Path $dbg | Out-Null } catch {}
  Start-Tx
  Mark 'task-start'
  Step ('start ps=' + $PSVersionTable.PSVersion.ToString() + ' user=' + (Clean $env:USERNAME))
  # Attempt 1: decode the response bytes and IEX the text itself.
  try {
    Mark 'a1 download-before'
    $r1 = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri $url
    $b1 = $r1.Content
    if ($b1 -is [string]) { $b1 = [System.Text.Encoding]::UTF8.GetBytes($b1) }
    $txt = [System.Text.Encoding]::UTF8.GetString($b1)
    Step ('a1 download http=' + [int]$r1.StatusCode + ' len=' + $b1.Length + ' ctype=' + (Clean ([string]$r1.Headers['Content-Type'])) + ' looksEicar=' + [bool]($txt -match '^X5O'))
    Mark ('a1 download-after http=' + [int]$r1.StatusCode + ' len=' + $b1.Length)
    Step 'a1 iex start'
    Mark 'a1 iex-before'
    IEX $txt
    Step 'a1 iex returned'
    Mark 'a1 iex-after-returned'
  } catch {
    Step ('a1 error id=' + (Clean $_.FullyQualifiedErrorId) + ' msg=' + (Clean $_.Exception.Message))
    Mark ('a1 error id=' + (Clean $_.FullyQualifiedErrorId) + ' msg=' + (Clean $_.Exception.Message))
    if (IsBlocked $_) { $blocked = $true; Step 'a1 AMSI-blocked'; Mark 'a1 AMSI-blocked' }
  }
  # Attempt 2: the KBA's exact form. Transcription is paused around it so the decoded text is never written to disk.
  if (-not $blocked) {
    try {
      Mark 'a2 download-before'
      $resp = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri $url
      $eicar = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($resp))
      Step ('a2 download http=' + [int]$resp.StatusCode + ' stringLen=' + ([string]$resp).Length + ' b64len=' + $eicar.Length)
      Mark ('a2 download-after http=' + [int]$resp.StatusCode + ' stringLen=' + ([string]$resp).Length)
      Step 'a2 iex start'
      Mark 'a2 iex-before'
      Stop-Tx
      try { IEX 'Write-Host([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($eicar)))' } finally { Start-Tx }
      Step 'a2 iex returned'
      Mark 'a2 iex-after-returned'
    } catch {
      Step ('a2 error id=' + (Clean $_.FullyQualifiedErrorId) + ' msg=' + (Clean $_.Exception.Message))
      Mark ('a2 error id=' + (Clean $_.FullyQualifiedErrorId) + ' msg=' + (Clean $_.Exception.Message))
      if (IsBlocked $_) { $blocked = $true; Step 'a2 AMSI-blocked'; Mark 'a2 AMSI-blocked' }
    }
  }
  # Fallback: inert credential-dump signature from a script FILE run with -File.
  if (-not $blocked) {
    if (Test-Path -LiteralPath $fb) {
      Step 'fb start'
      Mark 'fb before'
      try {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $fb | Out-Null
        Step ('fb exit=' + $LASTEXITCODE)
        Mark ('fb after exit=' + $LASTEXITCODE)
      } catch { Step ('fb error ' + (Clean $_.Exception.Message)) }
    } else { Step 'fb file-missing (quarantined or not written)' }
  }
} catch {
  Step ('fatal ' + (Clean $_.Exception.Message))
} finally {
  Step ('done blocked=' + $blocked)
  Mark ('task-done blocked=' + $blocked)
  Stop-Tx
  $sum = (($steps -join ' ; ') -replace '[^A-Za-z0-9 _:.=,/;\[\]-]', '_')
  if ($sum.Length -gt 1500) { $sum = $sum.Substring(0, 1500) }
  try { Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', ('rem LABOPS-AMSI ' + $sum)) -WindowStyle Hidden -Wait } catch {}
}
'@
    if ($ctx.dryRun) {
        $inner = $inner.Replace('__DBG__', $dbg).Replace('__LOG__', $log).Replace('__FB__', $fb).Replace('__URL__', $url)
        return (Invoke-InteractiveOnce -InnerCommand $inner -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds 75 -EndOnTimeout -DryRun:$true)
    }
    # Pack side (elevated): scratch dirs the task user can write to, and the fallback file the task runs with -File.
    New-Item -ItemType Directory -Force -Path $dbg | Out-Null
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try { & icacls.exe $dbg /grant '*S-1-5-32-545:(OI)(CI)M' 2>&1 | Out-Null } catch {}
    Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    $sig = 'Invoke-Mimikatz -Command ''privilege::debug sekurlsa::logonpasswords lsadump::sam'''
    Set-Content -LiteralPath $fb -Value ("Write-Output '" + $sig.Replace("'", "''") + "'") -Encoding UTF8
    $inner = $inner.Replace('__DBG__', $dbg).Replace('__LOG__', $log).Replace('__FB__', $fb).Replace('__URL__', $url)
    $res = Invoke-InteractiveOnce -InnerCommand $inner -TaskName ('LabOpsDetect_' + $sc.id) -WaitSeconds 75 -EndOnTimeout
    # Pack-side marker from the transcript's step lines (covers a task that died before its own marker), then clean up.
    $lines = @()
    if (Test-Path -LiteralPath $log) {
        $lines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Where-Object { $_ -like '`[LABOPS-AMSI`]*' } | ForEach-Object { $_.Substring(13) })
    }
    $sum = if ($lines.Count) { ($lines -join ' ; ') } else { 'no transcript written' }
    $sum = ('wait=' + $(if ($res.wait -and $res.wait.completed) { 'completed' } else { 'timeout' }) + ' ended=' + $res.endedOnTimeout + ' ; ' + $sum)
    $sum = ($sum -replace '[^A-Za-z0-9 _:.=,/;\[\]-]', '_')
    if ($sum.Length -gt 1500) { $sum = $sum.Substring(0, 1500) }
    try { Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', ('rem LABOPS-AMSI-PACK ' + $sum)) -WindowStyle Hidden -Wait } catch {}
    Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $fb -Force -ErrorAction SilentlyContinue
    $res | Add-Member -NotePropertyName transcriptSteps -NotePropertyValue ($lines.Count) -Force
    $res | Add-Member -NotePropertyName packMarker -NotePropertyValue $sum -Force
    return $res
} -Cleanup {
    $d = Join-Path (Get-LabOpsDataRoot) 'debug'
    if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    $f = Join-Path (Join-Path (Get-LabOpsDataRoot) 'chain-tmp') 'labops-amsi-fallback.ps1'
    if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
}
