// Windows' halves of the core's platform helpers, run on macOS (and Linux) through their `platform`
// parameter: what Windows would do is computed, never started. And proof that macOS and Linux read
// exactly the bits and owners they always read.
import { describe, expect, it, vi } from "vitest";
import { isPipeName, localSocket, pipeNameFor, PIPE_PREFIX, socketIsFile } from "./local-socket";
import { modeExactly, modeWords, noModeBits, ownedByMe, posixPermissions, privateFileStats, privateFolderStats, restrictToUser, windowsAccount } from "./platform-fs";
import { endProcessTree, signalProcessTree, treeKillArgs } from "./process-tree";
import { OWN, own, windowsAclInvocation, windowsPsInvocation, windowsTreeInvocation } from "./processes";
import {
  encodePowerShell,
  fileTimeToIso,
  WINDOWS_PS_SCRIPTS,
  WINDOWS_PS_SOURCES,
  windowsAclArgs,
  windowsPowerShell,
  windowsPsArgs,
  windowsSystemRoot,
  windowsSystemTool,
  windowsTools,
  windowsTreeArgs,
} from "./windows-tools";

const file = (mode: number, uid = 501, nlink = 1) => ({ mode: 0o100000 | mode, uid, nlink, isFile: () => true, isDirectory: () => false });
const folder = (mode: number, uid = 501) => ({ mode: 0o040000 | mode, uid, isDirectory: () => true });

