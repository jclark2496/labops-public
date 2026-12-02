# LabOps "Always signed in for simulations" (Windows guest). Run elevated.
#   -Mode Enable   auto-logon for the lab user (password in an LSA secret, not the registry), no lock
#                  screen / idle lock / RDP session limits, power never sleeps, and a SYSTEM task that
#                  returns a disconnected session to the console. Prior values are backed up first.
#   -Mode Restore  put every changed value back from that backup and remove the task.
#   -Mode Status   report the current state. Never prints or logs the password.
# Inputs (env): LABOPS_SI_USER, LABOPS_SI_PASSWORD (both optional: they default to the existing Winlogon
# user and the password the machine already has saved for auto-logon).
param([ValidateSet('Enable', 'Restore', 'Status')] [string] $Mode = 'Enable')
$ErrorActionPreference = 'Stop'
$root       = Join-Path $env:ProgramData 'LabOps'
$backupFile = Join-Path $root 'signed-in-backup.json'
$returnPs1  = Join-Path $root 'return-to-console.ps1'
$taskName   = 'LabOpsReturnToConsole'
$wl         = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'

$lsaSource = @'
using System;
using System.Runtime.InteropServices;
public static class LabOpsLsa {
  [StructLayout(LayoutKind.Sequential)] struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct LSA_OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
  [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr systemName, ref LSA_OBJECT_ATTRIBUTES attrs, uint access, out IntPtr handle);
  [DllImport("advapi32.dll", EntryPoint = "LsaStorePrivateData")] static extern uint LsaStore(IntPtr h, ref LSA_UNICODE_STRING key, ref LSA_UNICODE_STRING data);
  [DllImport("advapi32.dll", EntryPoint = "LsaStorePrivateData")] static extern uint LsaRemove(IntPtr h, ref LSA_UNICODE_STRING key, IntPtr data);
  [DllImport("advapi32.dll")] static extern uint LsaRetrievePrivateData(IntPtr h, ref LSA_UNICODE_STRING key, out IntPtr data);
  [DllImport("advapi32.dll")] static extern uint LsaFreeMemory(IntPtr p);
  [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr h);
  [DllImport("advapi32.dll")] static extern int LsaNtStatusToWinError(uint s);
  static LSA_UNICODE_STRING Str(string s, out IntPtr mem) {
    mem = Marshal.StringToHGlobalUni(s);
    LSA_UNICODE_STRING u = new LSA_UNICODE_STRING();
    u.Length = (ushort)(s.Length * 2); u.MaximumLength = (ushort)(s.Length * 2 + 2); u.Buffer = mem; return u;
  }
  static IntPtr Open() {
    LSA_OBJECT_ATTRIBUTES a = new LSA_OBJECT_ATTRIBUTES(); a.Length = Marshal.SizeOf(typeof(LSA_OBJECT_ATTRIBUTES));
    IntPtr h; uint st = LsaOpenPolicy(IntPtr.Zero, ref a, 0x24, out h);
    if (st != 0) throw new Exception("LsaOpenPolicy failed: " + LsaNtStatusToWinError(st));
    return h;
  }
  public static void Store(string name, string value) {
    IntPtr h = Open(), km = IntPtr.Zero, vm = IntPtr.Zero;
    try { LSA_UNICODE_STRING k = Str(name, out km), v = Str(value, out vm); uint st = LsaStore(h, ref k, ref v); if (st != 0) throw new Exception("LsaStorePrivateData failed: " + LsaNtStatusToWinError(st)); }
    finally { if (km != IntPtr.Zero) Marshal.FreeHGlobal(km); if (vm != IntPtr.Zero) { Marshal.Copy(new byte[value.Length * 2 + 2], 0, vm, value.Length * 2 + 2); Marshal.FreeHGlobal(vm); } LsaClose(h); }
  }
  public static string Get(string name) {
    IntPtr h = Open(), km = IntPtr.Zero;
    try {
      LSA_UNICODE_STRING k = Str(name, out km); IntPtr data;
      uint st = LsaRetrievePrivateData(h, ref k, out data);
      if (st == 0xC0000034) return null;
      if (st != 0) throw new Exception("LsaRetrievePrivateData failed: " + LsaNtStatusToWinError(st));
      try { LSA_UNICODE_STRING u = (LSA_UNICODE_STRING)Marshal.PtrToStructure(data, typeof(LSA_UNICODE_STRING)); return Marshal.PtrToStringUni(u.Buffer, u.Length / 2); }
      finally { LsaFreeMemory(data); }
    } finally { if (km != IntPtr.Zero) Marshal.FreeHGlobal(km); LsaClose(h); }
  }
  public static void Remove(string name) {
    IntPtr h = Open(), km = IntPtr.Zero;
    try { LSA_UNICODE_STRING k = Str(name, out km); uint st = LsaRemove(h, ref k, IntPtr.Zero); if (st != 0 && st != 0xC0000034) throw new Exception("LsaStorePrivateData(delete) failed: " + LsaNtStatusToWinError(st)); }
    finally { if (km != IntPtr.Zero) Marshal.FreeHGlobal(km); LsaClose(h); }
  }
}
'@
if (-not ('LabOpsLsa' -as [type])) { Add-Type -TypeDefinition $lsaSource -Language CSharp }
Add-Type -AssemblyName System.Security

