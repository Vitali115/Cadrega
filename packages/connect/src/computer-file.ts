import { closeSync, fstatSync, readFileSync, type Stats } from "node:fs";
import { lstat, mkdir, open, rename } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { PARAMS, TICKET } from "../../../services/relay/src/protocol";
import { computerName, NAME_RULE, shownName } from "../../contracts/src/computers";
import { StartFailure, type Dial } from "./client";
import { directRoad, verifiedOn, type DirectOptions } from "./direct-road";
import { withPublicationLock } from "./computer-locks";
import { finishForget, forgetMark } from "./forget";
import { assertPrivate, canonicalFingerprint, UnsafePermissions } from "./identity";
import { openRelaySocket } from "./relay-socket";
import { relayOrigin } from "./room";
import { modeExactly, modeWords, noModeBits, ownedByMe, restrictToUser } from "../../shared/src/platform-fs";

// Keep display names out of re-saves, including when the caller spreads a read pairing.
const storedName = Symbol("stored Computer name");

/**
 * A Computer as this computer keeps it (docs/connect.md, «Una finestra su un altro Computer»):
 * the name the person gave it, its key (`pin`), where this computer's own key is, and its roads:
 * `remote`, a direct address (the same network, an overlay), tried first; `relay`, its room at the
 * relay and the ticket to enter it. Saved at pairing (`saveComputer`) as `<pin>.json`, 0600;
 * refused whole if a field other than the name is invalid, if it is not named after its pin, or if it is
 * not 0600 and this user's (it says which key to trust).
 */
export interface Computer {
  name: string;
  [storedName]?: { original: unknown; shown: string };
  pin: string;
  identity: string;
  remote?: { host: string; port: number };
  relay?: { url: string; room: string; ticket: string };
}

/** What a client dials: `host:port`, `[v6]:port`. */
export function parseRemote(text: string) {
  const match = /^(?:\[([0-9A-Fa-f:.]+)\]|([A-Za-z0-9.-]+)):(\d{1,5})$/.exec(text);
  const port = Number(match?.[3]);
  if (!match || port < 1 || port > 65535) return undefined;
  return { host: match[1] ?? match[2]!, port };
}

/** Where a Computer is kept in a folder of Computers: named by its own key, never by whoever saves it. */
export const computerFile = (dir: string, pin: string) => join(dir, `${pin}.json`);
/** The private folder of saves under way, inside a folder of Computers: no reader of Computers looks into it. */
export const STAGING = ".staging";

/**
 * The one rule for a Computer's name, for whoever gives it (`pair-accept --as`), writes it
 * (`saveComputer`) or reads it (`readComputer`): packages/contracts/src/computers.ts, the same for
 * the page, the helper, the commands and the shell's title (GPT-6.2 Astra's eighth reading).
 */
export { computerName, NAME_RULE, shownName };

/**
 * A Computer's file, read and checked whole. Only a file named after the key it pins
 * (`<pin>.json`: a file saved for one Computer is never read as another's) and only 0600 and
 * this user's: it says which key to trust, and with a road through the relay it holds a ticket.
 * The window's shell passes a descriptor which this reader owns and closes. In that case `file`
 * is only a name for the pin and for resolving the identity directory.
 */
export async function readComputer(file: string, descriptor?: number): Promise<Computer> {
  let data: unknown;
  try {
    if (descriptor === undefined) {
      data = JSON.parse(readFileSync(file, "utf8"));
      await assertPrivate(file, 0o177, "the Computer's file");
    } else {
      try {
        const stats = fstatSync(descriptor);
        if (!stats.isFile())
          throw new StartFailure("Cadrega Connect: the Computer's descriptor is not a regular file");
        if ((process.getuid && stats.uid !== process.getuid()) || !modeExactly(stats, 0o600, 0o7777))
          throw new StartFailure(`Cadrega Connect: the Computer's file ${file} must be yours with permissions 0600`);
        data = JSON.parse(readFileSync(descriptor, "utf8"));
      } finally {
        closeSync(descriptor);
      }
    }
  } catch (error) {
    if (error instanceof StartFailure) throw error;
    if (error instanceof UnsafePermissions) throw new StartFailure(error.message);
    throw new StartFailure(`Cadrega Connect: the Computer's file cannot be read (${(error as Error).message.split("\n")[0]})`);
  }
  return computerOf(data, file);
}