describe("Windows' own tools, by their paths", () => {
  it("finds the system folder, never a relative or UNC one", () => {
    expect(windowsSystemRoot({ SystemRoot: "D:\\WINNT" })).toBe("D:\\WINNT");
    expect(windowsSystemRoot({ windir: "C:\\Windows\\" })).toBe("C:\\Windows\\");
    expect(windowsSystemRoot({ SystemRoot: "Windows" })).toBe("C:\\Windows");
    expect(windowsSystemRoot({ SystemRoot: "\\\\server\\share" })).toBe("C:\\Windows");
    expect(windowsSystemRoot({})).toBe("C:\\Windows");
    expect(windowsSystemTool("taskkill.exe", { SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(windowsPowerShell({})).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  it("gives no reason a program off Windows", () => {
    for (const platform of ["darwin", "linux"] as const) expect(windowsTools(platform)).toEqual({ ps: [], tree: [], acl: [] });
    const tools = windowsTools("win32", { SystemRoot: "C:\\Windows" });
    expect(tools.ps).toEqual(["C:\\Windows\\System32\\netstat.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"]);
    expect(tools.tree).toEqual(["C:\\Windows\\System32\\taskkill.exe"]);
    expect(tools.acl).toEqual(["C:\\Windows\\System32\\icacls.exe"]);
    if (process.platform !== "win32") {
      expect(OWN["system tree"]!.runs).toEqual([]);
      expect(OWN["system acl"]!.runs).toEqual([]);
      expect(OWN["system ps"]!.runs.some((run) => run.includes("\\"))).toBe(false);
      expect(() => own("system tree").execFile("C:\\Windows\\System32\\taskkill.exe", ["/PID", "1", "/T"], () => {})).toThrow(/not an absolute path|not allowed for system tree/);
      expect(() => own("system acl").execFile("C:\\Windows\\System32\\icacls.exe", [], () => {})).toThrow(/not an absolute path|not allowed for system acl/);
    }
  });

  it("encodes PowerShell's scripts, and admits only those", () => {
    expect(Buffer.from(encodePowerShell("Get-Date"), "base64").toString("utf16le")).toBe("Get-Date");
    expect(Buffer.from(WINDOWS_PS_SCRIPTS.processes, "base64").toString("utf16le")).toBe(WINDOWS_PS_SOURCES.processes);
    expect(WINDOWS_PS_SCRIPTS.usage).toMatch(/^[A-Za-z0-9+/=]+$/);
    const ps = windowsPowerShell();
    expect(windowsPsInvocation(ps, windowsPsArgs("processes"), ps)).toBeUndefined();
    expect(windowsPsInvocation(ps, windowsPsArgs("usage"), ps)).toBeUndefined();
    expect(windowsPsInvocation(ps, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShell("Remove-Item C:\\ -Recurse")], ps)).toMatch(/fixed read-only scripts/);
    expect(windowsPsInvocation(ps, ["-Command", "Get-Process"], ps)).toMatch(/fixed read-only scripts/);
    expect(windowsPsInvocation(ps, [...windowsPsArgs("usage"), "extra"], ps)).toMatch(/fixed read-only scripts/);
    // Another program of "system ps" (netstat) is not PowerShell's to bind.
    expect(windowsPsInvocation("C:\\Windows\\System32\\netstat.exe", ["-ano"], ps)).toBeUndefined();
  });

  it("reads a FILETIME as an ISO instant", () => {
    const ms = Date.parse("2026-12-08T10:00:00.123Z");
    expect(fileTimeToIso(String((BigInt(ms) + 11_644_473_600_000n) * 10_000n + 4567n))).toBe("2026-12-08T10:00:00.123Z");
    expect(fileTimeToIso("0")).toBe("");
    expect(fileTimeToIso("")).toBe("");
    expect(fileTimeToIso("-5")).toBe("");
    expect(fileTimeToIso("12ab")).toBe("");
  });
});

describe("taskkill, for a process tree on Windows", () => {
  it("builds and binds its one shape", () => {
    expect(windowsTreeArgs(4321, true)).toEqual(["/PID", "4321", "/T", "/F"]);
    expect(windowsTreeArgs(4321, false)).toEqual(["/PID", "4321", "/T"]);
    expect(() => windowsTreeArgs(0, true)).toThrow();
    expect(() => windowsTreeArgs(1.5, true)).toThrow();
    expect(treeKillArgs(10)).toEqual(["/PID", "10", "/T", "/F"]);
    expect(treeKillArgs(10, "SIGTERM", true)).toEqual(["/PID", "10", "/T"]);
    expect(treeKillArgs(10, "SIGKILL", true)).toEqual(["/PID", "10", "/T", "/F"]);
    expect(windowsTreeInvocation(treeKillArgs(10))).toBeUndefined();
    expect(windowsTreeInvocation(treeKillArgs(10, "SIGTERM", true))).toBeUndefined();
    for (const wrong of [["/IM", "node.exe", "/T"], ["/PID", "0", "/T"], ["/PID", "12", "/F"], ["/PID", "12", "/T", "/F", "/IM"], ["/PID", "1; calc", "/T"], ["/PID", 12, "/T"]])
      expect(windowsTreeInvocation(wrong), JSON.stringify(wrong)).toMatch(/taskkill is asked exactly/);
  });

  it("signals the group on macOS and Linux, exactly as before", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const kill = vi.fn();
      const run = vi.fn();
      expect(signalProcessTree(700, "SIGTERM", { platform, kill, run })).toBe(true);
      expect(kill).toHaveBeenCalledWith(-700, "SIGTERM");
      expect(run).not.toHaveBeenCalled();
      // A group already gone is the caller's error, as it was.
      const gone = () => {
        throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
      };
      expect(() => signalProcessTree(700, "SIGKILL", { platform, kill: gone })).toThrow(/ESRCH/);
    }
  });

  it("runs taskkill on Windows, never a negative pid", () => {
    const kill = vi.fn();
    const run = vi.fn();
    expect(signalProcessTree(700, "SIGTERM", { platform: "win32", kill, run })).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/\\System32\\taskkill\.exe$/), ["/PID", "700", "/T", "/F"]);
    expect(signalProcessTree(0, "SIGTERM", { platform: "win32", run })).toBe(false);
    expect(signalProcessTree(-3, "SIGTERM", { platform: "win32", run })).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not crash when Windows' taskkill is not this platform's", async () => {
    if (process.platform === "win32") return;
    // The policy refuses taskkill off Windows: nothing starts, nothing throws.
    expect(signalProcessTree(999_999, "SIGTERM", { platform: "win32" })).toBe(false);
    expect(await endProcessTree(999_999, "SIGTERM", { platform: "win32" })).toBe(false);
  });
});

