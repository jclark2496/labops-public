# Read-only check of who is signed in at the VM's console, and whether that session is locked.
# It lists Windows sessions (WTS) and the sessions that currently show the lock / sign-in screen (LogonUI).
# It changes nothing, signs nobody in, and reports only: session id, station name, user name, state.
function Get-LabOpsSessionReport {
  if (-not ('LabOpsWts' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class LabOpsWts {
  [StructLayout(LayoutKind.Sequential)] struct WtsSessionInfo { public int SessionId; [MarshalAs(UnmanagedType.LPStr)] public string StationName; public int State; }
  [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSEnumerateSessions(IntPtr server, int reserved, int version, out IntPtr info, out int count);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
  [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQuerySessionInformation(IntPtr server, int id, int infoClass, out IntPtr buffer, out int length);
  static string Query(int id, int infoClass) {
    IntPtr buffer; int length;
    if (!WTSQuerySessionInformation(IntPtr.Zero, id, infoClass, out buffer, out length)) return "";
    try { return Marshal.PtrToStringAnsi(buffer) ?? ""; } finally { WTSFreeMemory(buffer); }
  }
  public static List<string[]> List() {
    var rows = new List<string[]>();
    IntPtr info; int count;
    if (!WTSEnumerateSessions(IntPtr.Zero, 0, 1, out info, out count)) return rows;
    try {
      int size = Marshal.SizeOf(typeof(WtsSessionInfo));
      for (int i = 0; i < count; i++) {
        var s = (WtsSessionInfo)Marshal.PtrToStructure(new IntPtr(info.ToInt64() + (long)i * size), typeof(WtsSessionInfo));
        // 5 = user name, 7 = domain name
        rows.Add(new[] { s.SessionId.ToString(), s.StationName ?? "", s.State.ToString(), Query(s.SessionId, 5), Query(s.SessionId, 7) });
      }
    } finally { WTSFreeMemory(info); }
    return rows;
  }
}
'@
  }
  $states = @{ '0' = 'active'; '1' = 'connected'; '2' = 'connect-query'; '3' = 'shadow'; '4' = 'disconnected'; '5' = 'idle'; '6' = 'listen'; '7' = 'reset'; '8' = 'down'; '9' = 'init' }
  $sessions = @()
  foreach ($row in [LabOpsWts]::List()) {
    if (-not $row[3]) { continue }
    $sessions += [ordered]@{ id = [int]$row[0]; station = $row[1]; user = $row[3]; domain = $row[4]; state = $(if ($states.ContainsKey($row[2])) { $states[$row[2]] } else { 'unknown' }) }
  }
  $locked = @()
  foreach ($p in @(Get-Process -Name LogonUI -ErrorAction SilentlyContinue)) { $locked += [int]$p.SessionId }
  [ordered]@{ status = 'ok'; sessions = $sessions; lockScreenSessions = @($locked | Sort-Object -Unique) }
}
