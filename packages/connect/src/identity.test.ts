import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { integer, time } from "./asn1";
import { fingerprintOf, IDENTITY_FILE, isFingerprint, loadIdentity, readIdentity, sameFingerprint } from "./identity";
import { forgetDevice, readTrust, TRUST_FILE, trustDevice } from "./trust";

const dirs: string[] = [];
const scratch = async () => {
  const dir = await mkdtemp(join(tmpdir(), "connect-id-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("identity", () => {
  it("opens an identity with an old name and never writes an invalid new name", async () => {
    const root = await scratch();
    const dir = join(root, "existing");
    const identity = await loadIdentity(dir, "Studio");
    const file = join(dir, IDENTITY_FILE);
    const saved = JSON.parse(await readFile(file, "utf8"));
    for (const name of ["A".repeat(65), "Mac\u202emini"]) {
      await writeFile(file, JSON.stringify({ ...saved, name }));
      expect(await loadIdentity(dir)).toMatchObject({ fingerprint: identity.fingerprint });
      expect(JSON.parse(await readFile(file, "utf8")).name).toBe(name);
      await expect(loadIdentity(join(root, "new"), name)).rejects.toThrow(/name/);
    }
  });

  it("is a self-signed X.509 v3 Ed25519 certificate that Node parses and verifies", async () => {
    const identity = await loadIdentity(join(await scratch(), "id"), "Studio");
    const cert = new X509Certificate(identity.certPem);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.checkPrivateKey(identity.key)).toBe(true);
    expect(cert.publicKey.asymmetricKeyType).toBe("ed25519");
    // No computer's name travels in a certificate.
    expect(cert.subject).toBe("CN=Cadrega Connect");
    expect(cert.issuer).toBe(cert.subject);
    expect(new Date(cert.validTo).getUTCFullYear()).toBe(9999);
    expect(Math.abs(new Date(cert.validFrom).getTime() - Date.now())).toBeLessThan(5 * 60_000);
    // Positive and sixteen bytes: the top bit clear, the next one set.
    expect(cert.serialNumber).toMatch(/^[4-7][0-9A-F]{31}$/);
    // Version v3: [0] EXPLICIT INTEGER 2 opens the TBSCertificate.
    expect(cert.raw.includes(Buffer.from([0xa0, 0x03, 0x02, 0x01, 0x02]))).toBe(true);
    expect(isFingerprint(identity.fingerprint)).toBe(true);
    expect(identity.fingerprint).toBe(fingerprintOf(cert.publicKey));
  });

  it("keeps its fingerprint across reloads, in a folder and a file that are the owner's alone", async () => {
    const dir = join(await scratch(), "id");
    const first = await loadIdentity(dir, "A");
    const again = await loadIdentity(dir, "another name");
    const read = await readIdentity(dir);
    expect(again.fingerprint).toBe(first.fingerprint);
    expect(read.fingerprint).toBe(first.fingerprint);
    // Its name is no part of it any more (app-files.ts `thisMacName`): the file keeps the first one
    // given, for a build before this one that reads it, and nothing here reads it.
    expect(again).not.toHaveProperty("name");
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, IDENTITY_FILE))).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(await readFile(join(dir, IDENTITY_FILE), "utf8"));
    expect(stored.key).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect(stored.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(typeof stored.createdAt).toBe("number");
    expect(stored.name).toBe("A");
  });

  it("reads an identity whose file has no name, and one of before that says «this computer», keeping its key", async () => {
    const dir = join(await scratch(), "id");
    const made = await loadIdentity(dir, "this computer");
    const file = join(dir, IDENTITY_FILE);
    const before = await readFile(file, "utf8");
    expect(JSON.parse(before).name).toBe("this computer");
    expect((await readIdentity(dir)).fingerprint).toBe(made.fingerprint);
    // Nothing rewrites it: the bytes, and so the key the other side pins, stay.
    expect(await readFile(file, "utf8")).toBe(before);
    const { name: _name, ...nameless } = JSON.parse(before);
    await writeFile(file, JSON.stringify(nameless), { mode: 0o600 });
    expect((await readIdentity(dir)).fingerprint).toBe(made.fingerprint);
  });

  it("ends up as one identity when several processes make it at once", async () => {
    const dir = join(await scratch(), "id");
    const made = await Promise.all(Array.from({ length: 6 }, () => loadIdentity(dir)));
    expect(new Set(made.map((identity) => identity.fingerprint)).size).toBe(1);
  });

  it("refuses a file whose key is not its certificate's", async () => {
    const a = join(await scratch(), "a"), b = join(await scratch(), "b");
    await loadIdentity(a);
    await loadIdentity(b);
    const one = JSON.parse(await readFile(join(a, IDENTITY_FILE), "utf8"));
    const two = JSON.parse(await readFile(join(b, IDENTITY_FILE), "utf8"));
    await writeFile(join(a, IDENTITY_FILE), JSON.stringify({ ...one, cert: two.cert }));
    await expect(readIdentity(a)).rejects.toThrow(/does not match/);
  });

  it("compares fingerprints whole", () => {
    const a = Buffer.alloc(32, 1).toString("base64url"), b = Buffer.alloc(32, 2).toString("base64url");
    expect(sameFingerprint(a, a)).toBe(true);
    expect(sameFingerprint(a, b)).toBe(false);
    expect(sameFingerprint(a, a.slice(0, 20))).toBe(false);
    expect(isFingerprint(a.slice(1))).toBe(false);
  });
});