describe("private files' permissions", () => {
  it("reads macOS's and Linux's owner and bits exactly as every reader did", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(posixPermissions(platform)).toBe(true);
      expect(ownedByMe({ uid: 501 }, platform, 501)).toBe(true);
      expect(ownedByMe({ uid: 0 }, platform, 501)).toBe(false);
      for (const mode of [0o600, 0o640, 0o644, 0o700, 0o604, 0o4600, 0o666, 0o400, 0o000]) {
        const stats = file(mode);
        expect(modeExactly(stats, 0o600, 0o777, platform), mode.toString(8)).toBe((stats.mode & 0o777) === 0o600);
        expect(modeExactly(stats, 0o600, 0o7777, platform), mode.toString(8)).toBe((stats.mode & 0o7777) === 0o600);
        expect(noModeBits(stats, 0o077, platform), mode.toString(8)).toBe(!(stats.mode & 0o077));
        expect(noModeBits(stats, 0o022, platform), mode.toString(8)).toBe(!(stats.mode & 0o022));
      }
      expect(privateFileStats(file(0o600), platform, 501)).toBe(true);
      expect(privateFileStats(file(0o644), platform, 501)).toBe(false);
      expect(privateFileStats(file(0o600, 0), platform, 501)).toBe(false);
      expect(privateFileStats(file(0o600, 501, 2), platform, 501)).toBe(false);
      expect(privateFolderStats(folder(0o700), platform, 501)).toBe(true);
      expect(privateFolderStats(folder(0o750), platform, 501)).toBe(false);
      expect(privateFolderStats(folder(0o700, 0), platform, 501)).toBe(false);
      expect(modeWords(file(0o640), platform)).toBe("640");
    }
  });

  it("does not refuse Windows' made-up bits, and keeps every other check", () => {
    // What Node says of any writable file and folder on NTFS: 0o666 and uid 0.
    expect(ownedByMe({ uid: 0 }, "win32", undefined)).toBe(true);
    expect(modeExactly(file(0o666, 0), 0o600, 0o777, "win32")).toBe(true);
    expect(modeExactly(file(0o444, 0), 0o600, 0o7777, "win32")).toBe(true);
    expect(noModeBits(folder(0o666, 0), 0o077, "win32")).toBe(true);
    expect(privateFileStats(file(0o666, 0), "win32")).toBe(true);
    expect(privateFolderStats(folder(0o666, 0), "win32")).toBe(true);
    // One link and a regular file still hold.
    expect(privateFileStats(file(0o666, 0, 2), "win32")).toBe(false);
    expect(privateFileStats({ ...file(0o666, 0), isFile: () => false }, "win32")).toBe(false);
    expect(privateFolderStats({ ...folder(0o666, 0), isDirectory: () => false }, "win32")).toBe(false);
    expect(modeWords(file(0o666), "win32")).toBe("Windows access list");
  });

  it("names the account icacls grants", () => {
    expect(windowsAccount({ USERNAME: "ada", USERDOMAIN: "LAB" })).toBe("LAB\\ada");
    expect(windowsAccount({ USERNAME: "ada" })).toBe("ada");
    expect(windowsAccount({}, () => "grace")).toBe("grace");
    expect(windowsAccount({}, () => { throw new Error("no user"); })).toBeUndefined();
  });

  it("restricts a private folder or file to this user on Windows only, never failing", async () => {
    const run = vi.fn(async () => true);
    expect(await restrictToUser("/tmp/x", { folder: true, platform: "darwin", run })).toBe(false);
    expect(await restrictToUser("/tmp/x", { folder: true, platform: "linux", run })).toBe(false);
    expect(run).not.toHaveBeenCalled();
    const env = { USERNAME: "ada", USERDOMAIN: "LAB", SystemRoot: "C:\\Windows" };
    expect(await restrictToUser("C:\\Users\\ada\\AppData\\Roaming\\Cadrega\\connect", { folder: true, platform: "win32", env, run })).toBe(true);
    expect(run).toHaveBeenLastCalledWith("C:\\Windows\\System32\\icacls.exe", ["C:\\Users\\ada\\AppData\\Roaming\\Cadrega\\connect", "/inheritance:r", "/grant:r", "LAB\\ada:(OI)(CI)F"]);
    expect(await restrictToUser("C:\\data\\key.json", { folder: false, platform: "win32", env, run })).toBe(true);
    expect(run).toHaveBeenLastCalledWith("C:\\Windows\\System32\\icacls.exe", ["C:\\data\\key.json", "/inheritance:r", "/grant:r", "LAB\\ada:F"]);
    // A failing icacls is a false, never an error of what made the folder.
    expect(await restrictToUser("C:\\data", { folder: true, platform: "win32", env, run: async () => { throw new Error("icacls: access denied"); } })).toBe(false);
    // With no USERNAME, the account is the system's user name.
    expect(typeof (await restrictToUser("C:\\data", { folder: true, platform: "win32", env: {}, run }))).toBe("boolean");
    if (process.platform !== "win32") expect(await restrictToUser("C:\\data", { folder: true, platform: "win32", env })).toBe(false);
  });

  it("binds icacls to its one shape", () => {
    expect(windowsAclInvocation(windowsAclArgs("C:\\a\\b", "LAB\\ada", true))).toBeUndefined();
    expect(windowsAclInvocation(windowsAclArgs("C:\\a\\b.json", "ada smith", false))).toBeUndefined();
    for (const wrong of [
      windowsAclArgs("relative\\b", "ada", true),
      windowsAclArgs("C:\\a\\..\\Windows", "ada", true),
      windowsAclArgs("\\\\server\\share", "ada", true),
      windowsAclArgs("C:\\a", "Everyone:F /grant", true),
      windowsAclArgs("C:\\a", "*S-1-1-0", true),
      ["C:\\a", "/grant", "ada:F"],
      ["C:\\a", "/inheritance:r", "/grant:r", "ada:(OI)(CI)F", "/T"],
      ["C:\\a", "/reset", "/grant:r", "ada:F"],
      ["C:\\a", "/inheritance:r", "/grant:r", "ada:M"],
    ])
      expect(windowsAclInvocation(wrong), JSON.stringify(wrong)).toMatch(/icacls is asked exactly/);
  });
});