# ---- helpers ----
function Get-Sessions {
    $rows = @()
    foreach ($line in (& query user 2>$null)) {
        if ($line -match '^\s*>?(?<u>\S+)\s+(?:(?<s>\S+)\s+)?(?<id>\d+)\s+(?<st>Active|Disc)\b') {
            $rows += [pscustomobject]@{ user = $Matches['u']; id = [int]$Matches['id']; state = $Matches['st'] }
        }
    }
    return $rows
}
function Get-RegValue($path, $name) {
    $p = Get-ItemProperty -Path $path -ErrorAction SilentlyContinue
    if ($p -and ($p.PSObject.Properties.Name -contains $name)) { return $p.$name }
    return $null
}
function Set-RegValue($path, $name, $value, $type) {
    if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
    New-ItemProperty -Path $path -Name $name -Value $value -PropertyType $type -Force | Out-Null
}
function Protect-Text([string] $t) { [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t), $null, 'LocalMachine')) }
function Unprotect-Text([string] $b) { [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($b), $null, 'LocalMachine')) }

# (path, name, type) values this setting may change. DefaultPassword is handled separately.
$regTargets = @(
    @($wl, 'AutoAdminLogon', 'String'), @($wl, 'DefaultUserName', 'String'), @($wl, 'DefaultDomainName', 'String'), @($wl, 'AutoLogonCount', 'DWord'),
    @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System', 'InactivityTimeoutSecs', 'DWord'),
    @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System', 'DisableLockWorkstation', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization', 'NoLockScreen', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services', 'MaxDisconnectionTime', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services', 'MaxIdleTime', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services', 'MaxConnectionTime', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services', 'fResetBroken', 'DWord'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows\Control Panel\Desktop', 'ScreenSaveActive', 'String'),
    @('HKLM:\SOFTWARE\Policies\Microsoft\Windows\Control Panel\Desktop', 'ScreenSaverIsSecure', 'String'),
    @('HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp', 'MaxDisconnectionTime', 'DWord'),
    @('HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp', 'MaxIdleTime', 'DWord'),
    @('HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp', 'fResetBroken', 'DWord')
)
$enabledValues = @{
    'AutoAdminLogon' = '1'; 'InactivityTimeoutSecs' = 0; 'DisableLockWorkstation' = 1; 'NoLockScreen' = 1
    'MaxDisconnectionTime' = 0; 'MaxIdleTime' = 0; 'MaxConnectionTime' = 0; 'fResetBroken' = 0
    'ScreenSaveActive' = '0'; 'ScreenSaverIsSecure' = '0'
}
# (subgroup, setting) power values forced to 0 = never sleep / hibernate / blank / spin down / lock on wake.
$powerTargets = @(@('SUB_SLEEP', 'STANDBYIDLE'), @('SUB_SLEEP', 'HIBERNATEIDLE'), @('SUB_VIDEO', 'VIDEOIDLE'), @('SUB_DISK', 'DISKIDLE'), @('SUB_NONE', 'CONSOLELOCK'))
function Get-PowerIdx($sub, $set) {
    try {
        $o = (& powercfg /query SCHEME_CURRENT $sub $set) -join "`n"
        $ac = [regex]::Match($o, 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)'); $dc = [regex]::Match($o, 'Current DC Power Setting Index:\s*0x([0-9a-fA-F]+)')
        if (-not $ac.Success) { return $null }
        return @{ ac = [Convert]::ToInt64($ac.Groups[1].Value, 16); dc = $(if ($dc.Success) { [Convert]::ToInt64($dc.Groups[1].Value, 16) } else { $null }) }
    } catch { return $null }
}
function Set-PowerIdx($sub, $set, $ac, $dc) {
    & powercfg /setacvalueindex SCHEME_CURRENT $sub $set $ac | Out-Null
    if ($null -ne $dc) { & powercfg /setdcvalueindex SCHEME_CURRENT $sub $set $dc | Out-Null }
}
function Get-Plain-Password {
    if ($env:LABOPS_SI_PASSWORD) { return $env:LABOPS_SI_PASSWORD }
    $lsa = [LabOpsLsa]::Get('DefaultPassword'); if ($lsa) { return $lsa }
    $reg = Get-RegValue $wl 'DefaultPassword'; if ($reg) { return [string] $reg }
    return $null
}
function Test-LocalCredential([string] $user, [string] $pw) {
    try {
        Add-Type -AssemblyName System.DirectoryServices.AccountManagement
        $ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext('Machine')
        return [bool] $ctx.ValidateCredentials($user, $pw)
    } catch { return $null }
}
function Write-Result($obj) { ($obj | ConvertTo-Json -Compress -Depth 6) }

