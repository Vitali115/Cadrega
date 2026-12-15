import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AttachmentStore } from "./attachments";
import { CORE_RECORD, DataFolderTaken, clearCoreRecord, holdDataFolder, lockHolder, lockPath, readCoreRecord, releaseDataFolder, writeCoreRecord } from "./resident";

// Another process taking the folder as a core does (resident.ts), in plain Node.
const taker = (dir: string) => `
const { DatabaseSync } = require("node:sqlite");
require("node:fs").mkdirSync(${JSON.stringify(join(dir, ".locks"))}, { recursive: true });
const lock = new DatabaseSync(${JSON.stringify(join(dir, ".locks", "core.lock"))});
try { lock.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;"); }
catch (error) { console.log("taken"); process.exit(3); }
console.log("held");
setInterval(() => {}, 1000);
`;

describe("a core holds its data folder", () => {
  it("is refused while another process holds it, and takes it once that process is gone, however it went", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cadrega-resident-"));
    const other = spawn(process.execPath, ["-e", taker(dir)], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => other.stdout!.once("data", () => resolve()));
    // It waits for the one before, which may be closing; past its wait it gives up.
    const started = Date.now();
    await expect(holdDataFolder(dir, 600)).rejects.toThrow(DataFolderTaken);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    // One that lets go while it waits: it takes the folder then.
    const waiting = holdDataFolder(dir, 10_000);
    other.kill("SIGKILL");
    await waiting;
    // Now this process holds it (through its keeper): another one is refused.
    const second = spawnSync(process.execPath, ["-e", taker(dir)], { encoding: "utf8", timeout: 3000 });
    expect(second.stdout.trim()).toBe("taken");
    expect(second.status).toBe(3);
    // The keeper is the process the system names as the holder, not this one.
    expect(lockHolder()).toBeGreaterThan(0);
    expect(lockHolder()).not.toBe(process.pid);
    await releaseDataFolder();
    expect(spawnSync(process.execPath, ["-e", taker(dir)], { encoding: "utf8", timeout: 3000 }).stdout.trim()).toBe("held");
  });

  // From GPT-6 Astra's review (C5, review-tests/lock.review.test.ts): reading the lock file in the
  // core's own process (an attachment imported from that path, or opened to be shown) closed a
  // descriptor of it, and an fcntl lock goes with ANY descriptor of its process. Adapted: run in
  // this process with the real AttachmentStore, the contender being the taker above.
  it.each(["importPath", "file", "read"] as const)("keeps the folder when the core reads its lock file (%s)", async (how) => {
    const dir = mkdtempSync(join(tmpdir(), "cadrega-resident-"));
    await holdDataFolder(dir, 0);
    try {
      const contender = () => spawnSync(process.execPath, ["-e", taker(dir)], { encoding: "utf8", timeout: 3000 }).stdout.trim();
      expect(contender()).toBe("taken");
      const store = new AttachmentStore(join(dir, "attachments"));
      if (how === "importPath") await store.importPath(lockPath(dir)).catch(() => {});
      else if (how === "file") await (store as unknown as { file(path: string): Promise<unknown> }).file(lockPath(dir)).catch(() => {});
      else closeSync(openSync(lockPath(dir), "r"));
      expect(contender()).toBe("taken");
    } finally {
      await releaseDataFolder();
    }
  });

  it("goes with its keeper: a keeper that dies lets go of the folder and says so", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cadrega-resident-"));
    let lost = false;
    await holdDataFolder(dir, 0, () => (lost = true));
    process.kill(lockHolder()!, "SIGKILL");
    await expect.poll(() => lost, { timeout: 5000 }).toBe(true);
    expect(spawnSync(process.execPath, ["-e", taker(dir)], { encoding: "utf8", timeout: 3000 }).stdout.trim()).toBe("held");
  });

  it("says where it runs in a record only its owner can read, and clears it only if it is still its own", () => {
    const dir = mkdtempSync(join(tmpdir(), "cadrega-record-"));
    const record = { pid: process.pid, lockHolder: process.pid, dataDir: dir, url: "http://127.0.0.1:4100", token: "t", link: null, build: "b", startedAt: 1, resident: true };
    writeCoreRecord(dir, record);
    expect(readCoreRecord(dir)).toEqual(record);
    expect(statSync(join(dir, CORE_RECORD)).mode & 0o777).toBe(0o600);
    // A record another core wrote since is not this one's to clear.
    writeCoreRecord(dir, { ...record, pid: process.pid + 1 });
    clearCoreRecord(dir);
    expect(readCoreRecord(dir)?.pid).toBe(process.pid + 1);
    writeCoreRecord(dir, record);
    clearCoreRecord(dir);
    expect(readCoreRecord(dir)).toBeUndefined();
    writeFileSync(join(dir, CORE_RECORD), "{not json");
    expect(readCoreRecord(dir)).toBeUndefined();
    expect(readFileSync(join(dir, CORE_RECORD), "utf8")).toBe("{not json");
  });
});
