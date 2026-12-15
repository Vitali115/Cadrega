import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("electron", () => ({ app: { commandLine: { hasSwitch: () => false } }, safeStorage: {} }));
import { DRAFTS_FILE, DRAFTS_LIMITS, draftsStore, durableWrite, type Sealer, type Snapshot } from "./drafts-store";

/**
 * Stage 3, the cut, version 4.2 (`p5-pagine-taglio.md`): ONE arbiter, ONE file, TWO records per key (the
 * typed draft, last save wins, and the attempt), each key's volatile CLEAR NUMBER, and ONE document
 * holding the typed drafts. Every row of its table; grants bound to a document (a reload in the same
 * webContents is a new document); calls taken in arrival order, a read included; saves numbered; a
 * write that hangs; two callers at once; the two handoffs of text (begin, «Nuovo tentativo») under a
 * crash at each point; the clear number's fence.
 */
const folders: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "cadrega-arbiter-"));
  folders.push(made);
  return made;
};
const sealer = (): Sealer => ({
  available: async () => true,
  seal: async (text) => Buffer.from(`sealed:${[...text].reverse().join("")}`),
  open: async (sealed) => {
    const raw = sealed.toString();
    if (!raw.startsWith("sealed:")) throw new Error("another key");
    return [...raw.slice(7)].reverse().join("");
  },
});
const draft = (text: string) => ({ text, files: [], selection: { provider: "codex" } });
const content = (text: string, conversationId?: string) => ({ text, attachments: [], selection: { provider: "codex" }, mode: "next_turn", ...(conversationId ? { conversationId } : { cwd: "/progetto" }) });
const grant = () => crypto.randomUUID();
const DOC = "doc-a";

async function opened(at = folder(), options: Parameters<typeof draftsStore>[4] = {}) {
  const store = draftsStore(at, sealer(), () => {}, () => false, options);
  // DOC, the composer surface's document, holds the drafts (version 4.2); its begin empties them (4.3).
  await store.load(DOC);
  return { at, store };
}
/** What a new start of the helper finds on disk: the typed draft's text and the attempt's text, per key. */
async function onDisk(at: string, key: string) {
  const again = draftsStore(at, sealer(), () => {});
  const loaded = await again.load();
  const snapshot = again.read();
  return {
    draft: loaded.state === "open" ? (loaded.drafts[key] as { text?: string } | undefined)?.text ?? null : "unavailable",
    attempt: (snapshot.attempts[key]?.attempt.content as { text?: string } | undefined)?.text ?? null,
    sending: snapshot.attempts[key]?.sending ?? false,
  };
}

// ── Every row of the table ──────────────────────────────────────────────────────────────────────

it("draft.save: last save wins, under the key's clear number, answered with it", async () => {
  const { at, store } = await opened();
  expect(await store.save("chat-a", draft("uno"), 0)).toEqual({});
  expect(await store.save("chat-a", draft("due"), 0)).toEqual({});
  expect(await onDisk(at, "chat-a")).toEqual({ draft: "due", attempt: null, sending: false });
  expect(await store.save("chat-a", null, 0)).toEqual({});
  expect(await onDisk(at, "chat-a")).toEqual({ draft: null, attempt: null, sending: false });
});

it("begin: with no attempt, made with new ids and the typed draft emptied in the same write; the clear number raised; yours", async () => {
  const { at, store } = await opened();
  await store.save("new", draft("primo messaggio"), 0);
  const g = grant();
  const taken = await store.begin("new", g, DOC, content("primo messaggio"));
  expect(taken).toMatchObject({ yours: true, clears: 1, attempt: { content: content("primo messaggio") } });
  if (!("attempt" in taken)) throw new Error("refused");
  expect(taken.attempt.ids.launchId).toMatch(/^[0-9a-f-]{36}$/);
  expect(taken.attempt.ids.queueId).toMatch(/^[0-9a-f-]{36}$/);
  expect(store.read()).toMatchObject({ attempts: { new: { sending: true } } });
  expect(await store.load()).toMatchObject({ clears: { new: 1 } });
  expect(await onDisk(at, "new")).toEqual({ draft: null, attempt: "primo messaggio", sending: false });
});

it("begin: a chat that exists has no launch id; the typed draft is emptied WHATEVER it holds (another view's later save too, declared)", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  await store.save("chat-a", draft("il mio"), 0, "doc-a", 1);
  await store.save("chat-a", draft("dell'altra vista"), 0, "doc-a", 2);
  const taken = await store.begin("chat-a", grant(), "doc-a", content("il mio", "chat-a"));
  expect(taken).toMatchObject({ yours: true });
  if (!("attempt" in taken)) throw new Error("refused");
  expect(taken.attempt.ids.launchId).toBeUndefined();
  expect(await onDisk(at, "chat-a")).toEqual({ draft: null, attempt: "il mio", sending: false });
});

it("begin: with an attempt there nothing changes (the clear number neither), the existing one is given back, not yours", async () => {
  const { store } = await opened();
  const first = await store.begin("chat-a", grant(), DOC, content("A", "chat-a"));
  await store.save("chat-a", draft("scritto dopo"), 1);
  const second = await store.begin("chat-a", grant(), DOC, content("B", "chat-a"));
  expect(second).toMatchObject({ yours: false, attempt: { content: { text: "A" } } });
  expect("attempt" in first && "attempt" in second && first.attempt.attemptId === second.attempt.attemptId).toBe(true);
  expect((await store.load()) as unknown).toMatchObject({ drafts: { "chat-a": { text: "scritto dopo" } }, clears: { "chat-a": 1 } });
});

