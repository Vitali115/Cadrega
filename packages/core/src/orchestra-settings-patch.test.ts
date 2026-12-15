// Orchestra's settings by patches (Sol's second review, 18 November 2026): the core applies what
// a page changed to what the file holds, one write at a time for the file, and answers with the
// whole settings, a revision and the run it counts in. The old whole-object command keeps
// working, in the same order.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ORCHESTRA_SIZES, applyOrchestraPatch, orchestraSettingsPatchSchema, orchestraSettingsSchema, type OrchestraSettings } from "@cadrega/contracts";
import { notificationSettingsSchema, notificationLedgerSchema } from "@cadrega/contracts";
import { Engine } from "./engine";
import { jsonFile } from "./json-file";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-patch-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
/** The person's settings, far from the defaults. */
const SAVED = orchestraSettingsSchema.parse({
  enabled: true,
  ...ORCHESTRA_SIZES.large,
  size: "large",
  budget: 40,
  providers: ["claude", "codex"],
  accountsAllowed: { "claude:private": false },
  stallMinutes: 25,
});
const onDisk = async (dir: string) => JSON.parse(await readFile(join(dir, "orchestra.json"), "utf8")) as OrchestraSettings;
async function file(seed: OrchestraSettings | null = SAVED) {
  const dir = await folder();
  if (seed) await writeFile(join(dir, "orchestra.json"), JSON.stringify(seed));
  return { dir, file: jsonFile(dir, "orchestra", orchestraSettingsSchema) };
}
const patch = (f: ReturnType<typeof jsonFile<OrchestraSettings>>, p: Parameters<typeof applyOrchestraPatch>[1]) =>
  f.update((current) => applyOrchestraPatch(orchestraSettingsSchema.parse(current ?? {}), orchestraSettingsPatchSchema.parse(p)));

