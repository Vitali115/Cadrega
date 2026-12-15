import { constants } from "node:fs";
import { link, open, rm, writeFile } from "node:fs/promises";
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { join } from "node:path";
import { assertPrivate, canonicalFingerprint, UnsafePermissions } from "./identity";
import { modeWords, noModeBits, ownedByMe } from "../../shared/src/platform-fs";

/**
 * The knock in front of the direct road (docs/connect.md, «La strada diretta»): a few bytes before
 * TLS, with no state on disk, so that a port of Connect on a private address of this house says
 * nothing to whoever is not paired, and so that a Mac dialing an address that is not its Computer's
 * any more presents nothing of its own to whoever answers there.
 *
 *   caller → host   n_c (16 random bytes) ‖ HMAC-SHA256(K, "cadrega-direct-v1\nknock\n" ‖ window ‖ n_c)
 *   host → caller   n_h (16 fresh random bytes) ‖ HMAC-SHA256(K, "cadrega-direct-v1\nanswer\n" ‖ window ‖ n_c ‖ n_h)
 *   caller → host   HMAC-SHA256(K, "cadrega-direct-v1\nconfirm\n" ‖ window ‖ n_c ‖ n_h)
 *
 * `window` is the time divided in windows of DIRECT.windowMs, as 8 bytes (big-endian), the caller's
 * own; the host takes the windows within ±DIRECT.windows of its own. `K` is the secret of ONE
 * pairing in ONE direction (`pairSecret`): derived by the host, from a random secret of its own
 * kept beside its identity (`loadHostSecret`), with the two keys; given to the caller only inside a
 * channel already authenticated both ways (host.ts, the catalogue). The host tries the secrets of
 * the computers its trust list lets in, every one of them and every window, in constant time; none
 * comes back, it closes without sending a byte. One comes back: it answers with a number of its own,
 * fresh, and its MAC over both numbers. The caller checks that answer in constant time; a wrong one,
 * it closes and presents nothing. A right one, it confirms with a MAC over both numbers, and only
 * once the host has checked that confirmation (in constant time) does TLS 1.3 start as on every
 * road (channel.ts, `acceptChannel`), with the same keys and checks.
 *
 * Against a knock seen and sent again: whoever repeats it gets at most an answer it cannot confirm
 * (the host's number is new each time, the confirmation needs the secret), so it never reaches TLS,
 * whatever the host remembers. As a cheap filter besides: the nonces taken, in memory, while their
 * window can still be taken (`KnockGate`), and no window that could have been taken before the host's
 * own start (after a restart the memory is empty: the direct road comes back within one to two
 * windows, and the bridge serves meanwhile).
 *
 * What it does not do (said in docs/connect.md): it does not hide that a port is open; one who
 * relays both ways in real time still reaches TLS and sees the host's certificate, as on any road.
 * It needs the two Macs' clocks within about a window of each other; otherwise the direct road does
 * not come up, and the bridge serves.
 */
export const DIRECT = {
  /** The version's label, in every MAC and in the derivation of every pairing's secret. */
  label: "cadrega-direct-v1",
  nonce: 16,
  mac: 32,
  /** The caller's knock: its nonce and MAC, nothing else. */
  knock: 16 + 32,
  /** The host's answer: its own fresh nonce and MAC. */
  answer: 16 + 32,
  /** The caller's confirmation: one MAC. */
  confirm: 32,
  windowMs: 30_000,
  /** Windows taken either side of the host's own. */
  windows: 1,
  /**
   * How long the host waits for the whole knock (and, from its answer, for the confirmation), and
   * the caller for the whole answer. Every failure before the host's answer closes at this time from
   * the socket's acceptance, whatever it was: a scanner learns nothing from when it is closed.
   */
  readMs: 1_500,
  /** The host's own secret: random, made once, beside its identity. */
  hostSecretFile: "connect-direct-secret",
  hostSecret: 32,
  /** Nonces kept at most: past it, every knock is refused until windows go by (never one let in unseen). */
  remembered: 4096,
} as const;

/** A window, as the MACs carry it. */
export const windowOf = (now: number) => Math.floor(now / DIRECT.windowMs);
const windowBytes = (window: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64BE(BigInt(window));
  return bytes;
};

