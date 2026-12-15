// Stage 3, the cut, version 4.3 then 5: THE FIELD'S CONTENT AND ITS CLEAR NUMBER ARE ONE FACT. Whatever the
// answers a Return's round trip gets (a begin answered at once or late, the page waiting for it, a recovery by
// «Verifica e completa» or none, a finish recording done or another state), a later change that does not
// touch the text (the model) can never put the text that went into the attempt back as the typed draft:
// such a save is refused, or the field no longer holds that text. The one way it comes back is the
// person's «Nuovo tentativo», which the store itself gives back. The arbiter is the real one (a
// temporary folder), the page modules and Composer's Return and update are the real ones.
import { afterEach, expect, it, vi } from "vitest";
import { field, helper, page, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };
const T = "il testo che va nel tentativo";

type Sequence = { begin: "inTime" | "late"; recovery: "none" | "verify"; finish: "done" | "unknown" };
const sequences: Sequence[] = [];
for (const begin of ["inTime", "late"] as const)
  for (const recovery of ["none", "verify"] as const)
    for (const finish of ["done", "unknown"] as const) sequences.push({ begin, recovery, finish });

for (const seq of sequences) {
  it(`after begin ${seq.begin}, recovery ${seq.recovery}, finish ${seq.finish}: a model change never puts the sent text back`, async () => {
    const at = helper();
    let holdBegin = seq.begin === "late";
    let releaseBegin!: () => void;
    let saves = 0;
    const pg = await page(at.store, {
      after: async (call) => {
        if (call === "begin" && holdBegin) {
          holdBegin = false;
          await new Promise<void>((r) => (releaseBegin = r));
        }
        if (call === "save") saves++;
      },
    });
    await pg.memory.loadKeptDrafts();
    await until(() => pg.attempts.attemptsNow().state === "open");
    const studio = new Studio();
    if (seq.finish === "unknown") studio.faults.push({ method: "queue.send", kind: "lostBefore" }, { method: "queue.send", kind: "lostBefore" });
    // Two views of the launcher in the one document, both showing T.
    const f = field(pg, studio, { key: "new", cwd: "/progetto", text: T });
    const g = field(pg, studio, { key: "new", cwd: "/progetto", text: T });
    const submitted = f.c.submit(enter);
    if (seq.begin === "late") {
      // Version 5: the page waits for its begin however late (it never gives up).
      await until(() => typeof releaseBegin === "function", "the begin's answer held");
      await new Promise((r) => setTimeout(r, 40));
      expect(f.locked(), "the field locked meanwhile").toBe(true);
      releaseBegin();
    }
    await submitted;
    const sent = () => studio.requests.some((r) => r.method === "queue.send");
    await until(() => (!!f.row() && !f.row()!.sending) || (!f.row() && sent()), "the attempt held, or done");
    if (seq.recovery === "verify" && f.row()) {
      await f.c.completeHeld(f.row()!.attempt.attemptId, "pointer");
      await until(() => !f.row() || !f.row()!.sending, "the recovery's end");
    }
    // The person changes only the model, in both views.
    const before = saves;
    f.c.update({ selection: { provider: "claude" } });
    g.c.update({ selection: { provider: "claude" } });
    await until(() => saves >= before + 2, "both saves answered");
    await new Promise((r) => setTimeout(r, 30));
    const stored = await helper(at.folder).store.load();
    const draft = stored.state === "open" ? (stored.drafts.new as { text?: string } | undefined) : undefined;
    expect(draft?.text ?? "", JSON.stringify(seq)).not.toBe(T);
    for (const view of [f, g]) expect(view.c.latest.current.text, "no field shows the sent text as its own").not.toBe(T);
  });
}

// Version 5: a Return names the clear number of the field's content, as a save does. A view of the same
// key in the one document that kept other text while another view sent: its content is based on the
// older number; its Return is refused, nothing leaves, and the page reads that key again (the store moved
// on: the field shows what is stored, with its number), and says so.
it("a Return under an older clear number is refused: nothing leaves, the field shows what is stored", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", cwd: "/progetto", text: T });
  const g = field(pg, studio, { key: "new", cwd: "/progetto", text: T + " e altro" });
  await f.c.submit(enter);
  await until(() => studio.admissions === 1 && !f.row(), "F's message sent");
  expect(g.c.latest.current, "G kept its text, on the number before").toMatchObject({ text: T + " e altro", clear: 0 });
  const before = studio.requests.length;
  await g.c.submit(enter);
  await until(() => g.errors.length > 0, "G told");
  expect(g.errors.at(-1)).toBe("Questa pagina era rimasta indietro: ora mostra quello che è salvato su questo Mac. Non è partito niente.");
  expect(studio.requests.length, "nothing left this Mac").toBe(before);
  expect(g.c.latest.current, "G shows what is stored, with its number").toMatchObject({ text: "", clear: 1 });
});

// Version 5.1: a read applies to its own key only (the order is per fact). A read asked for field A (its
// save refused under an older number) is taken by the arbiter and held on its way while field B, whose
// text the store held, sends it: the read, older than B's Return, never brings B's sent text back.
it("a read for one key, answered after another key's Return, never brings back that key's sent text", async () => {
  const at = helper();
  let holdRead = false;
  let readTaken!: () => void;
  let deliver!: () => void;
  const taken = new Promise<void>((r) => (readTaken = r));
  const out = new Promise<void>((r) => (deliver = r));
  const pg = await page(at.store, {
    after: async (call) => {
      if (call === "load" && holdRead) {
        holdRead = false;
        readTaken();
        await out;
      }
    },
  });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  studio.chats.push({ id: "chat-b", provider: "codex" });
  const a = field(pg, studio, { key: "new", cwd: "/progetto", text: "A, prima" });
  const b = field(pg, studio, { key: "chat-b", conversation: { id: "chat-b" } });
  expect(b.type(T)).toBe(true);
  await until(async () => ((await helper(at.folder).store.load()) as any).drafts["chat-b"]?.text === T, "B's text stored");
  // A's number moves on: its content went into an attempt of this document, settled.
  const grant = crypto.randomUUID();
  await at.store.begin("new", grant, pg.doc, { text: "A, prima", attachments: [], selection: { provider: "codex" }, cwd: "/progetto", mode: "next_turn", computer: "Studio" }, 0);
  await at.store.finish(grant, { kind: "done" }, pg.doc);
  holdRead = true;
  a.c.update({ selection: { provider: "claude" } });
  await taken;
  await b.c.submit(enter);
  await until(() => studio.admissions === 1 && !b.row(), "B's message sent");
  expect(b.c.latest.current.text).toBe("");
  deliver();
  await until(() => a.c.latest.current.text === "", "A shows what is stored");
  await new Promise((r) => setTimeout(r, 20));
  expect(b.c.latest.current.text, "B's sent text never comes back").toBe("");
  expect((pg.memory.keptDrafts.onShow("chat-b") as { text?: string } | undefined)?.text ?? "", "nor on the page's copy").toBe("");
  expect(studio.admissions).toBe(1);
});
