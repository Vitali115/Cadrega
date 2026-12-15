// The terminal's Windows half (ConPTY through node-pty): which shell a terminal opens, and the
// readings of Windows' own tools that stand for macOS's and Linux's `ps` and `lsof`. Pure functions
// of their text, so that macOS runs every test of them; processes.ts and service.ts call them only
// on `win32`. What macOS and Linux do is not here and does not change.
import { win32 } from "node:path";
import { fileTimeToIso, windowsPowerShell, windowsSystemTool } from "../../shared/src/windows-tools";
import type { ProcessUsage } from "./usage";
import type { ProcessIdentity } from "./processes";

export type ShellKind = "pwsh" | "powershell" | "cmd";
export interface TerminalShell {
  file: string;
  /** An array for PowerShell; cmd's own command line as one string (node-pty hands it as it is). */
  args: string[] | string;
  kind: ShellKind;
}

/** Which kind a shell's executable is, by its name. */
export function shellKind(file: string): ShellKind {
  const name = win32.basename(file).toLowerCase();
  if (name === "pwsh.exe" || name === "pwsh") return "pwsh";
  if (name === "powershell.exe" || name === "powershell") return "powershell";
  return "cmd";
}

/**
 * The shell a Windows terminal opens: PowerShell 7 (`pwsh.exe`) when it is on the person's PATH,
 * else Windows PowerShell (every Windows 10/11 has it), else the person's COMSPEC, else the
 * system's cmd.exe. `exists` says whether a file is there (injected: tests, and no disk read here).
 */
export function windowsShellPath(env: NodeJS.ProcessEnv, exists: (file: string) => boolean): string {
  const path = env.Path ?? env.PATH ?? "";
  for (const dir of path.split(";")) {
    const folder = dir.trim().replace(/^"(.*)"$/, "$1");
    if (!folder || !win32.isAbsolute(folder)) continue;
    const pwsh = win32.join(folder, "pwsh.exe");
    if (exists(pwsh)) return pwsh;
  }
  const powershell = windowsPowerShell(env);
  if (exists(powershell)) return powershell;
  const comspec = env.ComSpec ?? env.COMSPEC;
  if (comspec && win32.isAbsolute(comspec) && exists(comspec)) return comspec;
  return windowsSystemTool("cmd.exe", env);
}

/**
 * How a shell runs: interactive, or one command and done (POSIX's `-lc`). PowerShell is given the
 * command encoded (`-EncodedCommand`, base64 of UTF-16LE): no quoting of the person's command can
 * go wrong on its command line. cmd is given its own command line, `/d /s /c "<command>"`: `/s`
 * makes it take what is between the outer quotes as it is.
 */
export function windowsShellArgs(file: string, command?: string): TerminalShell {
  const kind = shellKind(file);
  if (kind === "cmd") return { file, kind, args: command ? `/d /s /c "${command}"` : "/d" };
  return {
    file,
    kind,
    args: command ? ["-NoLogo", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")] : ["-NoLogo"],
  };
}

/** The shell and its arguments for a Windows terminal. */
export function windowsTerminalShell(env: NodeJS.ProcessEnv, exists: (file: string) => boolean, command?: string): TerminalShell {
  return windowsShellArgs(windowsShellPath(env, exists), command);
}

/**
 * The `processes` script's lines (windows-tools.ts `WINDOWS_PS_SOURCES`): pid, parent, start as a
 * FILETIME, image name, separated by tabs. The start is written as an ISO instant (UTC, ms): two
 * readings of one process write it the same, and a later number is a later process.
 */
export function parseWindowsProcesses(text: string): ProcessIdentity[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^(\d+)\t(\d+)\t(\d+)\t(.*)$/.exec(line.replace(/^﻿/, "").replace(/\s+$/, ""));
    if (!match) return [];
    const pid = Number(match[1]);
    // Pid 0 is the system's idle process: never anyone's, never a parent anyone shares.
    if (!pid) return [];
    return [{ pid, ppid: Number(match[2]), started: fileTimeToIso(match[3]!), command: match[4]!.trim() }];
  });
}

/** The `usage` script's lines: pid, working set (bytes), CPU (percent of one core), start. */
export function parseWindowsUsage(text: string): Map<number, ProcessUsage> {
  const out = new Map<number, ProcessUsage>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+)\t(\d+)\t(\d+(?:[.,]\d+)?)\t(\d+)\s*$/.exec(line.replace(/^﻿/, ""));
    if (!m || !Number(m[1])) continue;
    out.set(Number(m[1]), { rssKb: Math.round(Number(m[2]) / 1024), cpu: Number(m[3]!.replace(",", ".")), started: fileTimeToIso(m[4]!) });
  }
  return out;
}

/** A local address's port, `127.0.0.1:5173`, `[::1]:5173`, `[fe80::1%4]:5173`, `*:5173`. */
function portOf(address: string): number | undefined {
  const port = Number(/:(\d+)$/.exec(address)?.[1]);
  return port > 0 && port <= 65535 ? port : undefined;
}

/**
 * `netstat -ano -p TCP` and `-p TCPv6`: the listening TCP ports of each process. A line is
 * `TCP <local> <foreign> <state> <pid>`; the state's word is in Windows' language (LISTENING,
 * ABHÖREN, IN ASCOLTO…), so a listening socket is told by what does not change: its foreign
 * address is nobody (`0.0.0.0:0`, `[::]:0`, `*:*`). Pid 0 and 4 (the system) are nobody's.
 */
export function parseNetstatListeners(text: string): Map<number, number[]> {
  const found = new Map<number, number[]>();
  for (const raw of text.split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length < 5 || !/^TCP(v6)?$/i.test(parts[0]!)) continue;
    const local = parts[1]!,
      foreign = parts[2]!,
      pid = Number(parts.at(-1));
    if (!/^(0\.0\.0\.0:0|\[::\]:0|\*:\*)$/.test(foreign)) continue;
    if (!Number.isInteger(pid) || pid <= 4) continue;
    const port = portOf(local);
    if (port === undefined) continue;
    found.set(pid, [...new Set([...(found.get(pid) ?? []), port])]);
  }
  return found;
}

/** Whether `child` can be the child of `parent` on Windows: its parent's number may have been given to a later process. */
export function startedAfter(child: ProcessIdentity, parent: ProcessIdentity): boolean {
  return !child.started || !parent.started || child.started >= parent.started;
}