/**
 * The reader's check of a Computer's contents, for the file at `file`: what `readComputer` takes,
 * and what `saveComputer` runs on what it is about to publish, so «saved» never means «saved
 * something the reader refuses».
 */
function computerOf(value: unknown, file: string): Computer {
  const data = value as any;
  const refuse = (what: string) => new StartFailure(`Cadrega Connect: the Computer's file ${what}`);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw refuse("is not a JSON object");
  const name = shownName(data.name);
  const pin = canonicalFingerprint(data.pin);
  if (!pin) throw refuse('needs "pin" as a fingerprint (43 base64url characters, 32 bytes)');
  if (basename(file) !== `${pin}.json`) throw refuse(`is named after the key it pins: ${pin}.json, not ${basename(file)}`);
  if (typeof data.identity !== "string" || !data.identity) throw refuse('needs "identity", the folder of this computer\'s identity');
  const remote = data.remote === undefined ? undefined : typeof data.remote === "string" ? parseRemote(data.remote) : undefined;
  if (data.remote !== undefined && !remote) throw refuse('has "remote" that is not host:port');
  let relay: Computer["relay"];
  if (data.relay !== undefined) {
    const r = data.relay;
    let url: string | undefined;
    try {
      url = relayOrigin(r?.url);
    } catch {}
    if (!url || typeof r.room !== "string" || !PARAMS.room.test(r.room) || typeof r.ticket !== "string" || !TICKET.test(r.ticket) || Object.keys(r).length !== 3)
      throw refuse('has "relay" that is not { url, room, ticket } (wss:// unless on this Mac)');
    relay = { url, room: r.room, ticket: r.ticket };
  }
  if (!remote && !relay) throw refuse('needs a road: "remote" or "relay"');
  return {
    name, pin, identity: resolve(dirname(resolve(file)), data.identity),
    ...(remote ? { remote } : {}),
    ...(relay ? { relay } : {}),
    ...(data.name === name ? {} : { [storedName]: { original: data.name, shown: name } }),
  };
}

/** How a save is made (`saveComputer`). */
export interface SaveOptions {
  /**
   * The data folder `dir` is the folder of Computers of (`<data>/connect/computers`, checked by real
   * path): an open «Dimentica» of this key is FINISHED first (forget.ts: its window's folder, its
   * contact, its mark), then the save is made. Without it (the command line's `--computers`, any
   * folder) nothing tells which window's folder that «Dimentica» would remove: an open one REFUSES
   * the save and stays as it is.
   */
  data?: string;
  /** Edit under the same lock as the save, starting with the Computer and its original stored name. */
  from?: (current: Computer | undefined) => Computer | Promise<Computer>;
}

/**
 * The one writer of Computers' files: `computer` saved in the folder `dir` as `<pin>.json`, in one
 * step, under the key's PUBLICATION lock, shared between processes (computer-locks.ts: the helper
 * and the command line may save the same Computer at once; «Dimentica» and its recovery take the
 * same lock). Under it, in order: an open «Dimentica» of this key finished or the save refused
 * (`options.data`); the Computer there now read, if `options.from` makes what is saved from it; then
 * the file written whole to a file of its own (a random name, created exclusively so never through a
 * link, 0600) in `dir/.staging`, a 0700 folder of this user's that no reader of Computers looks into;
 * checked after the write (a regular file, one link, this user's, 0600, the size written, the same
 * file as the one written); then renamed over the destination. The file that was there, if any,
 * stays whole until that rename. A save that fails leaves at most its own staged file, which nothing
 * reads (docs/connect.md, «Abbinare»). Two saves for one Computer write the same Computer; two
 * Computers are two files.
 */