/**
 * The host's own secret, `<identity>/connect-direct-secret`: 32 random bytes, made the first time
 * with a hard link that fails if it is there (two processes starting at once end up with the one on
 * disk), then read by the identity's rules: a regular file of this user's, one link, never through a
 * link, nobody else's to read (0600), in the identity's private folder. Changing it (removing the
 * file) changes every pairing's secret: each Computer's peers get the new one with their next
 * catalogue, the knock fails silently until then, and the bridge serves.
 */
export async function loadHostSecret(identityDir: string): Promise<Buffer> {
  const path = join(identityDir, DIRECT.hostSecretFile);
  const read = async () => {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.nlink !== 1) throw new UnsafePermissions(`Cadrega Connect: ${path} is not a file of its own (one link, no link to it)`);
      if (!ownedByMe(stats)) throw new UnsafePermissions(`Cadrega Connect: ${path} is not yours, so it is not used`);
      if (!noModeBits(stats, 0o077)) throw new UnsafePermissions(`Cadrega Connect: ${path} has permissions ${modeWords(stats)}, so it is not used: chmod 600 it`);
      if (stats.size > 128) throw new Error(`Cadrega Connect: ${path} is not a secret of Connect's`);
      const text = (await handle.readFile("utf8")).trim();
      const secret = Buffer.from(text, "base64url");
      if (secret.length !== DIRECT.hostSecret || secret.toString("base64url") !== text) throw new Error(`Cadrega Connect: ${path} is not a secret of Connect's`);
      await assertPrivate(identityDir, 0o077, "the Connect identity's folder");
      return secret;
    } finally {
      await handle.close();
    }
  };
  try {
    return await read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await assertPrivate(identityDir, 0o077, "the Connect identity's folder");
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, randomBytes(DIRECT.hostSecret).toString("base64url") + "\n", { mode: 0o600, flag: "wx" });
    await link(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  return read();
}

/**
 * The secret of one pairing in one direction: the window `caller` dialing the Computer `host`.
 * HKDF-SHA256 from the host's own secret, the version's label as salt, both keys as info: the
 * pairing the other way round is derived from the other Mac's own secret, so it is another.
 */
export function pairSecret(hostSecret: Buffer, host: string, caller: string): Buffer {
  const h = canonicalFingerprint(host), c = canonicalFingerprint(caller);
  if (!h || !c || hostSecret.length !== DIRECT.hostSecret) throw new Error("Not a pairing's keys");
  return Buffer.from(hkdfSync("sha256", hostSecret, Buffer.from(DIRECT.label), Buffer.from(`pair\n${h}\n${c}`), 32));
}

const mac = (secret: Buffer, side: "knock" | "answer" | "confirm", window: number, ...nonces: Buffer[]) => {
  const hmac = createHmac("sha256", secret).update(`${DIRECT.label}\n${side}\n`).update(windowBytes(window));
  for (const nonce of nonces) hmac.update(nonce);
  return hmac.digest();
};

/** The caller's knock for `secret` at `now`: its bytes, and what checking the answer needs. */
export function makeKnock(secret: Buffer, now = Date.now(), nonce = randomBytes(DIRECT.nonce)) {
  const window = windowOf(now);
  return { bytes: Buffer.concat([nonce, mac(secret, "knock", window, nonce)]), window, nonce };
}

/** The host's answer to a knock it took: a fresh number of its own, and its MAC over both. */
export function answerTo(secret: Buffer, window: number, callerNonce: Buffer, hostNonce = randomBytes(DIRECT.nonce)) {
  return { bytes: Buffer.concat([hostNonce, mac(secret, "answer", window, callerNonce, hostNonce)]), hostNonce };
}

/** The caller's check of an answer, in constant time: the host's number when it is right, else nothing. */
export function readAnswer(secret: Buffer, knock: { window: number; nonce: Buffer }, answer: Buffer): Buffer | undefined {
  if (answer.length !== DIRECT.answer) return undefined;
  const hostNonce = answer.subarray(0, DIRECT.nonce);
  return timingSafeEqual(answer.subarray(DIRECT.nonce), mac(secret, "answer", knock.window, knock.nonce, hostNonce)) ? Buffer.from(hostNonce) : undefined;
}

