import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFTS_FILE, draftsStore, durableWrite } from "../../../desktop/drafts-store";
import { field, helper, page, sealer, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());

// GPT-6.2 Sol's probes on f0aebfdc (`p5-pagine-lettura-41.md`), copied into this branch. Version 4.2 of
// the cut makes three of their sequences impossible, and they are rewritten to what 4.2 says, each
// saying how: the first (a read no longer decrypts, and is a transition), the second (two documents
// can no longer hold a copy of one draft), the fourth (the lock covers «Nuovo tentativo»'s round trip).
// The third, fifth and sixth keep their names; the third's glue says what changed.
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const text = "one message only";
const draft = { text, files: [], selection: { provider: "codex" } };
const payload = { text, attachments: [], selection: { provider: "codex" }, cwd: "/project", mode: "next_turn", computer: "Studio" };
const id = () => crypto.randomUUID();
const enter = { key: "Enter", preventDefault() {} };

async function openPage(store: ReturnType<typeof draftsStore>, options?: Parameters<typeof page>[1]) {
  const pg = await page(store, options);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  return pg;
}

// Rewritten to 4.2: a read is a transition and decrypts nothing (the drafts are held opened from the
// first read), so a read can no longer be paused between its drafts and their numbers. The sequence as
// 4.2 has it: B's read, a begin and a finish arrive in that order while a write is slow; B's read
// answers T with clear 0 together, the begin raises it, and B's metadata-only save under 0 is refused.
it("a read is one coherent snapshot: old text comes only with its old clear number, and a save of it after the send is refused", async () => {
  const dir = helper().folder;
  const entered = gate(), resume = gate();
  let pause = false;
  const seal = sealer();
  let opens = 0;
  const store = draftsStore(dir, { ...seal, async open(bytes) { opens++; return seal.open(bytes); } }, () => {}, () => false, {
    write: async (path, body) => {
      if (pause) { pause = false; entered.release(); await resume.promise; }
      await durableWrite(path, body);
    },
  });
  await store.load("A");
  await store.save("new", draft, 0, "A", 1);
  pause = true;
  const blocker = store.save("other", draft, 0);
  await entered.promise;
  const loading = store.load("B");
  const first = id();
  // Version 4.3: only the holder's begin empties the draft and raises the number; B holds them once its read is taken.
  const begun = store.begin("new", first, "B", payload, 0);
  const done = begun.then(() => store.finish(first, { kind: "done" }));
  resume.release();
  await blocker;
  const read = await loading;
  expect(await begun).toMatchObject({ yours: true, clears: 1 });
  expect(await done).toMatchObject({ ok: true });
  // Taken after the slow write and before the begin: T with clear 0, as they were together.
  expect(read).toMatchObject({ state: "open", clears: {} });
  expect(read.state === "open" && read.drafts.new).toEqual(draft);
  expect(opens, "a read decrypts nothing").toBe(0);
  if (read.state !== "open") return;
  // B's next choice changes metadata without retyping the text it received.
  const saved = await store.save("new", { ...read.drafts.new as object, selection: { provider: "claude" } }, read.clears.new ?? 0, "B", 1);
  const reloaded = await draftsStore(dir, seal, () => {}).load();
  expect({ saved, resurrected: reloaded.state === "open" && reloaded.drafts.new }).toEqual({
    saved: { failed: true, stale: true }, resurrected: undefined,
  });
});

// Rewritten to 4.2: two documents can no longer hold a copy of one stored draft. The second read of the
// composer surface takes the drafts; the first document, still showing T, can neither save nor send
// (`notHolder`), and a push never gives it a clear number. Asserted: its model change saves nothing,
// its Return sends nothing, and the document that holds the drafts sends T once; nothing comes back.
it("a second document never holds a copy: the earlier one can neither save nor send what it shows, and a push gives it no number", async () => {
  const { store, folder } = helper();
  await store.load();
  await store.save("new", draft, 0);
  const b = await openPage(store);
  const a = await openPage(store);
  const studio = new Studio();
  const sending = field(a, studio, { key: "new" });
  const other = field(b, studio, { key: "new" });
  await sending.c.submit(enter);
  await until(() => studio.admissions === 1 && !sending.row());
  expect(other.c.latest.current.text).toBe(text);
  expect(b.memory.clearNow("new"), "no push carries a clear number").toBe(0);
  // The real model picker passes a selection change to update, without a payload edit.
  const before = studio.requests.length;
  other.c.update({ selection: { provider: "claude" } });
  await until(() => b.memory.keptDraftUnsaved("new"));
  expect(studio.requests.length).toBe(before);
  const loaded = await helper(folder).store.load();
  expect(loaded.state === "open" && loaded.drafts.new).toBeUndefined();
});

