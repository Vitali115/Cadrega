import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { commandLine: { hasSwitch: () => false } }, safeStorage: {} }));
const hook = vi.hoisted(() => ({ rename: undefined as undefined | ((from: string, to: string) => Promise<void>) }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: (from: string, to: string) => hook.rename?.(from, to) ?? fs.rename(from, to) };
});
import { DRAFTS_FILE, draftsStore, durableWrite } from "./drafts-store";

/**
 * GPT-6.2 Sol's confirmation probes on 6306d6ea (`p5-arbitro-lettura.md`, «Conferma»), copied into this
 * branch. Version 4.1 of the cut (`p5-pagine-taglio.md`) rewrote two of them and changed the contract of
 * a third; each says how. Glue throughout: a save names the key's clear number (0: nothing emptied
 * yet), a begin names no step, a reset names the unavailability it saw (`reset(seen)`).
 */

const dirs: string[] = [];
afterEach(async () => {
  hook.rename = undefined;
  for (const dir of dirs.splice(0)) await rm(dir, { force: true, recursive: true });
});
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const sealer = { available: async () => true, seal: async (p: string) => Buffer.from(p), open: async (b: Buffer) => b.toString() };
const draft = (text: string) => ({ text, files: [] });
const content = (text: string) => ({ text, attachments: [], cwd: "/project", mode: "next_turn" });
const grant = () => crypto.randomUUID();
const storeAt = (dir: string, options: Parameters<typeof draftsStore>[4] = {}) => draftsStore(dir, sealer, () => {}, () => false, options);
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-arbiter-confirm-"));
  dirs.push(dir);
  return dir;
}

// Rewritten to version 4 (no owner of a draft), then 4.1: the dead document's save, taken after its
// document went, is refused (it never lands at all). Version 4.3: the rival, which no longer holds the
// drafts, sends as another page does: its begin makes the attempt with its own content and leaves the
// stored draft (its own earlier save, made while it held them) as it is. Version 5 (one actor): B, which
// no longer holds the drafts, is refused; nothing of either document lands.
it("a queued save from a closed document never lands; a document that does not hold the drafts cannot begin either", async () => {
  const dir = await folder();
  const entered = gate(), resume = gate();
  let pause = false;
  const store = storeAt(dir, {
    write: async (file, data) => {
      if (pause) { pause = false; entered.release(); await resume.promise; }
      await durableWrite(file, data);
    },
  });
  await store.load("B");
  await store.save("new", draft("B's text"), 0, "B", 1);
  await store.load("A");
  pause = true;
  const blocker = store.save("other", draft("queued write"), 0);
  await entered.promise;
  const stale = store.save("new", draft("A's text"), 0, "A", 1);
  store.pageGone("A");
  // B no longer holds the drafts (A read them after it).
  const start = store.begin("new", grant(), "B", content("B's text"));
  resume.release();
  await blocker;
  const oldSave = await stale;
  const taken = await start;
  expect(taken).toEqual({ refused: "notHolder" });
  expect(oldSave).toMatchObject({ failed: true });
  const reopened = storeAt(dir);
  const loaded = await reopened.load("A-reloaded");
  expect(loaded.state === "open" && loaded.drafts.new, "the dead document's text never landed").toEqual(draft("B's text"));
  expect(reopened.read().attempts.new).toBeUndefined();
});

// Rewritten to version 4.2: the numbering orders a document's SAVES only; a begin carries no number and
// is governed by its grant. The page cannot save while its begin's round trip holds the key (the lock),
// so «a begin numbered before a newer save of its own document» cannot be made; a begin taken after a
// save empties the draft, as every begin does, and its own content is the attempt.
it("a begin is governed by its grant, never by a save's number: taken after a newer save, it empties the draft as every begin does", async () => {
  const dir = await folder();
  const store = storeAt(dir);
  await store.load("A");
  await store.save("new", draft("newer text"), 0, "A", 3);
  const begun = await store.begin("new", grant(), "A", content("older text"));
  expect(begun).toMatchObject({ yours: true });
  const reopened = storeAt(dir);
  const loaded = await reopened.load("A-reloaded");
  expect(loaded.state === "open" && loaded.drafts.new).toBeUndefined();
  expect(reopened.read().attempts.new?.attempt.content).toEqual(content("older text"));
});

