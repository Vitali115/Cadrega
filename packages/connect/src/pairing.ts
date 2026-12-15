import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, createServer as createTlsServer, type TLSSocket } from "node:tls";
import { PAIRING_TTL } from "../../../services/relay/src/protocol";
import { CODE_ALPHABET, HALF_WINDOW, normalizeTypedCode, UNKNOWN_WINDOW } from "../../contracts/src/computers";
import { hostMacName } from "./app-files";
import { computerName, NAME_RULE, saveComputer, shownName } from "./computer-file";
import { fingerprintOf, loadIdentity, type Identity } from "./identity";
import { readPiece, TooMuch } from "./read";
import { openRelaySocket } from "./relay-socket";
import { readRoomNow, relayOrigin, seatOf, ticket, type Room } from "./room";
import { deadlineIn, NotWritten, trustDevice } from "./trust";
import { WORDS } from "./words";

/**
 * Pairing a window's computer with a Computer, with no account (docs/connect.md, «Abbinare»).
 *
 * The Computer shows a code; the person types it on the other computer. Both reach the relay at
 * the code's hash (the relay never sees the code) and run TLS 1.3 between them, each with its own
 * Connect key, neither trusting the other's yet. Inside, the Computer commits to a random nonce
 * before the window says its own, then reveals it: the four words both screens show come from the
 * TLS session's keying material and both nonces, so that whoever sits in the middle (the relay
 * included) holds two sessions with other keying material and cannot steer either set of words
 * after the fact. Nothing about either side crosses before the person's yes on both.
 *
 * Then, in this order, and nothing is ever undone:
 *  1. the window says its name; the Computer writes its trust in the window's key (adding it twice
 *     is adding it once), with the deadline checked inside that write's transaction. That write is
 *     the point of no return: if it fails, or comes too late, the Computer says so and nothing
 *     has changed anywhere;
 *  2. the Computer says it trusts, with its name, its room and a ticket;
 *  3. the window saves the Computer LAST, in one step (computer-file.ts, `saveComputer`), and says
 *     «kept» or «not kept».
 * The one half-state: the Computer trusts a key whose window saved nothing. Harmless (the person
 * compared the four words for that key, nobody else holds its private half), shown in the trust
 * list, completed by pairing again. Each side says exactly which it is (HALF_WINDOW, HALF_COMPUTER).
 *
 * The deadline (ten minutes from the code) bounds only the waiting for the other side and for the
 * person: past the point of no return it cancels nothing, and the window's save ends by itself,
 * with its real outcome.
 */
const ALPHABET = CODE_ALPHABET; // Crockford's base 32: no I, L, O, U
export const CODE_LENGTH = 10; // 50 bits
const LABEL = "cadrega-connect-pair";
/** How long a ticket lets a window in; past it, a new pairing. A window removed is refused at once anyway. */
export const TICKET_DAYS = 400;

export function newCode() {
  return [...randomBytes(CODE_LENGTH)].map((b) => ALPHABET[b & 31]).join("");
}