it("begin: size and count limits are checked before anything is written", async () => {
  const { at, store } = await opened();
  expect(await store.begin("chat-a", grant(), DOC, content("x".repeat(DRAFTS_LIMITS.entryBytes)))).toEqual({ refused: "tooLong" });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
  expect(await store.load()).toMatchObject({ clears: {} });
  for (let i = 0; i < DRAFTS_LIMITS.attempts; i++) await store.begin(`chat-${i}`, grant(), DOC, content(`t${i}`, `chat-${i}`));
  expect(await store.begin("chat-one-more", grant(), DOC, content("una di più", "chat-one-more"))).toEqual({ refused: "full" });
});

it("claim: that attempt, no sender, a live grant: the sender, with no write; otherwise not yours or refused", async () => {
  const { at, store } = await opened();
  const g1 = grant();
  const taken = await store.begin("chat-a", g1, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  expect(await store.claim("chat-a", grant(), DOC, taken.attempt.attemptId), "it has a sender").toMatchObject({ yours: false });
  await store.finish(g1, { kind: "unknown" });
  const written = readFileSync(join(at, DRAFTS_FILE), "utf8");
  expect(await store.claim("chat-a", grant(), DOC, "another-attempt")).toEqual({ refused: "gone" });
  const g2 = grant();
  expect(await store.claim("chat-a", g2, DOC, taken.attempt.attemptId)).toMatchObject({ yours: true });
  expect(store.read().attempts["chat-a"]!.sending).toBe(true);
  expect(readFileSync(join(at, DRAFTS_FILE), "utf8"), "claim writes nothing").toBe(written);
});

it("finish: done removes the attempt; another outcome is stored as its last known state; only the live sender", async () => {
  const { at, store } = await opened();
  const g1 = grant();
  const taken = await store.begin("chat-a", g1, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  expect(await store.finish(grant(), { kind: "done" }), "not the sender").toEqual({ refused: "notSender" });
  expect(await store.finish(g1, { kind: "queued", error: "turno in corso" })).toEqual({ ok: true });
  expect(store.read().attempts["chat-a"]).toMatchObject({ sending: false, attempt: { state: { kind: "queued", error: "turno in corso" } } });
  expect(await store.finish(g1, { kind: "done" }), "no longer the sender").toEqual({ refused: "notSender" });
  const g2 = grant();
  await store.claim("chat-a", g2, DOC, taken.attempt.attemptId);
  expect(await store.finish(g2, { kind: "done" })).toEqual({ ok: true });
  expect(store.read().attempts["chat-a"]).toBeUndefined();
  expect(await onDisk(at, "chat-a")).toEqual({ draft: null, attempt: null, sending: false });
});

it("forget to draft («Nuovo tentativo»): only with no sender and the typed draft empty; one write; the clear number raised", async () => {
  const { at, store } = await opened();
  const g = grant();
  const taken = await store.begin("new", g, DOC, { ...content("da rifare"), attachments: [{ id: "file-1" }] });
  if (!("attempt" in taken)) throw new Error("refused");
  expect(await store.forget("new", taken.attempt.attemptId, "draft"), "while it is being sent").toEqual({ refused: "sending" });
  await store.finish(g, { kind: "unknown" });
  await store.save("new", draft("altro testo"), 1);
  expect(await store.forget("new", taken.attempt.attemptId, "draft")).toEqual({ refused: "draftNotEmpty" });
  await store.save("new", null, 1);
  const back = await store.forget("new", taken.attempt.attemptId, "draft");
  expect(back).toMatchObject({ clears: 2, draft: { text: "da rifare", files: [{ id: "file-1" }] } });
  expect(await onDisk(at, "new")).toEqual({ draft: "da rifare", attempt: null, sending: false });
});

it("forget to nothing («Dimentica»): only with no sender; the typed draft untouched, the clear number too", async () => {
  const { at, store } = await opened();
  const g = grant();
  const taken = await store.begin("chat-a", g, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.save("chat-a", draft("nuovo testo"), 1);
  expect(await store.forget("chat-a", taken.attempt.attemptId, "nothing")).toEqual({ refused: "sending" });
  await store.finish(g, { kind: "refused", reason: "no" });
  expect(await store.forget("chat-a", "someone-else", "nothing")).toEqual({ refused: "gone" });
  expect(await store.forget("chat-a", taken.attempt.attemptId, "nothing")).toEqual({ n: expect.any(Number) });
  expect(await onDisk(at, "chat-a")).toEqual({ draft: "nuovo testo", attempt: null, sending: false });
});

it("a grant ends when its outcome is recorded or its document ends (version 5: no page gives one up)", async () => {
  let release!: () => void;
  let hold = false;
  const { store } = await opened(folder(), {
    write: async (path, data) => {
      if (hold) await new Promise<void>((r) => (release = r));
      await durableWrite(path, data);
    },
  });
  // A begin whose write is under way when its document ends: the attempt may land, never with this sender.
  hold = true;
  const g = grant();
  const going = store.begin("chat-a", g, DOC, content("A", "chat-a"));
  await new Promise((r) => setTimeout(r, 20));
  store.pageGone(DOC);
  release();
  expect(await going).toMatchObject({ yours: false });
  expect(store.read().attempts["chat-a"]).toMatchObject({ sending: false });
  hold = false;
  // Its document gone, it holds the drafts no more: nothing of it is admitted.
  expect(await store.begin("chat-b", grant(), DOC, content("B", "chat-b"))).toEqual({ refused: "notHolder" });
  // The sender's document ends: the attempt has none now, and its finish authorizes nothing.
  await store.load("doc-2");
  const g3 = grant();
  expect(await store.begin("chat-c", g3, "doc-2", content("C", "chat-c"))).toMatchObject({ yours: true });
  store.pageGone("doc-2");
  expect(store.read().attempts["chat-c"]!.sending).toBe(false);
  expect(await store.finish(g3, { kind: "done" })).toEqual({ refused: "notSender" });
  expect(store.read().attempts["chat-c"]).toBeDefined();
});

it("read and push: none or held with sending, reading, unavailable; a monotone number; no push carries a clear number", async () => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {});
  const heard: Snapshot[] = [];
  store.subscribe((s) => heard.push(s));
  expect(store.read().state).toBe("reading");
  await store.load(DOC);
  const g = grant();
  await store.begin("chat-a", g, DOC, content("A", "chat-a"));
  await store.finish(g, { kind: "unknown" });
  expect(heard.map((s) => s.state)).toEqual(["open", "open", "open"]);
  expect(heard.map((s) => s.attempts["chat-a"]?.sending ?? null)).toEqual([null, true, false]);
  expect(heard.every((s) => !("clears" in s)), "a clear number travels with the read and the caller's own answers only").toBe(true);
  const numbers = heard.map((s) => s.n);
  expect([...numbers].sort((a, b) => a - b)).toEqual(numbers);
  expect(new Set(numbers).size).toBe(numbers.length);
  expect(store.read().n).toBeGreaterThanOrEqual(numbers.at(-1)!);
  // Volatile: a new start of the helper begins again with none.
  const again = draftsStore(at, sealer(), () => {});
  expect(await again.load()).toMatchObject({ state: "open", clears: {} });
});

// ── Grants bound to a document ──────────────────────────────────────────────────────────────────

it("a reload in the same webContents is a new document: the old document's grants are dead, its late answer authorizes nothing", async () => {
  const { store } = await opened();
  await store.load("doc-before-reload");
  const old = grant();
  const taken = await store.begin("chat-a", old, "doc-before-reload", content("A", "chat-a"));
  expect(taken).toMatchObject({ yours: true });
  store.pageGone("doc-before-reload");
  expect(store.read().attempts["chat-a"]!.sending, "no sender once its document is gone").toBe(false);
  expect(await store.finish(old, { kind: "done" })).toEqual({ refused: "notSender" });
  // The reloaded document (same webContents, a new document) completes it with its own grant.
  if (!("attempt" in taken)) throw new Error("refused");
  await store.load("doc-after-reload");
  const fresh = grant();
  expect(await store.claim("chat-a", fresh, "doc-after-reload", taken.attempt.attemptId)).toMatchObject({ yours: true });
  // A claim by the old document, arriving late, never takes it (version 5: it holds nothing).
  expect(await store.claim("chat-a", grant(), "doc-before-reload", taken.attempt.attemptId)).toEqual({ refused: "notHolder" });
  // The same grant id from another document is never that grant.
  expect(await store.finish(fresh, { kind: "unknown" })).toMatchObject({ ok: true });
  const reused = grant();
  await store.claim("chat-a", reused, "doc-after-reload", taken.attempt.attemptId);
  expect(await store.claim("chat-b", reused, "doc-other", "x")).toEqual({ refused: "spent" });
});

it("a grant is spent once: the same id after finish, and from another document, is refused", async () => {
  const { store } = await opened();
  const g = grant();
  const taken = await store.begin("chat-a", g, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  expect(await store.claim("chat-a", g, DOC, taken.attempt.attemptId), "after finish").toEqual({ refused: "spent" });
  expect(await store.begin("chat-b", g, DOC, content("B", "chat-b")), "after finish").toEqual({ refused: "spent" });
  expect(await store.finish(g, { kind: "done" })).toEqual({ refused: "notSender" });
  const k = grant();
  expect(await store.claim("chat-a", k, DOC, taken.attempt.attemptId)).toMatchObject({ yours: true });
  expect(await store.finish(k, { kind: "unknown" })).toMatchObject({ ok: true });
  expect(await store.claim("chat-a", k, "doc-other", taken.attempt.attemptId), "from another document").toEqual({ refused: "spent" });
  // A live grant is one call: a second begin under it, for another key, is refused and writes nothing.
  const once = grant();
  expect(await store.begin("chat-x", once, DOC, content("X", "chat-x"))).toMatchObject({ yours: true });
  expect(await store.begin("chat-y", once, DOC, content("Y", "chat-y"))).toEqual({ refused: "spent" });
  expect(store.read().attempts["chat-y"]).toBeUndefined();
});

// ── One document holds the typed drafts (version 4.2) ───────────────────────────────────────────

it("the composer surface's document that last read the drafts holds them: a later read takes its place; any other document's read or save is refused", async () => {
  const { at, store } = await opened();
  expect(await store.load("doc-a")).toMatchObject({ state: "open" });
  expect(await store.save("new", draft("di A"), 0, "doc-a", 1)).toEqual({});
  // The composer surface reloaded: its new document reads, and holds them from then on.
  expect(await store.load("doc-b")).toMatchObject({ state: "open", drafts: { new: { text: "di A" } } });
  expect(await store.save("new", draft("di A, dopo"), 0, "doc-a", 2), "the earlier document, still alive").toEqual({ failed: true, notHolder: true });
  expect(await store.save("new", draft("di B"), 0, "doc-b", 1)).toEqual({});
  // Another page of that helper (a side composer): neither its read nor its save.
  expect(await store.load("side", false)).toEqual(expect.objectContaining({ state: "unavailable", reason: "notHolder" }));
  expect(await store.save("new", draft("del lato"), 0, "side", 1)).toEqual({ failed: true, notHolder: true });
  expect(await onDisk(at, "new")).toMatchObject({ draft: "di B" });
});

it("a read is a transition: taken in the order it arrives, it answers each draft with its clear number as they were together", async () => {
  let release!: () => void;
  let hold = false;
  const { store } = await opened(folder(), {
    write: async (path, data) => {
      if (hold) {
        hold = false;
        await new Promise<void>((r) => (release = r));
      }
      await durableWrite(path, data);
    },
  });
  await store.load("doc-a");
  await store.save("new", draft("T"), 0, "doc-a", 1);
  const before = store.load("doc-a");
  hold = true;
  const g = grant();
  const begun = store.begin("new", g, "doc-a", content("T"));
  const after = store.load("doc-a");
  await new Promise((r) => setTimeout(r, 20));
  release();
  expect(await before).toEqual(expect.objectContaining({ state: "open", drafts: { new: draft("T") }, clears: {}, setAside: 0 }));
  expect(await begun).toMatchObject({ yours: true });
  expect(await after).toEqual(expect.objectContaining({ state: "open", drafts: {}, clears: { new: 1 }, setAside: 0 }));
});

it("a document gone holds the drafts no more: its save, queued before or made after, is refused", async () => {
  let release!: () => void;
  let hold = true;
  const { at, store } = await opened(folder(), {
    write: async (path, data) => {
      if (hold) {
        hold = false;
        await new Promise<void>((r) => (release = r));
      }
      await durableWrite(path, data);
    },
  });
  await store.load("doc-b");
  const blocker = store.save("chat-x", draft("altro"), 0);
  await new Promise((r) => setTimeout(r, 10));
  const queued = store.save("new", draft("di B"), 0, "doc-b", 1);
  store.pageGone("doc-b");
  release();
  await blocker;
  expect(await queued).toEqual({ failed: true, notHolder: true });
  expect(await store.save("new", draft("di B, dopo"), 0, "doc-b", 2)).toEqual({ failed: true, notHolder: true });
  expect(await store.load("doc-b"), "nor read again").toEqual(expect.objectContaining({ state: "unavailable", reason: "notHolder" }));
  expect(await onDisk(at, "new")).toEqual({ draft: null, attempt: null, sending: false });
});

// ── Saves in order; transitions by their grant ──────────────────────────────────────────────────

it("save unacknowledged at Return → after done and a restart the draft is empty", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  // T typed: its save leaves; Return before its answer: the arbiter takes them in the order they arrive.
  const saving = store.save("new", draft("T"), 0, "doc-a", 1);
  const g = grant();
  const taken = store.begin("new", g, "doc-a", content("T"));
  await saving;
  expect(await taken).toMatchObject({ yours: true });
  expect(await store.finish(g, { kind: "done" })).toMatchObject({ ok: true });
  expect(await onDisk(at, "new"), "after a restart: no T as a typed draft, no attempt").toEqual({ draft: null, attempt: null, sending: false });
});

it("a save numbered lower than one already taken from that document for that key is refused; begin, finish and forget never are, whatever saves came first", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  await store.save("new", draft("T"), 0, "doc-a", 1);
  const g = grant();
  const taken = await store.begin("new", g, "doc-a", content("T"));
  if (!("attempt" in taken)) throw new Error("refused");
  // A save numbered after the begin reaches the arbiter before its finish: the finish is still the sender's.
  expect(await store.save("new", draft("dopo"), 1, "doc-a", 5)).toEqual({});
  expect(await store.finish(g, { kind: "unknown" })).toEqual({ ok: true });
  expect(await store.save("new", draft("vecchio"), 1, "doc-a", 3), "lower than one taken").toEqual({ failed: true });
  expect(await store.save("new", draft("vecchio"), 1, "doc-a", 5), "the same number again").toEqual({ failed: true });
  expect(await store.forget("new", taken.attempt.attemptId, "nothing", "doc-a")).toEqual({ n: expect.any(Number) });
  expect(await store.save("chat-b", draft("B"), 0, "doc-a", 2), "another key has its own order").toEqual({});
  expect(await onDisk(at, "new")).toEqual({ draft: "dopo", attempt: null, sending: false });
});

