import { t } from "@cadrega/i18n";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { heldFor, takeUseLock, WindowOpen, withPublicationLock, type PublicationHold } from "./computer-locks";
import { removeCatalog } from "./catalogs";
import { dropOldContacts, removeContact } from "./contacts";
import { checkInside, moveInside, removeInside } from "./inside";
import { roadFileOf } from "./meter";

/**
 * «Dimentica» of a paired Computer, its recovery, and what the one writer of pairing files does
 * before it publishes (docs/connect.md, «Dimentica»; GPT-6.2 Astra's third reading, rules 3 and 4).
 *
 * What it removes, by its key K, in the data folder `data` (given explicitly, never deduced):
 * the pairing `connect/computers/K.json`, the window's folder `computers/K/` (its browser profile,
 * its consents), the contact `connect/contacts/K.json` (contacts.ts), the catalog the broker saved
 * `connect/catalogs/K.json` with what its saves left (catalogs.ts), the road state a window's
 * process may have left (`connect/roads/K.*.json`, meter.ts) and the direct road's last catalogue
 * (`connect/direct/K.json`, direct-road.ts). In this order, under K's
 * PUBLICATION lock and with K's folder's USE lock taken exclusive (computer-locks.ts), both held
 * until the end:
 *
 *   1. the pairing moved, in one rename, to the mark `connect/computers/.staging/forget-K.json`
 *      (from that instant it is not paired: no reader of Computers looks into `.staging`);
 *   2. the window's folder removed;
 *   3. the contact removed;
 *   4. the saved catalog removed;
 *   5. the road states and the direct road's catalogue removed;
 *   6. the mark removed.
 *
 * A step that fails leaves the mark, and whoever comes next for K finishes it (`finishForget`): the
 * helper at its start (`finishOpenForgets`), or the next publication of K (computer-file.ts), which
 * finishes it before it publishes, so nothing new is ever published under K with a removal open.
 */
const KEY = /^[A-Za-z0-9_-]{43}$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** The mark of an open «Dimentica» of `pin`, in a folder of Computers. */
export const forgetMark = (computers: string, pin: string) => join(computers, ".staging", `forget-${pin}.json`);