export async function saveComputer(dir: string, computer: Computer, options: SaveOptions = {}): Promise<string> {
  const pin = canonicalFingerprint(computer.pin);
  if (!pin) throw new Error("Not a Connect fingerprint");
  /** What is published is what the reader takes, by the reader's own check, or nothing is written. */
  const checked = (next: Computer) => {
    if (canonicalFingerprint(next.pin) !== pin) throw new Error("Not the same Computer");
    const stored = next[storedName];
    const name = computerName(stored && next.name === stored.shown ? stored.original : next.name);
    if (!name) throw new StartFailure(`Cadrega Connect: the Computer's file needs ${NAME_RULE}`);
    const remote = next.remote ? `${next.remote.host.includes(":") ? `[${next.remote.host}]` : next.remote.host}:${next.remote.port}` : undefined;
    const bytes = Buffer.from(JSON.stringify({ name, pin, identity: next.identity, ...(remote ? { remote } : {}), ...(next.relay ? { relay: next.relay } : {}) }, null, 2) + "\n");
    computerOf(JSON.parse(bytes.toString("utf8")), computerFile(dir, pin));
    return bytes;
  };
  if (!options.from) checked(computer);
  // The folders as named, checked by the lock's walk before anything is made in them (computer-locks.ts).
  return withPublicationLock(dir, pin, async (hold) => {
    const staging = join(dir, STAGING);
    if ((await mkdir(staging, { recursive: true, mode: 0o700 })) !== undefined) await restrictToUser(staging, { folder: true });
    const folder = await lstat(staging);
    if (!folder.isDirectory() || !mine(folder) || !noModeBits(folder, 0o077)) throw new UnsafePermissions(`Cadrega Connect: ${staging} is not a private folder of this user's (0700), so nothing is saved there`);
    if (options.data !== undefined) {
      // The same directory, as the system names it (device, inode): never a path resolved first.
      const [named, theirs] = await Promise.all([lstat(dir), lstat(join(options.data, "connect", "computers")).catch(() => undefined)]);
      if (!theirs?.isDirectory() || theirs.dev !== named.dev || theirs.ino !== named.ino)
        throw new Error(`Cadrega Connect: ${dir} is not the folder of Computers of ${options.data}: nothing is saved`);
    }
    if (await present(forgetMark(dir, pin))) {
      if (options.data === undefined)
        throw new Error(
          `Cadrega Connect: a «Dimentica» of this Computer was interrupted in ${dir} (${forgetMark(dir, pin)}): open Cadrega on this Mac, which finishes it, then pair again; nothing was saved`,
        );
      // A window cannot hold that folder while the mark is there (its shell and helper stop on it): a moment's patience for one that is just stopping.
      await finishForget(hold, options.data, pin, 3000);
    }
    const bytes = checked(options.from ? await options.from(await current(dir, pin)) : computer);
    const staged = join(staging, `${randomBytes(16).toString("hex")}.json`);
    const handle = await open(staged, "wx", 0o600);
    let written: Stats;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      written = await handle.stat();
    } finally {
      await handle.close();
    }
    const there = await lstat(staged);
    if (!there.isFile() || there.nlink !== 1 || !mine(there) || !modeExactly(there, 0o600) || there.size !== bytes.length || there.ino !== written.ino || there.dev !== written.dev)
      throw new Error(`the file written at ${staged} is not as it was written (permissions ${modeWords(there)}, ${there.size} bytes)`);
    const file = computerFile(dir, pin);
    await rename(staged, file);
    return file;
  });
}