it("the state names each attempt's sending grant; finish acts only for the grant's own document, the holder", async () => {
  const { store } = await opened();
  await store.load("doc-a");
  const g = grant();
  await store.begin("new", g, "doc-a", content("T"));
  expect(store.read().attempts.new).toMatchObject({ sending: true, sender: g });
  expect(store.read().attempts.new!.attempt).not.toHaveProperty("origin");
  // Another document that read the grant in the state cannot finish it.
  expect(await store.finish(g, { kind: "done" }, "doc-b")).toEqual({ refused: "notSender" });
  expect(store.read().attempts.new).toMatchObject({ sending: true, sender: g });
  expect(await store.finish(g, { kind: "unknown" }, "doc-a")).toEqual({ ok: true });
  expect(store.read().attempts.new!.sending).toBe(false);
  expect(store.read().attempts.new!.sender).toBeUndefined();
});

// ── Version 5: one actor; a Return names its clear number; the arbiter always answers ──────────────

it("one actor: every call from a document that does not hold the drafts is refused; a later read takes the holder's place and ends the earlier holder's grants", async () => {
  const { store } = await opened();
  await store.load("doc-a");
  const g = grant();
  const taken = await store.begin("chat-a", g, "doc-a", content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  // A side composer, a Media view, any other page: refused for every call.
  expect(await store.load("side", false)).toEqual(expect.objectContaining({ state: "unavailable", reason: "notHolder" }));
  expect(await store.save("chat-a", draft("x"), 1, "side", 1)).toEqual({ failed: true, notHolder: true });
  expect(await store.begin("chat-b", grant(), "side", content("B", "chat-b"))).toEqual({ refused: "notHolder" });
  expect(await store.claim("chat-a", grant(), "side", taken.attempt.attemptId)).toEqual({ refused: "notHolder" });
  expect(await store.forget("chat-a", taken.attempt.attemptId, "nothing", "side")).toEqual({ refused: "notHolder" });
  expect(await store.finish(g, { kind: "done" }, "side")).toEqual({ refused: "notSender" });
  expect(await store.reset({ reason: "unopenable", incarnation: 0 }, "side")).toEqual({ refused: "notHolder" });
  // A new document of the composer surface reads: it holds the drafts; doc-a's grant is dead.
  await store.load("doc-b");
  expect(store.read().attempts["chat-a"]!.sending).toBe(false);
  expect(await store.finish(g, { kind: "done" }, "doc-a")).toEqual({ refused: "notSender" });
  expect(await store.begin("chat-b", grant(), "doc-a", content("B", "chat-b"))).toEqual({ refused: "notHolder" });
  expect(await store.claim("chat-a", grant(), "doc-b", taken.attempt.attemptId)).toMatchObject({ yours: true });
});

it("a Return names the clear number of the field's content: under an older one it is refused and changes nothing", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  await store.save("new", draft("T"), 0, "doc-a", 1);
  const g = grant();
  expect(await store.begin("new", g, "doc-a", content("T"), 0)).toMatchObject({ yours: true, clears: 1 });
  await store.finish(g, { kind: "done" }, "doc-a");
  // The old screen still showed T under number 0: its Return is refused, nothing made.
  expect(await store.begin("new", grant(), "doc-a", content("T"), 0)).toEqual({ refused: "stale" });
  expect(await onDisk(at, "new")).toEqual({ draft: null, attempt: null, sending: false });
  expect(await store.begin("new", grant(), "doc-a", content("U"), 1)).toMatchObject({ yours: true, clears: 2 });
});