async function engine(dir: string) {
  const db = new Database(join(dir, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((method) => [
      method,
      async (...args: unknown[]) => (db as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args),
    ]),
  ) as AsyncPersistence;
  const e = new Engine(storage, {}, {
    defaultCwd: dir,
    botsRoot: join(dir, "bots"),
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    notificationSettings: jsonFile(dir, "notifications", notificationSettingsSchema),
    notificationLedger: jsonFile(dir, "notifications-ledger", notificationLedgerSchema),
    orchestraSettings: jsonFile(dir, "orchestra", orchestraSettingsSchema),
  });
  await e.init();
  cleanup.push(async () => {
    await e.close();
    db.close();
  });
  return e;
}

describe("a patch, applied by the core to what the file holds", () => {
  it("keeps two patches to different fields, asked at once", async () => {
    const { dir, file: f } = await file();
    await Promise.all([patch(f, { budget: 15 }), patch(f, { shown: true })]);
    expect(await onDisk(dir)).toEqual({ ...SAVED, budget: 15, shown: true });
  });

  it("ends a field on the last patch asked for it", async () => {
    const { dir, file: f } = await file();
    await Promise.all([patch(f, { budget: 15 }), patch(f, { budget: 25 }), patch(f, { budget: 50 })]);
    expect((await onDisk(dir)).budget).toBe(50);
  });

  it("merges two keys of one map from two patches, and keeps the key already saved", async () => {
    const { dir, file: f } = await file();
    await Promise.all([patch(f, { accountsAllowed: { "codex:work": true } }), patch(f, { accountsAllowed: { "claude:key": true } })]);
    expect((await onDisk(dir)).accountsAllowed).toEqual({ "claude:private": false, "codex:work": true, "claude:key": true });
  });

  it("applies a patch asked while another is being written after it, on what that one wrote", async () => {
    const { dir, file: f } = await file();
    const first = patch(f, { parallel: 12 });
    // Asked before the first has written: it waits its turn, then reads what the first left.
    const second = patch(f, { depth: 5 });
    const [a, b] = await Promise.all([first, second]);
    expect(b.revision).toBeGreaterThan(a.revision);
    expect(a.value).toMatchObject({ parallel: 12, depth: 3, size: "custom" });
    expect(b.value).toMatchObject({ parallel: 12, depth: 5, size: "custom" });
    expect(await onDisk(dir)).toEqual(b.value);
  });

  it("does not overwrite a file it cannot read: the patch fails, the bytes stay, a copy is kept beside", async () => {
    const { dir, file: f } = await file(null);
    // A newer build's value this one does not know.
    const newer = JSON.stringify({ ...SAVED, answers: "council" });
    await writeFile(join(dir, "orchestra.json"), newer);
    await expect(patch(f, { budget: 15 })).rejects.toThrow();
    expect(await readFile(join(dir, "orchestra.json"), "utf8")).toBe(newer);
    const kept = (await readdir(dir)).filter((name) => name.startsWith("orchestra.unreadable-"));
    expect(kept).toHaveLength(1);
    expect(await readFile(join(dir, kept[0]!), "utf8")).toBe(newer);
  });

  it("starts from the defaults where there is no file yet, and writes only what was patched over them", async () => {
    const { dir, file: f } = await file(null);
    await patch(f, { enabled: true });
    expect(await onDisk(dir)).toEqual(orchestraSettingsSchema.parse({ enabled: true }));
  });

  it("orders the old whole save with the patches, and answers reads with the revision of the last write", async () => {
    const { dir, file: f } = await file();
    const start = (await f.read()).revision;
    const a = patch(f, { budget: 15 });
    const whole = f.save({ ...SAVED, shown: true });
    const b = patch(f, { stallMinutes: 0 });
    await Promise.all([a, whole, b]);
    // The whole save replaced what the first patch wrote; the patch after it went onto it.
    expect(await onDisk(dir)).toEqual({ ...SAVED, shown: true, stallMinutes: 0 });
    const read = await f.read();
    expect(read.revision).toBe(start + 3);
    expect(read.value).toEqual(await onDisk(dir));
  });
});

describe("revisions within a run of the core", () => {
  it("count from 0 under a run made when the file is opened; a restart is a new run; the clock plays no part", async () => {
    const { file: f, dir } = await file();
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const first = await f.read();
      expect(first.revision).toBe(0);
      const a = await patch(f, { budget: 15 });
      expect(a).toMatchObject({ revision: 1, run: first.run });
      // The core starts again with its clock set back: a new run, counted from 0 again.
      clock.mockReturnValue(9_000);
      const again = jsonFile(dir, "orchestra", orchestraSettingsSchema);
      const read = await again.read();
      expect(read.run).not.toBe(first.run);
      expect(read.revision).toBe(0);
      expect((await patch(again, { shown: true })).revision).toBe(1);
      expect(await onDisk(dir)).toMatchObject({ budget: 15, shown: true });
    } finally {
      clock.mockRestore();
    }
  });
});

describe("the patch's own rules", () => {
  it("has no defaults: a patch names only what it names", () => {
    expect(orchestraSettingsPatchSchema.parse({})).toEqual({});
    expect(orchestraSettingsPatchSchema.parse({ budget: 15 })).toEqual({ budget: 15 });
    expect(() => orchestraSettingsPatchSchema.parse({ budget: -1 })).toThrow();
    expect(() => orchestraSettingsPatchSchema.parse({ parallel: 33 })).toThrow();
  });

  it("switches providers on the saved list: all on is every provider again, and the last one stays", () => {
    const known = ["claude", "codex", "grok", "meta", "antigravity"];
    const all = orchestraSettingsSchema.parse({});
    const noGrok = applyOrchestraPatch(all, { providers: { set: { grok: false }, known } });
    expect(noGrok.providers).toEqual(["claude", "codex", "meta", "antigravity"]);
    expect(applyOrchestraPatch(noGrok, { providers: { set: { grok: true }, known } }).providers).toEqual([]);
    const onlyCodex = orchestraSettingsSchema.parse({ providers: ["codex"] });
    expect(applyOrchestraPatch(onlyCodex, { providers: { set: { codex: false }, known } }).providers).toEqual(["codex"]);
    // Two windows, two providers: both switches stay.
    const one = applyOrchestraPatch(all, { providers: { set: { grok: false }, known } });
    expect(applyOrchestraPatch(one, { providers: { set: { meta: false }, known } }).providers).toEqual(["claude", "codex", "antigravity"]);
  });

  it("gives the numbers their size, a tile's or custom", () => {
    expect(applyOrchestraPatch(SAVED, { parallel: 7 }).size).toBe("custom");
    expect(applyOrchestraPatch(applyOrchestraPatch(SAVED, { parallel: 7 }), { parallel: 8 }).size).toBe("large");
    expect(applyOrchestraPatch(SAVED, { size: "max", ...ORCHESTRA_SIZES.max }).size).toBe("max");
    expect(applyOrchestraPatch(SAVED, { budget: 5 }).size).toBe("large");
  });
});

