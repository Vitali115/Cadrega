import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectSettingsWriter, DEFAULT_RELAY_URL } from "../../connect/src/app-files";
import type { DesktopLink } from "../../shared/src/desktop-link";
import { connectHost, serveConnectOnLink, SCREEN_STOP_MS, type HostState } from "./connect-host";

/**
 * «Raggiungibile» as the core keeps it (connect-host.ts): the host a child of the core, started
 * and stopped by `reconcile`, its end when its stdin ends. The host here is a stand-in script that
 * writes down what it was told and does what each case needs.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "connect-host-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const until = async (condition: () => boolean, timeout = 8000) => {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > end) throw new Error("never");
    await new Promise((r) => setTimeout(r, 20));
  }
};

/**
 * A stand-in for `connect.mjs host`: its argv and the first line of its stdin written down; it says
 * the relay knows its room (unless MUTE), ends when stdin ends (unless DEAF), or at once (DIES).
 */
const STAND_IN = `
const { appendFileSync, renameSync, writeFileSync } = require("node:fs");
const out = process.env.STAND_IN_OUT;
let first = true;
process.stdin.on("data", (chunk) => {
  // Written whole under another name, then renamed: a reader that sees it exist reads all of it.
  if (first) { first = false; const record = out + "/record-" + process.pid + ".json"; writeFileSync(record + ".tmp", String(chunk).split("\\n")[0]); renameSync(record + ".tmp", record); }
});
appendFileSync(out + "/starts", JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) }) + "\\n");
if (!process.env.MUTE) console.log('connect-event {"kind":"registered"}');
if (process.env.DIES) process.exit(1);
if (!process.env.DEAF) process.stdin.on("end", () => { appendFileSync(out + "/ends", process.pid + "\\n"); process.exit(0); });
else process.stdin.on("end", () => writeFileSync(out + "/ending", "yes")), setInterval(() => {}, 1000);
if (process.env.WANTS_MACHINE) {
  // A hello that says this Mac's kind: asked once the record came; what the core answers, written down.
  let lines = 0;
  process.stdin.on("data", (chunk) => {
    for (const line of String(chunk).split("\\n").filter(Boolean)) if (lines++ > 0) appendFileSync(out + "/commands", line + "\\n");
    if (lines === 1) console.log('connect-event {"kind":"machine-wanted"}');
  });
}
if (process.env.CLOSE_INPUT) {
  process.stdin.once("data", () => process.stdin.destroy());
  process.stdin.once("close", () => writeFileSync(out + "/input-closed", "yes"));
}
`;

async function rig(env: Record<string, string> = {}, healthyMs?: number, machine?: () => Promise<"laptop" | "desktop" | "server" | undefined>, direct?: boolean) {
  const root = await scratch();
  const data = join(root, "data");
  const out = join(root, "out");
  await writeFile(join(root, "host.cjs"), STAND_IN);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(out);
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries({ ...env, STAND_IN_OUT: out })) (saved[key] = process.env[key]), (process.env[key] = value);
  cleanup.push(() => {
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  });
  const record = { url: "http://127.0.0.1:1", remote: "b".repeat(64), pid: process.pid, dataDir: data, build: "build", startedAt: 1 };
  const host = connectHost({ dataDir: data, connectBundle: join(root, "host.cjs"), node: process.execPath, record: () => record, ...(healthyMs ? { healthyMs } : {}), ...(machine ? { machine } : {}), ...(direct ? { direct } : {}) });
  cleanup.push(() => host.close());
  const seen: HostState[] = [];
  host.onState((s) => seen.push(s));
  const starts = () => (existsSync(join(out, "starts")) ? readFileSync(join(out, "starts"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { pid: number; argv: string[] }) : []);
  const ends = () => (existsSync(join(out, "ends")) ? readFileSync(join(out, "ends"), "utf8").trim().split("\n").filter(Boolean).map(Number) : []);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return { root, data, out, host, seen, starts, ends, alive, record, settings: connectSettingsWriter(data) };
}

