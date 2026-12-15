import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Windows and Linux, the thin desktop (standalone.ts): powers.ts's real operations for «Apri con»
 * (programs found and started, never through a shell), the standalone window on another Computer
 * (this same Electron again, `--computer=<key>`), its folder held and made, its own Connect client.
 * Electron and child_process are stand-ins; the files are real, in a folder of the test's own.
 */
type Spawned = { command: string; args: string[]; options: { env?: NodeJS.ProcessEnv; stdio?: unknown; detached?: boolean; cwd?: string } };
const fixture = vi.hoisted(() => ({
  spawned: [] as Spawned[],
  /** What the next spawned process does once it is there. */
  behave: undefined as undefined | ((child: EventEmitter & { stdout: PassThrough }) => void),
  holds: [] as Array<[string, string]>,
  data: "",
}));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (command: string, args: string[], options: Spawned["options"]) => {
      fixture.spawned.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new Writable({ write: (_c, _e, done) => done() }),
        pid: 4242,
        exitCode: null,
        signalCode: null,
        killed: false,
        unref: () => {},
        kill() {
          child.killed = true;
          return true;
        },
      });
      const behave = fixture.behave;
      fixture.behave = undefined;
      setImmediate(() => {
        child.emit("spawn");
        behave?.(child);
      });
      return child;
    },
  };
});
vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => "/repo",
    getPath: () => fixture.data,
    getFileIcon: async (path: string) => ({ isEmpty: () => false, toDataURL: () => `data:icon,${path}` }),
  },
  globalShortcut: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));
vi.mock("../../packages/connect/src/computer-locks", async (original) => ({
  ...(await original<object>()),
  holdComputerWindow: (folder: string, pairing: string) => {
    fixture.holds.push([folder, pairing]);
    return 99;
  },
}));

const { listApps, openWithProgram, openComputerWindow, holdStandaloneWindow, startComputerClient } = await import("./powers");
const { actor, setComputer, setConsent } = await import("./computer");
const { openersFor } = await import("./openers");

const key = Buffer.alloc(32, 7).toString("base64url");
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const asPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { ...platform, value });
let root = "";
const savedPath = process.env.PATH;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "standalone-powers-"));
  fixture.data = join(root, "data");
  fixture.spawned.length = 0;
  fixture.holds.length = 0;
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  process.env.PATH = savedPath;
  delete process.env.CADREGA_COMPUTER;
  delete process.env.CADREGA_SHELL_SOCKET;
  rmSync(root, { recursive: true, force: true });
});
afterAll(() => Object.defineProperty(process, "platform", platform));

/** A program of the test's own: a file, runnable or not. */
function program(folder: string, name: string, mode = 0o755) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), "#!/bin/sh\n");
  chmodSync(join(folder, name), mode);
  return join(folder, name);
}

describe("«Apri con» on Linux", () => {
  it("lists the file manager, then the programs found on PATH that this user may run, each with its file's icon", async () => {
    const bin = join(root, "bin");
    const code = program(bin, "code");
    program(bin, "kitty", 0o644);
    mkdirSync(join(bin, "zed"));
    process.env.PATH = `${bin}:/nonexistent`;
    const listed = await listApps(actor(), openersFor("linux"), "linux");
    expect(listed).toEqual([
      { id: "finder", name: "File" },
      { id: "vscode", name: "VS Code", icon: `data:icon,${code}` },
    ]);
  });

  it("starts the program found, detached, the folder as one argument, Cadrega's variables not passed on", async () => {
    const bin = join(root, "bin");
    const code = program(bin, "code");
    const kitty = program(bin, "kitty");
    process.env.PATH = bin;
    process.env.CADREGA_SHELL_SOCKET = "/should/not/leak";
    const folder = join(root, "project; rm -rf ~");
    mkdirSync(folder);
    await openWithProgram(actor(), openersFor("linux").find((o) => o.id === "vscode")!, join(folder, "a.ts"), folder, "linux");
    await openWithProgram(actor(), openersFor("linux").find((o) => o.id === "kitty")!, folder, folder, "linux");
    expect(fixture.spawned.map(({ command, args, options }) => ({ command, args, cwd: options.cwd, detached: options.detached, stdio: options.stdio }))).toEqual([
      { command: code, args: [join(folder, "a.ts")], cwd: folder, detached: true, stdio: "ignore" },
      { command: kitty, args: ["--directory", folder], cwd: folder, detached: true, stdio: "ignore" },
    ]);
    for (const { options } of fixture.spawned) expect(Object.keys(options.env ?? {}).filter((name) => /^(CADREGA_|ELECTRON_)/.test(name))).toEqual([]);
  });

  it("says a program that is not there, and starts nothing", async () => {
    process.env.PATH = join(root, "empty");
    await expect(openWithProgram(actor(), openersFor("linux").find((o) => o.id === "cursor")!, root, root, "linux")).rejects.toThrow(/Cursor non si trova/);
    expect(fixture.spawned).toEqual([]);
  });
});

