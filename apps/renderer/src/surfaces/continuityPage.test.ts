// Stage 3 of the continuity, the pages' part, after the conductor's cut (version 2, p5-pagine-taglio.md):
// what leaves a page of another Computer inside this window, and what its field and its row show. The
// harness runs the REAL Return of Composer.tsx over the REAL page modules and the REAL arbiter.
import { afterEach, describe, expect, it, vi } from "vitest";
import { durableWrite } from "../../../desktop/drafts-store";
import { field, helper, page, slowWriter, Studio, until } from "./continuityHarness";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sent = (studio: Studio) => studio.requests.filter((r) => ["conversation.create", "queue.add", "queue.send", "approval.resolve"].includes(r.method));
const enter = { key: "Enter", preventDefault() {} };

/** A page whose drafts are read, and one existing chat of Studio. */
async function ready(options: Partial<Parameters<typeof field>[2]> = {}, at = helper()) {
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  studio.chats.push({ id: "chat-a", provider: "codex" });
  const f = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "ciao Studio", ...options });
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  return { at, pg, studio, f };
}
async function launcher(options: Partial<Parameters<typeof field>[2]> = {}, at = helper()) {
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text: "primo messaggio", cwd: "/progetto", ...options });
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  return { at, pg, studio, f };
}

describe("a new send: one gesture, one grant, the field locked for the round trip", () => {
  it("steers with attachments on Return and recovers a lost reply using the same message and turn", async () => {
    const file = crypto.randomUUID();
    const { studio, f } = await ready({
      conversation: { id: "chat-a", provider: "codex", runId: "active", canSteer: true },
      files: [{ id: file, name: "note.txt", size: 12, type: "text/plain" }],
    });
    studio.faults.push({ method: "queue.send", kind: "lostAfter" });
    await f.c.submit(enter);
    await until(() => sent(studio).length === 2 && !f.row()?.sending, "lost acknowledgement");
    const [add, send] = sent(studio);
    expect(add).toMatchObject({ method: "queue.add", text: "ciao Studio", attachments: [file] });
    expect(send).toMatchObject({ method: "queue.send", id: add.id, mode: "steer", expectedRunId: "active" });
    expect(f.row()?.attempt.content).toMatchObject({ mode: "steer", expectedRunId: "active" });
    await f.c.submit(enter);
    await until(() => !f.row(), "verified");
    expect(sent(studio).map((cmd) => cmd.id)).toEqual([add.id, add.id, add.id]);
    expect(studio.admissions).toBe(1);
  });

  it("begin, the field emptied, then create → add → send with the attempt's ids; done removes the attempt", async () => {
    const { at, studio, f } = await launcher();
    await f.c.submit(enter);
    await until(() => sent(studio).length === 3 && !f.row(), "the run");
    const [create, add, send] = sent(studio);
    expect(create).toMatchObject({ method: "conversation.create", cwd: "/progetto" });
    expect(create.launchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(create, "the page inside this window never sets a level").not.toHaveProperty("permissions");
    expect(add).toMatchObject({ method: "queue.add", conversationId: "chat-1", text: "primo messaggio" });
    expect(send).toMatchObject({ method: "queue.send", conversationId: "chat-1", id: add.id, mode: "next_turn" });
    expect(send.retryUncertain).toBeUndefined();
    expect(f.c.latest.current.text).toBe("");
    expect(f.created).toEqual([["chat-1", 0]]);
    const loaded = await helper(at.folder).store.load();
    expect(loaded).toMatchObject({ state: "open" });
    expect(loaded.state === "open" && loaded.drafts).toEqual({});
  });

  it("while the arbiter writes, the field is locked: typing, a second Return and a remounted field change nothing", async () => {
    const slow = slowWriter();
    const at = helper(undefined, { write: slow.write });
    const { pg, studio, f } = await ready({}, at);
    slow.hold();
    await f.c.submit(enter);
    await until(() => f.locked(), "the lock");
    expect(f.type(" e altro"), "locked").toBe(false);
    const remounted = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" } });
    await remounted.c.submit(enter);
    expect(remounted.locked()).toBe(true);
    expect(studio.requests, "nothing left before the arbiter's write").toEqual([]);
    slow.release();
    await until(() => sent(studio).length === 2, "the run");
    expect(sent(studio).map((r) => r.text ?? r.method)).toEqual(["ciao Studio", "queue.send"]);
  });

  it("what is dispatched is the attempt's content: text typed after the gesture is never sent by it", async () => {
    const { studio, f, pg } = await ready();
    studio.hold = { method: "queue.add" };
    await f.c.submit(enter);
    await until(() => studio.hold?.release, "the add on its way");
    expect(f.type("testo nuovo")).toBe(true);
    studio.hold.release!();
    await until(() => !pg.attempts.attemptsNow().attempts["chat-a"], "the end");
    expect(sent(studio).filter((r) => r.method === "queue.add").map((r) => r.text)).toEqual(["ciao Studio"]);
    expect(f.c.latest.current.text, "the newer text stays the person's").toBe("testo nuovo");
  });

  it("a normal Return never carries retryUncertain", async () => {
    const { studio, f, pg } = await ready();
    for (const kind of ["lostAfter", "lostBefore", "notReceived"] as const) {
      studio.faults.push({ method: "queue.send", kind });
      f.c.latest.current = { ...f.c.latest.current, text: "" };
      await f.c.submit(enter);
      await until(() => !pg.attempts.attemptsNow().attempts["chat-a"]?.sending, "an end");
    }
    expect(studio.requests.filter((r) => r.method === "queue.send").every((r) => r.retryUncertain === undefined)).toBe(true);
  });
});

describe("a Return never waits: refused on the spot, nothing kept to act later", () => {
  for (const [what, set, line] of [
    ["an upload still loading", (f: any) => (f.c.latest.current = { ...f.c.latest.current, files: [{ id: "up", name: "a", size: 1, type: "t", loading: true }] }), "Un allegato si sta ancora caricando: non è partito niente."],
    ["the saved model still being read", (f: any) => f.load(false), "Sto ancora leggendo il modello scelto: non è partito niente."],
    ["a model pick in progress", (f: any) => (f.c.configuring.current = new Promise(() => {})), "Il cambio di modello non è ancora finito: non è partito niente."],
  ] as const) {
    it(`${what}`, async () => {
      const { studio, f, pg } = await ready();
      set(f);
      await f.c.submit(enter);
      expect(f.errors.at(-1)).toBe(line);
      expect(studio.requests).toEqual([]);
      expect(pg.attempts.attemptsNow().attempts["chat-a"]).toBeUndefined();
      expect(f.locked()).toBe(false);
    });
  }

  it("a launcher with no project", async () => {
    const { studio, f } = await launcher({ cwd: "" });
    await f.c.submit(enter);
    expect(f.errors.at(-1)).toBe("Manca il progetto in cui creare la chat su Studio: non è partito niente.");
    expect(studio.requests).toEqual([]);
  });

  it("the arbiter still reading, or unavailable: refused with its reason, never an ordinary send", async () => {
    const at = helper();
    let open!: () => void;
    const pg = await page(at.store, { gate: (call) => (call === "read" ? new Promise<void>((r) => (open = r)) : undefined) });
    const studio = new Studio();
    studio.chats.push({ id: "chat-a", provider: "codex" });
    const f = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "ciao" });
    pg.attempts.attemptsNow();
    await f.c.submit(enter);
    expect(f.errors.at(-1)).toBe("Sto leggendo le bozze salvate su questo Mac: riprova tra poco. Non è partito niente.");
    expect(studio.requests).toEqual([]);
    open();
    const silent = helper(undefined, { write: () => new Promise(() => {}), within: 30 });
    const pg2 = await page(silent.store);
    await pg2.memory.loadKeptDrafts();
    const g = field(pg2, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "ciao" });
    await until(() => pg2.attempts.attemptsNow().state === "open");
    // A write that never finishes: what it did is not known (version 4, «indeterminate»), the store is
    // unavailable until Cadrega opens again; that Return and every later one say so.
    await g.c.submit(enter);
    await until(() => pg2.attempts.attemptsNow().state === "unavailable", "unavailable");
    await until(() => g.errors.length > 0, "the Return's line");
    expect(g.errors.at(-1)).toBe("Il salvataggio su questo Mac non si è potuto confermare: non è partito niente, e da qui non si invia niente a «Studio» finché Cadrega non si riapre.");
    await g.c.submit(enter);
    expect(g.errors.at(-1)).toBe("Il salvataggio su questo Mac non si è potuto confermare: non è partito niente, e da qui non si invia niente a «Studio» finché Cadrega non si riapre.");
    expect(studio.requests).toEqual([]);
  });
});

