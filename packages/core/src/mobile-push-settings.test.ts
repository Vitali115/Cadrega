import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MOBILE_PUSH_CATEGORIES, mobilePushDeviceSchema } from "@cadrega/contracts";
import { identityDir } from "../../connect/src/app-files";
import { TRUST_FILE, forgetDevice, trustDevice } from "../../connect/src/trust";
import { MobilePushSettingsStore, publicDevice } from "./mobile-push-settings";

const peerPin = Buffer.alloc(32, 1).toString("base64url");
const selfPin = Buffer.alloc(32, 2).toString("base64url");
const installationId = Buffer.alloc(16, 3).toString("base64url");
const link = Buffer.alloc(16, 4).toString("base64url");
let root: string, dir: string, file: string;
let store: MobilePushSettingsStore;
const defaults = { enabled: false, v: 1, categories: Object.fromEntries(MOBILE_PUSH_CATEGORIES.map(k => [k, false])) };
const on = { enabled: true, categories: { approval: true } };
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mobile-policy-"));
  dir = identityDir(root);
  file = join(root, "mobile-push-settings.json");
  store = new MobilePushSettingsStore(root);
  await trustDevice(dir, peerPin, "iPhone");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function input() {
  const { trust } = await store.snapshot();
  return { peerPin, selfPin, installationId, link, trustAddedAt: trust.get(peerPin)!,
    state: "verified" as const, hostRevision: 7, env: "development" as const, validUntilMs: 200 };
}

it("creates a private atomic file with nine explicit opt-outs and no notification ledger or secrets", async () => {
  const row = await store.register(await input(), 0);
  expect(row.settings).toEqual(defaults);
  expect(Object.keys(row.settings.categories)).toHaveLength(9);
  expect(mobilePushDeviceSchema.parse(publicDevice(row))).toEqual(publicDevice(row));
  await store.record(row, { code: "accepted", at: 120 });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await readdir(root)).sort()).toEqual(["connect", "mobile-push-settings.json"]);
  const text = await readFile(file, "utf8");
  expect(text).not.toMatch(/"(tokenHex|key|nonce|box|challenge|window|clientId|topic|conversationId)"/);
  expect(JSON.parse(text).devices).toEqual([{ ...row, lastOutcome: { code: "accepted", at: 120 } }]);
  await expect(store.register({ ...await input(), ...{ key: "secret" } }, row.revision)).rejects.toMatchObject({ code: "unavailable" });
  expect(await readFile(file, "utf8")).toBe(text);
});

it("serializes concurrent desktop changes with CAS and rejects unknown categories", async () => {
  const first = await store.register(await input(), 0);
  const patches = await Promise.allSettled([on, { enabled: true }].map(p => store.configure(installationId, first.revision, p, 100)));
  expect(patches[0]).toMatchObject({ status: "fulfilled", value: { revision: 2, settings: on } });
  expect(patches[1]).toMatchObject({ status: "rejected", reason: { code: "stale" } });
  const result = await store.configure(installationId, 2, { categories: { question: true } }, 101);
  expect(result.settings.categories).toEqual({ ...defaults.categories, question: true, approval: true });
  await expect(store.configure(installationId, 3, { categories: { ...{ alien: true }, question: false } }, 102)).rejects.toThrow();
  expect((await new MobilePushSettingsStore(root).snapshot()).devices).toEqual([result]);
});

it("never inherits choices after rotation, removal, or re-pairing with the same keys", async () => {
  const registration = await input();
  await store.register(registration, 0);
  const saved = await store.configure(installationId, 1, on, 100);
  expect(await store.register(registration, saved.revision, true)).toEqual(saved);
  const rotated = await store.register({ ...registration, hostRevision: 8, link: installationId }, saved.revision, true);
  expect(rotated.settings).toEqual(defaults);
  await store.record(saved, { code: "invalid-registration", at: 115 });
  expect((await store.snapshot()).devices).toEqual([rotated]);
  await store.remove(installationId, rotated.revision);
  const newStore = new MobilePushSettingsStore(root);
  const again = await newStore.register(registration, 0);
  expect(again.revision).toBeGreaterThan(rotated.revision);
  expect(again.settings).toEqual(defaults);
  await newStore.configure(installationId, again.revision, on, 100);
  await forgetDevice(dir, peerPin);
  await trustDevice(dir, peerPin, "iPhone nuovo");
  expect((await newStore.snapshot()).devices).toEqual([]);
  await expect(newStore.register(registration, 0)).rejects.toMatchObject({ code: "forbidden" });
  expect((await newStore.register(await input(), 0)).settings).toEqual(defaults);
});

it("refuses a pending or expired opt-in, and clears all choices on invalidation", async () => {
  const base = await input();
  const pending = await store.register({ ...base, state: "pending" }, 0);
  await expect(store.configure(installationId, pending.revision, on, 101)).rejects.toMatchObject({ code: "disabled" });
  const verified = await store.register(base, pending.revision);
  await expect(store.configure(installationId, verified.revision, on, 200)).rejects.toMatchObject({ code: "disabled" });
  const changed = await store.configure(installationId, verified.revision, on, 199);
  await store.record(changed, { code: "invalid-registration", at: 199 });
  expect((await store.snapshot()).devices[0]).toMatchObject({ state: "disabled", settings: defaults });
});

it.each(["policy", "trust", "permissions"])("fails closed on unreadable %s without replacing the file", async fault => {
  await store.register(await input(), 0);
  if (fault === "trust") await writeFile(join(dir, TRUST_FILE), "broken database");
  else if (fault === "permissions") await chmod(file, 0o644);
  else await writeFile(file, "{broken");
  const before = await readFile(file, "utf8");
  await expect(store.snapshot()).rejects.toMatchObject({ code: "unavailable" });
  await expect(store.configure(installationId, 1, on, 100)).rejects.toMatchObject({ code: "unavailable" });
  expect(await readFile(file, "utf8")).toBe(before);
});