/** The caller's confirmation of an answer it checked. */
export const confirmOf = (secret: Buffer, window: number, callerNonce: Buffer, hostNonce: Buffer) => mac(secret, "confirm", window, callerNonce, hostNonce);

/** The host's check of a confirmation, in constant time. */
export function rightConfirm(secret: Buffer, window: number, callerNonce: Buffer, hostNonce: Buffer, given: Buffer) {
  return given.length === DIRECT.confirm && timingSafeEqual(given, confirmOf(secret, window, callerNonce, hostNonce));
}

/**
 * The host's side of the knock, a cheap filter before the answer: which computer it is, or nobody.
 * Every secret, every window of the ±DIRECT.windows around now, always all of them, compared in
 * constant time. Then, for one that came back: a window below the floor is nobody; a nonce already
 * taken is nobody; otherwise it is taken. What keeps a repeated knock from TLS is the confirmation
 * (above), not this memory.
 *
 * The floor starts at the first window no knock could have been taken in before this host started:
 * a host in window S takes windows up to S + DIRECT.windows, so after a start in S the floor is
 * S + DIRECT.windows + 1. Then it is the latest window taken, less two: every nonce of a window at or
 * above it is kept, so no knock is taken twice whatever the clock does; the ones below go, and their
 * knocks are nobody. At most DIRECT.remembered nonces: past it, nobody, until windows go by.
 */
export class KnockGate {
  private floor: number;
  private highest = -Infinity;
  private readonly taken = new Map<string, number>();

  constructor(startedAt: number) {
    // Before its start, this host (in window S) took at most window S + DIRECT.windows.
    this.floor = windowOf(startedAt) + DIRECT.windows + 1;
  }

  match<T extends { secret: Buffer }>(knock: Buffer, candidates: readonly T[], now = Date.now()): { who: T; window: number; nonce: Buffer } | undefined {
    if (knock.length !== DIRECT.knock) return undefined;
    const nonce = knock.subarray(0, DIRECT.nonce);
    const given = knock.subarray(DIRECT.nonce);
    const here = windowOf(now);
    let found: { who: T; window: number } | undefined;
    for (const candidate of candidates)
      for (let window = here - DIRECT.windows; window <= here + DIRECT.windows; window++) {
        const same = timingSafeEqual(mac(candidate.secret, "knock", window, nonce), given);
        if (same && !found) found = { who: candidate, window };
      }
    if (!found || found.window < this.floor) return undefined;
    const key = nonce.toString("base64url");
    if (this.taken.has(key) || this.taken.size >= DIRECT.remembered) return undefined;
    this.taken.set(key, found.window);
    if (found.window > this.highest) {
      this.highest = found.window;
      this.floor = Math.max(this.floor, this.highest - 2);
      for (const [seen, window] of this.taken) if (window < this.floor) this.taken.delete(seen);
    }
    return { ...found, nonce: Buffer.from(nonce) };
  }

  /** How many nonces are kept (for the tests). */
  get size() {
    return this.taken.size;
  }
}

/**
 * Exactly `length` bytes from `socket`, read on demand (never a data listener: relay-rules), or
 * nothing: when it ends first, when more than `length` came before the other side could have had an
 * answer (it must wait for one), or past `timeout` ms. With `then: "more"` what follows the `length`
 * bytes may already be there (TLS's first flight after a confirmation): it stays in the stream,
 * unread, and TLS takes it with the socket. The socket is left paused for TLS to take it over.
 */
export function readExactly(socket: Socket, length: number, timeout: number, then: "nothing" | "more" = "nothing"): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value?: Buffer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.off("readable", take);
      socket.off("end", fail);
      socket.off("close", fail);
      socket.off("error", fail);
      resolve(value);
    };
    const fail = () => finish();
    const take = () => {
      if (done) return;
      if (then === "nothing" && socket.readableLength > length) return finish();
      const bytes = socket.read(length) as Buffer | null;
      if (bytes === null) return;
      if (bytes.length !== length || (then === "nothing" && socket.readableLength > 0)) return finish();
      finish(bytes);
    };
    const timer = setTimeout(fail, timeout);
    socket.on("readable", take);
    socket.once("end", fail);
    socket.once("close", fail);
    socket.once("error", fail);
    take();
  });
}
