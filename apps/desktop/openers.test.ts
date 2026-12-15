import { describe, expect, it } from "vitest";
import { fileManagerName, isTerminal, launchPlan, openerPlatform, openersFor, programCandidates } from "./openers";

describe("«Apri con» by platform", () => {
  it("keeps macOS's apps as they were, opened by name with open -a", () => {
    expect(openersFor("darwin").map(({ id, name, app }) => ({ id, name, app }))).toEqual([
      { id: "vscode", name: "VS Code", app: "Visual Studio Code" },
      { id: "cursor", name: "Cursor", app: "Cursor" },
      { id: "windsurf", name: "Windsurf", app: "Windsurf" },
      { id: "zed", name: "Zed", app: "Zed" },
      { id: "xcode", name: "Xcode", app: "Xcode" },
      { id: "terminal", name: "Terminale", app: "Terminal" },
      { id: "iterm", name: "iTerm", app: "iTerm" },
      { id: "ghostty", name: "Ghostty", app: "Ghostty" },
    ]);
    // The terminals that always opened a file's folder.
    expect(openersFor("darwin").filter(isTerminal).map((o) => o.id)).toEqual(["terminal", "iterm", "ghostty"]);
    expect(fileManagerName("darwin")).toBe("Finder");
    expect(programCandidates(openersFor("darwin")[0]!, "darwin", { PATH: "/usr/bin" })).toEqual([]);
  });

  it("offers Windows' editors and terminals, Explorer first", () => {
    const ids = openersFor("win32").map((o) => o.id);
    expect(ids).toEqual(["vscode", "cursor", "windsurf", "zed", "wt", "pwsh", "powershell"]);
    expect(openersFor("win32").filter(isTerminal).map((o) => o.id)).toEqual(["wt", "pwsh", "powershell"]);
    expect(fileManagerName("win32")).toBe("Esplora file");
    // Only .exe programs: a .cmd shim would need a shell.
    for (const opener of openersFor("win32")) for (const program of opener.programs ?? []) expect(program).toMatch(/\.exe$/);
  });

  it("offers Linux's editors and terminals, the file manager first, and anything not macOS nor Windows is Linux", () => {
    const ids = openersFor("linux").map((o) => o.id);
    expect(ids).toEqual(["vscode", "cursor", "windsurf", "zed", "ghostty", "kitty", "alacritty", "gnome-terminal", "konsole", "x-terminal-emulator"]);
    expect(openerPlatform("freebsd")).toBe("linux");
    expect(fileManagerName("linux")).toBe("File");
  });

  it("looks for Windows' programs where their installers put them, then on Path", () => {
    const vscode = openersFor("win32").find((o) => o.id === "vscode")!;
    const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", ProgramFiles: "C:\\Program Files", Path: 'C:\\Windows\\system32;"C:\\Tools";;relative\\bin' };
    expect(programCandidates(vscode, "win32", env)).toEqual([
      "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
      "C:\\Program Files\\Microsoft VS Code\\Code.exe",
      "C:\\Windows\\system32\\Code.exe",
      "C:\\Tools\\Code.exe",
    ]);
    const wt = openersFor("win32").find((o) => o.id === "wt")!;
    expect(programCandidates(wt, "win32", { LOCALAPPDATA: "C:\\L" })[0]).toBe("C:\\L\\Microsoft\\WindowsApps\\wt.exe");
    // A base the environment does not name is skipped.
    expect(programCandidates(vscode, "win32", {})).toEqual([]);
  });

  it("looks for Linux's programs on PATH only, absolute folders only", () => {
    const zed = openersFor("linux").find((o) => o.id === "zed")!;
    expect(programCandidates(zed, "linux", { PATH: "/usr/local/bin:/usr/bin::bin:/usr/bin" })).toEqual(["/usr/local/bin/zed", "/usr/local/bin/zeditor", "/usr/bin/zed", "/usr/bin/zeditor"]);
  });

  it("gives the folder as one argument, after a switch, or as the working folder alone: never through a shell", () => {
    const folder = "/home/me/a; rm -rf ~ $(x)";
    const file = folder + "/file.ts";
    const byName = (platform: NodeJS.Platform, id: string) => openersFor(platform).find((o) => o.id === id)!;
    expect(launchPlan(byName("linux", "vscode"), "/usr/bin/code", file, folder)).toEqual({ command: "/usr/bin/code", args: [file], cwd: folder });
    expect(launchPlan(byName("linux", "ghostty"), "/usr/bin/ghostty", folder, folder)).toEqual({ command: "/usr/bin/ghostty", args: [`--working-directory=${folder}`], cwd: folder });
    expect(launchPlan(byName("linux", "kitty"), "/usr/bin/kitty", folder, folder)).toEqual({ command: "/usr/bin/kitty", args: ["--directory", folder], cwd: folder });
    expect(launchPlan(byName("linux", "konsole"), "/usr/bin/konsole", folder, folder).args).toEqual(["--workdir", folder]);
    expect(launchPlan(byName("linux", "x-terminal-emulator"), "/usr/bin/x-terminal-emulator", folder, folder)).toEqual({ command: "/usr/bin/x-terminal-emulator", args: [], cwd: folder });
    const winFolder = "C:\\work\\a;b";
    // Windows Terminal reads «;» in its command line: the folder is never in it.
    expect(launchPlan(byName("win32", "wt"), "C:\\L\\wt.exe", winFolder, winFolder)).toEqual({ command: "C:\\L\\wt.exe", args: ["-d", "."], cwd: winFolder });
    expect(launchPlan(byName("win32", "pwsh"), "C:\\P\\pwsh.exe", winFolder, winFolder)).toEqual({ command: "C:\\P\\pwsh.exe", args: ["-NoExit"], cwd: winFolder });
    expect(launchPlan(byName("win32", "cursor"), "C:\\c\\Cursor.exe", winFolder + "\\f.ts", winFolder)).toEqual({ command: "C:\\c\\Cursor.exe", args: [winFolder + "\\f.ts"], cwd: winFolder });
  });
});