/** As shown: two groups of five. */
export const showCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** As typed: any case, dashes and spaces, O for 0 and I or L for 1 (the contract's one rule). */
export function normalizeCode(text: string) {
  return normalizeTypedCode(text, CODE_LENGTH);
}

/** Where both sides meet at the relay: the code's hash, never the code. */
export const pairingId = (code: string) => createHash("sha256").update(`cadrega-pair\n${code}`).digest("base64url");

const commitment = (nonce: Buffer) => createHash("sha256").update("cadrega-pair-commit\n").update(nonce).digest();

/** The four words of a session: its keying material, the Computer's nonce, the window's. */
export function wordsOf(material: Buffer, computerNonce: Buffer, windowNonce: Buffer) {
  const mac = createHmac("sha256", material).update("cadrega-pair-words\n").update(computerNonce).update(windowNonce).digest();
  return [...mac.subarray(0, 4)].map((b) => WORDS[b]!);
}

/** The person's answer: are the four words on both screens the same? Nothing else is known yet about the other side. */
export type Confirm = (words: string[]) => Promise<boolean>;

export interface Paired {
  /** The other side's Connect key, as its TLS proved it. */
  fingerprint: string;
  /** Its name, as it proposed it once the words were confirmed. */
  name: string;
}

// The half-state and its kin, worded once for the commands and the app's page alike.
export { HALF_COMPUTER, HALF_WINDOW, NOT_KEPT_COMPUTER, UNKNOWN_WINDOW } from "../../contracts/src/computers";

/** What a pairing tells whoever drives it (the app's page; the command needs none), as it happens. */
export interface PairingHooks {
  /** The other side is there and the secure channel to it is up: the code was typed (offer), the Computer found (accept). */
  joined?(): void;
  /** The other side's own answer to the words, as soon as it came. */
  theirAnswer?(yes: boolean): void;
  /** The name the other side proposes for itself, once both said yes. */
  theirName?(name: string): void;
}

const TLS = { minVersion: "TLSv1.3", maxVersion: "TLSv1.3", sigalgs: "ed25519", ALPNProtocols: ["cadrega-pair"] } as const;
const NONCE = 32;
const NOT_PAIRED = "The words were not confirmed on both computers: nothing was paired";
const TOO_LATE = "The pairing took too long: nothing was paired";

/** Every wait for the other side or the person ends at the deadline, whatever it waits for. */
function bounded(deadline: AbortSignal) {
  const ended = new Promise<never>((_, reject) => {
    const fail = () => reject(new Error(TOO_LATE));
    if (deadline.aborted) fail();
    else deadline.addEventListener("abort", fail, { once: true });
  });
  ended.catch(() => {});
  return <T>(work: Promise<T>) => Promise.race([work, ended]);
}

/**
 * The Computer's side: shows the code (`onCode`) once the relay has taken the offer, waits for the
 * window, asks the person, then writes its trust in the window's key: the point of no return. It
 * resolves once that trust is written, saying whether the window kept this Computer (`kept`): true,
 * false (it said it could not), or undefined (no word before the deadline: the half-state, or not).
 */
export async function offerPairing(options: {
  /**
   * Where the pairing is opened: the relay of this Computer's room, and only that. The room a
   * ticket is made from is read once, at the point of no return (`readRoom`), never taken from here:
   * a room rotated or forgotten while the words are compared is not the one a window is given.
   */
  room: Pick<Room, "relay">;
  identityDir: string;
  /** This Mac's name for the other side, when `propose` is not given. */
  name?: string;
  confirm: Confirm;
  onCode: (code: string) => void;
  ttl?: number;
  /** Tests only: a code chosen by the caller (one in the middle repeating it). */
  code?: string;
  on?: PairingHooks;
  /** The name this Mac proposes for itself (else `name`, else its host name: app-files.ts `hostMacName`; never its identity's). */
  propose?: string;
  /** Given up by whoever drives it (the app's «Annulla»): ends it wherever it waits, as the deadline does. */
  cancel?: AbortSignal;
}): Promise<Paired & { kept: boolean | undefined }> {
  const identity = await loadIdentity(options.identityDir);
  const code = options.code ?? newCode();
  const ttl = options.ttl ?? PAIRING_TTL;
  const expiry = AbortSignal.timeout(ttl);
  const deadline = options.cancel ? AbortSignal.any([expiry, options.cancel]) : expiry;
  // The same deadline on the monotonic clock: the trust's transaction compares it.
  const deadlineAt = deadlineIn(ttl);
  const within = bounded(deadline);
  const carrier = await within(
    openRelaySocket(`${options.room.relay}/v1/pairings/${pairingId(code)}/host`, {
      waitOpen: true,
      timeout: ttl,
      signal: deadline,
      // Shown once the relay has accepted the offer: a code it refused is never shown.
      onAccepted: () => options.onCode(code),
    }),
  );
  const socket = await within(serverSide(carrier, identity));
  options.on?.joined?.();
  const stop = () => socket.destroy(new Error("The pairing took too long"));
  deadline.addEventListener("abort", stop, { once: true });
  try {
    const talk = lines(socket, within);
    const fingerprint = peerFingerprint(socket);
    const material = socket.exportKeyingMaterial(32, LABEL, Buffer.alloc(0));
    // Only what the words need crosses before the person's yes: a commitment, then the nonces.
    const mine = randomBytes(NONCE);
    talk.send({ commit: commitment(mine).toString("base64url") });
    const theirs = nonceOf((await talk.next()).nonce);
    talk.send({ nonce: mine.toString("base64url") });
    // The other side's answer is read as soon as it comes, the person's own awaited beside it.
    const said = talk.next();
    said.then((a) => options.on?.theirAnswer?.(a.ok === true), () => {});
    const yes = await within(options.confirm(wordsOf(material, mine, theirs)));
    talk.send({ ok: yes });
    const answer = await said;
    if (!yes || answer.ok !== true) throw new Error(NOT_PAIRED);
    const other = shownName((await talk.next()).name);
    options.on?.theirName?.(other);
    // The point of no return, in one step: inside the trust list's write transaction (which a
    // rotation or a forgetting of the room also takes to change the room's file), the deadline
    // compared, the room read as it is now, then the trust written. No room at that relay: nothing
    // is trusted. The ticket is of that room: a rotation after this step ends it, as it ends all.
    let room: Room;
    try {
      room = await trustDevice(options.identityDir, fingerprint, other, {
        until: deadlineAt,
        alongside: () => {
          const now = readRoomNow(options.identityDir);
          if (!now) throw new Error("this Computer has no room any more");
          if (now.relay !== options.room.relay) throw new Error(`this Computer's room is now at ${now.relay}`);
          return now;
        },
        // A pairing the person left writes nothing: its cancel is looked at in the transaction (A9).
        ...(options.cancel ? { unless: options.cancel } : {}),
      });
    } catch (error) {
      talk.send({ trusted: false });
      throw new Error(error instanceof NotWritten ? TOO_LATE : `This Computer could not trust the other computer (${(error as Error).message}): nothing changed`);
    }
    // From here nothing is undone: the ticket is of the room just read; the window saves last and
    // says whether it kept this Computer. The person's cancel no longer cuts it, only the deadline:
    // the end is said as it is (paired, or trusted without a confirmed save), never «cancelled».
    deadline.removeEventListener("abort", stop);
    expiry.addEventListener("abort", stop, { once: true });
    talk.send({ trusted: true, name: options.propose ?? options.name ?? hostMacName(), room: room.room, ticket: ticket(room, seatOf(room, fingerprint), Date.now() + TICKET_DAYS * 86_400_000) });
    const kept = await lines(socket, bounded(expiry)).next().then(
      (said) => said.kept === true,
      () => undefined,
    );
    return { fingerprint, name: other, kept };
  } finally {
    deadline.removeEventListener("abort", stop);
    expiry.removeEventListener("abort", stop);
    socket.end();
  }
}

/** What a window keeps of the Computer it paired with. */
export interface PairedComputer extends Paired {
  /** The relay it paired through: the one it reaches the room by. */
  relay: string;
  room: string;
  ticket: string;
}

/**
 * The window's side: the code the person typed, the words, the person's answer; then the
 * Computer's word that it trusts this computer, and only then the one save, in the folder of
 * Computers `computers` (computer-file.ts, `saveComputer`: `<its key>.json`, the name the person
 * gave it as `as`, else the one it proposed). It resolves with the file saved; it rejects with
 * what happened: nothing changed, the half-state (HALF_WINDOW and its cause), or not known
 * (UNKNOWN_WINDOW). Nothing is ever undone, and the deadline does not cancel the save.
 */
export async function acceptPairing(options: {
  relay: string;
  code: string;
  identityDir: string;
  /** This Mac's name for the other side, when `propose` is not given. */
  name?: string;
  confirm: Confirm;
  /** The folder of Computers this computer keeps. */
  computers: string;
  /**
   * The data folder `computers` belongs to (`<data>/connect/computers`), when it is known (the app's
   * helper): an open «Dimentica» of the same Computer is finished before the save. Without it, an
   * open one refuses the save (computer-file.ts, `saveComputer`).
   */
  data?: string;
  /** The name the person gives the Computer here. */
  as?: string;
  on?: PairingHooks;
  /** The name this Mac proposes for itself (else `name`, else its host name: app-files.ts `hostMacName`; never its identity's). */
  propose?: string;
  /** Given up by whoever drives it (the app's «Annulla»): ends it wherever it waits, as the deadline does. */
  cancel?: AbortSignal;
}): Promise<PairedComputer & { file: string }> {
  const code = normalizeCode(options.code);
  if (!code) throw new Error(`A code is ${CODE_LENGTH} letters and digits (like ${showCode("4K7Q29MXA3")})`);
  // The name the person gives the Computer, checked by the one rule before anything reaches the relay.
  const as = options.as === undefined ? undefined : computerName(options.as);
  if (options.as !== undefined && !as) throw new Error(`The name given to the Computer (--as) needs to be ${NAME_RULE}: nothing was paired`);
  const relay = relayOrigin(options.relay);
  const identity = await loadIdentity(options.identityDir);
  const deadline = options.cancel ? AbortSignal.any([AbortSignal.timeout(PAIRING_TTL), options.cancel]) : AbortSignal.timeout(PAIRING_TTL);
  const within = bounded(deadline);
  const carrier = await within(openRelaySocket(`${relay}/v1/pairings/${pairingId(code)}/client`, { waitOpen: true, signal: deadline }));
  const socket = await within(clientSide(carrier, identity));
  options.on?.joined?.();
  const stop = () => socket.destroy(new Error("The pairing took too long"));
  deadline.addEventListener("abort", stop, { once: true });
  try {
    const talk = lines(socket, within);
    const fingerprint = peerFingerprint(socket);
    const material = socket.exportKeyingMaterial(32, LABEL, Buffer.alloc(0));
    const first = await talk.next();
    const commit = typeof first.commit === "string" ? Buffer.from(first.commit, "base64url") : Buffer.alloc(0);
    if (commit.length !== 32) throw new Error("The Computer did not commit to its part of the words");
    const mine = randomBytes(NONCE);
    talk.send({ nonce: mine.toString("base64url") });
    const theirs = nonceOf((await talk.next()).nonce);
    if (!timingSafeEqual(commitment(theirs), commit)) throw new Error("The Computer's part of the words is not the one it committed to: nothing was paired");
    // The other side's answer is read as soon as it comes, the person's own awaited beside it.
    const theirAnswer = talk.next();
    theirAnswer.then((a) => options.on?.theirAnswer?.(a.ok === true), () => {});
    const yes = await within(options.confirm(wordsOf(material, theirs, mine)));
    talk.send({ ok: yes });
    const answer = await theirAnswer;
    if (!yes || answer.ok !== true) throw new Error(NOT_PAIRED);
    talk.send({ name: options.propose ?? options.name ?? hostMacName() });
    // The Computer's point of no return is on its side: until its word comes, this side does not know.
    let said: Record<string, unknown>;
    try {
      said = await talk.next();
    } catch (error) {
      throw new Error(`${UNKNOWN_WINDOW} (${(error as Error).message})`);
    }
    if (said.trusted !== true) throw new Error("The Computer could not trust this computer: nothing changed on either side");
    if (typeof said.room !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(said.room) || typeof said.ticket !== "string" || !/^\d{13}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{86}$/.test(said.ticket)) {
      talk.send({ kept: false });
      throw new Error(`${HALF_WINDOW} (the Computer did not say how to reach it)`);
    }
    const computer: PairedComputer = { fingerprint, name: shownName(said.name), relay, room: said.room, ticket: said.ticket };
    options.on?.theirName?.(computer.name);
    // Saved last, in one step; the deadline cancels nothing from here, and nothing is undone.
    let file: string;
    try {
      file = await saveComputer(
        options.computers,
        { name: as ?? computer.name, pin: fingerprint, identity: options.identityDir, relay: { url: relay, room: computer.room, ticket: computer.ticket } },
        options.data !== undefined ? { data: options.data } : {},
      );
    } catch (error) {
      talk.send({ kept: false });
      throw new Error(`${HALF_WINDOW} (${(error as Error).message})`);
    }
    talk.send({ kept: true });
    return { ...computer, file };
  } finally {
    deadline.removeEventListener("abort", stop);
    socket.end();
  }
}

function nonceOf(value: unknown) {
  const nonce = typeof value === "string" ? Buffer.from(value, "base64url") : Buffer.alloc(0);
  if (nonce.length !== NONCE) throw new Error("The other computer did not say its part of the words");
  return nonce;
}

function serverSide(carrier: Duplex, identity: Identity): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const server = createTlsServer({ ...TLS, key: identity.keyPem, cert: identity.certPem, requestCert: true, rejectUnauthorized: false });
    const timer = setTimeout(() => (carrier.destroy(), reject(new Error("The pairing's handshake took too long"))), 15_000);
    server.once("secureConnection", (socket: TLSSocket) => {
      clearTimeout(timer);
      resolve(socket);
    });
    server.once("tlsClientError", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.emit("connection", carrier);
  });
}

