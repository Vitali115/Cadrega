// A provider's tool started without a shell (windows-shim.ts): on a Windows disk described in
// memory, read on any host, with the shims npm and pnpm really write. The npm texts are byte for
// byte what npm 11's cmd-shim 8.0.0 wrote for these bins (generated 9 Dec 2026); the pnpm texts
// follow @zkochan/cmd-shim 9.0.6's `generateCmdShim` (pnpm 11.7), the npm 6 one cmd-shim 3.x.
import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { launchArgs, launchEnv, parseCmdShim, programLaunch, WindowsShimError, type ShimFiles } from "./windows-shim";

const r = String.raw;
const lines = (...parts: string[]) => parts.join("\r\n") + "\r\n";

/** npm 7–11 (cmd-shim ≥ 4.0.2), for `#!/usr/bin/env node` + `flags`. */
const npmShim = (target: string, flags = "") =>
  lines(
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    r`IF EXIST "%dp0%\node.exe" (`,
    r`  SET "_prog=%dp0%\node.exe"`,
    ") ELSE (",
    r`  SET "_prog=node"`,
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${flags} "%dp0%\\${target}" %*`,
  );
/** Exactly as cmd-shim 8.0.0 wrote it for @openai/codex's bin/codex.js. */
const NPM_CODEX =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
/** Exactly as cmd-shim 8.0.0 wrote it for an extensionless bin (opencode-ai's bin/opencode). */
const NPM_OPENCODE =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\opencode-ai\\bin\\opencode" %*\r\n';
/** Exactly as cmd-shim 8.0.0 wrote it for `#!/usr/bin/env -S node --no-warnings --enable-source-maps`. */
const NPM_FLAGGED =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings --enable-source-maps "%dp0%\\node_modules\\flagged\\bin\\cli.mjs" %*\r\n';
/** Exactly as cmd-shim 8.0.0 wrote it for a bin without a shebang (a program, not a script). */
const NPM_NATIVE =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\native\\bin\\tool.exe"   %*\r\n';
/** npm 6 (cmd-shim 3.x). */
const npm6Shim = (target: string) =>
  lines(
    r`@IF EXIST "%~dp0\node.exe" (`,
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ") ELSE (",
    "  @SETLOCAL",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    `  node  "%~dp0\\${target}" %*`,
    ")",
  );
/** npm 7.0 (cmd-shim 4.0.0–4.0.1): the start before ENDLOCAL, the subroutine at the end. */
const npm7Shim = (target: string) =>
  lines(
    "@ECHO off",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    r`IF EXIST "%dp0%\node.exe" (`,
    r`  SET "_prog=%dp0%\node.exe"`,
    ") ELSE (",
    r`  SET "_prog=node"`,
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `"%_prog%"  "%dp0%\\${target}" %*`,
    "ENDLOCAL",
    "EXIT /b %errorlevel%",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
  );
/** pnpm 11 / Yarn (@zkochan/cmd-shim 9): optional NODE_PATH, optional fixed flags after the script. */
const pnpmShim = (target: string, options: { nodePath?: string; args?: string; progArgs?: string } = {}) => {
  const args = options.args ?? "";
  const progArgs = options.progArgs ? `${options.progArgs} ` : "";
  let cmd = "@SETLOCAL\r\n";
  if (options.nodePath)
    cmd += `@IF NOT DEFINED NODE_PATH (\r\n  @SET "NODE_PATH=${options.nodePath}"\r\n) ELSE (\r\n  @SET "NODE_PATH=${options.nodePath};%NODE_PATH%"\r\n)\r\n`;
  cmd += `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe" ${args} "%~dp0\\${target}" ${progArgs}%*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node ${args} "%~dp0\\${target}" ${progArgs}%*\r\n)\r\n`;
  return cmd;
};
/** pnpm with the package's own Node (`nodeExecPath`). */
const pnpmNodeShim = (node: string, target: string) => `@SETLOCAL\r\n@"${node}"  "%~dp0\\${target}" %*\r\n`;
/** pnpm for a bin without a shebang that is a program. */
const pnpmNativeShim = (target: string) => `@SETLOCAL\r\n@"%~dp0\\${target}"   %*\r\n`;

/** A Windows disk: paths without case, files with their text; everything else missing. */
function disk(entries: Record<string, string>): ShimFiles & { reads: string[] } {
  const files = new Map(Object.entries(entries).map(([path, text]) => [win32.normalize(path).toLowerCase(), text]));
  const reads: string[] = [];
  return {
    reads,
    isFile: (path) => files.has(win32.normalize(path).toLowerCase()),
    read(path, limit) {
      reads.push(path);
      const text = files.get(win32.normalize(path).toLowerCase());
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return Buffer.byteLength(text) > limit ? undefined : text;
    },
  };
}

const NPM = r`C:\Users\Ada Lovelace\AppData\Roaming\npm`;
const NODE = r`C:\Program Files\nodejs\node.exe`;
const PATH = `C:\\Windows\\System32;"C:\\Program Files\\nodejs";${NPM}`;
const CODEX_JS = `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`;
const launch = (program: string, files: ShimFiles, env: NodeJS.ProcessEnv = { Path: PATH }, cwd?: string) =>
  programLaunch(program, env, { platform: "win32", files, ...(cwd ? { cwd } : {}) });
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof WindowsShimError) return error;
    throw error;
  }
  throw new Error("expected a WindowsShimError");
};

