import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from './run.ts'
import { CrosstalkError, EXIT } from './types.ts'

/** An agent process keeps the lock file of an open session locked. Windows then refuses a read of the file. */
export function isLocked(path: string): boolean {
  try {
    readFileSync(path)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EBUSY'
  }
}

// The Restart Manager is the documented way of Windows to name the processes that use a file. It changes nothing here.
// The script is always the same text. The paths come in an environment variable, so they are never read as code.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class RestartManager {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct ProcessInfo {
    public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Start;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string App;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public uint Status; public uint Session; public int Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint session, uint files, string[] paths, uint apps, IntPtr app, uint services, IntPtr service);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] list, ref uint reasons);
  static void Check(int error) { if (error != 0) throw new Win32Exception(error); }
  public static int[] Owners(string path) {
    uint session, needed, count = 32, reasons = 0;
    var list = new ProcessInfo[count];
    Check(RmStartSession(out session, 0, Guid.NewGuid().ToString("N")));
    try {
      Check(RmRegisterResources(session, 1, new[] { path }, 0, IntPtr.Zero, 0, IntPtr.Zero));
      Check(RmGetList(session, out needed, ref count, list, ref reasons));
    } finally { RmEndSession(session); }
    var ids = new List<int>();
    for (int i = 0; i < count; i++) ids.Add(list[i].Id);
    return ids.ToArray();
  }
}
'@
foreach ($path in $env:CROSSTALK_FILES.Split('|')) { 'owners:' + ([RestartManager]::Owners($path) -join ',') }
`

/** The ids of the processes that use each file. PowerShell and its compiler need seconds, on a busy computer up to a minute, so ask for all files in one call. */
export async function lockOwners(paths: string[]): Promise<number[][]> {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // "|" cannot be in a Windows path. The module path of a newer PowerShell would stop this one from finding Add-Type.
  const env = { ...process.env, CROSSTALK_FILES: paths.join('|'), PSModulePath: undefined }
  const { code, stdout, stderr } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], env)
  const owners = [...stdout.matchAll(/^owners:([\d,]*)\r?$/gm)].map(([, ids]) => ids!.split(',').filter(Boolean).map(Number))
  if (code !== 0 || owners.length !== paths.length) {
    const reason = code === 'timeout' ? 'PowerShell took too long. Try again when the computer is less busy.' : stderr.trim().split('\n')[0]
    throw new CrosstalkError(`Windows did not say which process has an Antigravity CLI session open (${code}). ${reason}`.trim(), EXIT.unavailable)
  }
  return owners
}