if ($Mode -eq 'Status') {
    $t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Write-Result @{
        mode = 'status'; enabled = [bool](Test-Path $backupFile); autoLogon = (Get-RegValue $wl 'AutoAdminLogon'); user = (Get-RegValue $wl 'DefaultUserName')
        passwordInRegistry = ($null -ne (Get-RegValue $wl 'DefaultPassword')); passwordInLsa = ($null -ne [LabOpsLsa]::Get('DefaultPassword'))
        task = $(if ($t) { [string] $t.State } else { 'absent' }); sessions = @(Get-Sessions)
    }
    return
}

if ($Mode -eq 'Restore') {
    if (-not (Test-Path $backupFile)) { Write-Result @{ mode = 'restore'; restored = $false; reason = 'no backup found - nothing to restore' }; return }
    $b = Get-Content -Raw -Path $backupFile | ConvertFrom-Json
    foreach ($r in @($b.registry)) {
        if (-not $r.exists) { Remove-ItemProperty -Path $r.path -Name $r.name -ErrorAction SilentlyContinue }
        else {
            $val = $r.value; if ($r.type -eq 'DWord') { $val = [int] $val }
            Set-RegValue $r.path $r.name $val $r.type
        }
    }
    # password: back where it was (registry value and/or LSA secret)
    if ($b.password.registryProtected) { Set-RegValue $wl 'DefaultPassword' (Unprotect-Text $b.password.registryProtected) 'String' } else { Remove-ItemProperty -Path $wl -Name 'DefaultPassword' -ErrorAction SilentlyContinue }
    if ($b.password.lsaProtected) { [LabOpsLsa]::Store('DefaultPassword', (Unprotect-Text $b.password.lsaProtected)) } else { [LabOpsLsa]::Remove('DefaultPassword') }
    foreach ($p in @($b.power)) { Set-PowerIdx $p.sub $p.set $p.ac $p.dc }
    & powercfg /setactive SCHEME_CURRENT | Out-Null
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Path $returnPs1, $backupFile -Force -ErrorAction SilentlyContinue
    Write-Result @{ mode = 'restore'; restored = $true; registryValues = @($b.registry).Count; powerValues = @($b.power).Count }
    return
}

# ---------------- Enable ----------------
if (-not (Test-Path $returnPs1)) { throw 'return-to-console.ps1 was not deployed to ' + $root }
# Only SYSTEM and Administrators may change files a SYSTEM task executes.
& icacls $root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null