describe("a standalone window on another Computer", () => {
  it("is this same Electron again, `--computer=<key>`, its folder and pairing named, nothing of this window's own", async () => {
    asPlatform("linux");
    process.env.CADREGA_COMPUTER = "/somewhere/else.json";
    process.env.CADREGA_SHELL_SOCKET = "/a/shell.sock";
    const child = await openComputerWindow(actor(), undefined, key);
    await child.started;
    expect(fixture.spawned).toHaveLength(1);
    const [{ command, args, options }] = fixture.spawned;
    expect(command).toBe(process.execPath);
    expect(args).toEqual(["/repo", `--computer=${key}`]);
    expect(options.detached).toBe(true);
    expect(options.stdio).toEqual(["ignore", "ignore", "pipe"]);
    expect(options.env?.CADREGA_DATA_DIR).toBe(join(fixture.data, "computers", key));
    expect(options.env?.CADREGA_COMPUTER).toBe(join(fixture.data, "connect", "computers", `${key}.json`));
    expect(options.env).not.toHaveProperty("CADREGA_SHELL_SOCKET");
    expect(options.env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
  });

  it("is never started on macOS without the shell, and a key that is none starts nothing", async () => {
    asPlatform("darwin");
    await expect(openComputerWindow(actor(), undefined, key)).rejects.toThrow(/non sa aprirne/);
    asPlatform("linux");
    for (const bad of ["", "short", "../x"]) await expect(openComputerWindow(actor(), undefined, bad)).rejects.toThrow();
    expect(fixture.spawned).toEqual([]);
  });

  it("holds its folder through the Computer's lock, then makes it owner-only and says its identity", () => {
    const folder = join(fixture.data, "computers", key);
    const pairing = join(fixture.data, "connect", "computers", `${key}.json`);
    const id = holdStandaloneWindow(actor(), folder, pairing);
    expect(fixture.holds).toEqual([[folder, pairing]]);
    const made = statSync(folder, { bigint: true });
    expect(made.isDirectory()).toBe(true);
    expect(Number(made.mode & 0o777n)).toBe(0o700);
    expect(id).toBe(`${made.dev}:${made.ino}`);
    // Again (a second «Apri» on the same Computer): the folder is there, held again, the same.
    expect(holdStandaloneWindow(actor(), folder, pairing)).toBe(id);
  });

  it("starts its own Connect client as Node, on the pairing, and reads its ready line", async () => {
    const pairing = join(fixture.data, "connect", "computers", `${key}.json`);
    const ready = { url: "http://127.0.0.1:4200", token: "door", link: { path: join(root, "link.sock"), token: "link" } };
    fixture.behave = (child) => {
      child.stdout.write("cadrega-core-ready " + JSON.stringify(ready) + "\n");
    };
    process.env.CADREGA_COMPUTER = pairing;
    const started = await startComputerClient(actor(), pairing, "/app/dist/connect/connect.mjs");
    expect(started.ready).toEqual(ready);
    const [{ command, args, options }] = fixture.spawned;
    expect(command).toBe(process.execPath);
    expect(args).toEqual(["/app/dist/connect/connect.mjs", "client", "--computer", pairing, "--until-stdin-ends"]);
    expect(options.env?.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(options.env).not.toHaveProperty("CADREGA_COMPUTER");
    expect(options.stdio).toEqual(["pipe", "pipe", "inherit"]);
  });

  it("refuses a client that ends before it is ready, and stops it", async () => {
    fixture.behave = (child) => child.emit("exit", 3, null);
    await expect(startComputerClient(actor(), "/d/connect/computers/k.json", "/m.mjs")).rejects.toThrow(/ended before it was ready \(3\)/);
  });
});

describe("for a window on another Computer", () => {
  it("lists none of this computer's programs and starts none", async () => {
    setComputer("Fixture remote");
    setConsent({ file: join(tmpdir(), "nonexistent-consents.json"), ask: async () => true });
    const bin = join(root, "bin");
    program(bin, "code");
    process.env.PATH = bin;
    await expect(openWithProgram(actor(), openersFor("linux")[0]!, root, root, "linux")).rejects.toThrow();
    expect(fixture.spawned).toEqual([]);
  });
});
