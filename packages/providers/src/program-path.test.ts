import { delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import { hasProgramExtension, homeOf, pathFolders, pathOf, programExtensions, programFile, programFiles } from "./program-path";

describe("a provider's program on the PATH, macOS and Linux", () => {
  for (const platform of ["darwin", "linux"] as const) {
    it(`reads PATH by its name only and splits it as before (${platform})`, () => {
      const env = { PATH: "/usr/local/bin::/opt/homebrew/bin:relative", Path: "/ignored" };
      expect(pathOf(env, platform)).toBe(env.PATH);
      // The readers' own expression, on this (POSIX) host.
      expect(pathFolders(env, platform)).toEqual(env.PATH.split(delimiter));
      expect(pathFolders({ Path: "/only/windows/case" }, platform)).toEqual([""]);
      expect(pathFolders({}, platform)).toEqual([""]);
    });
    it(`keeps the program's bare name and HOME alone (${platform})`, () => {
      expect(programFile("opencode", platform)).toBe("opencode");
      expect(programFile("muse", platform)).toBe("muse");
      expect(programFiles("opencode", { PATHEXT: ".COM;.EXE;.BAT;.CMD" }, platform)).toEqual(["opencode"]);
      expect(programFiles("codex.cmd", {}, platform)).toEqual(["codex.cmd"]);
      expect(homeOf({ HOME: "/Users/me", USERPROFILE: "C:\\Users\\me" }, platform)).toBe("/Users/me");
      expect(homeOf({ USERPROFILE: "C:\\Users\\me" }, platform)).toBeUndefined();
    });
  }
});

describe("a provider's program on the PATH, Windows", () => {
  it("reads PATH whatever its case, the last one as Windows keeps it", () => {
    expect(pathOf({ Path: "C:\\a;C:\\b" }, "win32")).toBe("C:\\a;C:\\b");
    expect(pathOf({ PATH: "C:\\x", Path: "C:\\y" }, "win32")).toBe("C:\\y");
    expect(pathOf({}, "win32")).toBeUndefined();
  });

  it("splits on ; and takes off the quotes around a folder", () => {
    const env = { Path: 'C:\\Windows\\System32;"C:\\Program Files\\OpenCode";;  C:\\Users\\me\\bin  ' };
    expect(pathFolders(env, "win32")).toEqual(["C:\\Windows\\System32", "C:\\Program Files\\OpenCode", "", "C:\\Users\\me\\bin"]);
  });

  it("looks for the .exe, never a shim Node cannot start without a shell", () => {
    expect(programFile("opencode", "win32")).toBe("opencode.exe");
    expect(programFile("muse", "win32")).toBe("muse.exe");
    expect(programFile("muse.exe", "win32")).toBe("muse.exe");
    expect(programFile("tool.COM", "win32")).toBe("tool.COM");
  });

  it("takes USERPROFILE for the home when there is no HOME", () => {
    expect(homeOf({ USERPROFILE: "C:\\Users\\me" }, "win32")).toBe("C:\\Users\\me");
    expect(homeOf({ HOME: "C:\\home\\me", USERPROFILE: "C:\\Users\\me" }, "win32")).toBe("C:\\home\\me");
  });
});

describe("a provider's program files on Windows, as PATHEXT names them", () => {
  it("tries the native .exe/.com before the .bat/.cmd shim, each in PATHEXT's order", () => {
    expect(programExtensions({})).toEqual([".com", ".exe", ".bat", ".cmd"]);
    expect(programExtensions({ PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.PY;.PYW" })).toEqual([".com", ".exe", ".bat", ".cmd"]);
    expect(programExtensions({ PathExt: ".CMD;.EXE" })).toEqual([".exe", ".com", ".cmd"]);
    expect(programFiles("codex", {}, "win32")).toEqual(["codex.com", "codex.exe", "codex.bat", "codex.cmd"]);
  });

  it("always tries .exe and .com (Node's own lookup does), the shims only when PATHEXT names them", () => {
    expect(programExtensions({ PATHEXT: ".EXE" })).toEqual([".exe", ".com"]);
    expect(programExtensions({ PATHEXT: ".JS;.PS1" })).toEqual([".exe", ".com"]);
    expect(programExtensions({ PATHEXT: "" })).toEqual([".com", ".exe", ".bat", ".cmd"]);
  });

  it("keeps a name that has its extension already, whatever its case", () => {
    expect(programFiles("codex.CMD", {}, "win32")).toEqual(["codex.CMD"]);
    expect(programFiles("muse.exe", {}, "win32")).toEqual(["muse.exe"]);
    expect(hasProgramExtension("C:\\npm\\grok.bat")).toBe(true);
    expect(hasProgramExtension("grok.ps1")).toBe(false);
    expect(hasProgramExtension("grok")).toBe(false);
  });
});