describe("the commands", () => {
  it("serve patches from two clients, each keeping theirs, and answer with the settings and a revision", async () => {
    const dir = await folder();
    await writeFile(join(dir, "orchestra.json"), JSON.stringify(SAVED));
    const e = await engine(dir);
    const before = (await e.request({ method: "orchestra.settings.read" })) as { settings: OrchestraSettings; revision: number; run: string };
    expect(before.settings).toEqual(SAVED);
    expect(before.run).toEqual(expect.any(String));
    // Two windows, each sending only what its person changed.
    const [a, b] = (await Promise.all([
      e.request({ method: "orchestra.settings.patch", patch: { budget: 15 } }),
      e.request({ method: "orchestra.settings.patch", patch: { accountsAllowed: { "codex:work": true } } }),
    ])) as { settings: OrchestraSettings; revision: number; run: string }[];
    expect([a!.run, b!.run]).toEqual([before.run, before.run]);
    expect(a!.revision).toBeGreaterThan(before.revision);
    expect(b!.revision).toBeGreaterThan(a!.revision);
    expect(b!.settings).toEqual({ ...SAVED, budget: 15, accountsAllowed: { "claude:private": false, "codex:work": true } });
    expect(await onDisk(dir)).toEqual(b!.settings);
  });

  it("keep the old commands as they were: an older page's get and whole save, the shell's get", async () => {
    const dir = await folder();
    await writeFile(join(dir, "orchestra.json"), JSON.stringify(SAVED));
    const e = await engine(dir);
    expect(await e.request({ method: "orchestra.settings.get" })).toEqual(SAVED);
    expect(await e.request({ method: "orchestra.settings.save", settings: { ...SAVED, budget: 99 } })).toEqual({ saved: true });
    expect((await onDisk(dir)).budget).toBe(99);
    // A patch after it goes onto what it saved.
    await e.request({ method: "orchestra.settings.patch", patch: { shown: true } });
    expect(await onDisk(dir)).toEqual({ ...SAVED, budget: 99, shown: true });
  });

  it("refuse a patch that is not one, and write nothing", async () => {
    const dir = await folder();
    await writeFile(join(dir, "orchestra.json"), JSON.stringify(SAVED));
    const e = await engine(dir);
    await expect(e.request({ method: "orchestra.settings.patch", patch: { budget: -5 } } as never)).rejects.toThrow();
    expect(await onDisk(dir)).toEqual(SAVED);
  });
});

it("shares notification patches and atomic provider-version claims through the core", async () => {
  const dir = await folder();
  const e = await engine(dir);
  const a = vi.fn(), b = vi.fn();
  e.listeners.add(a);
  e.listeners.add(b);
  await Promise.all([
    e.request({ method: "notifications.settings.patch", patch: { categories: { ask: false } } }),
    e.request({ method: "notifications.settings.patch", patch: { duration: "long" } }),
  ]);
  expect(await e.request({ method: "notifications.settings.read" })).toMatchObject({
    settings: { categories: { ask: false }, duration: "long" }, revision: 2,
  });
  for (const listener of [a, b]) expect(listener).toHaveBeenCalledWith({ type: "notifications.settings.changed" });
  const claim = (consumer: string) => e.request({ method: "notifications.claim", consumer, key: "update:codex", occurrence: "2.0" });
  const answers = await Promise.all([claim(crypto.randomUUID()), claim(crypto.randomUUID())]);
  expect(answers).toEqual(expect.arrayContaining([expect.objectContaining({ granted: true }), expect.objectContaining({ granted: false })]));
});