describe("the host, a child of the core", () => {
  it("this Mac's kind: nothing asked when the host starts, asked and told once its hello wants it (Astra's fourth reading)", async () => {
    let asked = 0;
    const quiet = await rig({}, undefined, async () => (asked++, "laptop"));
    await quiet.settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await quiet.host.reconcile();
    await until(() => quiet.starts().length === 1 && existsSync(join(quiet.out, `record-${quiet.starts()[0]!.pid}.json`)));
    await new Promise((done) => setTimeout(done, 300));
    expect(asked).toBe(0);
    expect(JSON.parse(readFileSync(join(quiet.out, `record-${quiet.starts()[0]!.pid}.json`), "utf8"))).not.toHaveProperty("machine");
    // A host whose hello wants it: asked once, and told on its stdin.
    let wanted = 0;
    const r = await rig({ WANTS_MACHINE: "1" }, undefined, async () => (wanted++, "laptop"));
    await r.settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await r.host.reconcile();
    await until(() => existsSync(join(r.out, "commands")));
    expect(readFileSync(join(r.out, "commands"), "utf8").trim().split("\n")).toEqual(['{"t":"machine","kind":"laptop"}']);
    expect(wanted).toBe(1);
  });

  it("off means off: with the switch off, a reconcile starts nothing and makes nothing", async () => {
    const { host, data, starts, root } = await rig();
    // With the revision of the settings it applied (GPT-6.2 Astra's F1): none saved, the defaults' own.
    // The defaults name Cadrega's own relay as the bridge: named in the word, and nothing started for it.
    expect(await host.reconcile()).toEqual({ state: "off", bridge: DEFAULT_RELAY_URL, applied: expect.stringMatching(/^legacy-/), values: expect.stringMatching(/^v2-/) });
    expect(starts()).toEqual([]);
    expect(existsSync(data)).toBe(false);
    expect((await readdir(root)).sort()).toEqual(["host.cjs", "out"]);
  });

  it("on: one child, told the core on its stdin in one record (never the desktop link's token), with the room moved to the bridge set", async () => {
    const { host, settings, starts, out, record } = await rig();
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    expect((await host.reconcile()).state).toBe("connecting");
    await until(() => host.state.state === "reachable");
    const [start] = starts();
    expect(start!.argv).toEqual(expect.arrayContaining(["host", "--relay", "ws://127.0.0.1:9", "--move-room", "--core-from-stdin", "--listen", "127.0.0.1:0"]));
    await until(() => existsSync(join(out, `record-${start!.pid}.json`)));
    const told = JSON.parse(readFileSync(join(out, `record-${start!.pid}.json`), "utf8"));
    expect(told).toEqual(record);
    expect(JSON.stringify(told)).not.toMatch(/link|token/);
    // Asked again: the same child, not a second.
    await host.reconcile();
    expect(starts()).toHaveLength(1);
  });

  it("the direct road: never asked by a supervisor the app's core did not allow it; asked while the person leaves it on, the host started again when it changes", async () => {
    // Not allowed (any caller but server.ts): never --direct, whatever the settings say.
    const plain = await rig();
    await plain.settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9", direct: true });
    await plain.host.reconcile();
    await until(() => plain.starts().length === 1);
    expect(plain.starts()[0]!.argv).not.toContain("--direct");
    // Allowed (the app's own core), but off unless the person switched it on: no --direct.
    const app = await rig({}, undefined, undefined, true);
    await app.settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await app.host.reconcile();
    await until(() => app.starts().length === 1);
    expect(app.starts()[0]!.argv).not.toContain("--direct");
    // Switched on: the host started again, with --direct; off again, again without it.
    await app.settings.patch({ direct: true });
    await app.host.reconcile();
    await until(() => app.starts().length === 2);
    expect(app.starts()[1]!.argv).toContain("--direct");
    const first = app.starts()[1]!.pid;
    await app.settings.patch({ direct: false });
    await app.host.reconcile();
    await until(() => app.starts().length === 3);
    expect(app.ends()).toContain(first);
    expect(app.starts()[2]!.argv).not.toContain("--direct");
    // The --listen rule is the same with or without it.
    expect(app.starts()[0]!.argv).toEqual(expect.arrayContaining(["--listen", "127.0.0.1:0"]));
  });

  it("off: «off» is said only once the child has gone, by the end of its stdin", async () => {
    const { host, settings, starts, ends, alive } = await rig();
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => host.state.state === "reachable");
    const pid = starts()[0]!.pid;
    await settings.patch({ reachable: false });
    expect((await host.reconcile()).state).toBe("off");
    expect(ends()).toEqual([pid]);
    expect(alive(pid)).toBe(false);
  });

  it("a host that does not end when its stdin ends is ended through the handle held", async () => {
    const { host, settings, starts, alive } = await rig({ DEAF: "1" });
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => starts().length === 1);
    const pid = starts()[0]!.pid;
    await settings.patch({ reachable: false });
    expect((await host.reconcile()).state).toBe("off");
    expect(alive(pid)).toBe(false);
  }, 20_000);

  it("a stop during host retirement is confirmed only once the child has exited", async () => {
    const { host, settings, starts, out, alive } = await rig({ DEAF: "1" });
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => starts().length === 1);
    const pid = starts()[0]!.pid;
    await settings.patch({ reachable: false });
    const retiring = host.reconcile();
    try {
      await until(() => existsSync(join(out, "ending")));
      expect(await host.stopScreen("a".repeat(43))).toBe(true);
      expect(alive(pid)).toBe(false);
    } finally {
      await retiring;
    }
  }, 15_000);

  it("a live host with a closed input cannot confirm a stop at its deadline", async () => {
    const { host, settings, starts, out, alive } = await rig({ DEAF: "1", CLOSE_INPUT: "1" });
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => existsSync(join(out, "input-closed")));
    const pid = starts()[0]!.pid;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stopped = host.stopScreen("a".repeat(43));
      await vi.advanceTimersByTimeAsync(SCREEN_STOP_MS);
      expect(await stopped).toBe(false);
      expect(alive(pid)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("another bridge: the host stopped and started again on it", async () => {
    const { host, settings, starts, ends } = await rig();
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => starts().length === 1);
    await settings.patch({ bridge: "ws://127.0.0.1:10" });
    await host.reconcile();
    await until(() => starts().length === 2);
    expect(starts().map((s) => s.argv[s.argv.indexOf("--relay") + 1])).toEqual(["ws://127.0.0.1:9", "ws://127.0.0.1:10"]);
    expect(ends()).toEqual([starts()[0]!.pid]);
  });

  it("no bridge: no host, and the state says so", async () => {
    const { host, settings, starts } = await rig();
    // The bridge taken away by the person (saved as none): never read as Cadrega's own relay again.
    await settings.patch({ reachable: true, bridge: null });
    expect(await host.reconcile()).toEqual({ state: "no-bridge", bridge: null, applied: expect.any(String), values: expect.stringMatching(/^v2-/) });
    expect(starts()).toEqual([]);
    // Unrelated saves after it keep it none.
    await settings.patch({ name: "Studio" });
    expect((await host.reconcile()).state).toBe("no-bridge");
    expect(starts()).toEqual([]);
  });

  it("a new installation turned on goes to Cadrega's own relay, and to a relay of the person's once one is saved", async () => {
    // The host here is the stand-in script: it writes its arguments down and opens no socket.
    const { host, settings, starts } = await rig();
    await settings.patch({ reachable: true });
    expect((await host.reconcile()).state).toBe("connecting");
    await until(() => host.state.state === "reachable");
    expect(host.state.bridge).toBe(DEFAULT_RELAY_URL);
    expect(starts().map((s) => s.argv[s.argv.indexOf("--relay") + 1])).toEqual(["wss://relay.cadrega.app"]);
    await settings.patch({ bridge: "wss://relay.example.net" });
    await host.reconcile();
    await until(() => starts().length === 2);
    expect(starts().map((s) => s.argv[s.argv.indexOf("--relay") + 1])).toEqual(["wss://relay.cadrega.app", "wss://relay.example.net"]);
  });

  it("a host that falls right after it was ready waits longer each time: its «ready» alone does not count as health (GPT-6.2 Astra's A18)", async () => {
    const { host, settings, starts } = await rig({ DIES: "1" }, 60_000);
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    // 1 s after the first fall, 2 s after the second: three starts in about three seconds, not more.
    await new Promise((r) => setTimeout(r, 3500));
    const times = starts().length;
    expect(times).toBeGreaterThanOrEqual(2);
    expect(times).toBeLessThanOrEqual(3);
    expect(host.state).toMatchObject({ state: "error" });
  }, 15_000);

  it("the core going: no new start, the host ended first", async () => {
    const { host, settings, starts, ends } = await rig();
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    await host.reconcile();
    await until(() => starts().length === 1);
    await host.close();
    expect(ends()).toEqual([starts()[0]!.pid]);
    await host.reconcile();
    expect(starts()).toHaveLength(1);
  });
});

