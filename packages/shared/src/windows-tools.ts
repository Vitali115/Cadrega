// Windows' own tools, by their absolute paths under the system folder (never a name looked for on a
// PATH, as on macOS: processes.ts runs Cadrega's own programs by their paths). Only data and pure
// functions here: what starts them is processes.ts, through its reasons ("system ps", "system tree",
// "system acl"). Off Windows every list here is empty, so no reason gains a program on macOS or Linux.
import { win32 } from "node:path";

/** The system folder (`%SystemRoot%`, `C:\Windows` when the environment does not say). */
export function windowsSystemRoot(env: NodeJS.ProcessEnv = process.env): string {
  const named = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  // Only an absolute drive path: a relative or UNC value is not the system folder.
  return named && /^[A-Za-z]:\\/.test(named) ? win32.normalize(named) : "C:\\Windows";
}

/** A tool of `System32` by its absolute path (`netstat.exe`, `taskkill.exe`, `icacls.exe`). */
export function windowsSystemTool(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(windowsSystemRoot(env), "System32", name);
}

/** Windows PowerShell 5.1, which every Windows 10/11 has, by its absolute path. */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(windowsSystemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** The programs each Windows reason runs; empty off Windows. */
export function windowsTools(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  if (platform !== "win32") return { ps: [] as string[], tree: [] as string[], acl: [] as string[] };
  return {
    /** Processes and their use (PowerShell's CIM), the listening ports (netstat). */
    ps: [windowsSystemTool("netstat.exe", env), windowsPowerShell(env)],
    /** A process tree ended: taskkill. */
    tree: [windowsSystemTool("taskkill.exe", env)],
    /** A private file or folder restricted to this user: icacls. */
    acl: [windowsSystemTool("icacls.exe", env)],
  };
}

/** PowerShell's `-EncodedCommand`: the script as base64 of its UTF-16LE text (no quoting to get wrong on a command line). */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/**
 * The read-only scripts "system ps" may ask PowerShell (processes.ts `windowsPsInvocation` admits
 * these and nothing else), one tab-separated line per process, UTF-8:
 * - `processes`: pid, parent pid, start (FILETIME, UTC), image name;
 * - `usage`: pid, working set (bytes), CPU (percent of one core), start (FILETIME, UTC).
 */
export const WINDOWS_PS_SOURCES = {
  processes:
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
    "Get-CimInstance Win32_Process|ForEach-Object{\"{0}`t{1}`t{2}`t{3}\" -f $_.ProcessId,$_.ParentProcessId,$(if($_.CreationDate){$_.CreationDate.ToFileTimeUtc()}else{0}),$_.Name}",
  usage:
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$c=@{};" +
    "Get-CimInstance Win32_PerfFormattedData_PerfProc_Process|ForEach-Object{$c[[int]$_.IDProcess]=$_.PercentProcessorTime};" +
    "Get-CimInstance Win32_Process|ForEach-Object{\"{0}`t{1}`t{2}`t{3}\" -f $_.ProcessId,$_.WorkingSetSize,[int]$c[[int]$_.ProcessId],$(if($_.CreationDate){$_.CreationDate.ToFileTimeUtc()}else{0})}",
} as const;
export const WINDOWS_PS_SCRIPTS = {
  processes: encodePowerShell(WINDOWS_PS_SOURCES.processes),
  usage: encodePowerShell(WINDOWS_PS_SOURCES.usage),
} as const;
/** How "system ps" runs one of them. */
export function windowsPsArgs(script: keyof typeof WINDOWS_PS_SCRIPTS): string[] {
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", WINDOWS_PS_SCRIPTS[script]];
}

/** A FILETIME (100 ns since 1601, UTC) as an ISO instant; "" for none (the system's own processes). */
export function fileTimeToIso(fileTime: string): string {
  if (!/^\d{1,20}$/.test(fileTime) || /^0+$/.test(fileTime)) return "";
  const ms = Number(BigInt(fileTime) / 10_000n) - 11_644_473_600_000;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "";
}

/** icacls' arguments restricting `path` to `user` alone (processes.ts `windowsAclInvocation` admits only this shape). */
export function windowsAclArgs(path: string, user: string, folder: boolean): string[] {
  return [path, "/inheritance:r", "/grant:r", `${user}:${folder ? "(OI)(CI)F" : "F"}`];
}

/** taskkill's arguments ending `pid` with its tree; forced (`/F`) or asked to close. */
export function windowsTreeArgs(pid: number, force: boolean): string[] {
  if (!Number.isInteger(pid) || pid < 1) throw new Error(`not a process number: ${pid}`);
  return ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])];
}
