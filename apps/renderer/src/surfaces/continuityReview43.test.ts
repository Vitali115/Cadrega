import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFTS_FILE, type draftsStore } from "../../../desktop/drafts-store";
import { field, helper, page, Studio, turns, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());

// GPT-6.2 Sol's probes on 70842c90 (`p5-pagine-lettura-43.md`), copied into this branch. Version 5 of the
// cut: the first, second and fourth keep their names (glue said where); the third's sequence needs a
// page that gives up and a side view that acts, which version 5 makes impossible: rewritten, saying how.
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const text = "one launcher message";
const payload = (text: string) => ({ text, attachments: [], selection: { provider: "codex" }, cwd: "/project", mode: "next_turn", computer: "Studio" });
const enter = { key: "Enter", preventDefault() {} };

async function openPage(store: ReturnType<typeof draftsStore>, options?: Parameters<typeof page>[1]) {
  const pg = await page(store, options);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  return pg;
}

it("RED a stale-save reread cannot roll back newer typing in a different field", async () => {
  const at = helper();
  const readSealed = gate(), deliver = gate(), otherSaved = gate();
  let pause = false;
  const pg = await openPage(at.store, { after: async (method) => {
    if (pause && method === "load") { readSealed.release(); await deliver.promise; }
    if (method === "save") {
      const loaded = await at.store.load();
      if (loaded.state === "open" && (loaded.drafts.other as any)?.text === "new text") otherSaved.release();
    }
  } });
  const a = field(pg, new Studio(), { key: "new", text: "old field" });
  const b = field(pg, new Studio(), { key: "other", conversation: { id: "other" } });
  const g = crypto.randomUUID();
  // Glue (version 5): a begin names the clear number of the field's content (0 here).
  expect(await at.store.begin("new", g, pg.doc, payload("a sent message"), 0)).toMatchObject({ yours: true });
  await at.store.finish(g, { kind: "done" }, pg.doc);
  pause = true;
  a.c.update({ selection: { provider: "claude" } });
  await readSealed.promise;
  expect(b.type("new text")).toBe(true);
  await otherSaved.promise;
  deliver.release();
  await until(() => a.c.latest.current.text === "");
  expect(b.c.latest.current.text).toBe("new text");
});

it("RED a known revocation before the begin reply cannot be forgotten on grant registration", async () => {
  const at = helper();
  const committed = gate(), deliver = gate();
  const pg = await openPage(at.store, { after: async (method) => {
    if (method === "begin") { committed.release(); await deliver.promise; }
  } });
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text });
  await f.c.submit(enter);
  await committed.promise;
  // Glue (version 5: no cancel): the revocation is a new document of the surface reading the drafts (it
  // holds them from then on, the earlier one's grant ends), its push heard before the begin reply.
  await at.store.load("a newer document");
  expect(pg.attempts.attemptsNow().attempts.new?.sending).toBe(false);
  deliver.release();
  // Glue (version 5): the page says nothing more (its row shows the attempt held); it waits on the gesture's end.
  await until(() => studio.requests.length > 0 || f.errors.length > 0 || (!!f.row() && !f.locked()));
  expect(studio.requests).toEqual([]);
});

// Rewritten to version 5: the sequence needs the holder to give up its begin (no page does) and a side
// view to verify and complete the attempt (no side view can act). As version 5 has it: the begin's answer
// is held and nothing reaches the holder meanwhile (no push either); the holder waits, its field locked;
// a side view's «Verifica e completa» is refused; the answer arrives: one admission, and the old screen
// cannot repeat it (the field was emptied with the answer).
it("the holder waits for its begin however long; a side view cannot act; one message, never two", async () => {
  const at = helper();
  const held = gate(), deliver = gate();
  const primary = await page(at.store, { after: async (method) => {
    if (method === "begin") { held.release(); await deliver.promise; }
  } });
  await primary.memory.loadKeptDrafts();
  primary.bridge.attempts.subscribe = () => () => {};
  await until(() => primary.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const f = field(primary, studio, { key: "new", text });
  void f.c.submit(enter);
  await held.promise;
  expect(f.locked()).toBe(true);
  expect(studio.requests).toEqual([]);
  const side = await page(at.store, { side: true });
  await side.memory.loadKeptDrafts();
  const recovering = field(side, studio, { key: "new" });
  const attemptId = at.store.read().attempts.new!.attempt.attemptId;
  expect(await recovering.c.completeHeld(attemptId, "pointer").then(() => recovering.errors.length)).toBeGreaterThan(0);
  expect(studio.requests).toEqual([]);
  deliver.release();
  await until(() => studio.admissions === 1 && !at.store.read().attempts.new, "the holder's answer applied, sent once");
  expect(f.c.latest.current.text).toBe("");
  await f.c.submit(enter);
  await new Promise((r) => setTimeout(r, 40));
  expect({ admissions: studio.admissions, chats: studio.chats.length }).toEqual({ admissions: 1, chats: 1 });
});

it("RED reset from an unopenable file restores draft saving in the existing composer", async () => {
  const at = helper();
  await writeFile(join(at.folder, DRAFTS_FILE), "damaged");
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "unavailable");
  pg.memory.keptDraftsNotice("Studio");
  expect(await pg.attempts.startAgainFromEmpty()).toBe("ok");
  const f = field(pg, new Studio(), { key: "new" });
  f.type("text after reset");
  await turns();
  const stored = await at.store.load();
  expect({ disk: stored.state === "open" && stored.drafts.new, unsaved: pg.memory.keptDraftUnsaved("new") })
    .toMatchObject({ disk: { text: "text after reset" }, unsaved: false });
});
