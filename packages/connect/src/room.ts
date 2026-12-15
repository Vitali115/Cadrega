import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { authMessage, ticketMessage } from "../../../services/relay/src/protocol";
import { assertPrivate, privateDir, UnsafePermissions } from "./identity";
import { underTrustLock } from "./trust";
import { noModeBits, ownedByMe } from "../../shared/src/platform-fs";

/**
 * A Computer's room at the relay (docs/connect.md, «Il relay»): 32 random bytes, and a key made
 * for this room alone, which proves the room is the Computer's and signs the tickets of the
 * windows it pairs. Neither names the person or the Computer, and neither is the Connect
 * identity's: the relay cannot tie a room to anything else. Kept beside the identity, 0600.
 */
export const ROOM_FILE = "connect-room.json";

export interface Room {
  /** The relay's origin, ws:// on loopback only, wss:// anywhere else. */
  relay: string;
  room: string;
  key: KeyObject;
  /** The key as the relay knows it: SubjectPublicKeyInfo, base64url. */
  publicKey: string;
}

/**
 * Cadrega's own relay: the bridge of a Computer whose owner named no other (app-files.ts
 * `bridgeOf`). Its address is written once, in the contract, which the page reads too
 * (default-relay.test.ts fails if a second module writes it), and named here for everything of
 * Connect that speaks of relays.
 */
export { DEFAULT_RELAY_URL } from "../../contracts/src/computers";

/** A relay's address as a Computer or a window keeps it: its origin; ws:// only on this Mac's loopback. */
export function relayOrigin(text: string) {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`Not a relay's address: ${text}`);
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new Error("The relay's address must be ws:// or wss://");
  if (url.protocol === "ws:" && !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) throw new Error("A relay elsewhere than this Mac is reached with wss://");
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) throw new Error("A relay's address is only its origin");
  return url.origin;
}

declare const HELD: unique symbol;
/**
 * The room's lock, held: made only by `withRoom`, and asked by every function that creates,
 * replaces, removes or registers the room (`roomAt`, `removeRoom`; relay-agent.ts:
 * `startRelayAgent`, `forgetRoom`, `rotateRoom`). Without one they do not compile; with one whose
 * `withRoom` has ended they refuse (`check`).
 */
export interface RoomHeld {
  readonly dir: string;
  readonly [HELD]: true;
}
const held = new WeakSet<RoomHeld>();

/** Refuses a token whose `withRoom` has ended, or that it never made. */
export function check(token: RoomHeld) {
  if (!held.has(token)) throw new Error("The room's lock is not held: the room is not touched");
}

/**
 * The one way to the room: its lock is taken first, before the room file is read or made (a
 * second host, a rotation, a forgetting: refused with RoomInUse, having touched nothing); `work`
 * runs with the token; the lock is let go last, when `work` has ended, which for a host is when
 * every socket it opened has closed (relay-agent.ts, `close`).
 */
export async function withRoom<T>(dir: string, work: (token: RoomHeld) => Promise<T>): Promise<T> {
  const lock = holdRoom(dir);
  const token = Object.freeze({ dir }) as RoomHeld;
  held.add(token);
  try {
    return await work(token);
  } finally {
    held.delete(token);
    lock.release();
  }
}

/**
 * The room as it is on disk, or none: read only, it never makes one (a pairing reads it while the
 * host runs; the file only ever changes by one rename, so a reader sees a whole room, the old one
 * or the new one).
 */
export async function readRoom(dir: string): Promise<Room | undefined> {
  const stored = await readStored(join(dir, ROOM_FILE));
  return stored && fromStored(stored);
}

/**
 * This Computer's room at `relay`, made the first time, under the lock. A room is of one relay:
 * naming another is refused. `fresh` makes a new room at the same relay, a new id and a new key,
 * renamed over the old one in one step, so every ticket given for the old one stops working
 * (rotation: `rotateRoom` in relay-agent.ts).
 */
export async function roomAt(token: RoomHeld, relay?: string, options: { fresh?: boolean } = {}): Promise<Room> {
  check(token);
  const path = join(token.dir, ROOM_FILE);
  const stored = await readStored(path);
  const wanted = relay === undefined ? stored?.relay : relayOrigin(relay);
  if (!wanted) throw new Error("This Computer has no room yet: start its host once with --relay");
  if (stored && wanted !== stored.relay) throw new Error(`This Computer's room is at ${stored.relay}, not ${wanted}`);
  if (stored && !options.fresh) return fromStored(stored);
  await privateDir(token.dir);
  const { privateKey } = generateKeyPairSync("ed25519");
  const made = { relay: wanted, room: randomBytes(32).toString("base64url"), key: privateKey.export({ type: "pkcs8", format: "pem" }) as string };
  // Written whole beside it, then renamed over it: there is always a whole room file, the old or
  // the new. Under the trust list's write lock: a pairing's ticket is of the room before or after.
  await underTrustLock(token.dir, () => replaceWhole(path, JSON.stringify(made, null, 2) + "\n"));
  return fromStored((await readStored(path))!);
}