async function clientSide(carrier: Duplex, identity: Identity): Promise<TLSSocket> {
  const socket = tlsConnect({ ...TLS, socket: carrier, key: identity.keyPem, cert: identity.certPem, rejectUnauthorized: false, checkServerIdentity: () => undefined });
  const timer = setTimeout(() => socket.destroy(new Error("The pairing's handshake took too long")), 15_000);
  try {
    await once(socket, "secureConnect");
  } finally {
    clearTimeout(timer);
  }
  return socket;
}

function peerFingerprint(socket: TLSSocket) {
  const cert = socket.getPeerX509Certificate();
  if (!cert) throw new Error("The other computer showed no key");
  return fingerprintOf(cert.publicKey);
}

/**
 * One JSON object per line, both ways; every wait bounded by the pairing's deadline. Read on
 * demand (read.ts): `next()` reads the socket when it is called, one line and no further; between
 * calls nothing is read, and what is held is one partial line, in bytes, at most
 * LIMITS.pairingInput (the newline counts). An error is final: after it every read fails.
 * Exported for the test of that.
 */
export function lines(socket: Duplex, within: <T>(work: Promise<T>) => Promise<T>) {
  let failure: Error | undefined;
  const fail = (error: Error) => (failure ??= error);
  // Between reads too: an error is final, never thrown at the process.
  socket.on("error", (error: Error) => void fail(error));
  return {
    send: (value: object) => void socket.write(JSON.stringify(value) + "\n"),
    next: () =>
      within(
        (async () => {
          if (failure) throw failure;
          let line: Buffer;
          try {
            line = await readPiece(socket, "pairingInput", { delimiter: "\n" });
          } catch (error) {
            throw fail(error instanceof TooMuch ? new Error("The other computer said too much") : new Error("The other computer went before the pairing was over"));
          }
          let value: unknown;
          try {
            value = JSON.parse(line.toString("utf8"));
          } catch {
            throw fail(new Error("The other computer said something unreadable"));
          }
          if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(new Error("The other computer said something unreadable"));
          return value as Record<string, unknown>;
        })(),
      ),
  };
}
