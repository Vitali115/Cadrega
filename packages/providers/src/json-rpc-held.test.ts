/**
 * What a provider's process leaves (26 Nov 2026, rules A and B of the performance session): real
 * processes, under a fake CLI started as the core starts a Codex or Grok session.
 */
import { afterEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { JsonRpcProcess } from "./json-rpc";
import { drainHeld, keepFromEnding } from "../../terminal/src/held";
import { processes } from "../../terminal/src/processes";

const pids = new Set<number>();
const folders: string[] = [];
afterEach(() => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  pids.clear();
  keepFromEnding(() => []);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (ok: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
/** A process already launchd's, with this environment: a shell backgrounds it and leaves. */
function orphan(env: Record<string, string>, seconds: number) {
  const out = spawnSync("/bin/sh", ["-c", `sleep ${seconds} >/dev/null 2>&1 & echo $!`], { encoding: "utf8", env: { ...process.env, ...env } });
  const pid = Number(out.stdout.trim());
  pids.add(pid);
  return pid;
}

/**
 * The fake CLI: it ignores TERM (so the close goes on to KILL), holds a child in its group, one in
 * a session of its own, a middle that dies leaving its child, a TCP listener, one the core names
 * a managed terminal's (`keepFromEnding`, as server.ts does with the TerminalService's), and has
 * detached one before (a shell's `… &`, launchd's at once). Pids to `file`.
 */
const CLI = `
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
process.on("SIGTERM", () => {});
const out = {};
out.held = spawn("sleep", ["300"], { stdio: "ignore" }).pid;
out.setsid = spawn("sleep", ["301"], { stdio: "ignore", detached: true }).pid;
out.terminal = spawn("sleep", ["303"], { stdio: "ignore" }).pid;
out.detached = Number(spawnSync("/bin/sh", ["-c", "sleep 304 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).stdout.trim());
const mid = spawn(process.execPath, ["-e", "const c = require('node:child_process').spawn('sleep', ['302'], { stdio: 'ignore' }); process.stdout.write(String(c.pid)); setTimeout(() => process.exit(0), 3000);"], { stdio: ["ignore", "pipe", "ignore"] });
const srv = spawn(process.execPath, ["-e", "require('node:net').createServer().listen(0, '127.0.0.1', () => process.stdout.write(String(process.pid))); setInterval(() => {}, 1000);"], { stdio: ["ignore", "pipe", "ignore"] });
let got = 0;
const done = () => { if (++got === 2) fs.writeFileSync(process.argv[1], JSON.stringify(out)); };
mid.stdout.once("data", (d) => { out.grandchild = Number(String(d)); out.middle = mid.pid; done(); });
srv.stdout.once("data", (d) => { out.listener = Number(String(d)); done(); });
setInterval(() => {}, 1000);
`;

it("a close ends what the CLI still held, and nothing that had left it, listens or is a terminal's", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cadrega-held-"));
  folders.push(folder);
  const file = join(folder, "pids.json");
  const namespace = randomBytes(16).toString("hex"),
    chat = randomUUID();
  const owner = { CADREGA_PROCESS_OWNER: `${namespace}:${chat}` };
  // Beside it: another chat's process and another namespace's, both launchd's.
  const otherChat = orphan({ CADREGA_PROCESS_OWNER: `${namespace}:${randomUUID()}` }, 305);
  const otherNamespace = orphan({ CADREGA_PROCESS_OWNER: `${randomBytes(16).toString("hex")}:${chat}` }, 306);
  const lines: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((...args) => void lines.push(args.join(" ")));
  try {
    const rpc = new JsonRpcProcess(process.execPath, ["-e", CLI, file], "/tmp", { ...process.env, ...owner });
    pids.add(rpc.child.pid!);
    await waitFor(() => existsSync(file));
    const p = JSON.parse(readFileSync(file, "utf8")) as Record<string, number>;
    for (const pid of Object.values(p)) pids.add(pid);
    const terminal = (await processes()).find((x) => x.pid === p.terminal)!;
    keepFromEnding(() => [terminal]);
    // The close the core makes (a turn's end, a stop, a retire, the quit): TERM, ignored, KILL at 2 s.
    await rpc.dispose();
    expect(alive(rpc.child.pid!)).toBe(false);
    // The middle dies after the record (3 s after its start): its child, the grandchild, is
    // launchd's then, but was held. drainHeld (the quit's) hurries what is left.
    await waitFor(() => !alive(p.middle!));
    await drainHeld();
    // Before 26 Nov 2026 all three lived on under launchd.
    expect(alive(p.held!)).toBe(false);
    expect(alive(p.setsid!)).toBe(false);
    expect(alive(p.grandchild!)).toBe(false);
    for (const name of ["listener", "terminal", "detached"]) expect(alive(p[name]!), name).toBe(true);
    expect(alive(otherChat)).toBe(true);
    expect(alive(otherNamespace)).toBe(true);
    const said = lines.filter((l) => l.includes(`chat ${chat} still held`));
    expect(said.map((l) => Number(/pid (\d+)/.exec(l)![1])).sort()).toEqual([p.held, p.setsid, p.grandchild].sort());
    expect(said.every((l) => l.includes("sleep"))).toBe(true);
  } finally {
    warn.mockRestore();
  }
}, 30_000);

it("a CLI that ends by itself: its children are written to the log, and left running", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cadrega-held-"));
  folders.push(folder);
  const file = join(folder, "pid");
  const namespace = randomBytes(16).toString("hex"),
    chat = randomUUID();
  const lines: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((...args) => void lines.push(args.join(" ")));
  try {
    // A child whose environment ps can read (macOS shows none of a system binary's, /bin/sleep's).
    const script = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); require("node:fs").writeFileSync(process.argv[1], String(c.pid)); setTimeout(() => process.exit(3), 200);`;
    const rpc = new JsonRpcProcess(process.execPath, ["-e", script, file], "/tmp", { ...process.env, CADREGA_PROCESS_OWNER: `${namespace}:${chat}` });
    pids.add(rpc.child.pid!);
    await waitFor(() => existsSync(file));
    const child = Number(readFileSync(file, "utf8"));
    pids.add(child);
    await waitFor(() => lines.some((l) => l.includes("left by a session that ended by itself")));
    expect(lines.find((l) => l.includes(`(chat ${chat}): pid ${child}`))).toContain("left running");
    expect(alive(child)).toBe(true);
    await rpc.dispose();
    await drainHeld();
    expect(alive(child)).toBe(true);
  } finally {
    warn.mockRestore();
  }
}, 30_000);

it("a process with no chat's mark is closed as before, with no record taken", async () => {
  const rpc = new JsonRpcProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], "/tmp", process.env);
  pids.add(rpc.child.pid!);
  const started = Date.now();
  await rpc.dispose();
  expect(alive(rpc.child.pid!)).toBe(false);
  expect(Date.now() - started).toBeLessThan(1500);
});