describe("asn1", () => {
  it("encodes integers minimally and positive", () => {
    expect(integer(0)).toEqual(Buffer.from([2, 1, 0]));
    expect(integer(2)).toEqual(Buffer.from([2, 1, 2]));
    expect(integer(Buffer.from([0x80]))).toEqual(Buffer.from([2, 2, 0, 0x80]));
    expect(integer(Buffer.from([0, 0, 0x7f]))).toEqual(Buffer.from([2, 1, 0x7f]));
  });
  it("writes UTCTime through 2049 and GeneralizedTime from 2050", () => {
    expect(time(new Date(Date.UTC(2049, 11, 31, 23, 59, 59))).toString("latin1")).toBe("\x17\x0d491231235959Z");
    expect(time(new Date(Date.UTC(2050, 0, 1, 0, 0, 0))).toString("latin1")).toBe("\x18\x0f20500101000000Z");
  });
});

describe("trust list", () => {
  const fp = (n: number) => Buffer.alloc(32, n).toString("base64url");
  it("adds, renames and removes computers", async () => {
    const dir = await scratch();
    expect(await readTrust(dir)).toEqual([]);
    await trustDevice(dir, fp(1), "Laptop");
    await trustDevice(dir, fp(2), "Desk");
    await trustDevice(dir, fp(1), "Laptop (new name)");
    expect((await readTrust(dir)).map((d) => [d.fingerprint, d.name])).toEqual([
      [fp(2), "Desk"],
      [fp(1), "Laptop (new name)"],
    ]);
    expect((await stat(join(dir, TRUST_FILE))).mode & 0o777).toBe(0o600);
    expect(await forgetDevice(dir, fp(2))).toBe(true);
    expect(await forgetDevice(dir, fp(2))).toBe(false);
    expect((await readTrust(dir)).map((d) => d.name)).toEqual(["Laptop (new name)"]);
  });
  it("refuses what is not a fingerprint, and a list it cannot read", async () => {
    const dir = await scratch();
    await expect(trustDevice(dir, "short", "x")).rejects.toThrow();
    await writeFile(join(dir, TRUST_FILE), '[{"fingerprint":"x"}]');
    await expect(readTrust(dir)).rejects.toThrow(/not readable/);
  });
});
