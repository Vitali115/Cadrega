import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import type { BootRecord } from "./standalone-boot.test.fixture";

/**
 * A standalone window on another Computer, on Linux (standalone.ts): main.ts started as the app's
 * window starts it (`--computer=<key>`, its folder as CADREGA_DATA_DIR, its pairing as
 * CADREGA_COMPUTER). It holds and makes its folder, starts its own Connect client (no core of its
 * own, no shell), reaches it over the client's desktop link, and opens its window on the client's
 * door. The pill stays the app's own window's.
 */
const record = vi.hoisted(
  () =>
    ({ windows: [], loads: [], overlays: [], calls: [], forks: 0, spawned: [], holds: [], links: [] }) as unknown as BootRecord & {
      forks: number;
      spawned: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }>;
      holds: Array<[string, string]>;
      links: Array<[string, string]>;
      channel?: ReturnType<typeof import("./standalone-boot.test.fixture").coreChannel>;
    },
);
const ready = vi.hoisted(() => ({ url: "http://127.0.0.1:4310", token: "door-secret", link: { path: "/tmp/cadrega-connect-fixture.sock", token: "link-token" } }));
vi.mock("electron", async () => (await import("./standalone-boot.test.fixture")).electronStandIn(record));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough, Writable } = await import("node:stream");
  return {
    ...real,
    fork: () => {
      record.forks++;
      throw new Error("a window on another Computer forks no core");
    },
    spawn: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      record.spawned.push({ command, args, env: options.env });
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new Writable({ write: (_c, _e, done) => done() }), kill: () => true, unref() {} });
      setImmediate(() => {
        child.emit("spawn");
        child.stdout.write("cadrega-core-ready " + JSON.stringify(ready) + "\n");
      });
      return child;
    },
  };
});
vi.mock("../../packages/connect/src/computer-locks", async (original) => ({
  ...(await original<object>()),
  holdComputerWindow: (folder: string, pairing: string) => {
    record.holds.push([folder, pairing]);
    return 99;
  },
}));
vi.mock("../../packages/shared/src/desktop-link", async (original) => {
  const { coreChannel } = await import("./standalone-boot.test.fixture");
  return {
    ...(await original<object>()),
    CoreLink: {
      connect: async (path: string, token: string) => {
        record.links.push([path, token]);
        return (record.channel = coreChannel());
      },
    },
  };
});
vi.mock("./check-shield", async (load) => {
  const actual = await load<typeof import("./check-shield")>();
  return {
    ...actual,
    connectToParentShell: () => {
      throw new Error("no shell admission off macOS");
    },
    failShield: (why: unknown) => {
      record.calls.push(`failShield ${String(why)}`);
      throw new Error(`failShield ${String(why)}`);
    },
  };
});
vi.mock("./redact", async (load) => ({ ...(await load<object>()), installConsoleRedaction() {} }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const argv = [...process.argv];
const data = mkdtempSync(join(tmpdir(), "standalone-computer-"));
afterAll(() => {
  Object.defineProperty(process, "platform", platform);
  process.argv.splice(0, process.argv.length, ...argv);
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
});

it("holds its folder, starts its own Connect client and opens its window on the client's door", async () => {
  const key = Buffer.alloc(32, 5).toString("base64url");
  const folder = join(data, "computers", key);
  const pairing = join(data, "connect", "computers", `${key}.json`);
  mkdirSync(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
  writeFileSync(pairing, JSON.stringify({ name: "Mac mini", pin: key }), { mode: 0o600 });
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  process.argv.push(`--computer=${key}`);
  vi.stubEnv("CADREGA_DATA_DIR", folder);
  vi.stubEnv("CADREGA_COMPUTER", pairing);
  vi.stubEnv("CADREGA_SHELL_SOCKET", "");
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await import("./main");
    expect(exit).not.toHaveBeenCalled();
    // Its folder, held through that Computer's lock before anything touches it, then made owner-only.
    expect(record.holds).toEqual([[folder, pairing]]);
    expect(Number(statSync(folder).mode & 0o777)).toBe(0o700);
    record.ready();
    await vi.waitFor(() => expect(record.links).toEqual([[ready.link.path, ready.link.token]]));
    // Its own Connect client, this installation's, as Node, on the pairing; no core forked.
    expect(record.forks).toBe(0);
    expect(record.spawned).toHaveLength(1);
    expect(record.spawned[0]!.command).toBe(process.execPath);
    expect(record.spawned[0]!.args.slice(1)).toEqual(["client", "--computer", pairing, "--until-stdin-ends"]);
    expect(record.spawned[0]!.args[0]).toMatch(/connect[/\\]connect\.mjs$/);
    expect(record.spawned[0]!.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(record.spawned[0]!.env).not.toHaveProperty("CADREGA_COMPUTER");
    await vi.waitFor(() => expect(record.channel!.listenerCount("message")).toBeGreaterThan(0));
    record.channel!.emit("message", { type: "ready", url: ready.url, token: ready.token, computer: { name: "Mac mini" } });
    const main = record.windows.find(({ options }) => options.title === "Cadrega 3");
    expect(main, "the window on the Computer").toBeDefined();
    expect(main!.options).toMatchObject({ titleBarStyle: "hidden" });
    await vi.waitFor(() => expect(record.loads).toContain(ready.url + "/"));
    // The pill is the app's own window's; this one makes none.
    expect(record.windows.some(({ options }) => String(options.title).includes("Pill"))).toBe(false);
    // Never Settings › Computer's work for this Mac: a window on a Computer makes it reachable from nowhere.
    expect(record.channel!.sent.some((message) => message.type === "connect.reconcile")).toBe(false);
    expect(record.calls.filter((call) => /failShield|exit/.test(call))).toEqual([]);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    exit.mockRestore();
    log.mockRestore();
  }
});