describe("the desktop link's private commands", () => {
  function link() {
    const listeners: Array<(message: unknown) => void> = [];
    const posted: unknown[] = [];
    const fake: DesktopLink = {
      up: true,
      reconnects: true,
      generation: 1,
      send: async () => {},
      post: (message) => void posted.push(message),
      onMessage: (listener) => void listeners.push(listener),
      onDown: () => {},
      whenUp: async () => {},
    };
    return { fake, posted, say: (message: unknown) => listeners.forEach((l) => l(message)) };
  }
  it("reconcile answered with its id; nothing in the message chooses anything; changes said without an id", async () => {
    const { host, settings } = await rig();
    const { fake, posted, say } = link();
    serveConnectOnLink(fake, host);
    await settings.patch({ reachable: true, bridge: "ws://127.0.0.1:9" });
    // Fields a message might try: ignored, the settings on disk decide.
    say({ type: "connect.reconcile", id: "a1", bridge: "ws://evil.example", node: "/bin/sh", path: "/", pid: 1 });
    await until(() => posted.some((m) => (m as { id?: string }).id === "a1"));
    const answer = posted.find((m) => (m as { id?: string }).id === "a1") as HostState & { id: string };
    expect(answer).toMatchObject({ type: "connect.state", id: "a1", bridge: "ws://127.0.0.1:9" });
    expect(posted.some((m) => (m as { id?: string }).id === undefined && (m as { type: string }).type === "connect.state")).toBe(true);
    // An id that is not a short string is not echoed.
    say({ type: "connect.reconcile", id: "x".repeat(65) });
    await new Promise((r) => setTimeout(r, 100));
    expect(posted.filter((m) => (m as { id?: string }).id?.length === 65)).toEqual([]);
  });
});
