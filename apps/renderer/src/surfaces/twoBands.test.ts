// Delivery 1: a chat of another Computer shown beside its parent is a SECOND BAND of that Computer's
// one composer page (`composer@<pin>`): the same document, so the same holder of the typed drafts and
// the attempts (apps/desktop/drafts-store.ts), each band's field its own key. Nothing of the arbiter's
// rules changes: the real arbiter in a temporary folder, the real page modules, Composer's real Return
// and update, two fields of one page (the parent's and the child's); Studio is synthetic.
import { afterEach, expect, it, vi } from "vitest";
import { field, helper, page, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };
const stored = async (folder: string, key: string) => {
  const loaded = (await helper(folder).store.load()) as { state: string; drafts?: Record<string, { text?: string }> };
  return loaded.state === "open" ? loaded.drafts?.[key]?.text : undefined;
};
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

async function twoBands(options: Parameters<typeof page>[1] = {}) {
  const at = helper();
  const pg = await page(at.store, options);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  studio.chats.push({ id: "parent", provider: "codex" }, { id: "child", provider: "codex" });
  const parent = field(pg, studio, { key: "parent", conversation: { id: "parent" } });
  const child = field(pg, studio, { key: "child", conversation: { id: "child" } });
  return { at, pg, studio, parent, child };
}

it("each band keeps its own draft, by its chat, in the one document that holds the drafts", async () => {
  const { at, pg, parent, child } = await twoBands();
  parent.type("la bozza della madre");
  child.type("la risposta alla figlia");
  await until(async () => (await stored(at.folder, "parent")) === "la bozza della madre" && (await stored(at.folder, "child")) === "la risposta alla figlia", "both stored");
  expect(pg.memory.holdsDrafts(), "the one page holds them").toBe(true);
  expect([pg.memory.keptDraftUnsaved("parent"), pg.memory.keptDraftUnsaved("child")]).toEqual([false, false]);
});

it("a Return in the child's band sends the child's text to the child once; the parent's draft is untouched", async () => {
  const { at, studio, parent, child } = await twoBands();
  parent.type("non ancora");
  child.type("sì, procedi");
  await until(async () => (await stored(at.folder, "parent")) === "non ancora" && (await stored(at.folder, "child")) === "sì, procedi", "both stored");
  await child.c.submit(enter);
  await until(() => studio.requests.some((r) => r.method === "queue.send") && !child.row(), "sent");
  const added = studio.requests.filter((r) => r.method === "queue.add");
  expect(added.map((r) => [r.conversationId, r.text])).toEqual([["child", "sì, procedi"]]);
  expect(parent.c.latest.current.text).toBe("non ancora");
  expect(await stored(at.folder, "parent")).toBe("non ancora");
  expect(child.c.latest.current.text).toBe("");
});

it("two bands' gestures at once lock each its own field: the parent types and saves while the child's Return waits for its answer", async () => {
  const answer = gate();
  let hold = true;
  const { at, studio, parent, child } = await twoBands({ after: (call) => (call === "begin" && hold ? answer.promise : undefined) });
  child.type("risposta");
  await until(async () => (await stored(at.folder, "child")) === "risposta", "child stored");
  const sent = child.c.submit(enter);
  await until(() => child.locked(), "the child's field locked by its Return");
  expect(parent.locked(), "the parent's band is free").toBe(false);
  expect(parent.type("intanto scrivo qui")).toBe(true);
  await until(async () => (await stored(at.folder, "parent")) === "intanto scrivo qui", "the parent saved meanwhile");
  hold = false;
  answer.release();
  await sent;
  await until(() => studio.requests.some((r) => r.method === "queue.send") && !child.locked(), "the child's message sent");
  expect(studio.requests.filter((r) => r.method === "queue.add").map((r) => r.conversationId)).toEqual(["child"]);
  expect(parent.c.latest.current.text).toBe("intanto scrivo qui");
});

it("a read of everything (the page reading to hold the drafts again) locks both bands until it is applied, then both type", async () => {
  const back = gate();
  let hold = false;
  const { pg, parent, child } = await twoBands({ after: (call) => (call === "load" && hold ? back.promise : undefined) });
  hold = true;
  const read = pg.memory.reloadKeptDrafts();
  await until(() => parent.locked() && child.locked(), "both locked");
  expect([parent.type("x"), child.type("y")]).toEqual([false, false]);
  back.release();
  await read;
  expect([parent.locked(), child.locked()]).toEqual([false, false]);
  expect([parent.type("x"), child.type("y")]).toEqual([true, true]);
});

it("an attempt held for the child lives in the child's band as in the parent's: its row there, the parent's band without one", async () => {
  const { studio, parent, child } = await twoBands();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  child.type("la risposta");
  await child.c.submit(enter);
  await until(() => !!child.row() && !child.row()!.sending, "held");
  expect(child.row()!.attempt.content.text).toBe("la risposta");
  expect(parent.row()).toBeUndefined();
  expect(parent.type("la madre scrive")).toBe(true);
});
