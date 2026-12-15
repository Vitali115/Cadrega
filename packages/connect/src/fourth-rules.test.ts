import { closeSync } from "node:fs";
import { chmod, link, lstat, mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { computersDir } from "./app-files";
import { holdComputerWindow, LockRefused, publicationLockFile, takeUseLock, useLockFile, withPublicationLock, type PublicationHold } from "./computer-locks";
import { saveComputer } from "./computer-file";
import { contacts, removeContact, writeContact } from "./contacts";
import { finishOpenForgets, forgetComputer, forgetMark } from "./forget";

/**
 * Rules 5 and 6 (GPT-6.2 Astra's fourth reading, F2 and F7), beyond her own proofs
 * (fourth-locks.review.test.ts, apps/desktop/fourth-contacts.review.test.ts): a contact is a file
 * of its own, written and removed only under its Computer's publication lock; a lock is taken only
 * on a file that is Connect's, in folders that are Connect's.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const data = await mkdtemp(join(tmpdir(), "fourth-rules-"));
  cleanup.push(() => rm(data, { recursive: true, force: true }));
  return data;
}
const pin = Buffer.alloc(32, 5).toString("base64url");
const other = Buffer.alloc(32, 6).toString("base64url");
const computer = (data: string, key = pin) => ({ name: "Studio", pin: key, identity: data, remote: { host: "127.0.0.1", port: 1 } });
const present = (path: string) => stat(path).then(() => true, () => false);
const mode = async (path: string) => (await lstat(path)).mode & 0o7777;

it("a contact is a file of its own, 0600 in a 0700 folder; two Computers' contacts written at once both stay", async () => {
  const data = await scratch();
  await Promise.all([pin, other].map((key, i) => contacts(data).record(key, { at: i + 1, road: "direct" })));
  expect(await contacts(data).read()).toEqual({ [pin]: { at: 1, road: "direct" }, [other]: { at: 2, road: "direct" } });
  expect(await mode(join(data, "connect", "contacts", `${pin}.json`))).toBe(0o600);
  expect(await mode(join(data, "connect", "contacts"))).toBe(0o700);
  // Nothing left in its staging folder.
  expect(await readdir(join(data, "connect", "contacts", ".staging"))).toEqual([]);
});

it("a contact is written and removed only under its own Computer's lock, still held", async () => {
  const data = await scratch();
  await mkdir(computersDir(data), { recursive: true });
  // Another Computer's hold does not do.
  await withPublicationLock(computersDir(data), other, async (hold) => {
    await expect(writeContact(hold, data, pin, { at: 1, road: "direct" })).rejects.toThrow(/only under its publication lock/);
    await expect(removeContact(hold, data, pin)).rejects.toThrow(/only under its publication lock/);
  });
  // A copy of a live hold, made elsewhere with its very fields (and its prototype), does not either
  // (GPT-6.2 Astra's fifth reading, V6: accepted by identity, never by shape).
  await withPublicationLock(computersDir(data), pin, async (hold) => {
    const forged = Object.assign(Object.create(Object.getPrototypeOf(hold)), hold) as PublicationHold;
    await expect(writeContact(forged, data, pin, { at: 1, road: "direct" })).rejects.toThrow(/only under its publication lock/);
    await writeContact(hold, data, pin, { at: 2, road: "direct" });
  });
  await contacts(data).forget(pin);
  // A hold whose work has ended does not either.
  let ended!: PublicationHold;
  await withPublicationLock(computersDir(data), pin, async (hold) => {
    ended = hold;
  });
  await expect(writeContact(ended, data, pin, { at: 1, road: "direct" })).rejects.toThrow(/only under its publication lock/);
  // Nor a hold of another data folder's.
  const elsewhere = await scratch();
  await mkdir(computersDir(elsewhere), { recursive: true });
  await withPublicationLock(computersDir(elsewhere), pin, async (hold) => {
    await expect(writeContact(hold, data, pin, { at: 1, road: "direct" })).rejects.toThrow(/only under its publication lock/);
  });
  expect(await contacts(data).read()).toEqual({});
});

it("«Dimentica» and the recovery remove that Computer's contact file, and only that one", async () => {
  const data = await scratch();
  for (const key of [pin, other]) {
    await saveComputer(computersDir(data), computer(data, key), { data });
    await contacts(data).record(key, { at: 7, road: "bridge" });
  }
  await forgetComputer(data, pin, "Studio");
  expect(Object.keys(await contacts(data).read())).toEqual([other]);
  // Interrupted after its first step: the recovery removes the contact before the mark.
  await rename(join(computersDir(data), `${other}.json`), forgetMark(computersDir(data), other));
  await finishOpenForgets(data);
  expect(await contacts(data).read()).toEqual({});
  expect(await present(forgetMark(computersDir(data), other))).toBe(false);
});

it("the common contacts.json of before goes at the helper's start and is never read; what an older writer's save keeps beside it stays its own", async () => {
  const data = await scratch();
  await mkdir(join(data, "connect"), { recursive: true, mode: 0o700 });
  const old = { [pin]: { at: 1, road: "direct" } };
  // Adapted after GPT-6.2 Astra's fifth reading (V7): the temporary file and the copy an older
  // build's store makes are that writer's, and are left to it.
  const theirs = ["contacts-0123456789abcdef.tmp", "contacts.unreadable-1-abc-0123456789ab.json"];
  for (const name of ["contacts.json", ...theirs]) await writeFile(join(data, "connect", name), JSON.stringify(old));
  await writeFile(join(data, "connect", "settings.json"), "{}");
  expect(await contacts(data).read()).toEqual({});
  await finishOpenForgets(data);
  expect((await readdir(join(data, "connect"))).sort()).toEqual([...theirs, "settings.json"].sort());
});

it("rule 6: the locks and their folders Connect makes are private: 0600 and 0700", async () => {
  const data = await scratch();
  await mkdir(computersDir(data), { recursive: true, mode: 0o700 });
  await withPublicationLock(computersDir(data), pin, async () => {});
  await (await takeUseLock(data, pin)).release();
  expect(await mode(publicationLockFile(computersDir(data), pin))).toBe(0o600);
  expect(await mode(useLockFile(data, pin))).toBe(0o600);
  for (const folder of [".locks", ".locks/computers", ".locks/profiles"]) expect(await mode(join(data, "connect", folder))).toBe(0o700);
});

it("rule 6: a lock with a second name, a folder writable by others, a link in place of <connect>, a folder in place of the lock: each refused, never «free» nor «may publish»", async () => {
  const data = await scratch();
  await mkdir(computersDir(data), { recursive: true, mode: 0o700 });
  await withPublicationLock(computersDir(data), pin, async () => {});
  let published = 0;
  const publish = async () => void published++;
  // Two names for the lock: refused.
  await link(publicationLockFile(computersDir(data), pin), join(data, "second-name"));
  await expect(withPublicationLock(computersDir(data), pin, publish)).rejects.toBeInstanceOf(LockRefused);
  await rm(join(data, "second-name"));
  // `.locks` writable by group: refused.
  await chmod(join(data, "connect", ".locks"), 0o770);
  await expect(withPublicationLock(computersDir(data), pin, publish)).rejects.toBeInstanceOf(LockRefused);
  await expect(takeUseLock(data, pin)).rejects.toBeInstanceOf(LockRefused);
  await chmod(join(data, "connect", ".locks"), 0o700);
  // A folder in place of the use lock: refused (and not as a window open).
  await mkdir(useLockFile(data, pin), { recursive: true });
  await expect(takeUseLock(data, pin)).rejects.toBeInstanceOf(LockRefused);
  await rm(useLockFile(data, pin), { recursive: true });
  expect(published).toBe(0);
  // `<data>/connect` a link to a folder of Connect's shape elsewhere: refused for the use lock.
  const elsewhere = await scratch();
  await rename(join(data, "connect"), join(elsewhere, "connect"));
  await symlink(join(elsewhere, "connect"), join(data, "connect"));
  await expect(takeUseLock(data, pin)).rejects.toBeInstanceOf(LockRefused);
  // Back as it was: taken.
  await rm(join(data, "connect"));
  await rename(join(elsewhere, "connect"), join(data, "connect"));
  await withPublicationLock(computersDir(data), pin, publish);
  expect(published).toBe(1);
});

it("rule 6 for a window's helper: a use lock open to others refuses the window, and is left as it was", async () => {
  const data = await scratch();
  const file = await saveComputer(computersDir(data), computer(data), { data });
  const profile = join(data, "computers", pin);
  closeSync(holdComputerWindow(profile, file));
  await chmod(useLockFile(data, pin), 0o666);
  expect(() => holdComputerWindow(profile, file)).toThrow(LockRefused);
  expect(await mode(useLockFile(data, pin))).toBe(0o666);
  // And «Dimentica» refuses it too, with nothing changed.
  await expect(forgetComputer(data, pin, "Studio")).rejects.toThrow(/il lock della sua finestra non si prende/);
  expect(await present(file)).toBe(true);
});