async function present(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** Every path that will be touched, checked before the first thing is (inside.ts: real folders of this user's, never a link). */
async function checked(data: string, pin: string) {
  if (!KEY.test(pin)) throw new Error(t("core.computer.notPaired"));
  await checkInside(data, "connect", "computers", `${pin}.json`);
  await checkInside(data, "connect", "computers", ".staging", `forget-${pin}.json`);
  await checkInside(data, "connect", ".locks", "profiles", `${pin}.lock`);
  await checkInside(data, "connect", ".locks", "computers", `${pin}.lock`);
  await checkInside(data, "connect", "contacts", `${pin}.json`);
  await checkInside(data, "connect", "catalogs", `${pin}.json`);
  await checkInside(data, "connect", "catalogs", ".staging", `${pin}-0000000000000000.json`);
  for (const name of await roadFiles(data, pin)) await checkInside(data, "connect", "roads", name);
  await checkInside(data, "connect", "direct", `${pin}.json`);
  await checkInside(data, "computers", pin);
}

/**
 * The road state files of `pin` (meter.ts: one per process, `<pin>.<role>.<pid>.json`), and the one
 * name per role an earlier build gave them. The folder is checked first, so a link is never listed.
 */
async function roadFiles(data: string, pin: string) {
  const folder = await checkInside(data, "connect", "roads");
  const names = await readdir(folder).catch(() => [] as string[]);
  return [`${pin}.chat.json`, `${pin}.screen.json`, ...names.filter((name) => roadFileOf(name, pin))];
}

/** Steps 2–6, under the publication lock (`hold`), the use lock already taken: the contact and the catalog are that Computer's own files (contacts.ts, catalogs.ts). */
async function clear(hold: PublicationHold, data: string, pin: string) {
  await removeInside(data, "computers", pin);
  await removeContact(hold, data, pin);
  await removeCatalog(hold, data, pin);
  // A window's road state its processes left (meter.ts): the window is closed by now.
  for (const name of await roadFiles(data, pin)) await removeInside(data, "connect", "roads", name);
  // The Computer's last catalogue of the direct road, its secret with it (direct-road.ts).
  await removeInside(data, "connect", "direct", `${pin}.json`);
  await removeInside(data, "connect", "computers", ".staging", `forget-${pin}.json`);
}

/**
 * «Dimentica» of `pin` in `data`, whole (steps 1–6). Refused, with nothing changed, while a window
 * on that Computer holds its folder (`WindowOpen`, said with `name`; after `patience` ms, for a
 * window the caller has just closed, whose helper goes a moment after its shell), or when the lock
 * cannot be taken for any other reason.
 */
export async function forgetComputer(data: string, pin: string, name: string, patience = 0): Promise<void> {
  await checked(data, pin);
  await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
  await withPublicationLock(join(data, "connect", "computers"), pin, async (hold) => {
    let use: { release(): Promise<void> };
    try {
      use = await takeUseLock(data, pin, patience);
    } catch (error) {
      if (error instanceof WindowOpen) throw new Error(`Una finestra su «${name}» è ancora aperta: chiudila, poi «Dimentica»`);
      throw new Error(`«${name}» non si può dimenticare ora: il lock della sua finestra non si prende (${(error as Error).message})`);
    }
    try {
      await moveInside(data, ["connect", "computers", `${pin}.json`], ["connect", "computers", ".staging", `forget-${pin}.json`]);
      await clear(hold, data, pin);
    } finally {
      await use.release();
    }
  });
}

/**
 * An open «Dimentica» of `pin` in `data` finished (steps 2–6), by a caller that HOLDS `pin`'s
 * publication lock (`hold`: the recovery below; computer-file.ts before it publishes). Nothing open: nothing
 * done. A pairing file beside the mark (left by a writer that did not take the lock) is newer than
 * the mark: then the window's folder and the contact may be that pairing's, and only the mark goes.
 * A window holding the folder (`WindowOpen`, after `patience` ms) or any other failure throws, and
 * the mark stays.
 */
export async function finishForget(hold: PublicationHold, data: string, pin: string, patience = 0): Promise<void> {
  await heldFor(hold, data, pin);
  await checked(data, pin);
  const computers = join(data, "connect", "computers");
  if (!(await present(forgetMark(computers, pin)))) return;
  if (await present(join(computers, `${pin}.json`))) return removeInside(data, "connect", "computers", ".staging", `forget-${pin}.json`);
  const use = await takeUseLock(data, pin, patience);
  try {
    await clear(hold, data, pin);
  } finally {
    await use.release();
  }
}

/** The keys whose «Dimentica» is open in a folder of Computers (their marks), for a writer that cannot finish them (the command line). */
export async function openForgets(computers: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(join(computers, ".staging"));
  } catch (error) {
    // Not there, or not a folder: nothing there can hold a mark (and nothing can be saved there either).
    if (missing(error) || (error as NodeJS.ErrnoException)?.code === "ENOTDIR") return [];
    throw error;
  }
  return names.flatMap((name) => /^forget-([A-Za-z0-9_-]{43})\.json$/.exec(name)?.[1] ?? []);
}

/**
 * At the helper's start: every «Dimentica» an interruption left open in `data`, finished, each under
 * its key's lock; one that cannot be now (a window still open, a step that fails) stays for the next.
 * First, the common `contacts.json` of before goes (contacts.ts, `dropOldContacts`).
 */
export async function finishOpenForgets(data: string): Promise<void> {
  await dropOldContacts(data).catch(() => {});
  let marks: string[];
  try {
    marks = await readdir(join(data, "connect", "computers", ".staging"));
  } catch {
    return;
  }
  for (const mark of marks) {
    const pin = /^forget-([A-Za-z0-9_-]{43})\.json$/.exec(mark)?.[1];
    if (!pin) continue;
    await withPublicationLock(join(data, "connect", "computers"), pin, (hold) => finishForget(hold, data, pin)).catch(() => {});
  }
}