it("the arbiter always answers: while the first read waits, every other call is «reading» at once; a read waits for it", async () => {
  const at = folder();
  let open!: () => void;
  const waiting = new Promise<void>((r) => (open = r));
  const slow: Sealer = { ...sealer(), available: async () => (await waiting, true) };
  const store = draftsStore(at, slow, () => {});
  const first = store.load("doc-a");
  const started = Date.now();
  expect(await store.save("new", draft("T"), 0, "doc-a", 1)).toEqual({ failed: true, reading: true });
  expect(await store.begin("new", grant(), "doc-a", content("T"), 0)).toEqual({ refused: "reading" });
  expect(await store.finish(grant(), { kind: "done" }, "doc-a")).toEqual({ refused: "reading" });
  expect(await store.reset({ reason: "unopenable", incarnation: 0 }, "doc-a")).toEqual({ refused: "reading" });
  expect(Date.now() - started, "at once").toBeLessThan(200);
  expect(store.read().state).toBe("reading");
  open();
  expect(await first).toMatchObject({ state: "open", drafts: {} });
  expect(await store.save("new", draft("T"), 0, "doc-a", 2)).toEqual({});
});

it("the deadline counts from a call's arrival, the queue included: behind a write that hangs, every queued call is refused at once when it passes", async () => {
  let hang = false;
  const { store } = await opened(folder(), {
    within: 80,
    write: async (path, data) => {
      if (hang) await new Promise(() => {});
      await durableWrite(path, data);
    },
  });
  await store.load("doc-a");
  hang = true;
  const started = Date.now();
  const first = store.save("a", draft("x"), 0, "doc-a", 1);
  await new Promise((r) => setTimeout(r, 40));
  const queued = store.save("b", draft("y"), 0, "doc-a", 2);
  const again = store.begin("c", grant(), "doc-a", content("z", "c"), 0);
  expect(await first).toEqual({ failed: true });
  expect(await queued).toEqual({ failed: true });
  expect(await again).toEqual({ refused: "writeLate" });
  expect(Date.now() - started, "nothing waited for the hung write past its own deadline").toBeLessThan(400);
  expect(store.read()).toMatchObject({ state: "unavailable", reason: "writeLate" });
  // A call that missed its deadline: no «Ricomincia da vuoto…» in this process.
  expect(await store.reset({ reason: "writeLate", incarnation: store.read().incarnation }, "doc-a")).toEqual({ refused: "writeLate" });
});