$user = $env:LABOPS_SI_USER; if (-not $user) { $user = Get-RegValue $wl 'DefaultUserName' }
if (-not $user) { throw 'no lab user: the VM has no saved auto-logon user and none was supplied' }
if ($user -match '\\') { $user = ($user -split '\\')[-1] }
$pw = Get-Plain-Password
if (-not $pw) { throw 'no saved password for the lab user' }
$valid = Test-LocalCredential $user $pw
if ($valid -eq $false) { throw "the saved password for '$user' is not accepted by this machine - fix the saved credential first" }

# 1) back up everything we are about to change (once)
if (-not (Test-Path $backupFile)) {
    $reg = foreach ($t in $regTargets) {
        $v = Get-RegValue $t[0] $t[1]
        @{ path = $t[0]; name = $t[1]; type = $t[2]; exists = ($null -ne $v); value = $(if ($null -ne $v) { $v } else { $null }) }
    }
    $power = foreach ($pt in $powerTargets) {
        $i = Get-PowerIdx $pt[0] $pt[1]
        if ($i) { @{ sub = $pt[0]; set = $pt[1]; ac = $i.ac; dc = $i.dc } }
    }
    $regPw = Get-RegValue $wl 'DefaultPassword'; $lsaPw = [LabOpsLsa]::Get('DefaultPassword')
    $backup = @{
        version = 1; createdUtc = (Get-Date).ToUniversalTime().ToString('o'); user = $user
        registry = @($reg); power = @($power)
        password = @{ registryProtected = $(if ($regPw) { Protect-Text ([string] $regPw) } else { $null }); lsaProtected = $(if ($lsaPw) { Protect-Text $lsaPw } else { $null }) }
    }
    [IO.File]::WriteAllText($backupFile, ($backup | ConvertTo-Json -Depth 8))
    & icacls $backupFile /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
}

# 2) auto-logon: user in Winlogon, password in the LSA secret (not readable from the registry)
$domain = Get-RegValue $wl 'DefaultDomainName'; if (-not $domain) { $domain = '.' }
Set-RegValue $wl 'AutoAdminLogon' '1' 'String'
Set-RegValue $wl 'DefaultUserName' $user 'String'
Set-RegValue $wl 'DefaultDomainName' $domain 'String'
Remove-ItemProperty -Path $wl -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
[LabOpsLsa]::Store('DefaultPassword', $pw)
$roundTrip = ([LabOpsLsa]::Get('DefaultPassword') -ceq $pw)
if (-not $roundTrip) { throw 'LSA secret did not read back; auto-logon left on the registry value' }
Remove-ItemProperty -Path $wl -Name 'DefaultPassword' -ErrorAction SilentlyContinue
$pw = $null

# 3) never lock, never time out the session, RDP sessions never end
foreach ($t in $regTargets) {
    if ($t[0] -eq $wl) { continue }   # Winlogon values were set in step 2
    if (-not $enabledValues.ContainsKey($t[1])) { continue }
    Set-RegValue $t[0] $t[1] $enabledValues[$t[1]] $t[2]
}
# 4) power: never sleep / hibernate / blank / spin down, and no password on wake
foreach ($pt in $powerTargets) { if (Get-PowerIdx $pt[0] $pt[1]) { Set-PowerIdx $pt[0] $pt[1] 0 0 } }   # skip settings this Windows build does not expose
& powercfg /setactive SCHEME_CURRENT | Out-Null

# 5) SYSTEM task: RDP disconnect (events 24/40) + 2-minute watchdog -> tscon the session back to the console
$arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $returnPs1 + '"'
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>LabOps: return a disconnected demo session to the console</Description></RegistrationInfo>
  <Triggers>
    <EventTrigger><Enabled>true</Enabled><Delay>PT3S</Delay><Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational"&gt;&lt;Select Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational"&gt;*[System[(EventID=24 or EventID=40)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription></EventTrigger>
    <TimeTrigger><Repetition><Interval>PT2M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT1M</ExecutionTimeLimit><Enabled>true</Enabled></Settings>
  <Actions Context="Author"><Exec><Command>powershell.exe</Command><Arguments>$arg</Arguments></Exec></Actions>
</Task>
"@
Register-ScheduledTask -TaskName $taskName -Xml $xml -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 4
Write-Result @{
    mode = 'enable'; ok = $true; user = $user; passwordAccepted = $valid; passwordStore = 'lsa'; task = [string] (Get-ScheduledTask -TaskName $taskName).State
    sessions = @(Get-Sessions)
}
