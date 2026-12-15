import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadIdentity } from "./identity";
import { findTrusted, forgetDevice, readTrust, readTrustAt, renameDevice, StaleTrust, TRUST_FILE, trustDevice } from "./trust";

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

/**
 * A writer of the list that holds its transaction open for `ms` (a slow disk, a process
 * suspended, a machine asleep), adding `fingerprint`, then commits.
 */
function slowWriter(dir: string, fingerprint: string, ms: number) {
  const code = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(join(dir, TRUST_FILE))});
db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
db.prepare("INSERT INTO devices (fingerprint, name, added_at) VALUES (?, 'B', ?)").run(${JSON.stringify(fingerprint)}, Date.now());
db.prepare("UPDATE meta SET value = value + 1 WHERE key = 'revision'").run();
process.stdout.write("holding\\n");
setTimeout(() => { db.exec("COMMIT"); process.exit(0); }, ${ms});
`;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  const holding = new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
  const done = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return { holding, done };
}

// From GPT-6 Astra's review (C2, review-tests/trust.review.test.ts): a writer suspended past the
// lock's age lost its lock, woke and wrote back the list it had read, bringing back the computer
// removed meanwhile. Adapted to the list as it is now (transactions in SQLite, no lock file, no
// age): the slow writer holds a real write transaction while the removal is made.
it("a live but delayed writer does not resurrect a revoked computer", async () => {
  root = await mkdtemp(join(tmpdir(), "connect-trust-"));
  const [a, b] = [await loadIdentity(join(root, "a")), await loadIdentity(join(root, "b"))];
  const host = join(root, "host");
  await trustDevice(host, a.fingerprint, "A");
  const writer = slowWriter(host, b.fingerprint, 1500);
  await writer.holding;
  // The removal waits for the writer (a lock the system holds), never takes its place.
  expect(await forgetDevice(host, a.fingerprint)).toBe(true);
  expect(await writer.done).toBe(0);
  const list = (await readTrust(host)).map((d) => d.fingerprint);
  expect(list).not.toContain(a.fingerprint);
  expect(list).toContain(b.fingerprint);
});

it("a change decided on a list that has changed since is refused (compare-and-swap on the revision)", async () => {
  root = await mkdtemp(join(tmpdir(), "connect-trust-"));
  const [a, b] = [await loadIdentity(join(root, "a")), await loadIdentity(join(root, "b"))];
  const host = join(root, "host");
  await trustDevice(host, a.fingerprint, "A");
  const seen = await readTrustAt(host);
  await forgetDevice(host, a.fingerprint);
  // Someone shown the list with A in it decides to rename A: refused, A stays removed.
  await expect(trustDevice(host, a.fingerprint, "A again", { ifRevision: seen.revision })).rejects.toBeInstanceOf(StaleTrust);
  expect(await readTrust(host)).toEqual([]);
  const now = await readTrustAt(host);
  await trustDevice(host, b.fingerprint, "B", { ifRevision: now.revision });
  expect((await readTrustAt(host)).revision).toBe(now.revision + 1);
});

it("takes in the JSON list of earlier versions once", async () => {
  root = await mkdtemp(join(tmpdir(), "connect-trust-"));
  const [a, b] = [await loadIdentity(join(root, "a")), await loadIdentity(join(root, "b"))];
  const host = join(root, "host");
  await trustDevice(host, b.fingerprint, "B");
  await rm(join(host, TRUST_FILE));
  await writeFile(join(host, "connect-trust.json"), JSON.stringify([{ fingerprint: a.fingerprint, name: "A", addedAt: 1 }]), { mode: 0o600 });
  await trustDevice(host, b.fingerprint, "B");
  expect((await readTrust(host)).map((d) => d.name).sort()).toEqual(["A", "B"]);
});

// From GPT-6 Astra's third reading (D3, review-tests/third-trust.review.test.ts): the JSON list of
// earlier versions was taken in without checking who could have written it, and once taken in it
// is the list that lets computers in. Copied, with fs/promises in place of the sync calls; added:
// a list that is not the owner's alone is left where it is and nothing is taken in from it, a link
// is refused, and the same list made private is taken in.
it("D3: an old trust list others could write is not taken in, and says so", async () => {
  const { chmod, stat, symlink } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const { UnsafePermissions } = await import("./identity");
  const fingerprint = Buffer.alloc(32, 7).toString("base64url");
  const dir = await mkdtemp(join(tmpdir(), "connect-old-permission-"));
  try {
    await chmod(dir, 0o755);
    const old = join(dir, "connect-trust.json");
    await writeFile(old, JSON.stringify([{ fingerprint, name: "Injected by other local user", addedAt: 1 }]));
    await chmod(old, 0o666);
    expect((await stat(old)).mode & 0o022).toBe(0o022);
    await expect(readTrustAt(dir)).rejects.toBeInstanceOf(UnsafePermissions);
    await expect(trustDevice(dir, Buffer.alloc(32, 8).toString("base64url"), "other")).rejects.toBeInstanceOf(UnsafePermissions);
    expect(existsSync(old)).toBe(true);
    expect(existsSync(join(dir, TRUST_FILE))).toBe(false);
    // A link in its place is not followed, whatever it points to.
    const elsewhere = join(dir, "elsewhere.json");
    await writeFile(elsewhere, "[]", { mode: 0o600 });
    await rm(old);
    await symlink(elsewhere, old);
    await expect(readTrustAt(dir)).rejects.toBeInstanceOf(UnsafePermissions);
    // The same list, the owner's alone, is taken in.
    await rm(old);
    await writeFile(old, JSON.stringify([{ fingerprint, name: "Mine", addedAt: 1 }]), { mode: 0o600 });
    expect((await readTrust(dir)).map((device) => device.name)).toEqual(["Mine"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("control: unsafe permissions on the current SQLite trust file are refused", async () => {
  const { chmod } = await import("node:fs/promises");
  const { UnsafePermissions } = await import("./identity");
  const dir = await mkdtemp(join(tmpdir(), "connect-sqlite-permission-"));
  try {
    await trustDevice(dir, Buffer.alloc(32, 7).toString("base64url"), "fixture");
    await chmod(join(dir, TRUST_FILE), 0o666);
    await expect(readTrust(dir)).rejects.toBeInstanceOf(UnsafePermissions);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// GPT-6.2 Astra's eighth reading, finding 5: the trust list's writers take the one rule for names
// (contracts/src/computers.ts), and its reader shows a name written before it on one line.
it("a name that is not one line, or carries a direction mark, is never written; one written before is read on one line", async () => {
  root = await mkdtemp(join(tmpdir(), "connect-trust-"));
  const [a, b] = [await loadIdentity(join(root, "a")), await loadIdentity(join(root, "b"))];
  const host = join(root, "host");
  await expect(trustDevice(host, a.fingerprint, "Sala\nNord\u202c")).rejects.toThrow(/name/);
  expect(await readTrust(host)).toEqual([]);
  await trustDevice(host, a.fingerprint, "  Sala Nord  ");
  expect((await readTrust(host)).map((d) => d.name)).toEqual(["Sala Nord"]);
  await expect(renameDevice(host, a.fingerprint, "\u202eNord")).rejects.toThrow(/name/);
  expect((await readTrust(host)).map((d) => d.name)).toEqual(["Sala Nord"]);
  // Written by hand, or by an earlier build: read by the rule.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(host, TRUST_FILE));
  db.prepare("INSERT INTO devices (fingerprint, name, added_at) VALUES (?, ?, ?)").run(b.fingerprint, "Sala\nSud\u2067", 1);
  db.prepare("UPDATE devices SET name = ? WHERE fingerprint = ?").run("A".repeat(65), a.fingerprint);
  db.close();
  expect((await readTrust(host)).map((d) => d.name)).toEqual(["A".repeat(64), "Sala Sud"]);
  expect(await findTrusted(host, a.fingerprint)).toMatchObject({ fingerprint: a.fingerprint, name: "A".repeat(64) });
  await expect(renameDevice(host, a.fingerprint, "A".repeat(65))).rejects.toThrow(/name/);
  const raw = new DatabaseSync(join(host, TRUST_FILE), { readOnly: true });
  try {
    expect(raw.prepare("SELECT name FROM devices WHERE fingerprint = ?").get(a.fingerprint)?.name).toBe("A".repeat(65));
  } finally {
    raw.close();
  }
});
