// Stage 3, the cut, version 4.2: ONE document holds another Computer's typed drafts, the composer
// surface's that last read them, and a composer-surface document that does not hold them can neither
// save nor begin, claim or forget («notHolder»). To act again it reads them anew, which replaces its
// screen with the stored state and says so in one line. Pinned here with the real arbiter
// (apps/desktop/drafts-store.ts) and the real page modules: after an abandoned navigation the old screen
// cannot send; after its reload (or a new document) the field shows the stored draft and the held
// attempt's row.
import { afterEach, expect, it, vi } from "vitest";
import { field, helper, page, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };
const STAYED_BEHIND = "Questa pagina era rimasta indietro: ora mostra quello che è salvato su questo Mac. Non è partito niente.";
const sent = (studio: Studio) => studio.requests.filter((r) => ["conversation.create", "queue.add", "queue.send"].includes(r.method));

// Version 5.1: a read replaces a field only when the key's clear number has changed. After an abandoned
// navigation the old document's Return is refused (it no longer holds the drafts); it reads again, and
// as nothing was sent or replaced under that number, the person's newer text stays, is saved by the
// document now holding the drafts, and the next Return sends it once.
it("after an abandoned navigation the newer typing stays: it is saved once the page reads again, and a Return then sends it once", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", cwd: "/progetto" });
  f.type("salvato");
  await until(async () => ((await helper(at.folder).store.load()) as any).drafts.new?.text === "salvato", "stored");
  // A navigation of this document starts and is abandoned: its token ended, its preload says hello again.
  pg.abandon();
  f.type(" e poi");
  await until(() => pg.memory.keptDraftUnsaved("new"), "not saved: this document does not hold the drafts");
  await f.c.submit(enter);
  await until(() => f.errors.length > 0, "told");
  expect(f.errors.at(-1)).toBe("Questo Invio non è stato preso su questo Mac: non è partito niente.");
  expect(sent(studio), "nothing left this Mac").toEqual([]);
  expect(f.c.latest.current.text, "the person's newer text stays").toBe("salvato e poi");
  await until(async () => ((await helper(at.folder).store.load()) as any).drafts.new?.text === "salvato e poi", "saved by the page now holding the drafts");
  await f.c.submit(enter);
  await until(() => !pg.attempts.attemptsNow().attempts.new && sent(studio).some((r) => r.method === "queue.send"), "sent");
  expect(sent(studio).filter((r) => r.method === "queue.add").map((r) => r.text)).toEqual(["salvato e poi"]);
});

it("an earlier composer document still alive cannot claim or forget the held attempt either; it re-reads and then can", async () => {
  const at = helper();
  const studio = new Studio();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  const old = await page(at.store);
  await old.memory.loadKeptDrafts();
  await until(() => old.attempts.attemptsNow().state === "open");
  const o = field(old, studio, { key: "new", cwd: "/progetto", text: "T" });
  await o.c.submit(enter);
  await until(() => o.row() && !o.row()!.sending, "held");
  // A new document of the composer surface reads the drafts: it holds them now.
  const now = await page(at.store);
  await now.memory.loadKeptDrafts();
  await o.c.forgetFromRow(o.row()!.attempt.attemptId);
  expect(o.errors.at(-1)).toBe(STAYED_BEHIND);
  expect(o.row(), "the attempt is still there").toBeDefined();
  await o.c.forgetFromRow(o.row()!.attempt.attemptId);
  await until(() => !o.row(), "let go, once it re-read");
});

it("after a reload the new document's field shows the stored draft and the held attempt's row", async () => {
  const at = helper();
  const studio = new Studio();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  const first = await page(at.store);
  await first.memory.loadKeptDrafts();
  await until(() => first.attempts.attemptsNow().state === "open");
  const f = field(first, studio, { key: "new", cwd: "/progetto", text: "primo" });
  await f.c.submit(enter);
  await until(() => f.row() && !f.row()!.sending, "held");
  f.type("scritto dopo");
  await until(async () => ((await helper(at.folder).store.load()) as any).drafts.new?.text === "scritto dopo", "stored");
  first.gone();
  // The page reloaded: a new document, the same arbiter.
  const again = await page(at.store);
  await again.memory.loadKeptDrafts();
  await until(() => again.attempts.attemptsNow().state === "open");
  const g = field(again, studio, { key: "new", cwd: "/progetto" });
  expect(g.c.latest.current.text).toBe("scritto dopo");
  expect(g.row()).toMatchObject({ sending: false, attempt: { content: { text: "primo" } } });
});

// Version 5 (one actor): a side composer's page holds no drafts, says nothing of it, and cannot act on
// this path (in the product every side composer is this Mac's and never reaches it).
it("a side composer holds no drafts, says nothing of it, and cannot act on this path", async () => {
  const at = helper();
  const studio = new Studio();
  studio.chats.push({ id: "chat-a", provider: "codex" });
  const main = await page(at.store);
  await main.memory.loadKeptDrafts();
  const side = await page(at.store, { side: true });
  await side.memory.loadKeptDrafts();
  expect(side.memory.keptDraftsNotice("Studio"), "no notice").toBeNull();
  const s = field(side, studio, { key: "chat-a", conversation: { id: "chat-a" } });
  s.type("dal lato");
  await new Promise((r) => setTimeout(r, 30));
  expect(((await helper(at.folder).store.load()) as any).drafts, "never stored").toEqual({});
  await s.c.submit(enter);
  await until(() => s.errors.length > 0, "refused");
  expect(sent(studio)).toEqual([]);
});


it("a queued row's Edit does not begin while a gesture's round trip holds the key, and a Return then starts nothing", async () => {
  const { readFile } = await import("node:fs/promises");
  const at = helper();
  let open!: () => void;
  const pg = await page(at.store, { gate: (call) => (call === "begin" ? new Promise<void>((r) => (open = r)) : undefined) });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  studio.chats.push({ id: "chat-a", provider: "codex" });
  const f = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "ciao" });
  await f.c.submit(enter);
  await until(() => f.locked(), "the begin's round trip holds the key");
  // The real onEdit of Composer.tsx, as the queued row's Edit calls it.
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const begin = source.indexOf("onEdit={(message) => {") + "onEdit={".length;
  const end = source.indexOf("}}", begin) + 1;
  let editing: unknown = null;
  Object.defineProperty(f.c, "editing", { get: () => editing });
  Object.assign(f.c, { setEditing: (value: unknown) => (editing = value), beforeEdit: { current: null }, beforeEditCleared: { current: 0 }, input: { current: null } });
  const onEdit = new Function("ctx", `with(ctx){return (${source.slice(begin, end)});}`)(f.c);
  const row = { id: "row-1", conversationId: "chat-a", revision: 1, text: "in coda", attachments: [], selection: { provider: "codex" } };
  onEdit(row);
  expect(editing, "the edit did not begin").toBeNull();
  expect(f.c.latest.current.text).toBe("ciao");
  open();
  await until(() => !f.locked(), "the round trip ended");
});
