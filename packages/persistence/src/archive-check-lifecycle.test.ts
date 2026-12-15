// The offline checker's private clone is a whole copy of the owner's archive: it never outlives
// the run, an interrupted run's clone is removed by the next run, and nothing else is.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";

const scratch = mkdtempSync(join(tmpdir(), "archive-check-lifecycle-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const parentName = "cadrega-archive-check", prefix = "run-", token = ".cadrega-archive-check-v1";
const runs = (tmp: string) => { try { return readdirSync(join(tmp, parentName)); } catch { return []; } };

function archive(folder: string, chats: number) {
  const file = join(folder, "backup.sqlite");
  const db = new Database(file), sql = (db as unknown as { db: DatabaseSync }).db;
  sql.exec("BEGIN");
  const put = sql.prepare("INSERT INTO conversations VALUES(?,?,1)");
  for (let i = 0; i < chats; i++)
    put.run("chat-" + i, JSON.stringify({ id: "chat-" + i, title: "synthetic", cwd: "/fixture", provider: "demo", model: "", updatedAt: 1, state: "idle", runId: null }));
  sql.exec("COMMIT");
  db.close();
  return file;
}

it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("removes the private clone when the run receives %s", async (signal) => {
  const root = mkdtempSync(join(scratch, "signal-")), tmp = join(root, "tmp");
  mkdirSync(tmp);
  const file = archive(root, 6_000);
  const child = spawn(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", file], {
    env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(child, "close");
  let sent = false;
  try {
    child.stderr!.on("data", () => {
      // Once the clone exists and the scan has begun.
      if (!sent && runs(tmp).some(name => name.startsWith(prefix))) sent = child.kill(signal);
    });
    const [code] = await closed;
    expect(sent).toBe(true);
    expect(code).toBe(2);
    expect(runs(tmp)).toEqual([]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}, 30_000);

it("reports a clone an interrupted run left, removes it only on request, and never anything else", async () => {
  const root = mkdtempSync(join(scratch, "reap-")), tmp = join(root, "tmp"), parent = join(tmp, parentName);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  chmodSync(parent, 0o700);
  const file = archive(root, 3);
  const ended = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const dead = Number(ended.stdout);
  const room = (name: string, mark?: (dev: string, ino: string) => object) => {
    const dir = join(parent, name);
    mkdirSync(dir, { mode: 0o700 });
    chmodSync(dir, 0o700);
    writeFileSync(join(dir, "check.sqlite"), "a clone");
    if (mark) {
      const seen = lstatSync(dir, { bigint: true });
      writeFileSync(join(dir, token), JSON.stringify(mark(String(seen.dev), String(seen.ino))), { mode: 0o600 });
    }
    return dir;
  };
  room(prefix + "abandoned", (dev, ino) => ({ version: 1, dev, ino, pid: dead, scanner: dead }));
  room(prefix + "unmarked");
  room(prefix + "other-identity", (dev, ino) => ({ version: 1, dev, ino: String(BigInt(ino) + 1n), pid: dead, scanner: dead }));
  room(prefix + "alive", (dev, ino) => ({ version: 1, dev, ino, pid: process.pid, scanner: dead }));
  room("someone-else", (dev, ino) => ({ version: 1, dev, ino, pid: dead, scanner: dead }));
  writeFileSync(join(parent, prefix + "file"), "not a directory");
  symlinkSync(join(parent, prefix + "abandoned"), join(parent, prefix + "link"));
  const all = [prefix + "abandoned", prefix + "alive", prefix + "file", prefix + "link", prefix + "other-identity", prefix + "unmarked", "someone-else"].sort();
  // A plain run deletes nothing it did not create: it names the abandoned clone.
  const plain = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--full-copy", file], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
  expect(plain.status, plain.stderr).toBe(0);
  expect(plain.stderr).toContain(join(parent, prefix + "abandoned"));
  expect(readdirSync(parent).sort()).toEqual(all);
  // Never together with an archive or another option: refused, nothing removed.
  for (const extra of [[file], ["--full-copy"], ["--all", file]]) {
    const refused = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--remove-abandoned", ...extra], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
    expect(refused.status, refused.stderr).toBe(2);
    expect(readdirSync(parent).sort()).toEqual(all);
  }
  // On its own, it removes that one only: not the link to it, not the file, not the unmarked,
  // the live or the other identity's folder, not what lacks the prefix.
  const asked = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--remove-abandoned"], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
  expect(asked.status, asked.stderr).toBe(0);
  expect(readdirSync(parent).sort()).toEqual(all.filter(name => name !== prefix + "abandoned"));
  // A check whose input lies inside the checker's folder is refused, and removes nothing.
  const inner = join(parent, prefix + "unmarked", "backup.sqlite");
  copyFileSync(file, inner);
  room(prefix + "abandoned-again", (dev, ino) => ({ version: 1, dev, ino, pid: dead, scanner: dead }));
  const refused = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--full-copy", inner], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
  expect(refused.status).toBe(2);
  expect(existsSync(inner)).toBe(true);
  expect(existsSync(join(parent, prefix + "abandoned-again"))).toBe(true);
}, 60_000);

it("keeps a backup named on the command line that lies inside a directory carrying an abandoned marker", () => {
  const root = mkdtempSync(join(scratch, "named-")), tmp = join(root, "tmp");
  mkdirSync(tmp);
  const look = mkdtempSync(join(tmp, "cadrega-archive-check-"));
  const file = archive(look, 3);
  const seen = lstatSync(look, { bigint: true });
  const ended = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  writeFileSync(join(look, token), JSON.stringify({ version: 1, dev: String(seen.dev), ino: String(seen.ino), pid: ended, scanner: ended }), { mode: 0o600 });
  for (const extra of [[], ["--remove-abandoned"]]) {
    spawnSync(process.execPath, ["scripts/archive-check.mjs", "--full-copy", ...extra, file], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
    expect(existsSync(file)).toBe(true);
  }
  // The cleanup on its own does not look outside the checker's folder.
  spawnSync(process.execPath, ["scripts/archive-check.mjs", "--remove-abandoned"], { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8" });
  expect(existsSync(file)).toBe(true);
}, 60_000);

it("ends inconclusive, exit 2, when the product's own start reaches the stated heap ceiling", () => {
  const root = mkdtempSync(join(scratch, "heap-"));
  const file = archive(root, 2_000);
  const run = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--heap-mib=24", file], { encoding: "utf8", timeout: 60_000 });
  expect(run.status, run.stdout + run.stderr).toBe(2);
  expect(run.stdout).toBe("");
  expect(run.stderr).toMatch(/Verifica inconclusiva/);
}, 60_000);

it("states the binary and the heap of a completed real start", () => {
  const root = mkdtempSync(join(scratch, "binary-"));
  const run = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", archive(root, 3)], { encoding: "utf8", timeout: 60_000 });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stderr).toContain(`Prova di avvio con Node ${process.version} (${process.arch}, V8 ${process.versions.v8}): heap massimo `);
  expect(run.stderr).toMatch(/heap massimo 4(19[0-9]|2[0-9]{2}) MiB/);
}, 60_000);
