import { afterEach, expect, it, vi } from "vitest";
import { draftsStore } from "../../../desktop/drafts-store";
import { field, helper, page, sealer, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());

// GPT-6.2 Sol's probes on 92823341 (`p5-pagine-lettura-42.md`), copied into this branch. Version 4.3 of the
// cut changes the contract of four: the first (the field reads again when the page sees the attempt of a
// begin it gave up: one fact, the text is in the row now), the fourth and the sixth (`holds` is removed:
// rewritten to «no step is STARTED after the page knows», and «no call between steps can leave the row in
// invio»), the fifth (its assertion asked `holds`: now the arbiter's state). Each says how. The second
// and the third keep their names and their assertions.
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const text = "original launcher text";
const draft = (text: string) => ({ text, files: [], selection: { provider: "codex" } });
const enter = { key: "Enter", preventDefault() {} };

async function openPage(store: ReturnType<typeof draftsStore>, options?: Parameters<typeof page>[1]) {
  const pg = await page(store, options);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  return pg;
}

// Rewritten to version 5: a page never gives up its begin (the sequence's «lost reply» cannot happen: the
// page waits for the answer, its field locked). The answer, held on its way, then arrives: the field is
// emptied with its number, the attempt dispatched once; a model-only change later puts nothing back.
it("a single holder cannot resurrect T after a late begin reply", async () => {
  const at = helper();
  const committed = gate(), release = gate(), saved = gate();
  const pg = await openPage(at.store, { after: async (name) => {
    if (name === "begin") { committed.release(); await release.promise; }
    if (name === "save") saved.release();
  } });
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text });
  void f.c.submit(enter);
  await committed.promise;
  await new Promise((r) => setTimeout(r, 40));
  expect({ locked: f.locked(), text: f.c.latest.current.text, requests: studio.requests }).toEqual({ locked: true, text, requests: [] });
  release.release();
  await until(() => studio.admissions === 1 && !f.row(), "its answer applied, dispatched once");
  expect(f.c.latest.current).toMatchObject({ text: "", clear: 1 });
  // The model chooser passes a selection change, not new text, to the real update.
  f.c.update({ selection: { provider: "claude" } });
  await saved.promise;
  const reopened = await helper(at.folder).store.load();
  expect(reopened.state === "open" && reopened.drafts.new).toBeUndefined();
  expect(studio.admissions).toBe(1);
});

it("RED a load whose document dies during startup cannot reinstall that document as holder", async () => {
  const at = helper();
  const entered = gate(), resume = gate();
  const store = draftsStore(at.folder, {
    ...sealer(),
    available: async () => { entered.release(); await resume.promise; return true; },
  }, () => {});
  const loading = store.load("old");
  await entered.promise;
  const acceptedBeforeNavigation = store.save("new", draft("from old document"), 0, "old", 1);
  store.pageGone("old");
  resume.release();
  await loading;
  expect(await acceptedBeforeNavigation).toMatchObject({ failed: true });
  const reopened = await helper(at.folder).store.load();
  expect(reopened.state === "open" && reopened.drafts.new).toBeUndefined();
});

// Rewritten to version 5 (one actor: a side view cannot act): the side page's Return is refused, nothing
// reaches Studio, and the holder's distinct durable draft is as it was.
it("a side send cannot silently erase the holder's distinct durable draft", async () => {
  const at = helper();
  const stored = gate();
  const main = await openPage(at.store, { after: (name) => { if (name === "save") stored.release(); } });
  const studio = new Studio();
  studio.chats.push({ id: "chat-a", provider: "codex" });
  const options = { key: "chat-a", conversation: { id: "chat-a" } };
  const holder = field(main, studio, options);
  holder.type("holder only");
  await stored.promise;
  const sidePage = await page(at.store, { side: true });
  await sidePage.memory.loadKeptDrafts();
  const side = field(sidePage, studio, { ...options, text: "side only" });
  await side.c.submit(enter);
  await until(() => side.errors.length > 0, "the side page told");
  expect(studio.requests).toEqual([]);
  expect(holder.c.latest.current.text).toBe("holder only");
  expect(main.memory.keptDraftUnsaved("chat-a")).toBe(false);
  const reopened = await helper(at.folder).store.load();
  expect(reopened.state === "open" && reopened.drafts["chat-a"]).toMatchObject({ text: "holder only" });
});

// Rewritten to 4.3 (`holds` removed): no step is STARTED after the page knows its grant is gone. The add's
// answer held at Studio; the navigation starts (the document's grants dead, the push shows the attempt
// with no sender); the add's answer comes: the send is never issued.
it("no step is started after the page knows its grant was revoked by a navigation", async () => {
  const at = helper();
  const pg = await openPage(at.store);
  const studio = new Studio();
  studio.hold = { method: "queue.add" };
  const f = field(pg, studio, { key: "new", text });
  await f.c.submit(enter);
  await until(() => studio.hold?.release, "the add on its way back");
  expect(studio.requests.map(({ method }) => method)).toEqual(["conversation.create", "queue.add"]);
  pg.gone();
  await until(() => pg.attempts.attemptsNow().attempts.new?.sending === false, "the page heard it has no sender");
  studio.hold!.release!();
  await until(() => f.errors.length > 0 || studio.requests.some(({ method }) => method === "queue.send"));
  expect(studio.requests.map(({ method }) => method)).not.toContain("queue.send");
});

// Rewritten to version 5: no page cancels a grant. A rejected finish call means the helper's main
// process is gone, and its document ends with it: the grant ends there. Asserted: the page says the state
// on this Mac could not be updated, and once the document ends the attempt has no sender.
it("a rejected finish IPC: the page says the state could not be updated; the grant ends with its document", async () => {
  const at = helper();
  const pg = await openPage(at.store);
  pg.bridge.attempts.finish = () => Promise.reject(new Error("finish response channel lost"));
  const taken = await pg.attempts.beginSend("new", {
    text, attachments: [], selection: { provider: "codex" }, cwd: "/project", computer: "Studio", mode: "next_turn",
  } as any, 0);
  if (taken.kind !== "yours") throw new Error("fixture did not acquire a grant");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new" });
  const end = await pg.attempts.dispatch(taken.grant, taken.attempt, { client: f.c.client, queue: f.c.queue, held: () => false });
  expect(studio.admissions).toBe(1);
  expect(end).toMatchObject({ kind: "finished", recorded: "refused" });
  pg.gone();
  expect(at.store.read().attempts.new?.sending).toBe(false);
});

// Rewritten to version 5 (no page deadline: the arbiter always answers): a finish the arbiter takes long
// to answer keeps the row «in invio» until it does, one line says so after a few seconds, and its answer
// then records the outcome.
it("a slow finish answer keeps the row in invio with one line, then records the outcome", async () => {
  const at = helper();
  const pg = await openPage(at.store);
  pg.attempts.timing.slow = 40;
  const entered = gate(), release = gate();
  const finish = pg.bridge.attempts.finish;
  pg.bridge.attempts.finish = async (grant: string, outcome: any) => { entered.release(); await release.promise; return finish(grant, outcome); };
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text });
  await f.c.submit(enter);
  await entered.promise;
  await new Promise((r) => setTimeout(r, 80));
  expect(f.row()?.sending).toBe(true);
  expect(pg.memory.keptDraftsNotice("Studio")).toBe("Su questo Mac il salvataggio per «Studio» non ha ancora risposto: il campo resta fermo finché non risponde.");
  release.release();
  await until(() => !f.row(), "done recorded");
  expect(studio.admissions).toBe(1);
});