describe("the held attempt: a row above the field, the field the person's", () => {
  async function held(options: Partial<Parameters<typeof field>[2]> = {}) {
    const t = await ready(options);
    t.studio.faults.push({ method: "queue.send", kind: "lostBefore" });
    await t.f.c.submit(enter);
    await until(() => t.f.row() && !t.f.row()!.sending, "held, no sender");
    return t;
  }

  it("the row says what is known; the field is empty and the person's", async () => {
    const { f } = await held();
    expect(f.row()!.attempt.content.text).toBe("ciao Studio");
    expect(f.row()!.attempt.state).toEqual({ kind: "unknown", received: "unknown" });
    expect(f.c.latest.current.text).toBe("");
    expect(f.type("altro"), "the field is the person's").toBe(true);
  });

  it("Return with nothing sendable: claim, the same ids, one message, one admission", async () => {
    const { studio, f } = await held();
    await f.c.submit(enter);
    await until(() => !f.row(), "done");
    const adds = sent(studio).filter((r) => r.method === "queue.add");
    expect(new Set(adds.map((r) => r.id)).size).toBe(1);
    expect(studio.rows.size).toBe(1);
    expect(studio.admissions).toBe(1);
  });

  it("Return with something in the field and an attempt held: refused, pointing at the row; the row's «Verifica e completa» works whatever the field holds and never touches it", async () => {
    const { studio, f } = await held();
    f.type("un altro messaggio");
    const before = sent(studio).length;
    await f.c.submit(enter);
    expect(f.errors.at(-1)).toBe("C'è un messaggio per Studio da verificare qui sopra.");
    expect(sent(studio).length).toBe(before);
    await f.c.completeHeld(f.row()!.attempt.attemptId, "pointer");
    await until(() => !f.row(), "done");
    expect(f.c.latest.current.text).toBe("un altro messaggio");
    expect(studio.admissions).toBe(1);
  });

  it("«Nuovo tentativo»: only onto an empty field; the content becomes the typed draft in one write, the field shows it", async () => {
    const { at, f, studio } = await held();
    f.type("x");
    await f.c.newAttemptFromRow(f.row()!.attempt.attemptId);
    expect(f.errors.at(-1)).toBe("Il campo di questa chat non è vuoto su questo Mac: svuotalo prima del nuovo tentativo.");
    f.c.latest.current = { ...f.c.latest.current, text: "" };
    f.c.keepDraft("chat-a", f.c.latest.current);
    // The emptied draft's save answered: nothing of chat-a's typed draft on this Mac any more.
    await until(async () => {
      const stored = await helper(at.folder).store.load();
      return stored.state === "open" && stored.drafts["chat-a"] === undefined;
    }, "the empty field saved");
    await f.c.newAttemptFromRow(f.row()!.attempt.attemptId);
    await until(() => !f.row(), "forgotten");
    expect(f.c.latest.current.text).toBe("ciao Studio");
    const reopened = await helper(at.folder).store.load();
    expect(reopened.state === "open" && (reopened.drafts["chat-a"] as { text: string }).text).toBe("ciao Studio");
    expect(studio.admissions).toBe(0);
  });

  it("«Dimentica»: the attempt let go on this Mac; the field untouched", async () => {
    const { f } = await held();
    f.type("resta");
    await f.c.forgetFromRow(f.row()!.attempt.attemptId);
    await until(() => !f.row(), "forgotten");
    expect(f.c.latest.current.text).toBe("resta");
  });

  it("nothing is dispatched by a read, a push or a remount", async () => {
    const { pg, studio } = await held();
    const before = studio.requests.length;
    field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" } });
    await pg.attempts.attemptsNow();
    await new Promise((r) => setTimeout(r, 30));
    expect(studio.requests.length).toBe(before);
  });
});

