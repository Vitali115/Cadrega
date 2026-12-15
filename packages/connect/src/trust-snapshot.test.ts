import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

// From GPT-6 Astra's second review (S5, S6: review-tests/second-trust.review.test.ts). A real SQLite
// writer in another process acts between the reads of the list and of its revision. Kept as Astra
// wrote it, but for the child process started with this Node directly (not through clean.sh).
const race = vi.hoisted(() => ({ afterDevices: undefined as undefined | (() => void) }));
vi.mock("node:sqlite", async (original) => {
  const actual = await original<typeof import("node:sqlite")>();
  return {
    ...actual,
    DatabaseSync: class extends actual.DatabaseSync {
      override prepare(sql: string) {
        const stmt = super.prepare(sql);
        if (sql.startsWith("SELECT fingerprint, name, added_at")) {
          const all = stmt.all.bind(stmt);
          stmt.all = ((...args: unknown[]) => {
            const out = (all as (...a: unknown[]) => unknown)(...args);
            const hook = race.afterDevices;
            race.afterDevices = undefined;
            hook?.();
            return out;
          }) as typeof stmt.all;
        }
        return stmt;
      }
    },
  };
});
import { loadIdentity } from "./identity";
import { forgetDevice, readTrust, readTrustAt, StaleTrust, TRUST_FILE, trustDevice } from "./trust";

let dir = "";
afterEach(async () => {
  race.afterDevices = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  dir = await mkdtemp(join(tmpdir(), "connect-trust2-"));
  const a = await loadIdentity(join(dir, "a"));
  const host = join(dir, "host");
  await trustDevice(host, a.fingerprint, "A");
  return { a, host };
}

it("S5: the list and its revision are one snapshot, so a stale approval cannot restore a revocation", async () => {
  const { a, host } = await fixture();
  const before = await readTrustAt(host);
  let removed = false;
  race.afterDevices = () => {
    const script = `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(${JSON.stringify(join(host, TRUST_FILE))});try{db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');db.prepare('DELETE FROM devices WHERE fingerprint=?').run(${JSON.stringify(a.fingerprint)});db.exec("UPDATE meta SET value=value+1 WHERE key='revision'; COMMIT");console.log('removed')}catch{}finally{db.close()}`;
    removed = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 3000 }).stdout.includes("removed");
  };
  const seen = await readTrustAt(host);
  // The snapshot held: the writer could not commit into it.
  expect(removed).toBe(false);
  expect(seen.revision).toBe(before.revision);
  expect(seen.devices.map((d) => d.fingerprint)).toContain(a.fingerprint);
  // Afterwards a removal goes through, and a rename decided on the old snapshot is stale.
  await forgetDevice(host, a.fingerprint);
  const outcome = await trustDevice(host, a.fingerprint, "A renamed", { ifRevision: seen.revision }).then(() => "accepted", (e) => (e instanceof StaleTrust ? "stale" : String(e)));
  expect(outcome).toBe("stale");
  expect(await readTrust(host)).toEqual([]);
});

it("S6a: starting after an upgrade, the computers of the JSON list are read", async () => {
  const { a, host } = await fixture();
  await rm(join(host, TRUST_FILE));
  await writeFile(join(host, "connect-trust.json"), JSON.stringify([{ fingerprint: a.fingerprint, name: "A", addedAt: 1 }]), { mode: 0o600 });
  expect((await readTrust(host)).map((x) => x.fingerprint)).toContain(a.fingerprint);
});

it("S6b: a refused first change does not consume the only copy of the old list", async () => {
  const { a, host } = await fixture();
  await rm(join(host, TRUST_FILE));
  await writeFile(join(host, "connect-trust.json"), JSON.stringify([{ fingerprint: a.fingerprint, name: "A", addedAt: 1 }]), { mode: 0o600 });
  await expect(forgetDevice(host, a.fingerprint, { ifRevision: 999 })).rejects.toBeInstanceOf(StaleTrust);
  const b = await loadIdentity(join(dir, "b"));
  await trustDevice(host, b.fingerprint, "B");
  expect((await readTrust(host)).map((x) => x.fingerprint)).toContain(a.fingerprint);
});

it("a crash between the import and the renaming does not bring back a computer removed since", async () => {
  const { a, host } = await fixture();
  // The JSON is taken in (marker committed), A is removed, and the JSON is found again as a crash left it.
  await writeFile(join(host, "connect-trust.json"), JSON.stringify([{ fingerprint: a.fingerprint, name: "A", addedAt: 1 }]), { mode: 0o600 });
  await readTrust(host);
  await forgetDevice(host, a.fingerprint);
  await writeFile(join(host, "connect-trust.json"), JSON.stringify([{ fingerprint: a.fingerprint, name: "A", addedAt: 1 }]), { mode: 0o600 });
  expect(await readTrust(host)).toEqual([]);
});