describe("local sockets as Windows named pipes", () => {
  it("keeps a Unix socket's path on macOS and Linux", () => {
    expect(localSocket("/tmp/cadrega-link-abc/link.sock", "darwin")).toBe("/tmp/cadrega-link-abc/link.sock");
    expect(localSocket("/run/user/1000/x.sock", "linux")).toBe("/run/user/1000/x.sock");
    expect(socketIsFile("darwin")).toBe(true);
    expect(socketIsFile("linux")).toBe(true);
    expect(socketIsFile("win32")).toBe(false);
  });

  it("names one pipe for one path on Windows, the same from both ends", () => {
    const a = localSocket("C:\\Users\\ada\\AppData\\Local\\Temp\\cadrega-link-x1Y2z3\\link.sock", "win32");
    expect(a).toMatch(/^\\\\\.\\pipe\\cadrega-[0-9a-f]{32}$/);
    expect(a.startsWith(PIPE_PREFIX)).toBe(true);
    // Windows' paths are case-insensitive and may be written with either separator.
    expect(localSocket("c:/users/ADA/AppData/Local/Temp/cadrega-link-X1Y2Z3/link.sock", "win32")).toBe(a);
    expect(localSocket("C:\\Users\\ada\\AppData\\Local\\Temp\\cadrega-link-other\\link.sock", "win32")).not.toBe(a);
    // A pipe's own name is kept, so the shell may hand one directly.
    expect(pipeNameFor("\\\\.\\pipe\\cadrega-shell-123")).toBe("\\\\.\\pipe\\cadrega-shell-123");
    expect(isPipeName("\\\\?\\pipe\\x")).toBe(true);
    expect(isPipeName("C:\\pipe\\x")).toBe(false);
  });
});