describe("two views, deadlines, the permission guard", () => {
  // Version 5 (one actor): only the document holding the drafts acts; a second view is refused and keeps
  // its text, and two Returns of the holder at once make one attempt.
  it("two views pressing Return at once: one attempt; the other keeps its text, and is told", async () => {
    const at = helper();
    const studio = new Studio();
    studio.chats.push({ id: "chat-a", provider: "codex" });
    const pa = await page(at.store);
    await pa.memory.loadKeptDrafts();
    const pb = await page(at.store, { side: true });
    await pb.memory.loadKeptDrafts();
    const a = field(pa, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "testo A" });
    const b = field(pb, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "testo B" });
    await until(() => pa.attempts.attemptsNow().state === "open");
    studio.hold = { method: "queue.add" };
    await Promise.all([a.c.submit(enter), a.c.submit(enter), b.c.submit(enter)]);
    await until(() => b.errors.length > 0, "the other view told");
    expect(b.c.latest.current.text, "the other view keeps its text").toBe("testo B");
    await until(() => typeof studio.hold?.release === "function", "the holder's add reached Studio");
    studio.hold!.release!();
    await until(() => !a.row() && sent(studio).some((r) => r.method === "queue.send"), "done");
    expect(sent(studio).filter((r) => r.method === "queue.add").map((r) => r.text)).toEqual(["testo A"]);
  });


  // Rewritten to version 5: the page never gives up on an arbiter call (the arbiter always answers).
  it("a begin the arbiter has not answered yet: the field stays locked, nothing is sent, one line after a few seconds; its answer then goes on", async () => {
    const at = helper();
    let open!: () => void;
    const pg = await page(at.store, { gate: (call) => (call === "begin" ? new Promise<void>((r) => (open = r)) : undefined) });
    await pg.memory.loadKeptDrafts();
    pg.attempts.timing.slow = 40;
    const studio = new Studio();
    studio.chats.push({ id: "chat-a", provider: "codex" });
    const f = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "resta qui" });
    await until(() => pg.attempts.attemptsNow().state === "open");
    await f.c.submit(enter);
    await new Promise((r) => setTimeout(r, 80));
    expect(pg.memory.keptDraftsNotice("Studio")).toBe("Su questo Mac il salvataggio per «Studio» non ha ancora risposto: il campo resta fermo finché non risponde.");
    expect(f.locked(), "the field stays locked").toBe(true);
    expect(f.type(" e altro"), "nothing typed meanwhile").toBe(false);
    expect(studio.requests).toEqual([]);
    open();
    await until(() => studio.admissions === 1 && !f.row(), "its answer applied, the Return goes on");
    expect(f.c.latest.current.text).toBe("");
    expect(sent(studio).filter((r) => r.method === "queue.add").map((r) => r.text)).toEqual(["resta qui"]);
  });

  // Rewritten to version 5: no page deadline; a finish refused because the store became unavailable.
  it("a finish refused because the store became unavailable: the page says the state on this Mac could not be updated, not that nothing was sent", async () => {
    let fail = false;
    const at = helper(undefined, { write: async (path, data) => { if (fail) throw new Error("ENOSPC"); await durableWrite(path, data); } });
    let release!: () => void;
    const pg = await page(at.store, { gate: (call) => (call === "finish" ? new Promise<void>((r) => (release = r)) : undefined) });
    await pg.memory.loadKeptDrafts();
    const studio = new Studio();
    studio.chats.push({ id: "chat-a", provider: "codex" });
    const f = field(pg, studio, { key: "chat-a", conversation: { id: "chat-a" }, text: "ciao" });
    await until(() => pg.attempts.attemptsNow().state === "open");
    await f.c.submit(enter);
    await until(() => studio.admissions === 1 && !!release, "admitted, its finish on its way");
    fail = true;
    expect(await at.store.save("other", { text: "x", files: [] }, 0)).toMatchObject({ failed: true });
    release();
    await until(() => f.errors.length, "said");
    expect(f.errors.at(-1)).toBe("Lo stato su questo Mac non si è potuto aggiornare: Studio può averlo ricevuto.");
    expect(pg.attempts.attemptsNow().state).toBe("unavailable");
  });

  it("a Return from the keyboard with a permission visible: nothing begins", async () => {
    const { studio, f, pg } = await ready({ via: "keyboard" });
    f.raise();
    await f.c.submit(enter);
    expect(studio.requests).toEqual([]);
    expect(pg.attempts.attemptsNow().attempts["chat-a"]).toBeUndefined();
  });

  it("a permission appearing before the first effect on Studio: not started, the attempt stays for a click", async () => {
    const slow = slowWriter();
    const at = helper(undefined, { write: slow.write });
    const { studio, f } = await ready({ via: "keyboard" }, at);
    slow.hold();
    await f.c.submit(enter);
    await until(() => f.locked());
    f.raise();
    slow.release();
    await until(() => f.row()?.attempt.state, "not started");
    expect(f.row()!.attempt.state).toEqual({ kind: "notStarted", reason: "permission" });
    expect(studio.requests).toEqual([]);
    // Its card says it («Non è partito: c'è un permesso da decidere.»): since the polish pass before
    // delivery 4 what a card shows is said there alone, not again in the page's line (Composer.tsx `runHeld`).
    expect(f.errors).toEqual([]);
  });
});