async function present(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The pairing as saved, for edits under the lock. The callback starts with the original name. */
async function current(dir: string, pin: string): Promise<Computer | undefined> {
  const file = computerFile(dir, pin);
  if (!(await present(file))) return undefined;
  const { [storedName]: stored, ...computer } = await readComputer(file);
  if (!stored) return computer;
  return { ...computer, name: typeof stored.original === "string" ? stored.original : "" };
}

// The POSIX owner as it always was; on Windows the access list is the file's (platform-fs.ts).
const mine = (stats: Stats) => ownedByMe(stats);

function dial({ host, port }: { host: string; port: number }, timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect({ host, port, noDelay: true });
    const timer = setTimeout(() => socket.destroy(new Error("No answer on the direct road")), timeout);
    const abort = () => socket.destroy(signal?.reason);
    const clean = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      socket.off("connect", ready);
      socket.off("error", fail);
    };
    const ready = () => {
      clean();
      resolve(socket);
    };
    const fail = (error: Error) => {
      clean();
      reject(error);
    };
    socket.once("connect", ready);
    socket.once("error", fail);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** The carrier through the relay: the Computer's room, entered with the ticket in the socket's first frame. */
export function relayCarrier(relay: NonNullable<Computer["relay"]>, signal?: AbortSignal) {
  return openRelaySocket(`${relay.url}/v1/rooms/${relay.room}/connect`, { waitOpen: true, first: JSON.stringify({ t: "enter", ticket: relay.ticket }), ...(signal ? { signal } : {}) });
}

/**
 * The carrier to a Computer: the address set by hand when it answers within a moment, else the
 * relay. Which road carried it is said (`onRoad`); the channel above checks the Computer's key either way.
 */
export function carrierFor(computer: Computer, onRoad: (road: "direct" | "relay") => void = () => {}) {
  return async (signal?: AbortSignal, beforeFallback?: () => Promise<void>): Promise<Duplex> => {
    const reached = (socket: Duplex, road: "direct" | "relay") => {
      if (signal?.aborted) {
        socket.destroy();
        signal.throwIfAborted();
      }
      onRoad(road);
      return socket;
    };
    if (computer.remote) {
      try {
        return reached(await dial(computer.remote, computer.relay ? 1500 : 10_000, signal), "direct");
      } catch (error) {
        if (!computer.relay) throw error;
        signal?.throwIfAborted();
        await beforeFallback?.();
      }
    }
    signal?.throwIfAborted();
    return reached(await relayCarrier(computer.relay!, signal), "relay");
  };
}

/**
 * How a window's client reaches a Computer (session.ts `Dial`), the road said only once the session
 * on it is verified (`verify`: the Computer's key, its hello):
 * - a pairing with an address set by hand (`remote`) keeps the roads it always had, in that order
 *   (that address when it answers within a moment, else the relay); the direct road's catalogue
 *   never changes it;
 * - otherwise the direct road's choice (direct-road.ts): the Computer's private addresses this Mac
 *   learnt from it inside an authenticated channel, and the relay, the first verified winning.
 */
export function dialFor(computer: Computer, options: DirectOptions = {}): Dial {
  return roadsFor(computer, options).dial;
}

/**
 * The same, with the switch of this Mac watched (`watchSwitch`, for the window's client): turned
 * off, `off` is called (the client drops a session on the house's network) and what the window
 * learnt of the Computer's private addresses is forgotten, from memory and disk.
 */
export function roadsFor(computer: Computer, options: DirectOptions = {}): { dial: Dial; watchSwitch: (off: () => void) => () => void } {
  if (computer.remote)
    return {
      dial: async (verify, signal) => {
        let road: "direct" | "relay" = "relay";
        const carrier = await carrierFor(computer, (r) => (road = r))();
        if (signal.aborted) {
          carrier.destroy();
          throw new Error("The other computer did not answer in time");
        }
        return { ...(await verifiedOn(road, verify(carrier, signal))), road };
      },
      watchSwitch: () => () => {},
    };
  const relay = computer.relay;
  const road = directRoad(computer.pin, relay ? (signal) => relayCarrier(relay, signal) : undefined, options);
  return { dial: road.dial, watchSwitch: (off) => road.watchSwitch(off) };
}
