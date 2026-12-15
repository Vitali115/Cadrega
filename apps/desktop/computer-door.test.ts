import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";

/**
 * «Apri»'s one door (N2, the owner's packaged Mac mini): the window on a Computer is asked for by the
 * argument `--computer <key>` alone (apps/shell/src/core.rs `open_door`), the same from a repository
 * and from a bundle, which drops outside environment. A window that ends at once is said on its tile.
 */
const spawned = vi.hoisted(() => [] as Array<{ command: string; args: string[]; options: { env?: NodeJS.ProcessEnv; stdio?: unknown; detached?: boolean } }>);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: (command: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      spawned.push({ command, args, options });
      return Object.assign(new EventEmitter(), { stderr: new PassThrough(), unref: () => {}, pid: 1, exitCode: null, signalCode: null });
    },
  };
});
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { openComputerWindow } = await import("./powers");
const { actor } = await import("./computer");
const { computers } = await import("./computers");
const { computersDir } = await import("../../packages/connect/src/app-files");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { notOpenedSay, tileFacts } = await import("../renderer/src/settings/computersWords");

const dirs: string[] = [];
afterEach(async () => {
  spawned.length = 0;
  delete process.env.CADREGA_COMPUTER;
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const key = Buffer.alloc(32, 8).toString("base64url");

it("«Apri» passes only `--computer <key>`, and none of the variables a bundle drops", async () => {
  // Whatever this helper's own environment says of a Computer, nothing of it goes on.
  process.env.CADREGA_COMPUTER = "/somewhere/else.json";
  const child = await openComputerWindow(actor(), "/the/shell", key);
  expect(spawned).toHaveLength(1);
  expect(spawned[0]!.command).toBe("/the/shell");
  expect(spawned[0]!.args).toEqual(["--computer", key]);
  expect(spawned[0]!.options.env).not.toHaveProperty("CADREGA_COMPUTER");
  expect(spawned[0]!.options.detached).toBe(true);
  // What it says before it is up is read (its stderr), its stdout never.
  expect(spawned[0]!.options.stdio).toEqual(["ignore", "ignore", "pipe"]);
  (child.stderr as PassThrough).write("computer: this Mac is not paired with x; this window does not open\n");
  await new Promise((r) => setImmediate(r));
  expect(child.said()).toContain("this window does not open");
});

it("a key that is none starts nothing", async () => {
  for (const bad of ["", "short", "../x", `${key}/`]) await expect(openComputerWindow(actor(), "/the/shell", bad)).rejects.toThrow();
  expect(spawned).toHaveLength(0);
});

it("a window that ends at once says so on its tile, with its code and its line; one that says 0 (already open) does not; the next «Apri» clears it", async () => {
  const data = await mkdtemp(join(tmpdir(), "door-"));
  dirs.push(data);
  await writeFile(join(data, "core.mjs"), "// fixture");
  await saveComputer(computersDir(data), { name: "Mac mini", pin: key, identity: data, remote: { host: "127.0.0.1", port: 1 } }, { data });
  const windows: Array<EventEmitter & { said: () => string }> = [];
  const open = vi.fn(async () => {
    const window = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null, said: () => "shell: starting\ncomputer: this Mac is not paired with it; this window does not open\n" });
    windows.push(window);
    return window as never;
  });
  const service = computers({
    data,
    coreBundle: join(data, "core.mjs"),
    shell: "/the/shell",
    send: () => {},
    core: { onState: () => () => {}, state: () => undefined, reconcile: async () => ({ state: "off", bridge: null }) },
    powers: { openWindow: open, removeFiles: async () => {}, finishForgetting: async () => {} },
  } as never);
  try {
    await service.open(key);
    expect(open).toHaveBeenCalledWith(key);
    Object.assign(windows[0]!, { exitCode: 2 }).emit("exit", 2, null);
    let [tile] = (await service.view()).computers;
    expect(tile!.notOpened).toMatchObject({ code: 2, said: "computer: this Mac is not paired with it; this window does not open" });
    expect(tileFacts(tile!, Date.now()).map((f) => f.text)).toContain("non si è aperta (codice 2): computer: this Mac is not paired with it; this window does not open");
    // Opened again: what was said before goes; this one ends with 0 (a window already open shown).
    await service.open(key);
    [tile] = (await service.view()).computers;
    expect(tile!.notOpened).toBeUndefined();
    Object.assign(windows[1]!, { exitCode: 0 }).emit("exit", 0, null);
    [tile] = (await service.view()).computers;
    expect(tile!.notOpened).toBeUndefined();
    expect(notOpenedSay({ at: 1, code: null })).toBe("non si è aperta (interrotta)");
  } finally {
    service.close();
  }
});