describe("the launcher: the owner's test, and its visit", () => {
  for (const [where, fault] of [
    ["create, made but its answer lost", { method: "conversation.create", kind: "lostAfter" }],
    ["add, made but its answer lost", { method: "queue.add", kind: "lostAfter" }],
    ["send, admitted but its answer lost", { method: "queue.send", kind: "lostAfter" }],
  ] as const) {
    it(`a break at ${where}, Cadrega reopened, Return: one chat, one message, one admission`, async () => {
      const first = await launcher();
      first.studio.faults.push(fault);
      await first.f.c.submit(enter);
      await until(() => first.f.row() && !first.f.row()!.sending, "held");
      // Reopened: a new helper (a new arbiter) on the same folder, a new page.
      const again = helper(first.at.folder);
      const pg = await page(again.store);
      await pg.memory.loadKeptDrafts();
      const f = field(pg, first.studio, { key: "new" });
      await until(() => f.row(), "the row found again");
      expect(f.row()!.sending).toBe(false);
      expect(f.c.latest.current.text, "the field empty: the draft went with the attempt").toBe("");
      await f.c.submit(enter);
      await until(() => !f.row(), "done");
      expect(first.studio.chats).toHaveLength(1);
      expect(first.studio.rows.size).toBe(1);
      expect(first.studio.admissions).toBe(1);
      expect(f.created).toHaveLength(1);
    });
  }

  it("a late success opens its chat only for the visit that made the gesture", async () => {
    const { studio, f } = await launcher();
    studio.hold = { method: "queue.send" };
    await f.c.submit(enter);
    await until(() => studio.hold?.release, "the send on its way");
    f.c.visit = 1; // the person went away and came back: another visit
    studio.hold.release!();
    await until(() => f.created.length, "created");
    expect(f.created).toEqual([["chat-1", 0]]);
  });
});
