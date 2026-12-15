import type { Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { hold as holdMade, removeHeld, stillHeld } from "../../shared/src/held";
import { heldFor, withPublicationLock, type PublicationHold } from "./computer-locks";
import { canonicalFingerprint } from "./identity";
import { removeInside } from "./inside";
import { noModeBits, ownedByMe, restrictToUser } from "../../shared/src/platform-fs";

/**
 * When each paired Computer was last reached, as this Mac knows it (docs/connect.md, «Dove sta»):
 * ONE FILE PER COMPUTER, `<data>/connect/contacts/<key>.json` (0600, in a 0700 folder), written and
 * removed only under that Computer's publication lock (computer-locks.ts), as its pairing is
 * (rule 5, GPT-6.2 Astra's fourth reading, F2: two checks of two Computers held two different locks
 * and each replaced the whole common `contacts.json`, so one contact was lost). The view reads the
 * folder. The `contacts.json` of before is not read: it was only a cache that the next «Controlla»
 * writes again, written by builds of this branch alone; the helper's start removes that file alone
 * (`dropOldContacts`).
 */
export interface Contact {
  /** The last authenticated contact (its key proven), ms since 1970. */
  at: number;
  road: "direct" | "bridge" | "lan";
  /** Its version as its hello said it (readable, with its build). */
  version?: string;
  /** Its build, whole: said, and equal builds speak the same wire. */
  build?: string;
  /** The version of the wire its core spoke (packages/contracts/src/wire.ts): what is compared. */
  wire?: number;
}

function contactOf(value: unknown): Contact | undefined {
  const contact = value as Partial<Contact> | null;
  if (!contact || typeof contact !== "object" || typeof contact.at !== "number" || (contact.road !== "direct" && contact.road !== "bridge" && contact.road !== "lan")) return undefined;
  return {
    at: contact.at,
    road: contact.road,
    ...(typeof contact.version === "string" ? { version: contact.version.slice(0, 80) } : {}),
    ...(typeof contact.build === "string" && /^[0-9a-z]{1,64}$/.test(contact.build) ? { build: contact.build } : {}),
    ...(Number.isInteger(contact.wire) && contact.wire! >= 0 && contact.wire! <= 1_000_000 ? { wire: contact.wire } : {}),
  };
}

const KEY = /^([A-Za-z0-9_-]{43})\.json$/;
const contactsDir = (data: string) => join(data, "connect", "contacts");
// The POSIX owner as it always was; on Windows the access list is the folder's (platform-fs.ts).
const mine = (stats: Stats) => ownedByMe(stats);

/** Every contact, by key: each `<key>.json` of the folder that reads; one that does not is no contact. Reading makes nothing. */
async function readAll(data: string): Promise<Record<string, Contact>> {
  let names: string[];
  try {
    names = await readdir(contactsDir(data));
  } catch {
    return {};
  }
  const out: Record<string, Contact> = {};
  for (const name of names.sort()) {
    const pin = canonicalFingerprint(KEY.exec(name)?.[1]);
    if (!pin) continue;
    try {
      const contact = contactOf(JSON.parse(await readFile(join(contactsDir(data), name), "utf8")));
      if (contact) out[pin] = contact;
    } catch {}
  }
  return out;
}

/**
 * A file of `pin`'s own (`connect/<folder>/<pin>.json`: its contact, its saved catalog), written under
 * its publication lock (`hold`), the ONE way such a file is written: whole, to a name of its own made
 * exclusively (0600) in `<folder>/.staging`, flushed, then renamed over `<pin>.json`. The rename
 * replaces what is at that name, and that is ours to replace: only a holder of `pin`'s lock writes
 * there (docs/shell.md, «What Cadrega removes»: «what lies where only a holder of the folder's lock
 * writes»). The temporary name, on a failure, goes only if it still leads to what this call made
 * (packages/shared/src/held.ts).
 */
export async function writeComputerFile(hold: PublicationHold, data: string, pin: string, folder: "contacts" | "catalogs", text: string) {
  await heldFor(hold, data, pin);
  const dir = join(data, "connect", folder);
  const staging = join(dir, ".staging");
  if ((await mkdir(staging, { recursive: true, mode: 0o700 })) !== undefined) await restrictToUser(dir, { folder: true });
  for (const at of [dir, staging]) {
    const stats = await lstat(at);
    if (!stats.isDirectory() || !mine(stats) || !noModeBits(stats, 0o077)) throw new Error(`Cadrega Connect: ${at} is not a private folder of this user's (0700): nothing of ${pin} is written there`);
  }
  const staged = join(staging, `${pin}-${randomBytes(8).toString("hex")}.json`);
  const handle = await open(staged, "wx", 0o600);
  const made = holdMade(staged);
  let done = false;
  try {
    await handle.writeFile(text);
    await handle.sync();
    await handle.close();
    if (!stillHeld(made)) throw new Error(`Cadrega Connect: ${staged} is no longer what this process wrote: nothing is saved`);
    await rename(staged, join(dir, `${pin}.json`));
    done = true;
  } finally {
    if (!done) {
      await handle.close().catch(() => {});
      removeHeld(made, "the save this process was making");
    }
  }
}

/**
 * `pin`'s contact written, under its publication lock (`hold`), as every file of a Computer is
 * (`writeComputerFile`).
 */
export async function writeContact(hold: PublicationHold, data: string, pin: string, contact: Contact) {
  await heldFor(hold, data, pin);
  const checked = contactOf(contact);
  if (!checked) throw new Error("Cadrega Connect: not a contact");
  await writeComputerFile(hold, data, pin, "contacts", JSON.stringify(checked));
}

/** `pin`'s contact removed, under its publication lock (`hold`): «Dimentica» and its recovery. */
export async function removeContact(hold: PublicationHold, data: string, pin: string) {
  await heldFor(hold, data, pin);
  await removeInside(data, "connect", "contacts", `${pin}.json`);
}

/**
 * The contacts of a data folder. `read` reads the folder; `record` and `forget` take the
 * Computer's publication lock themselves (the folder of Computers made if missing): a contact is
 * never written without it.
 */
export function contacts(data: string) {
  const under = async <T>(pin: string, work: (hold: PublicationHold) => Promise<T>) => {
    if (!canonicalFingerprint(pin)) throw new Error("Not a Connect fingerprint");
    await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
    return withPublicationLock(join(data, "connect", "computers"), pin, work);
  };
  return {
    read: () => readAll(data),
    record: (pin: string, contact: Contact) => under(pin, (hold) => writeContact(hold, data, pin, contact)),
    forget: (pin: string) => under(pin, (hold) => removeContact(hold, data, pin)),
  };
}

/**
 * The common `contacts.json` of before (a cache, and the file two holders of different locks
 * replaced): removed, not read, at the helper's start (forget.ts `finishOpenForgets`). That file
 * alone: a temporary file belongs to its writer (GPT-6.2 Astra's fifth reading, V7). An older build
 * sharing this data folder may be in the middle of a save: its `contacts-<hex>.tmp`, about to be
 * renamed, and its `contacts.unreadable-….json`, checked right after it copies it, are its own, and
 * are left to it. Removing `contacts.json` itself fails no such writer: its store reads a missing
 * file as an empty one, and its rename makes the file again (ignored here, removed at the next
 * start). What an interrupted older save left stays, a few bytes this build never reads.
 */
export async function dropOldContacts(data: string) {
  await removeInside(data, "connect", "contacts.json");
}

/**
 * Which pairing file a check started from: `<data>/connect/computers/<key>.json` as the system
 * names it (device, inode, birth). Every publication makes a new file (computer-file.ts renames a
 * fresh one over it) and «Dimentica» moves it away, so the same three mean the same pairing.
 * Null: no pairing there.
 */
export type PairingSeen = { dev: bigint; ino: bigint; birth: bigint } | null;
const pairingFile = (data: string, pin: string) => join(data, "connect", "computers", `${pin}.json`);

export async function pairingSeen(data: string, pin: string): Promise<PairingSeen> {
  try {
    const stats = await lstat(pairingFile(data, pin), { bigint: true });
    return stats.isFile() ? { dev: stats.dev, ino: stats.ino, birth: stats.birthtimeNs } : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A pairing file's identity as text, `<device>:<inode>:<birth>`: the broker's pairing incarnation. */
export const incarnationText = (seen: NonNullable<PairingSeen>) => `${seen.dev}:${seen.ino}:${seen.birth}`;

/**
 * `work` under `pin`'s publication lock (computer-locks.ts), only if the pairing on disk is STILL the
 * one it was decided on (`seen`, or its text): the lock is held across the check and the work, so no
 * «Dimentica» or new pairing lands between them (guscio-centrale.md §11; GPT-6.2 Astra's third
 * reading). Every write of a file of `pin` decided on a pairing read before (a check's contact, the
 * broker's contact and catalog) is this one operation. Whether the pairing was still the one seen,
 * and what `work` answered.
 */
export async function underPairing<T>(data: string, pin: string, seen: PairingSeen | string, work: (hold: PublicationHold) => Promise<T>): Promise<{ done: true; value: T } | { done: false }> {
  if (!seen) return { done: false };
  const computers = join(data, "connect", "computers");
  return withPublicationLock(computers, pin, async (hold) => {
    const now = await pairingSeen(data, pin);
    if (!now || incarnationText(now) !== (typeof seen === "string" ? seen : incarnationText(seen))) return { done: false as const };
    return { done: true as const, value: await work(hold) };
  });
}

/**
 * A check's outcome kept (`underPairing`): `contact` recorded, if given, in that Computer's own file,
 * only if the pairing on disk is still the one the check started from; a check that returns after
 * «Dimentica», even with the same Computer paired again meanwhile, writes nothing. Whether the
 * pairing was still the one seen.
 */
export async function recordIfStillPaired(data: string, pin: string, seen: PairingSeen, contact?: Contact): Promise<boolean> {
  const kept = await underPairing(data, pin, seen, async (hold) => {
    if (contact) await writeContact(hold, data, pin, contact);
  });
  return kept.done;
}