// ── The clear number (version 4.1), within the document that holds the drafts ──────────────────

it("a save made before the Return and taken after begin is refused (an upload's end under its attach's number); after done and a restart the draft is empty", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  const g = grant();
  expect(await store.begin("new", g, "doc-a", content("T"))).toMatchObject({ yours: true });
  expect(await store.save("new", draft("T"), 0, "doc-a", 1)).toEqual({ failed: true, stale: true });
  expect(await store.finish(g, { kind: "done" })).toMatchObject({ ok: true });
  expect(await onDisk(at, "new"), "nothing for a Return to send again").toEqual({ draft: null, attempt: null, sending: false });
});

it("after the refusal the page reads again: content and number together, then its change is saved", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  await store.begin("new", grant(), "doc-a", content("T"));
  const refused = await store.save("new", draft("T"), 0, "doc-a", 1);
  expect(refused).toMatchObject({ stale: true });
  // Version 4.3: a refusal carries no number; the page reads again, and its content and number come together.
  const read = await store.load("doc-a");
  expect(read).toMatchObject({ drafts: {}, clears: { new: 1 } });
  expect(await store.save("new", draft("T e poi"), read.state === "open" ? read.clears.new! : -1, "doc-a", 2)).toEqual({});
  expect(await onDisk(at, "new")).toEqual({ draft: "T e poi", attempt: "T", sending: false });
});

