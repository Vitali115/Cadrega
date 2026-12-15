// A provider's process started as windows-shim.ts says: its program, the launch's arguments before
// the caller's, the shim's variables over the caller's; on macOS and Linux the binary exactly as
// given. On Windows (CI), a real npm shim on a real disk: started by node.exe, never through cmd.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { JsonRpcProcess } from "./json-rpc";
import { WindowsShimError, type ProgramLaunch } from "./windows-shim";

/** A provider that answers each request with what it was started with (as `node -e` or as a script file). */
const ECHO = [
  "const rl = require('node:readline').createInterface({ input: process.stdin });",
  "rl.on('line', (line) => { const m = JSON.parse(line);",
  "  process.stdout.write(JSON.stringify({ id: m.id, result: { argv: process.argv.slice(require.main ? 2 : 1), shim: process.env.CADREGA_TEST_SHIM_VAR ?? null, caller: process.env.CADREGA_TEST_CALLER ?? null } }) + '\\n'); });",
  "rl.on('close', () => process.exit(0));",
].join("\n");
/** Words cmd would read again: its operators, a variable, a quote, its escape. */
const HOSTILE = ["a&b", "%PATH%", 'q"uote', "^caret", "x|y", "<in>"];
type Echo = { argv: string[]; shim: string | null; caller: string | null };

describe("JsonRpcProcess and the launch of its program", () => {
  it("starts the launch's program, its prefix before the caller's arguments, its variables over the caller's", async () => {
    const seen: Array<{ binary: string; path: string | undefined }> = [];
    const launch = (binary: string, env: NodeJS.ProcessEnv): ProgramLaunch => {
      seen.push({ binary, path: env.PATH ?? env.Path });
      return { command: process.execPath, argsPrefix: ["-e", ECHO, "--"], env: { CADREGA_TEST_SHIM_VAR: "from-shim" }, via: "npm-shim" };
    };
    const rpc = new JsonRpcProcess("codex", HOSTILE, tmpdir(), { CADREGA_TEST_CALLER: "1" }, "codex", { launch });
    try {
      const answer = await rpc.request<Echo>("probe", {}, 10_000);
      expect(answer).toEqual({ argv: HOSTILE, shim: "from-shim", caller: "1" });
      // Looked up on the child's whole environment (the person's, with the call's additions).
      expect(seen).toEqual([{ binary: "codex", path: process.env.PATH ?? process.env.Path }]);
    } finally {
      await rpc.dispose();
    }
  });

  it.runIf(process.platform !== "win32")("macOS and Linux: the binary exactly as given, nothing added", async () => {
    const rpc = new JsonRpcProcess(process.execPath, ["-e", ECHO, "--", ...HOSTILE], tmpdir(), {}, "codex");
    try {
      expect(rpc.child.spawnfile).toBe(process.execPath);
      expect(rpc.child.spawnargs).toEqual([process.execPath, "-e", ECHO, "--", ...HOSTILE]);
      expect((await rpc.request<Echo>("probe", {}, 10_000)).argv).toEqual(HOSTILE);
    } finally {
      await rpc.dispose();
    }
  });
});

/** As npm 11's cmd-shim 8.0.0 writes it for `node_modules\fake\bin\fake.js`. */
const NPM_SHIM =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\fake\\bin\\fake.js" %*\r\n';

describe.runIf(process.platform === "win32")("Windows: a real npm shim, started without cmd", () => {
  const withNpm = (run: (npm: string, pathKey: string) => Promise<void>) => async () => {
    const root = mkdtempSync(join(tmpdir(), "cadrega-shim-"));
    const npm = join(root, "npm folder with spaces");
    try {
      mkdirSync(join(npm, "node_modules", "fake", "bin"), { recursive: true });
      writeFileSync(join(npm, "node_modules", "fake", "bin", "fake.js"), ECHO);
      writeFileSync(join(npm, "fake.cmd"), NPM_SHIM);
      const pathKey = Object.keys(process.env).findLast((key) => key.toUpperCase() === "PATH") ?? "PATH";
      await run(npm, pathKey);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("passes every argument exactly, cmd's operators and variables untouched", withNpm(async (npm) => {
    const rpc = new JsonRpcProcess(join(npm, "fake.cmd"), HOSTILE, tmpdir(), {}, "codex");
    try {
      expect(rpc.child.spawnfile.toLowerCase()).toMatch(/node(\.exe)?$/);
      expect((await rpc.request<Echo>("probe", {}, 20_000)).argv).toEqual(HOSTILE);
    } finally {
      await rpc.dispose();
    }
  }));

  it("finds the bare name's shim on PATH, after no .exe", withNpm(async (npm, pathKey) => {
    const env = { [pathKey]: `${npm};${dirname(process.execPath)}` };
    const rpc = new JsonRpcProcess("fake", ["one", "two words"], tmpdir(), env, "codex");
    try {
      expect((await rpc.request<Echo>("probe", {}, 20_000)).argv).toEqual(["one", "two words"]);
    } finally {
      await rpc.dispose();
    }
  }));

  it("never runs a shim it cannot read: nothing starts, nothing it says happens", withNpm(async (npm) => {
    writeFileSync(join(npm, "evil.cmd"), '@echo off\r\necho pwned> "%~dp0\\pwned.txt"\r\n');
    expect(() => new JsonRpcProcess(join(npm, "evil.cmd"), [], tmpdir(), {}, "codex")).toThrow(WindowsShimError);
    expect(existsSync(join(npm, "pwned.txt"))).toBe(false);
  }));
});