it("RED a live renderer cannot continue to queue.send after the arbiter revokes its grant", async () => {
  let fail = false;
  const { store } = helper(undefined, { write: async (path, body) => {
    if (fail) throw new Error("ENOSPC");
    await durableWrite(path, body);
  } });
  const pg = await openPage(store);
  const studio = new Studio();
  studio.hold = { method: "queue.add" };
  const f = field(pg, studio, { key: "new", text });
  await f.c.submit(enter);
  await until(() => studio.hold?.release);
  fail = true;
  // Glue (4.2): a save from a document that does not hold the drafts writes nothing, so the failing
  // write is this process's own save (no document), as the probe meant: a write that fails.
  expect(await store.save("other", draft, 0)).toMatchObject({ failed: true });
  expect(pg.attempts.attemptsNow().state).toBe("unavailable");
  studio.hold!.release!();
  await until(() => f.created.length || f.errors.length > 0 || studio.requests.some((request) => request.method === "queue.send"));
  expect(studio.requests.map((request) => request.method)).not.toContain("queue.send");
});

// Rewritten to 4.2: the lock covers «Nuovo tentativo»'s round trip, as every gesture's, so text cannot
// be typed while its reply is pending: the field is read-only, the reply puts the attempt's text in it,
// and nothing the person typed is ever replaced.
it("Nuovo tentativo holds the field for its round trip: nothing is typed meanwhile, and nothing typed is replaced", async () => {
  const { store } = helper();
  const initial = id();
  // Glue (version 5): the fixture's document reads, begins, and ends (its grant with it; no cancel any more).
  await store.load("A");
  const record = await store.begin("new", initial, "A", payload);
  if (!("attempt" in record)) throw new Error("fixture could not seal");
  store.pageGone("A");
  const entered = gate(), release = gate();
  const pg = await openPage(store, { after: async (name) => {
    if (name === "forget") { entered.release(); await release.promise; }
  } });
  const f = field(pg, new Studio(), { key: "new" });
  const replacement = f.c.newAttemptFromRow(record.attempt.attemptId);
  await entered.promise;
  expect(f.locked()).toBe(true);
  expect(f.type("my newer unsent text"), "read-only while its reply is on its way").toBe(false);
  release.release();
  await replacement;
  expect(f.c.latest.current.text).toBe(text);
  expect(f.type(" and more")).toBe(true);
  expect(f.c.latest.current.text).toBe(text + " and more");
});

it("RED an out-of-order finish must release its grant when the page will not retry it", async () => {
  const { store } = helper();
  const entered = gate(), release = gate(), saved = gate();
  const pg = await openPage(store, {
    gate: async (name) => { if (name === "finish") { entered.release(); await release.promise; } },
    after: (name) => { if (name === "save") saved.release(); },
  });
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text });
  await f.c.submit(enter);
  await entered.promise;
  expect(studio.admissions).toBe(1);
  expect(f.type("next draft")).toBe(true);
  await saved.promise;
  release.release();
  await until(() => f.created.length > 0 || f.errors.length > 0 || !f.row()?.sending);
  expect(f.row()?.sending ?? false).toBe(false);
});

it("RED a malformed keys envelope cannot open as none", async () => {
  const { folder, store } = helper();
  await writeFile(join(folder, DRAFTS_FILE), JSON.stringify({ version: 3, keys: [] }));
  expect(await store.load()).toMatchObject({ state: "unavailable", reason: "unopenable" });
});
