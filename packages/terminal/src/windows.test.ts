import { describe, expect, it } from "vitest";
import { descendants, type ProcessIdentity } from "./processes";
import {
  parseNetstatListeners,
  parseWindowsProcesses,
  parseWindowsUsage,
  shellKind,
  startedAfter,
  windowsShellArgs,
  windowsShellPath,
  windowsTerminalShell,
} from "./windows";

const ENV = { SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\system32\\cmd.exe" };
const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

describe("the shell of a Windows terminal", () => {
  it("prefers PowerShell 7 on the PATH, then Windows PowerShell, then COMSPEC, then cmd", () => {
    const pwsh = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
    const there = (...files: string[]) => (file: string) => files.includes(file);
    const env = { ...ENV, Path: 'C:\\Windows\\system32;"C:\\Program Files\\PowerShell\\7";relative\\bin;' };
    expect(windowsShellPath(env, there(pwsh, POWERSHELL))).toBe(pwsh);
    expect(windowsShellPath(env, there(POWERSHELL))).toBe(POWERSHELL);
    expect(windowsShellPath(env, there(ENV.ComSpec))).toBe(ENV.ComSpec);
    expect(windowsShellPath({ SystemRoot: "D:\\Win" }, there())).toBe("D:\\Win\\System32\\cmd.exe");
    // A relative folder on the PATH is never searched.
    expect(windowsShellPath({ ...ENV, PATH: "bin" }, (f) => f === "bin\\pwsh.exe")).not.toContain("bin\\pwsh.exe");
  });

  it("knows each kind by its executable's name", () => {
    expect(shellKind("C:\\x\\PWSH.EXE")).toBe("pwsh");
    expect(shellKind(POWERSHELL)).toBe("powershell");
    expect(shellKind("C:\\Windows\\System32\\cmd.exe")).toBe("cmd");
  });

  it("runs one command encoded in PowerShell, and with /d /s /c in cmd", () => {
    const command = `npm run dev -- --host "0.0.0.0" & echo 'done' ; $env:X`;
    const ps = windowsShellArgs(POWERSHELL, command);
    expect(ps.args).toEqual(["-NoLogo", "-EncodedCommand", expect.any(String)]);
    expect(Buffer.from((ps.args as string[])[2]!, "base64").toString("utf16le")).toBe(command);
    expect(windowsShellArgs(POWERSHELL).args).toEqual(["-NoLogo"]);
    const cmd = windowsShellArgs("C:\\Windows\\System32\\cmd.exe", 'echo "hi" && dir');
    expect(cmd.args).toBe('/d /s /c "echo "hi" && dir"');
    expect(windowsShellArgs("C:\\Windows\\System32\\cmd.exe").args).toBe("/d");
  });

  it("puts the two together", () => {
    const shell = windowsTerminalShell(ENV, (f) => f === POWERSHELL, "node server.js");
    expect(shell.file).toBe(POWERSHELL);
    expect(shell.kind).toBe("powershell");
  });
});

describe("Windows' process readings", () => {
  // 133780000000000000 FILETIME = 2024-12-03T04:26:40.000Z
  const at = (ms: number) => String((BigInt(ms) + 11_644_473_600_000n) * 10_000n);
  const t0 = Date.parse("2026-12-08T10:00:00.000Z");

  it("reads the processes script: pid, parent, start, image name", () => {
    const text = [
      "\uFEFF0\t0\t0\tSystem Idle Process",
      "4\t0\t0\tSystem",
      `1200\t900\t${at(t0)}\tpwsh.exe`,
      `1300\t1200\t${at(t0 + 1500)}\tnode.exe\r`,
      "garbage line",
      `1400\t1300\t${at(t0 + 2000)}\tMy App With Spaces.exe`,
    ].join("\r\n");
    expect(parseWindowsProcesses(text)).toEqual([
      { pid: 4, ppid: 0, started: "", command: "System" },
      { pid: 1200, ppid: 900, started: "2026-12-08T10:00:00.000Z", command: "pwsh.exe" },
      { pid: 1300, ppid: 1200, started: "2026-12-08T10:00:01.500Z", command: "node.exe" },
      { pid: 1400, ppid: 1300, started: "2026-12-08T10:00:02.000Z", command: "My App With Spaces.exe" },
    ]);
    expect(Date.parse(parseWindowsProcesses(`7\t1\t${at(t0)}\tx.exe`)[0]!.started)).toBe(t0);
  });

  it("reads the usage script, its start written as the processes' is", () => {
    const usage = parseWindowsUsage([`1300\t104857600\t37\t${at(t0 + 1500)}`, `1400\t2048\t0\t${at(t0)}`, "0\t8192\t99\t0", "x"].join("\r\n"));
    expect(usage.get(1300)).toEqual({ rssKb: 102400, cpu: 37, started: "2026-12-08T10:00:01.500Z" });
    expect(usage.get(1400)).toEqual({ rssKb: 2, cpu: 0, started: "2026-12-08T10:00:00.000Z" });
    expect(usage.has(0)).toBe(false);
  });

  it("does not take a later process with a reused number for a child", () => {
    const shell: ProcessIdentity = { pid: 10, ppid: 1, started: "2026-12-08T10:00:00.000Z", command: "pwsh.exe" };
    const child: ProcessIdentity = { pid: 11, ppid: 10, started: "2026-12-08T10:00:05.000Z", command: "node.exe" };
    // Started BEFORE the shell: its parent was an earlier process that had number 10.
    const stranger: ProcessIdentity = { pid: 12, ppid: 10, started: "2026-12-08T09:00:00.000Z", command: "svc.exe" };
    expect(startedAfter(child, shell)).toBe(true);
    expect(startedAfter(stranger, shell)).toBe(false);
    expect(descendants(shell, [shell, child, stranger], "win32").map((p) => p.pid)).toEqual([10, 11]);
    // macOS and Linux keep their walk exactly (a parent's end reparents there).
    expect(descendants(shell, [shell, child, stranger], "darwin").map((p) => p.pid)).toEqual([10, 11, 12]);
    expect(descendants(shell, [shell, child, stranger], "linux").map((p) => p.pid)).toEqual([10, 11, 12]);
  });
});

describe("netstat's listening ports", () => {
  it("takes a listening socket by its foreign address, whatever the language of its state", () => {
    const v4 = [
      "",
      "Active Connections",
      "",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012",
      "  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4",
      "  TCP    127.0.0.1:5173         0.0.0.0:0              IN ASCOLTO      4321",
      "  TCP    127.0.0.1:5173         127.0.0.1:52000        ESTABLISHED     4321",
      "  TCP    192.168.1.5:3000       0.0.0.0:0              ABHÖREN         4321",
      "  TCP    127.0.0.1:52000        127.0.0.1:5173         ESTABLISHED     9999",
      "  UDP    0.0.0.0:5353           *:*                                    2222",
    ].join("\r\n");
    const v6 = [
      "  TCP    [::]:135               [::]:0                 LISTENING       1012",
      "  TCP    [::1]:5173             [::]:0                 LISTENING       4321",
      "  TCP    [fe80::1%12]:8080      [::]:0                 LISTENING       777",
      "  TCP    [::1]:5173             [::1]:52001            ESTABLISHED     4321",
    ].join("\r\n");
    const a = parseNetstatListeners(v4);
    expect(a.get(4321)).toEqual([5173, 3000]);
    expect(a.get(1012)).toEqual([135]);
    expect(a.has(4)).toBe(false);
    expect(a.has(9999)).toBe(false);
    expect(a.has(2222)).toBe(false);
    const b = parseNetstatListeners(v6);
    expect(b.get(4321)).toEqual([5173]);
    expect(b.get(777)).toEqual([8080]);
  });
});
