import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, timingSafeEqual, X509Certificate, type KeyObject } from "node:crypto";
import { chmod, link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { computerName, NAME_RULE, shownName } from "../../contracts/src/computers";
import { join } from "node:path";
import { bits, explicit, integer, NO_EXPIRY, oid, sequence, set, time, utf8 } from "./asn1";
import { posixPermissions, restrictToUser } from "../../shared/src/platform-fs";

/**
 * A Connect identity: a key pair and the self-signed certificate TLS presents it with. The
 * other side pins its fingerprint; nothing else of the certificate is trusted or checked.
 */
export interface Identity {
  createdAt: number;
  key: KeyObject;
  keyPem: string;
  certPem: string;
  fingerprint: string;
}

export const IDENTITY_FILE = "connect-identity.json";
const ED25519 = "1.3.101.112";
const COMMON_NAME = "2.5.4.3";

/** base64url(SHA-256(SubjectPublicKeyInfo DER)): what the other side pins. */
export function fingerprintOf(publicKey: KeyObject) {
  return createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("base64url");
}

/** A fingerprint as written: 32 bytes in base64url, no padding. */
export function isFingerprint(text: unknown): text is string {
  return typeof text === "string" && /^[A-Za-z0-9_-]{43}$/.test(text);
}

/**
 * A fingerprint in its one spelling, or none. 32 bytes take 43 base64url characters whose last
 * one carries 2 bits that are ignored: four spellings name one key, and a removal given in
 * another spelling than the addition would miss it. Each fingerprint that comes in is made this.
 */
export function canonicalFingerprint(text: unknown): string | undefined {
  if (!isFingerprint(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  return bytes.length === 32 ? bytes.toString("base64url") : undefined;
}

/** A file or folder Connect will not rest on: someone else's, or one others can change. */
export class UnsafePermissions extends Error {}

/**
 * As ssh does: what an identity or a trust rests on is the owner's alone. `mask` is what others
 * may not have: 0o077 for a key (no one else reads it), 0o022 for a list (no one else writes it).
 */
export async function assertPrivate(path: string, mask: number, what: string) {
  const stats = await stat(path);
  // Windows: no POSIX owner or bits to read (every stat says uid 0, the bits come from the read-only
  // attribute); what is private there is so by its access list (privateDir, platform-fs.ts).
  if (typeof process.getuid !== "function" || !posixPermissions()) return;
  if (stats.uid !== process.getuid())
    throw new UnsafePermissions(`Cadrega Connect: ${what} ${path} is not yours, so it is not used (wrong permissions)`);
  if (stats.mode & mask) {
    const wanted = (stats.mode & 0o777 & ~mask).toString(8);
    throw new UnsafePermissions(`Cadrega Connect: ${what} ${path} has permissions ${(stats.mode & 0o777).toString(8)}, so it is not used: chmod ${wanted} it`);
  }
}

/** Constant-time: a pin compared byte by byte would tell how much of it a forger got right. */
export function sameFingerprint(a: string, b: string) {
  const x = Buffer.from(a, "base64url"), y = Buffer.from(b, "base64url");
  return x.length === 32 && y.length === 32 && timingSafeEqual(x, y);
}

/**
 * An X.509 v3 certificate for `publicKey`, issued by and to `Cadrega Connect`, signed with
 * Ed25519. No computer's name in it: a client sends its certificate before it can check the
 * host's key, and anyone who connects to a host sees the host's. Nor is a name read from the
 * identity's file: this Mac's name comes from one place, read when it is said (app-files.ts
 * `thisMacName`).
 */
export function selfSignedCertificate(privateKey: KeyObject, publicKey: KeyObject, now = new Date()) {
  const algorithm = sequence(oid(ED25519));
  const subject = sequence(set(sequence(oid(COMMON_NAME), utf8("Cadrega Connect"))));
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40; // positive, and sixteen bytes long
  const tbs = sequence(
    explicit(0, integer(2)),
    integer(serial),
    algorithm,
    subject,
    sequence(time(now), NO_EXPIRY),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
  );
  return sequence(tbs, algorithm, bits(sign(null, tbs, privateKey)));
}

const pem = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/.{64}/g, "$&\n").replace(/\n?$/, "\n")}-----END CERTIFICATE-----\n`;

function fromStored(stored: unknown): Identity {
  const s = stored as Partial<{ createdAt: number; key: string; cert: string }> | null;
  if (!s || typeof s.createdAt !== "number" || typeof s.key !== "string" || typeof s.cert !== "string")
    throw new Error("The Connect identity file is not readable");
  const key = createPrivateKey(s.key);
  const cert = new X509Certificate(s.cert);
  if (key.asymmetricKeyType !== "ed25519" || !cert.checkPrivateKey(key)) throw new Error("The Connect identity's key does not match its certificate");
  return { createdAt: s.createdAt, key, keyPem: s.key, certPem: s.cert, fingerprint: fingerprintOf(cert.publicKey) };
}

/** Makes `dir` the owner's alone (Windows: its access list, best effort; platform-fs.ts). */
export async function privateDir(dir: string) {
  const made = await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  if (made !== undefined) await restrictToUser(dir, { folder: true });
}

/** Writes a file whole or not at all: a reader never sees half of it. */
export async function writeAtomic(path: string, text: string) {
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readIdentity(dir: string) {
  const path = join(dir, IDENTITY_FILE);
  // Missing first: a folder with no identity yet is made private when one is made in it.
  const text = await readFile(path, "utf8");
  await assertPrivate(dir, 0o077, "the Connect identity's folder");
  await assertPrivate(path, 0o077, "the Connect identity");
  return fromStored(JSON.parse(text));
}

/**
 * The identity stored in `dir`, made there the first time. Made with a hard link that fails
 * if the file is there: two processes starting at once both end up with the one on disk.
 *
 * Its file still carries a `name` (`legacyName`, this Mac's host name by default), written for a
 * build before this one, which reads it and refuses a file without it; nothing here reads it. An
 * identity made before keeps the name it had («this computer», the old default): the key, and so its
 * fingerprint that the other side pins, never changes for a name.
 */
export async function loadIdentity(dir: string, legacyName = shownName(hostname().replace(/\.local$/, ""))): Promise<Identity> {
  try {
    return await readIdentity(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const name = computerName(legacyName);
  if (!name) throw new Error(`A computer's name needs to be ${NAME_RULE}`);
  await privateDir(dir);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const stored = {
    name,
    createdAt: Date.now(),
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: pem(selfSignedCertificate(privateKey, publicKey)),
  };
  const path = join(dir, IDENTITY_FILE);
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(stored, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await link(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  return readIdentity(dir);
}