it("RED a delayed second reset cannot move a new live attempt or erase its sender", async () => {
  const dir = await folder();
  await writeFile(join(dir, DRAFTS_FILE), "unopenable");
  const store = storeAt(dir, { now: () => 42 });
  expect(await store.load("A")).toMatchObject({ state: "unavailable", reason: "unopenable" });
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const entered = gate(), resume = gate();
  let resets = 0;
  hook.rename = async (from, to) => {
    if (to.includes("messe-da-parte") && ++resets === 2) { entered.release(); await resume.promise; }
    await actual.rename(from, to);
  };
  const seen = store.read();
  const first = store.reset({ reason: seen.reason, incarnation: seen.incarnation });
  const second = store.reset({ reason: seen.reason, incarnation: seen.incarnation });
  await Promise.race([entered.promise, second]);
  expect(await first).toEqual({ ok: true });
  const id = grant();
  const taken = await store.begin("new", id, "A", content("a new attempt"));
  expect(taken).toMatchObject({ yours: true });
  resume.release();
  expect(await second).toEqual({ refused: "notUnavailable" });
  expect(store.read().attempts.new?.sending).toBe(true);
  const reopened = storeAt(dir);
  await reopened.load();
  expect({ snapshot: reopened.read(), backup: await readFile(join(dir, "bozze-messe-da-parte-42.json"), "utf8") })
    .toMatchObject({ snapshot: { state: "open", attempts: { new: { attempt: { content: content("a new attempt") } } } }, backup: "unopenable" });
});

// The contract changed by version 4 (point 6): a write already inside the writer at the deadline is
// INDETERMINATE, not «writes nothing». Rewritten to: the old process stays closed (every transition and
// a reset refused), and after a restart the durable state is recovered as it is (here the attempt
// landed: held with no sender, nothing of it ever dispatched).
it("a disk writer already entered at the deadline: the old process stays closed, a restart recovers what is durable", async () => {
  const dir = await folder();
  const resume = gate(), written = gate();
  const store = storeAt(dir, {
    within: 20,
    write: async (file, data) => { await resume.promise; await durableWrite(file, data); written.release(); },
  });
  await store.load("A");
  expect(await store.begin("new", grant(), "A", content("after deadline"))).toEqual({ refused: "writeLate" });
  expect(await store.reset({ reason: "writeLate", incarnation: store.read().incarnation })).toEqual({ refused: "writeLate" });
  resume.release();
  await written.promise;
  expect(await store.begin("other", grant(), "A", content("rival"))).toEqual({ refused: "writeLate" });
  expect(store.read()).toMatchObject({ state: "unavailable", reason: "writeLate", attempts: {} });
  expect(await readdir(dir)).toEqual([DRAFTS_FILE]);
  const reopened = storeAt(dir);
  await reopened.load();
  expect(reopened.read().attempts).toEqual({ new: { sending: false, attempt: expect.objectContaining({ content: content("after deadline") }) } });
});

it("RED a present malformed attempt record cannot be ignored as an empty slot", async () => {
  const dir = await folder();
  const file = join(dir, DRAFTS_FILE);
  const original = JSON.stringify({ version: 2, counter: 1, keys: { new: { stamp: 1, attempt: { sealed: null } } } });
  await writeFile(file, original);
  const store = storeAt(dir);
  const opened = await store.load("A");
  const begin = await store.begin("new", grant(), "A", content("fresh attempt"));
  expect({ opened, begin, intact: (await readFile(file, "utf8")) === original }).toMatchObject({
    opened: { state: "unavailable", reason: "unopenable" }, begin: { refused: "unopenable" }, intact: true,
  });
});

it("a new reset is refused while an ordinary live sender exists", async () => {
  const dir = await folder();
  const store = storeAt(dir);
  await store.load("A");
  expect(await store.begin("new", grant(), "A", content("open"))).toMatchObject({ yours: true });
  expect(await store.reset({ reason: "unopenable", incarnation: store.read().incarnation })).toEqual({ refused: "notUnavailable" });
  expect(store.read().attempts.new?.sending).toBe(true);
});
