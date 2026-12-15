import { afterEach, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { endHeld, keepFromEnding } from "./held";
import { reportLeftovers } from "./leftovers";
import { processes } from "./processes";

const pids = new Set<number>();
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
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean | Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; !(await ok()); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
/** A Node process whose environment ps can read (macOS shows none of a system binary's). */
const NODE_IDLE = ["-e", "setInterval(() => {}, 1000)"];

it("a pid taken by another process between the record and the signal is never signalled", async () => {
  const child = spawn(process.execPath, NODE_IDLE, { stdio: "ignore" });
  pids.add(child.pid!);
  await until(async () => (await processes()).some((p) => p.pid === child.pid));
  const real = (await processes()).find((p) => p.pid === child.pid)!;
  // The record said another start: the process now behind that pid is someone else's.
  const recorded = { ...real, started: "Mon Jan  1 00:00:00 2001" };
  const lines: string[] = [];
  expect(await endHeld([recorded], { graceMs: 50, say: (l) => lines.push(l) })).toEqual([]);
  expect(alive(child.pid!)).toBe(true);
  expect(lines).toEqual([]);
  // The same identity is ended, and said.
  expect((await endHeld([real], { chat: "c", graceMs: 50, say: (l) => lines.push(l) })).map((p) => p.pid)).toEqual([child.pid]);
  await until(() => !alive(child.pid!));
  expect(lines[0]).toContain(`pid ${child.pid}, node`);
});

it("a process the core names a terminal's, or that listens, is never ended as held", async () => {
  const quiet = spawn(process.execPath, NODE_IDLE, { stdio: "ignore" });
  const server = spawn(process.execPath, ["-e", "require('node:net').createServer().listen(0, '127.0.0.1', () => console.log('up')); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
  pids.add(quiet.pid!);
  pids.add(server.pid!);
  await new Promise((resolve) => server.stdout.once("data", resolve));
  const all = await processes();
  const [q, s] = [all.find((p) => p.pid === quiet.pid)!, all.find((p) => p.pid === server.pid)!];
  keepFromEnding(() => [q]);
  expect(await endHeld([q, s], { graceMs: 50, say: () => {} })).toEqual([]);
  expect(alive(quiet.pid!)).toBe(true);
  expect(alive(server.pid!)).toBe(true);
});

it("at a start, a crashed core's CLI and its child are written to the log, never ended; a live core's CLI is not even named", async () => {
  const namespace = randomBytes(16).toString("hex"),
    chat = randomUUID(),
    other = randomUUID();
  const mark = (id: string) => ({ ...process.env, CADREGA_PROCESS_OWNER: `${namespace}:${id}` });
  // A crashed core's CLI: launchd's, with a child of its own (both Node, both marked).
  const orphan = spawnSync(
    "/bin/sh",
    ["-c", `${JSON.stringify(process.execPath)} -e "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)" > "$0" 2>/dev/null & echo $!`, `${process.env.TMPDIR ?? "/tmp"}/cadrega-leftover-${chat}`],
    { encoding: "utf8", env: mark(chat) },
  );
  const cli = Number(orphan.stdout.trim());
  rmSync(`${process.env.TMPDIR ?? "/tmp"}/cadrega-leftover-${chat}`, { force: true });
  pids.add(cli);
  // A live core of the same namespace (no mark of its own) whose CLI has a child: theirs.
  const { CADREGA_PROCESS_OWNER: _none, ...unmarked } = process.env;
  const core = spawn(
    process.execPath,
    ["-e", "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env, CADREGA_PROCESS_OWNER: process.argv[1] } }); console.log(c.pid); setInterval(() => {}, 1000)", `${namespace}:${other}`],
    { stdio: ["ignore", "pipe", "ignore"], env: unmarked },
  );
  pids.add(core.pid!);
  const liveCli = await new Promise<number>((resolve) => core.stdout.once("data", (d) => resolve(Number(String(d)))));
  pids.add(liveCli);
  let child = 0;
  await until(async () => {
    const all = await processes();
    child = all.find((p) => p.ppid === cli)?.pid ?? 0;
    return child > 0;
  });
  pids.add(child);
  const lines: string[] = [];
  const count = await reportLeftovers(namespace, "found at the start", { say: (l) => lines.push(l) });
  expect(count).toBe(2);
  expect(lines.filter((l) => l.includes(`(chat ${chat})`)).map((l) => Number(/pid (\d+)/.exec(l)![1])).sort()).toEqual([cli, child].sort());
  expect(lines.some((l) => l.includes(String(liveCli)) || l.includes(String(core.pid)))).toBe(false);
  // Said, not ended.
  expect(alive(cli) && alive(child) && alive(liveCli)).toBe(true);
  // Another namespace sees none of them.
  expect(await reportLeftovers(randomBytes(16).toString("hex"), "found at the start", { say: () => {} })).toBe(0);
}, 30_000);