it("a save taken before the holder's begin is emptied by it", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  expect(await store.save("chat-b", draft("W"), 0, "doc-a", 2)).toEqual({});
  expect(await store.begin("chat-b", grant(), "doc-a", content("W", "chat-b"))).toMatchObject({ yours: true, clears: 1 });
  expect(await onDisk(at, "chat-b"), "the holder's own send empties it").toEqual({ draft: null, attempt: "W", sending: false });
});

it("a save made before «Nuovo tentativo» and taken after forget(to: draft) is refused; the draft is the attempt's content", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  const g = grant();
  const taken = await store.begin("new", g, "doc-a", content("T"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  expect(await store.forget("new", taken.attempt.attemptId, "draft", "doc-a")).toMatchObject({ clears: 2, draft: { text: "T" } });
  expect(await store.save("new", draft("V"), 1, "doc-a", 1)).toEqual({ failed: true, stale: true });
  expect(await onDisk(at, "new")).toEqual({ draft: "T", attempt: null, sending: false });
});

it("after the refusal following «Nuovo tentativo» the page reads again, then its change is saved", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  const g = grant();
  const taken = await store.begin("new", g, "doc-a", content("T"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  await store.forget("new", taken.attempt.attemptId, "draft", "doc-a");
  const refused = await store.save("new", draft("V"), 1, "doc-a", 1);
  expect(refused).toMatchObject({ stale: true });
  const read = await store.load("doc-a");
  expect(read).toMatchObject({ drafts: { new: { text: "T" } }, clears: { new: 2 } });
  expect(await store.save("new", draft("V2"), read.state === "open" ? read.clears.new! : -1, "doc-a", 2)).toEqual({});
  expect(await onDisk(at, "new")).toEqual({ draft: "V2", attempt: null, sending: false });
});

it("a save taken before forget(to: draft) leaves the draft not empty: «Nuovo tentativo» is refused, nothing replaced", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  const g = grant();
  const taken = await store.begin("new", g, "doc-a", content("T"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  expect(await store.save("new", draft("V"), 1, "doc-a", 1)).toEqual({});
  expect(await store.forget("new", taken.attempt.attemptId, "draft", "doc-a")).toEqual({ refused: "draftNotEmpty" });
  expect(await onDisk(at, "new")).toEqual({ draft: "V", attempt: "T", sending: false });
});

// ── A write that hangs or fails; a file that does not open ──────────────────────────────────────

it("a write that does not finish in time: unavailable for this process's life, nothing else admitted, never waits behind it; what it did is read at the next start", async () => {
  let hang = false;
  const { at, store } = await opened(folder(), {
    within: 50,
    write: async (path, data) => {
      if (hang) await new Promise(() => {});
      await durableWrite(path, data);
    },
  });
  await store.save("chat-a", draft("salvato"), 0);
  hang = true;
  const g = grant();
  expect(await store.begin("chat-a", g, DOC, content("A", "chat-a"))).toEqual({ refused: "writeLate" });
  expect(store.read()).toMatchObject({ state: "unavailable", reason: "writeLate", attempts: {} });
  // Every transition is refused at once, a rival included; no start again from empty for this reason.
  const started = Date.now();
  expect(await store.begin("chat-a", grant(), DOC, content("B", "chat-a"))).toEqual({ refused: "writeLate" });
  expect(await store.save("chat-a", draft("altro"), 0)).toMatchObject({ failed: true });
  expect(await store.reset({ reason: "writeLate", incarnation: store.read().incarnation })).toEqual({ refused: "writeLate" });
  expect(Date.now() - started).toBeLessThan(40);
  // The helper starts again: this write never landed, so the durable state is as it was.
  expect(await onDisk(at, "chat-a")).toEqual({ draft: "salvato", attempt: null, sending: false });
});

it("a write that fails: unavailable for this process's life; nothing half-done on disk", async () => {
  let fail = false;
  const { at, store } = await opened(folder(), {
    write: async (path, data) => {
      if (fail) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      await durableWrite(path, data);
    },
  });
  await store.save("new", draft("T"), 0);
  fail = true;
  expect(await store.begin("new", grant(), DOC, content("T"))).toEqual({ refused: "writeFailed" });
  expect(store.read().state).toBe("unavailable");
  expect(await onDisk(at, "new")).toEqual({ draft: "T", attempt: null, sending: false });
});

it("an existing file that cannot be read is unavailable, never empty, never written over", async () => {
  const at = folder();
  writeFileSync(join(at, DRAFTS_FILE), "{}");
  const { chmodSync } = await import("node:fs");
  chmodSync(join(at, DRAFTS_FILE), 0);
  try {
    const store = draftsStore(at, sealer(), () => {});
    expect(await store.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "unreadable" }));
    expect(store.read().state).toBe("unavailable");
    expect(await store.begin("new", grant(), DOC, content("T"))).toEqual({ refused: "unreadable" });
  } finally {
    chmodSync(join(at, DRAFTS_FILE), 0o600);
  }
  expect(readFileSync(join(at, DRAFTS_FILE), "utf8")).toBe("{}");
});

it("a present but invalid record makes the whole file unavailable, as it is: every shape", async () => {
  const sealedText = (value: unknown) => Buffer.from(`sealed:${[...JSON.stringify(value)].reverse().join("")}`).toString("base64");
  const attempt = { attemptId: "a-1", ids: { queueId: "q-1" }, content: content("T"), at: 1 };
  const bad: Array<[string, unknown]> = [
    ["not an object", []],
    ["an unknown version", { version: 9, keys: {} }],
    ["keys not an object", { version: 3, keys: "x" }],
    ["keys an array (version 4.2)", { version: 3, keys: [] }],
    ["keys missing", { version: 3 }],
    ["version 1's drafts an array", { version: 1, drafts: [] }],
    ["both envelopes at once", { version: 3, keys: {}, drafts: {} }],
    ["an entry that is an array", { version: 3, keys: { new: [] } }],
    ["a draft record that is an array", { version: 3, keys: { new: { draft: ["x"] } } }],
    ["a key that is not a key", { version: 3, keys: { "no/slash": { draft: { sealed: sealedText(draft("T")), at: 1 } } } }],
    ["an entry that is not an object", { version: 3, keys: { new: 7 } }],
    ["a draft with no sealed text", { version: 3, keys: { new: { draft: { at: 1 } } } }],
    ["an attempt sealed null", { version: 3, keys: { new: { attempt: { sealed: null } } } }],
    ["an attempt sealed with another key", { version: 3, keys: { new: { attempt: { sealed: Buffer.from("altro").toString("base64") } } } }],
    ["an attempt with no ids", { version: 3, keys: { new: { attempt: { sealed: sealedText({ ...attempt, ids: undefined }) } } } }],
    ["a draft that opens to nothing", { version: 3, keys: { new: { draft: { sealed: sealedText(null), at: 1 } } } }],
    ["a version 1 draft that does not open", { version: 1, drafts: { new: { sealed: Buffer.from("altro").toString("base64"), at: 1 } } }],
  ];
  for (const [what, file] of bad) {
    const at = folder();
    const original = JSON.stringify(file);
    writeFileSync(join(at, DRAFTS_FILE), original);
    const store = draftsStore(at, sealer(), () => {});
    expect(await store.load(), what).toMatchObject({ state: "unavailable", reason: "unopenable" });
    expect(await store.begin("new", grant(), DOC, content("T")), what).toEqual({ refused: "unopenable" });
    expect(readFileSync(join(at, DRAFTS_FILE), "utf8"), what).toBe(original);
  }
  // The installed line's file (version 1) and a valid one open.
  const at = folder();
  writeFileSync(join(at, DRAFTS_FILE), JSON.stringify({ version: 1, drafts: { new: { sealed: sealedText(draft("di prima")), at: 1 } } }));
  expect(await onDisk(at, "new")).toEqual({ draft: "di prima", attempt: null, sending: false });
  writeFileSync(join(at, DRAFTS_FILE), JSON.stringify({ version: 3, keys: { new: { attempt: { sealed: sealedText(attempt) } } } }));
  expect(await onDisk(at, "new")).toEqual({ draft: null, attempt: "T", sending: false });
});

// ── Two callers at once ─────────────────────────────────────────────────────────────────────────

it("two begins at once for one key: one attempt, one yours; the other is given the winner", async () => {
  const { at, store } = await opened();
  await store.load("doc-a");
  await store.save("chat-a", draft("testo A"), 0);
  const [first, second] = await Promise.all([
    store.begin("chat-a", grant(), "doc-a", content("testo A", "chat-a")),
    store.begin("chat-a", grant(), "doc-a", content("testo B", "chat-a")),
  ]);
  expect([first, second].filter((t) => "yours" in t && t.yours)).toHaveLength(1);
  expect(second).toMatchObject({ yours: false, attempt: { content: { text: "testo A" } } });
  expect(await onDisk(at, "chat-a")).toEqual({ draft: null, attempt: "testo A", sending: false });
});

it("two claims at once: one sender; while claimed, forget is refused", async () => {
  const { store } = await opened();
  const g = grant();
  const taken = await store.begin("chat-a", g, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  const [c1, c2] = await Promise.all([
    store.claim("chat-a", grant(), "doc-a", taken.attempt.attemptId),
    store.claim("chat-a", grant(), "doc-b", taken.attempt.attemptId),
  ]);
  expect([c1, c2].filter((t) => "yours" in t && t.yours)).toHaveLength(1);
  expect(await store.forget("chat-a", taken.attempt.attemptId, "nothing")).toEqual({ refused: "sending" });
});

it("forget committed before a claim of the same attempt: the claim is refused, never turned into anything else", async () => {
  const { store } = await opened();
  const g = grant();
  const taken = await store.begin("chat-a", g, DOC, content("A", "chat-a"));
  if (!("attempt" in taken)) throw new Error("refused");
  await store.finish(g, { kind: "unknown" });
  const [forgotten, claimed] = await Promise.all([
    store.forget("chat-a", taken.attempt.attemptId, "nothing"),
    store.claim("chat-a", grant(), DOC, taken.attempt.attemptId),
  ]);
  expect(forgotten).toEqual({ n: expect.any(Number) });
  expect(claimed).toEqual({ refused: "gone" });
  // A new attempt under the same key is not the one the old claim named.
  const fresh = await store.begin("chat-a", grant(), DOC, content("B", "chat-a"));
  if (!("attempt" in fresh)) throw new Error("refused");
  expect(await store.claim("chat-a", grant(), DOC, taken.attempt.attemptId)).toEqual({ refused: "gone" });
});

// ── The two handoffs under a crash at each point ────────────────────────────────────────────────

/** A writer that «crashes» at a point of the durable write: before anything, after the temporary file, after the rename. */
function crashing(point: "before" | "temporary" | "renamed") {
  let armed = false;
  const write = async (path: string, data: string) => {
    if (!armed) return durableWrite(path, data);
    if (point === "before") throw new Error("crash");
    if (point === "temporary") {
      writeFileSync(`${path}.crashed.tmp`, data);
      throw new Error("crash");
    }
    await durableWrite(path, data);
    throw new Error("crash after the rename, before the answer");
  };
  return { write, arm: () => (armed = true) };
}

for (const point of ["before", "temporary", "renamed"] as const) {
  it(`begin's handoff under a crash ${point === "before" ? "before the write" : point === "temporary" ? "after the temporary file" : "after the rename, before the answer"}: T is in exactly one record`, async () => {
    const crash = crashing(point);
    const { at, store } = await opened(folder(), { write: crash.write });
    await store.save("new", draft("T"), 0);
    crash.arm();
    const answer = await store.begin("new", grant(), DOC, content("T"));
    expect(answer).toMatchObject({ refused: expect.any(String) });
    const found = await onDisk(at, "new");
    expect(found.sending).toBe(false);
    expect([found.draft, found.attempt]).toEqual(point === "renamed" ? [null, "T"] : ["T", null]);
  });

  it(`«Nuovo tentativo»'s handoff under a crash ${point === "before" ? "before the write" : point === "temporary" ? "after the temporary file" : "after the rename, before the answer"}: T is in exactly one record`, async () => {
    const crash = crashing(point);
    const { at, store } = await opened(folder(), { write: crash.write });
    const g = grant();
    const taken = await store.begin("new", g, DOC, content("T"));
    if (!("attempt" in taken)) throw new Error("refused");
    await store.finish(g, { kind: "unknown" });
    crash.arm();
    const answer = await store.forget("new", taken.attempt.attemptId, "draft");
    expect(answer).toMatchObject({ refused: expect.any(String) });
    const found = await onDisk(at, "new");
    expect([found.draft, found.attempt]).toEqual(point === "renamed" ? ["T", null] : [null, "T"]);
  });
}

it("finish done under a crash: the attempt is there or not, the draft (emptied at begin) never comes back", async () => {
  for (const point of ["before", "renamed"] as const) {
    const crash = crashing(point);
    const { at, store } = await opened(folder(), { write: crash.write });
    await store.save("new", draft("T"), 0);
    const g = grant();
    await store.begin("new", g, DOC, content("T"));
    crash.arm();
    await store.finish(g, { kind: "done" });
    const found = await onDisk(at, "new");
    expect(found.draft, point).toBeNull();
    expect(found.attempt, point).toBe(point === "renamed" ? null : "T");
  }
});

it("after every start there is no sender", async () => {
  const { at, store } = await opened();
  await store.begin("chat-a", grant(), DOC, content("A", "chat-a"));
  expect(store.read().attempts["chat-a"]!.sending).toBe(true);
  expect(await onDisk(at, "chat-a")).toMatchObject({ attempt: "A", sending: false });
});