describe("macOS and Linux: the program exactly as given", () => {
  for (const platform of ["darwin", "linux"] as const) {
    it(`never looks anything up nor reads a file (${platform})`, () => {
      const untouched: ShimFiles = {
        isFile: () => {
          throw new Error("read");
        },
        read: () => {
          throw new Error("read");
        },
      };
      for (const program of ["codex", "grok", "/opt/homebrew/bin/opencode", "codex.cmd", "./relative/muse"]) {
        const result = programLaunch(program, { PATH: "/usr/bin" }, { platform, files: untouched, cwd: "/tmp" });
        expect(result).toEqual({ command: program, argsPrefix: [], via: "as-given" });
        expect(launchArgs(result, ["app-server", "-c", "x=1"])).toEqual(["app-server", "-c", "x=1"]);
        const env = { PATH: "/usr/bin" };
        expect(launchEnv(result, env)).toBe(env);
      }
    });
  }
});

describe("Windows: finding the program", () => {
  it("prefers the native .exe to the shim in the same folder", () => {
    const files = disk({ [`${NPM}\\codex.exe`]: "MZ", [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ" });
    expect(launch("codex", files)).toEqual({ command: `${NPM}\\codex.exe`, argsPrefix: [], via: "native", file: `${NPM}\\codex.exe` });
    expect(files.reads).toEqual([]);
  });

  it("follows PATH's order as cmd would: a shim in an earlier folder before an .exe in a later one", () => {
    const later = r`D:\tools`;
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ", [`${later}\\codex.exe`]: "MZ" });
    expect(launch("codex", files, { Path: `${PATH};${later}` }).command).toBe(NODE);
    expect(launch("codex", files, { Path: `${later};${PATH}` }).command).toBe(`${later}\\codex.exe`);
  });

  it("reads PATH and PATHEXT whatever their case, and tries no shim PATHEXT leaves out", () => {
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ" });
    expect(launch("codex", files, { PATH: PATH, pathext: ".COM;.EXE;.BAT;.CMD" }).via).toBe("npm-shim");
    expect(launch("codex", files, { PATH: PATH, PATHEXT: ".COM;.EXE" })).toEqual({ command: "codex", argsPrefix: [], via: "as-given" });
  });

  it("never looks in a relative PATH folder (the current folder, whoever wrote there)", () => {
    const files = disk({ [r`.\codex.exe`]: "MZ", [r`bin\codex.cmd`]: NPM_CODEX });
    expect(launch("codex", files, { Path: r`.;bin;;` })).toEqual({ command: "codex", argsPrefix: [], via: "as-given" });
  });

  it("leaves a program it cannot find as given: Node's own lookup and its ENOENT («not installed»)", () => {
    expect(launch("grok", disk({}))).toEqual({ command: "grok", argsPrefix: [], via: "as-given" });
    expect(launch("grok", disk({}), {})).toEqual({ command: "grok", argsPrefix: [], via: "as-given" });
  });

  it("takes a path given (CADREGA_*_BINARY) as it is, or with its extensions, a relative one from the folder given", () => {
    const tools = r`C:\Tools`;
    const files = disk({ [`${tools}\\codex.cmd`]: npmShim(r`node_modules\@openai\codex\bin\codex.js`), [`${tools}\\node_modules\\@openai\\codex\\bin\\codex.js`]: "", [NODE]: "MZ", [`${tools}\\grok.exe`]: "MZ" });
    expect(launch(`${tools}\\codex.cmd`, files).argsPrefix).toEqual([`${tools}\\node_modules\\@openai\\codex\\bin\\codex.js`]);
    expect(launch(`${tools}\\codex`, files).via).toBe("npm-shim");
    expect(launch("C:/Tools/grok", files).command).toBe(`${tools}\\grok.exe`);
    expect(launch(r`..\Tools\grok.exe`, files, { Path: PATH }, r`C:\Work`).command).toBe(`${tools}\\grok.exe`);
    expect(launch(r`..\Tools\grok.exe`, files).command).toBe(r`..\Tools\grok.exe`);
    expect(launch(`${tools}\\missing`, files).via).toBe("as-given");
  });

  it("finds a name already written with its extension, whatever its case", () => {
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ" });
    expect(launch("CODEX.CMD", files).argsPrefix).toEqual([CODEX_JS]);
  });

  it("refuses a PowerShell-only tool, never starting PowerShell", () => {
    const files = disk({ [`${NPM}\\grok.ps1`]: "& node $args" });
    const error = refusal(() => launch("grok", files));
    expect(error.reason).toBe("powershell-only");
    expect(error.file).toBe(`${NPM}\\grok.ps1`);
    expect(refusal(() => launch(`${NPM}\\grok.ps1`, files)).reason).toBe("powershell-only");
    expect(refusal(() => launch(`${NPM}\\grok`, files)).reason).toBe("powershell-only");
    // The npm trio: the .cmd is read, the .ps1 beside it never matters.
    const trio = disk({ [`${NPM}\\codex`]: "#!/bin/sh", [`${NPM}\\codex.ps1`]: "#!/usr/bin/env pwsh", [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ" });
    expect(launch("codex", trio).via).toBe("npm-shim");
  });
});

describe("Windows: an npm shim started by node.exe, without cmd", () => {
  it("starts npm 11's codex shim: the person's Node, the script, in a folder with spaces", () => {
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ" });
    const result = launch("codex", files);
    expect(result).toEqual({ command: NODE, argsPrefix: [CODEX_JS], via: "npm-shim", file: `${NPM}\\codex.cmd` });
    // The caller's arguments reach the CLI exactly, cmd's operators and variables untouched.
    expect(launchArgs(result, ["app-server", "-c", 'x="a&b|%PATH%"'])).toEqual([CODEX_JS, "app-server", "-c", 'x="a&b|%PATH%"']);
    expect(launchEnv(result, { A: "1" })).toEqual({ A: "1" });
  });

  it("prefers the node.exe next to the shim, as the shim does", () => {
    const local = `${NPM}\\node.exe`;
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [NODE]: "MZ", [local]: "MZ" });
    expect(launch("codex", files).command).toBe(local);
  });

  it("takes the first native node on PATH, never a node.cmd, never the current folder", () => {
    const files = disk({ [`${NPM}\\codex.cmd`]: NPM_CODEX, [CODEX_JS]: "", [r`C:\shims\node.cmd`]: "@node %*", [r`C:\nvm\node.exe`]: "MZ" });
    expect(launch("codex", files, { Path: r`C:\shims;C:\nvm;` + NPM }).command).toBe(r`C:\nvm\node.exe`);
    expect(refusal(() => launch("codex", files, { Path: r`.;C:\shims;` + NPM })).reason).toBe("node-not-found");
  });

  it("starts an extensionless bin (opencode-ai's bin/opencode) and grok's the same way", () => {
    const opencode = `${NPM}\\node_modules\\opencode-ai\\bin\\opencode`;
    const grok = `${NPM}\\node_modules\\@vibe-kit\\grok-cli\\dist\\index.js`;
    const files = disk({ [`${NPM}\\opencode.cmd`]: NPM_OPENCODE, [opencode]: "", [`${NPM}\\grok.cmd`]: npmShim(r`node_modules\@vibe-kit\grok-cli\dist\index.js`), [grok]: "", [NODE]: "MZ" });
    expect(launch("opencode", files).argsPrefix).toEqual([opencode]);
    expect(launch("grok", files).argsPrefix).toEqual([grok]);
  });

  it("keeps Node's own flags before the script", () => {
    const script = `${NPM}\\node_modules\\flagged\\bin\\cli.mjs`;
    const files = disk({ [`${NPM}\\flagged.cmd`]: NPM_FLAGGED, [script]: "", [NODE]: "MZ" });
    expect(launch("flagged", files).argsPrefix).toEqual(["--no-warnings", "--enable-source-maps", script]);
  });

  it("starts a bin that is a program (no shebang) by itself, inside the shim's folder", () => {
    const tool = `${NPM}\\node_modules\\native\\bin\\tool.exe`;
    const files = disk({ [`${NPM}\\tool.cmd`]: NPM_NATIVE, [tool]: "MZ" });
    expect(launch("tool", files)).toEqual({ command: tool, argsPrefix: [], via: "native", file: `${NPM}\\tool.cmd` });
  });

  it("reads npm 6's and npm 7.0's shapes (%~dp0, the subroutine at the end)", () => {
    for (const shim of [npm6Shim(r`node_modules\@openai\codex\bin\codex.js`), npm7Shim(r`node_modules\@openai\codex\bin\codex.js`)]) {
      const files = disk({ [`${NPM}\\codex.cmd`]: shim, [CODEX_JS]: "", [NODE]: "MZ" });
      expect(launch("codex", files)).toMatchObject({ command: NODE, argsPrefix: [CODEX_JS], via: "npm-shim" });
      const withLocal = disk({ [`${NPM}\\codex.cmd`]: shim, [CODEX_JS]: "", [NODE]: "MZ", [`${NPM}\\node.exe`]: "MZ" });
      expect(launch("codex", withLocal).command).toBe(`${NPM}\\node.exe`);
    }
  });

  it("reads a shim with a byte order mark and LF endings", () => {
    const files = disk({ [`${NPM}\\codex.cmd`]: "\uFEFF" + NPM_CODEX.replaceAll("\r\n", "\n"), [CODEX_JS]: "", [NODE]: "MZ" });
    expect(launch("codex", files).argsPrefix).toEqual([CODEX_JS]);
  });

  it("starts Node.js's official npm.cmd and npx.cmd wrappers without a shell", () => {
    const NODE_DIR = r`C:\Program Files\nodejs`;
    const NPM_CLI = `${NODE_DIR}\\node_modules\\npm\\bin\\npm-cli.js`;
    const NPX_CLI = `${NODE_DIR}\\node_modules\\npm\\bin\\npx-cli.js`;
    const OFFICIAL_NPM = lines(
      ":: Created by npm, please don't edit manually.",
      "@ECHO OFF",
      "SETLOCAL",
      r`SET "NODE_EXE=%~dp0\node.exe"`,
      'IF NOT EXIST "%NODE_EXE%" (',
      '  SET "NODE_EXE=node"',
      ")",
      r`SET "NPM_PREFIX_JS=%~dp0\node_modules\npm\bin\npm-prefix.js"`,
      r`SET "NPM_CLI_JS=%~dp0\node_modules\npm\bin\npm-cli.js"`,
      `FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (`,
      r`  SET "NPM_PREFIX_NPM_CLI_JS=%%F\node_modules\npm\bin\npm-cli.js"`,
      ")",
      'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
      '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
      ")",
      '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
    );
    const OFFICIAL_NPX = OFFICIAL_NPM.replaceAll("NPM_CLI_JS", "NPX_CLI_JS").replaceAll("npm-cli.js", "npx-cli.js");
    const OLDER_NPM = lines(
      "@ECHO OFF",
      "SETLOCAL",
      r`SET "NODE_EXE=%~dp0\node.exe"`,
      'IF NOT EXIST "%NODE_EXE%" (',
      '  SET "NODE_EXE=node"',
      ")",
      r`SET "NPM_CLI_JS=%~dp0\node_modules\npm\bin\npm-cli.js"`,
      `FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_CLI_JS%" prefix -g') DO (`,
      r`  SET "NPM_PREFIX_NPM_CLI_JS=%%F\node_modules\npm\bin\npm-cli.js"`,
      ")",
      'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
      '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
      ")",
      '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
    );
    const files = disk({
      [`${NODE_DIR}\\npm.cmd`]: OFFICIAL_NPM,
      [`${NODE_DIR}\\npx.cmd`]: OFFICIAL_NPX,
      [NPM_CLI]: "",
      [NPX_CLI]: "",
      [NODE]: "MZ",
    });
    expect(launch("npm", files)).toEqual({ command: NODE, argsPrefix: [NPM_CLI], via: "npm-shim", file: `${NODE_DIR}\\npm.cmd` });
    expect(launch("npx", files)).toEqual({ command: NODE, argsPrefix: [NPX_CLI], via: "npm-shim", file: `${NODE_DIR}\\npx.cmd` });
    // Older npm 6-7 template (`prefix -g`) and npm.cmd in %APPDATA%\npm (no sibling node.exe, falls back to PATH).
    const globalNpm = `${NPM}\\node_modules\\npm\\bin\\npm-cli.js`;
    const olderFiles = disk({ [`${NPM}\\npm.cmd`]: OLDER_NPM, [globalNpm]: "", [NODE]: "MZ" });
    expect(launch("npm", olderFiles, { Path: `${NPM};${NODE_DIR}` })).toEqual({ command: NODE, argsPrefix: [globalNpm], via: "npm-shim", file: `${NPM}\\npm.cmd` });
    // Any tampering (extra command, altered script path, arbitrary FOR /F) is still refused.
    expect(refusal(() => launch("npm", disk({ [`${NODE_DIR}\\npm.cmd`]: OFFICIAL_NPM.replace("SETLOCAL\r\n", "SETLOCAL\r\ncalc.exe\r\n"), [NPM_CLI]: "", [NODE]: "MZ" }))).reason).toBe("unrecognized-shim");
    expect(refusal(() => launch("npm", disk({ [`${NODE_DIR}\\npm.cmd`]: OFFICIAL_NPM.replace("npm-cli.js", "evil.js"), [`${NODE_DIR}\\node_modules\\npm\\bin\\evil.js`]: "", [NODE]: "MZ" }))).reason).toBe("unrecognized-shim");
    expect(refusal(() => launch("npm", disk({ [`${NODE_DIR}\\npm.cmd`]: OFFICIAL_NPM.replace("npm-prefix.js", "evil.js"), [NPM_CLI]: "", [NODE]: "MZ" }))).reason).toBe("unrecognized-shim");
  });
});

describe("Windows: a pnpm shim", () => {
  const HOME = r`C:\Users\Ada Lovelace\AppData\Local\pnpm`;
  const SCRIPT = `${HOME}\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js`;
  const NODE_PATH = `${HOME}\\global\\5\\.pnpm\\@openai+codex@0.170.0\\node_modules\\@openai\\codex\\bin\\node_modules;${HOME}\\global\\5\\.pnpm\\node_modules`;

  it("starts its script by node.exe and carries its NODE_PATH as the shim would set it", () => {
    const files = disk({ [`${HOME}\\codex.cmd`]: pnpmShim(r`global\5\node_modules\@openai\codex\bin\codex.js`, { nodePath: NODE_PATH }), [SCRIPT]: "", [NODE]: "MZ" });
    const env = { Path: `${PATH};${HOME}` };
    expect(launch("codex", files, env)).toEqual({ command: NODE, argsPrefix: [SCRIPT], env: { NODE_PATH }, via: "npm-shim", file: `${HOME}\\codex.cmd` });
    // The person's own NODE_PATH after pnpm's folders, under its own spelling.
    expect(launch("codex", files, { ...env, Node_Path: r`D:\mine` }).env).toEqual({ Node_Path: `${NODE_PATH};D:\\mine` });
    expect(launchEnv(launch("codex", files, env), { A: "1" })).toEqual({ A: "1", NODE_PATH });
  });

  it("reads the older shape that put the person's NODE_PATH first", () => {
    const old = pnpmShim(r`global\5\node_modules\@openai\codex\bin\codex.js`, { nodePath: NODE_PATH }).replace(`@SET "NODE_PATH=${NODE_PATH};%NODE_PATH%"`, `@SET "NODE_PATH=%NODE_PATH%;${NODE_PATH}"`);
    const files = disk({ [`${HOME}\\codex.cmd`]: old, [SCRIPT]: "", [NODE]: "MZ" });
    expect(launch("codex", files, { Path: `${PATH};${HOME}`, NODE_PATH: r`D:\mine` }).env).toEqual({ NODE_PATH: `D:\\mine;${NODE_PATH}` });
  });

  it("keeps --preserve-symlinks and the script's fixed flags around the script", () => {
    const files = disk({ [`${HOME}\\codex.cmd`]: pnpmShim(r`global\5\node_modules\@openai\codex\bin\codex.js`, { args: "--preserve-symlinks", progArgs: "--from-shim" }), [SCRIPT]: "", [NODE]: "MZ" });
    expect(launch(`${HOME}\\codex.cmd`, files).argsPrefix).toEqual(["--preserve-symlinks", SCRIPT, "--from-shim"]);
  });

  it("runs the package's own Node when pnpm wrote its path", () => {
    const own = `${HOME}\\nodejs\\22.11.0\\node.exe`;
    const files = disk({ [`${HOME}\\codex.cmd`]: pnpmNodeShim(own, r`global\5\node_modules\@openai\codex\bin\codex.js`), [SCRIPT]: "", [own]: "MZ" });
    expect(launch(`${HOME}\\codex.cmd`, files)).toMatchObject({ command: own, argsPrefix: [SCRIPT] });
    expect(refusal(() => launch(`${HOME}\\codex.cmd`, disk({ [`${HOME}\\codex.cmd`]: pnpmNodeShim(own, r`global\5\x.js`), [`${HOME}\\global\\5\\x.js`]: "" }))).reason).toBe("node-not-found");
  });

  it("lets a project's node_modules\\.bin shim reach into that node_modules, no further", () => {
    const bin = r`D:\work\my app\node_modules\.bin`;
    const script = r`D:\work\my app\node_modules\@openai\codex\bin\codex.js`;
    const files = disk({ [`${bin}\\codex.cmd`]: pnpmShim(r`..\@openai\codex\bin\codex.js`), [script]: "", [NODE]: "MZ", [r`D:\work\my app\evil.js`]: "" });
    expect(launch(`${bin}\\codex.cmd`, files).argsPrefix).toEqual([script]);
    const outside = disk({ [`${bin}\\codex.cmd`]: pnpmShim(r`..\..\evil.js`), [r`D:\work\my app\evil.js`]: "", [NODE]: "MZ" });
    expect(refusal(() => launch(`${bin}\\codex.cmd`, outside)).reason).toBe("outside-shim");
  });

  it("starts a bin that is a program by itself", () => {
    const tool = `${HOME}\\global\\5\\node_modules\\native\\bin\\tool.exe`;
    const files = disk({ [`${HOME}\\tool.cmd`]: pnpmNativeShim(r`global\5\node_modules\native\bin\tool.exe`), [tool]: "MZ" });
    expect(launch(`${HOME}\\tool.cmd`, files)).toMatchObject({ command: tool, argsPrefix: [], via: "native" });
  });
});

describe("Windows: what is never started", () => {
  const refused = (shim: string, extra: Record<string, string> = {}) =>
    refusal(() => launch("codex", disk({ [`${NPM}\\codex.cmd`]: shim, [CODEX_JS]: "", [NODE]: "MZ", ...extra })));

  it("refuses a script outside the shim's folder (.. or another absolute path)", () => {
    const evil = r`C:\Users\Ada Lovelace\AppData\evil.js`;
    expect(refused(npmShim(r`..\evil.js`), { [evil]: "" }).reason).toBe("outside-shim");
    expect(refused(npmShim(r`node_modules\..\..\evil.js`), { [evil]: "" }).reason).toBe("outside-shim");
    expect(refused(pnpmNodeShim(NODE, "x").replace(`"%~dp0\\x"`, `"${evil}"`), { [evil]: "" }).reason).toBe("outside-shim");
    expect(refused(pnpmNativeShim(r`..\..\Windows\System32\calc.exe`)).reason).toBe("outside-shim");
  });

  it("refuses a script that is not there, or not a Node script", () => {
    expect(refused(npmShim(r`node_modules\@openai\codex\bin\gone.js`)).reason).toBe("script-missing");
    expect(refused(npmShim(r`node_modules\pkg\run.ps1`), { [`${NPM}\\node_modules\\pkg\\run.ps1`]: "" }).reason).toBe("unrecognized-shim");
    expect(refused(pnpmNativeShim(r`node_modules\native\gone.exe`)).reason).toBe("script-missing");
  });

  it("refuses a path that is not a plain path inside the folder (variables, drive-relative, device, current folder)", () => {
    for (const target of [r`%~dp0\%CODEX_HOME%\codex.js`, r`\node_modules\codex.js`, r`\\?\C:\x\codex.js`, r`node_modules\codex.js`, r`C:node_modules\codex.js`]) {
      const shim = lines("@SETLOCAL", `@node  "${target}" %*`);
      expect(refused(shim).reason, target).toBe("unrecognized-shim");
    }
  });

  it("refuses any line that is not npm's or pnpm's", () => {
    expect(refused(NPM_CODEX.replace("SETLOCAL\r\n", "SETLOCAL\r\ndel /q C:\\anything\r\n")).reason).toBe("unrecognized-shim");
    expect(refused(NPM_CODEX.replace("SETLOCAL\r\n", 'SETLOCAL\r\nSET "CODEX_HOME=C:\\x"\r\n')).reason).toBe("unrecognized-shim");
    expect(refused(lines("@echo off", "cmd /c codex-real.exe %*")).reason).toBe("unrecognized-shim");
    expect(refused(lines("@echo off", "codex-real.exe %*")).reason).toBe("unrecognized-shim");
    expect(refused(lines("@echo off", 'powershell -File "%~dp0\\codex.ps1" %*')).reason).toBe("unrecognized-shim");
    expect(refused(lines("@echo off", "echo hello")).reason).toBe("unrecognized-shim");
    expect(refused("").reason).toBe("unrecognized-shim");
  });

  it("refuses a shim for another interpreter (bun, sh, deno)", () => {
    const bun = NPM_CODEX.replaceAll("node.exe", "bun.exe").replace('SET "_prog=node"', 'SET "_prog=bun"');
    expect(refused(bun).message).toMatch(/bun\.exe.*not for Node/);
    expect(refused(lines("@SETLOCAL", r`@sh  "%~dp0\node_modules\x\bin\x.sh" %*`)).reason).toBe("unrecognized-shim");
    expect(refused(lines("@SETLOCAL", r`@IF EXIST "%~dp0\deno.exe" (`, r`  "%~dp0\deno.exe"  "%~dp0\x.ts" %*`, ")")).reason).toBe("unrecognized-shim");
  });

  it("refuses flags that are not plain, words glued together, starts that differ", () => {
    expect(refused(npmShim(r`node_modules\@openai\codex\bin\codex.js`, "--x=a&calc")).reason).toBe("unrecognized-shim");
    expect(refused(npmShim(r`node_modules\@openai\codex\bin\codex.js`, "%NODE_OPTIONS%")).reason).toBe("unrecognized-shim");
    expect(refused(lines("@SETLOCAL", r`@node --flag"%~dp0\node_modules\@openai\codex\bin\codex.js" %*`)).reason).toBe("unrecognized-shim");
    expect(refused(npm6Shim(r`node_modules\@openai\codex\bin\codex.js`).replace(r`node  "%~dp0\node_modules\@openai\codex\bin\codex.js"`, r`node  "%~dp0\node_modules\other.js"`)).message).toMatch(/different scripts/);
    expect(refused(lines("@SETLOCAL", r`@node "%~dp0\node_modules\@openai\codex\bin\codex.js" "%~dp0\second.js" %*`)).reason).toBe("unrecognized-shim");
    expect(refused(lines("@SETLOCAL", r`@node "%~dp0\node_modules\@openai\codex\bin\codex.js"`)).reason).toBe("unrecognized-shim");
  });

  it("refuses %dp0% when nothing set it (it would be the current folder)", () => {
    expect(refused(NPM_CODEX.replace("SET dp0=%~dp0\r\n", "")).message).toMatch(/never set/);
  });

  it("refuses a shim too large to be one, or unreadable", () => {
    expect(refused(NPM_CODEX + "\r\n".repeat(40_000)).reason).toBe("unreadable");
    const broken: ShimFiles = {
      isFile: (path) => /codex\.cmd$/i.test(path),
      read: () => {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      },
    };
    expect(refusal(() => launch("codex", broken)).reason).toBe("unreadable");
  });

  it("says the file and what to do", () => {
    const error = refused(lines("@echo off", "cmd /c codex-real.exe %*"));
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("CADREGA_WINDOWS_SHIM");
    expect(error.file).toBe(`${NPM}\\codex.cmd`);
    expect(error.message).toContain(`${NPM}\\codex.cmd`);
    expect(error.message).toMatch(/without a shell/);
    expect(error.message).toMatch(/CADREGA_\*_BINARY/);
  });
});

describe("parseCmdShim", () => {
  it("reads each real shape into who runs, with what, on what", () => {
    expect(parseCmdShim(NPM_CODEX)).toEqual({ runner: { kind: "node", node: "local-or-path" }, nodeArgs: [], target: r`%dp0%\node_modules\@openai\codex\bin\codex.js`, progArgs: [] });
    expect(parseCmdShim(NPM_FLAGGED).nodeArgs).toEqual(["--no-warnings", "--enable-source-maps"]);
    expect(parseCmdShim(NPM_NATIVE)).toEqual({ runner: { kind: "native" }, nodeArgs: [], target: r`%dp0%\node_modules\native\bin\tool.exe`, progArgs: [] });
    expect(parseCmdShim(npm6Shim("x.js")).runner).toEqual({ kind: "node", node: "local-or-path" });
    expect(parseCmdShim(pnpmShim("x.js", { nodePath: r`C:\a;C:\b` })).nodePath).toEqual({ folders: r`C:\a;C:\b`, theirs: "after" });
    expect(parseCmdShim(pnpmNodeShim(NODE, "x.js")).runner).toEqual({ kind: "node", node: { absolute: NODE } });
    expect(parseCmdShim(lines("@SETLOCAL", r`@node  "%~dp0\x.js" %*`)).runner).toEqual({ kind: "node", node: "path" });
  });
});