/** The room file goes (forget-room), under the room's lock and the trust list's write lock. */
export async function removeRoom(token: RoomHeld) {
  check(token);
  await underTrustLock(token.dir, () => rmSync(join(token.dir, ROOM_FILE), { force: true }));
}

/**
 * The room as it is on disk at this instant, read with nothing waiting: the read a pairing makes
 * inside the trust list's transaction (pairing.ts), so that the ticket it gives is of the room as it
 * is when the trust is written. None if there is no room; refused if others could change it.
 */
export function readRoomNow(dir: string): Room | undefined {
  const path = join(dir, ROOM_FILE);
  let stats: Stats;
  try {
    stats = statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!ownedByMe(stats) || !noModeBits(stats, 0o077)) throw new UnsafePermissions(`Cadrega Connect: the Computer's room ${path} is not this user's alone (0600), so it is not used`);
  return fromStored(storedOf(JSON.parse(readFileSync(path, "utf8")), path));
}

/** A file written whole beside `path`, then renamed over it. */
function replaceWhole(path: string, text: string) {
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** The room is held by a running host (relay-agent.ts): it is not rotated under it. */
export class RoomInUse extends Error {
  constructor(dir: string) {
    super(`This Computer's host is running (it holds ${join(dir, ".locks", "room.lock")}): stop it first`);
  }
}

/**
 * The room's lock, of the kind the core holds its folder with (packages/core/src/resident.ts): an
 * SQLite exclusive lock on a file of its own, which the system lets go when the process ends,
 * however it ends. Taken only by `withRoom`. Nothing else in the process opens that file (a POSIX
 * lock goes with any of its descriptors).
 */
function holdRoom(dir: string): { release(): void } {
  mkdirSync(join(dir, ".locks"), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(dir, ".locks", "room.lock"));
  try {
    lock.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;");
  } catch (error) {
    lock.close();
    if (/locked|busy/i.test(String((error as Error).message))) throw new RoomInUse(dir);
    throw error;
  }
  let holding = true;
  return {
    release() {
      if (!holding) return;
      holding = false;
      try {
        lock.exec("COMMIT");
      } catch {}
      lock.close();
    },
  };
}

function storedOf(data: any, path: string) {
  if (typeof data?.relay !== "string" || typeof data.room !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.room) || typeof data.key !== "string") throw new Error(`${path} is not a room`);
  return data as { relay: string; room: string; key: string };
}

async function readStored(path: string) {
  try {
    await assertPrivate(path, 0o077, "the Computer's room");
    return storedOf(JSON.parse(await readFile(path, "utf8")), path);
  } catch (error) {
    if (error instanceof UnsafePermissions) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function fromStored(stored: { relay: string; room: string; key: string }): Room {
  const key = createPrivateKey(stored.key);
  return { relay: relayOrigin(stored.relay), room: stored.room, key, publicKey: (createPublicKey(key).export({ type: "spki", format: "der" }) as Buffer).toString("base64url") };
}

export function signAuth(room: Room, nonce: string) {
  return sign(null, Buffer.from(authMessage(room.room, nonce)), room.key).toString("base64url");
}

/**
 * A window's seat in the room: what its ticket gives and what the relay passes back when it comes.
 * Made from its Connect key with a secret only this Computer has, so the relay learns nothing of
 * the key, and this Computer alone knows whose a seat is: it admits a seat only while that key
 * is in its trust list.
 */
export function seatOf(room: Room, fingerprint: string) {
  const secret = createHash("sha256").update("cadrega-relay-seat\n").update(room.key.export({ type: "pkcs8", format: "der" })).digest();
  return createHmac("sha256", secret).update(fingerprint).digest().subarray(0, 16).toString("base64url");
}

/** A window's leave to enter the room with its seat until `until`. */
export function ticket(room: Room, seat: string, until: number) {
  return `${until}.${seat}.${sign(null, Buffer.from(ticketMessage(room.room, seat, until)), room.key).toString("base64url")}`;
}
