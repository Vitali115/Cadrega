// Sol's page probes of its first and second readings (p5-pagine-verifica.md, p5-pagine-verifica-2.md),
// after the conductor's cut (version 3). Each keeps its name. Where it asserted the old mechanism's
// shape («sealing», revisions, the field's modes) it is rewritten to assert the cut; where the thing it
// guarded no longer exists it is deleted, said here. The two Stop probes of the second reading are in
// stopSubject.test.ts; the arbiter's own probes in apps/desktop/arbiterIndependent.test.ts.
import { readFile } from "node:fs/promises";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFTS_FILE } from "../../../desktop/drafts-store";
import { ModelStore } from "../models";
import { servesOtherComputer } from "../inWindow";
import { field, helper, page, slowWriter, Studio, turns, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };
const sent = (studio: Studio) => studio.requests.filter((r) => ["conversation.create", "queue.add", "queue.send", "queue.edit", "queue.remove"].includes(r.method));
const existing = { key: "chat-a", conversation: { id: "chat-a" } };
function studioOfChat() {
  const studio = new Studio();
  studio.chats.push({ id: "chat-a", provider: "codex" });
  return studio;
}
async function opened(at = helper(), options: Parameters<typeof page>[1] = {}) {
  const pg = await page(at.store, options);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state !== "reading", "the arbiter read");
  return pg;
}
function real(ctx: Record<string, unknown>, source: string, start: string, end: string, name: string) {
  const begin = source.indexOf(start);
  const code = ts.transpileModule(source.slice(begin, source.indexOf(end, begin)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", `with(ctx){${code}; return ${name};}`)(ctx);
}

// ── First reading ───────────────────────────────────────────────────────────────────────────────

// Rewritten: there is no optimistic attempt any more; what a remounted field could take for one is the
// field locked by the gesture's round trip. Asserted: nothing leaves before the arbiter's write, from the
// first field or a remounted one, and the remount's Return does nothing.
it("a remount cannot recover an optimistic attempt before the seal commits", async () => {
  const slow = slowWriter();
  const at = helper(undefined, { write: slow.write });
  const pg = await opened(at);
  const studio = new Studio();
  const first = field(pg, studio, { key: "new", text: "hello Studio" });
  slow.hold();
  await first.c.submit(enter);
  await until(() => first.locked(), "the gesture's lock");
  first.stop();
  const remounted = field(pg, studio, { key: "new" });
  expect(remounted.row(), "no attempt before the arbiter wrote it").toBeUndefined();
  await remounted.c.submit(enter);
  await turns(100);
  expect(studio.requests, "no create/add/send before the arbiter's write").toEqual([]);
  slow.release();
  await until(() => studio.admissions === 1, "the first gesture's run");
  expect(studio.chats).toHaveLength(1);
});

// Rewritten to version 5 (one actor: only the document holding the drafts acts; no second view sends).
// Asserted: after its Return made an attempt Studio left unsettled, the distinct text the person then
// types in the same field stays there and is stored at once.
it("a CAS conflict preserves distinct text already typed in the stale view", async () => {
  const at = helper();
  const pb = await opened(at);
  const studio = studioOfChat();
  const b = field(pb, studio, { ...existing, text: "A's text" });
  b.c.client.request = (command: any) => studio.request(command);
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  await b.c.submit(enter);
  await until(() => b.row() && !b.row()!.sending, "the attempt held");
  const bText = "B's different text";
  expect(b.type(bText)).toBe(true);
  expect(b.c.latest.current.text).toBe(bText);
  await until(async () => {
    const loaded = await helper(at.folder).store.load();
    return loaded.state === "open" && (loaded.drafts["chat-a"] as { text?: string } | undefined)?.text === bText;
  }, "B's text stored");
  expect(pb.memory.keptDraftUnsaved("chat-a")).toBe(false);
});


// Green as the cut asserts it: an unreadable file is unavailable; a Return is refused; the file as it was.
it("a failed read of an existing seal cannot report no attempt and overwrite it", async () => {
  const at = helper();
  await at.store.load("old-doc"); // glue (version 5): the acting document holds the drafts
  await at.store.begin("new", crypto.randomUUID(), "old-doc", { text: "original text", attachments: [], cwd: "/p", selection: { provider: "codex" }, mode: "next_turn", computer: "Studio" });
  const path = join(at.folder, DRAFTS_FILE);
  const original = await readFile(path, "utf8");
  chmodSync(path, 0);
  let outcome: unknown;
  try {
    const pg = await opened(helper(at.folder));
    const studio = new Studio();
    const f = field(pg, studio, { key: "new" });
    const state = pg.attempts.attemptsNow().state;
    f.type("replacement");
    await f.c.submit(enter);
    outcome = { state, methods: studio.requests.map((r) => r.method) };
  } finally {
    chmodSync(path, 0o600);
  }
  expect({ ...(outcome as object), originalPreserved: (await readFile(path, "utf8")) === original }).toEqual({ state: "unavailable", methods: [], originalPreserved: true });
});

// Declared (the conductor): «Apri» is another process, outside the arbiter; its voice call's typed
// text goes to the call as on the installed line, and is not a recoverable send. Asserted: that, and
// that «Apri» has no arbiter at all.
it("a keyboard Return on a remote Apri voice call cannot send text before a seal", async () => {
  const at = helper();
  const pg = await page(at.store, { apri: true });
  expect(pg.attempts.ARBITER, "«Apri»: no arbiter").toBe(false);
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "typed in the call" });
  const voiceCommands: string[] = [];
  Object.assign(f.c, { toOther: false, inCall: true, call: { phase: "active" }, voiceSession: () => ({ text: async () => void voiceCommands.push("voice.text") }) });
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  f.c.sendToVoice = real(f.c, source, "  const sendToVoice = async () =>", "  const finishEdit =", "sendToVoice");
  await f.c.submit(enter);
  expect({ voiceCommands, requests: studio.requests, attempts: pg.attempts.attemptsNow().attempts }).toEqual({ voiceCommands: ["voice.text"], requests: [], attempts: {} });
});

// Deleted: «companion stores isolate the Apri launcher attempt and recover it in that same store». «Apri»
// has no store any more (it is another process, outside the arbiter). In its place: the preload gives
// the arbiter's calls to another Computer's pages inside this window only.
it("«Apri» has no store and no arbiter: the preload gives them to the pages inside this window only", async () => {
  const preload = await readFile("apps/desktop/preload.ts", "utf8");
  expect(preload).toContain("const arbiter = IN_WINDOW && !EMBEDDED ? arbiterBridge(ipcRenderer) : undefined;");
  expect(preload).toContain("drafts: arbiter?.drafts,");
  expect(preload).toContain("attempts: arbiter?.attempts,");
  const main = await readFile("apps/desktop/main.ts", "utf8");
  expect(main).toContain('const inWindowPage = (sender: WebContents) => !!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1" && isApp(sender);');
});

// Rewritten: a Return never waits. Asserted: a Return during a model pick is refused on the spot; an
// upload started afterwards can never join that gesture.
it("Return waiting for a model pick cannot seal an upload placeholder", async () => {
  const pg = await opened();
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "with an attachment" });
  f.c.configuring.current = new Promise<boolean>(() => {});
  await f.c.submit(enter);
  expect(f.errors.at(-1)).toBe("Il cambio di modello non è ancora finito: non è partito niente.");
  f.c.update({ files: [{ id: "temporary-upload", name: "a.txt", size: 1, type: "text/plain", loading: true }] });
  await turns();
  expect(studio.requests).toEqual([]);
  expect(pg.attempts.attemptsNow().attempts["chat-a"]).toBeUndefined();
});

// Rewritten: the page keeps the highest-numbered state of the arbiter, subscribed before it reads: a
// read that answers late with an older state never hides a newer push.
it("a late read between rendering and subscribing still shows the held attempt", async () => {
  const at = helper();
  await at.store.load("old-doc"); // glue (version 5): the acting document holds the drafts
  await at.store.begin("new", crypto.randomUUID(), "old-doc", { text: "from disk", attachments: [], cwd: "/p", selection: { provider: "codex" }, mode: "next_turn", computer: "Studio" });
  // The state as it was before that attempt: a read whose answer comes late.
  const stale = { n: 0, state: "open", attempts: {} };
  const pg = await page(at.store);
  let answer!: () => void;
  pg.bridge.attempts.read = () => new Promise((resolve) => (answer = () => resolve(stale as never)));
  pg.attempts.attemptsNow();
  // A push (any change) reaches the page before its first read answers.
  await at.store.begin("chat-z", crypto.randomUUID(), "old-doc", { text: "z", conversationId: "chat-z", attachments: [], selection: { provider: "codex" }, mode: "next_turn", computer: "Studio" });
  expect(pg.attempts.attemptsNow().attempts.new?.attempt.content.text).toBe("from disk");
  answer();
  await turns();
  expect(pg.attempts.attemptsNow().attempts.new?.attempt.content.text, "the late, older read hides nothing").toBe("from disk");
  expect(pg.attempts.attemptsNow().attempts["chat-z"]).toBeDefined();
});

async function editTheDrawnRow(f: ReturnType<typeof field>, studio: Studio) {
  const other = await studio.request({ method: "queue.add", id: crypto.randomUUID(), conversationId: "chat-a", text: "unrelated queued text", attachments: [], selection: { provider: "codex" } });
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const begin = source.indexOf("onEdit={(message) => {") + "onEdit={".length;
  const end = source.indexOf("}}", begin) + 1;
  let editing: any = null;
  Object.defineProperty(f.c, "editing", { get: () => editing });
  Object.assign(f.c, {
    // Artefatti v3: a row of another Computer's chat keeps its artifacts there (Composer `keptArtifacts`).
    servesOtherComputer,
    setEditing: (value: any) => (editing = value),
    beforeEdit: { current: null },
    beforeEditCleared: { current: 0 },
    input: { current: null },
    queuedMessages: [other],
    otherPage: undefined,
    dispatch: { current: null },
    finishEdit: () => (editing = null),
    queue: { ...f.c.queue, edit: async (message: any, change: any) => studio.request({ method: "queue.edit", conversationId: message.conversationId, id: message.id, revision: message.revision, text: change.text, attachments: [], selection: change.selection }), remove: async (message: any) => studio.request({ method: "queue.remove", conversationId: message.conversationId, id: message.id, revision: message.revision }) },
  });
  const onEdit = new Function("ctx", `with(ctx){return (${source.slice(begin, end)});}`)(f.c);
  onEdit(other);
  return other;
}

// Rewritten: a queued row's Edit is the installed line's, and the recovery Return is only «nothing in
// the field, no row being edited». Asserted: the edit sends the row's own edited text, never the held
// attempt's, and the attempt is untouched.
it("recovery Return cannot replace another queued row with the held attempt's text", async () => {
  const pg = await opened();
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "the held attempt's text" });
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  await f.c.submit(enter);
  await until(() => f.row() && !f.row()!.sending, "held");
  const other = await editTheDrawnRow(f, studio);
  Object.assign(f.c, { busy: false, loading: false, hasContent: true, cwd: "/p", otherPage: null, messageSelection: () => ({}), queuedMessages: [other] });
  await f.c.submit(enter);
  const edits = studio.requests.filter((r) => r.method === "queue.edit" && r.id === other.id);
  expect(edits.map((r) => r.text)).toEqual(["unrelated queued text"]);
  expect(f.row()!.attempt.content.text).toBe("the held attempt's text");
});

// Rewritten: the arbiter never makes the field read-only. Asserted: while it reads, Edit on a row fills
// the field with the row, and Return edits it; the row is never removed.
it("an empty read-only field while the store is reading cannot delete a queued row", async () => {
  const at = helper();
  const pg = await page(at.store, { gate: (call) => (call === "read" ? new Promise<void>(() => {}) : undefined) });
  pg.attempts.attemptsNow();
  const studio = studioOfChat();
  const f = field(pg, studio, existing);
  expect(f.locked()).toBe(false);
  const other = await editTheDrawnRow(f, studio);
  Object.assign(f.c, { busy: false, loading: false, hasContent: true, cwd: "/p", otherPage: null, messageSelection: () => ({}), queuedMessages: [other] });
  await f.c.submit(enter);
  expect(studio.rows.get(other.id)?.state).toBe("queued");
  expect(studio.requests.some((r) => r.method === "queue.remove")).toBe(false);
});

// ── Second reading ──────────────────────────────────────────────────────────────────────────────

// Rewritten to version 5 (one actor): one arbiter, one attempt per key. Asserted: with an attempt of the
// key already held, a save waiting and a Return queued behind it: the Return is told, keeps its text,
// nothing of it goes; one row, one admission.
it("a queued seal cannot borrow the revision of the other view's newly discovered attempt", async () => {
  const at = helper();
  let allow!: () => void;
  let typing = false;
  let first = true;
  const pb = await opened(at, { gate: (call) => (call === "save" && typing && first ? ((first = false), new Promise<void>((r) => (allow = r))) : undefined) });
  const studio = studioOfChat();
  const b = field(pb, studio, { ...existing, text: "A's text" });
  b.c.client.request = (command: any) => studio.request(command);
  studio.faults.push({ method: "queue.send", kind: "lostAfter" });
  await b.c.submit(enter);
  await until(() => b.row() && !b.row()!.sending, "A held");
  typing = true;
  b.type("B's text");
  await until(() => !first, "B's save waits");
  await b.c.submit(enter);
  allow();
  await until(() => b.errors.length, "B told");
  expect(b.errors.at(-1)).toBe("C'è un messaggio per Studio da verificare qui sopra.");
  expect({ bText: b.c.latest.current.text, rows: studio.rows.size, admissions: studio.admissions }).toEqual({ bText: "B's text", rows: 1, admissions: 1 });
});


// Rewritten to version 5 (no page gives up; one actor): A's begin answer is held on its way while a new
// document of the surface reads (B holds the drafts from then on; A's grant ends). Asserted: A's late
// «yours» dispatches nothing (its newest state no longer names it the sender); B lets the attempt go
// («Dimentica»), types and sends its own; Studio has only B's text.
it("a stale confirmation cannot send a seal another view already superseded", async () => {
  const at = helper();
  let deliver!: () => void;
  const pa = await opened(at, { after: (call) => (call === "begin" ? new Promise<void>((r) => (deliver = r)) : undefined) });
  const studio = studioOfChat();
  const a = field(pa, studio, { ...existing, text: "old text" });
  const submitted = a.c.submit(enter);
  await until(() => typeof deliver === "function", "A's answer held");
  const b = field(await opened(at), studio, existing);
  await until(() => b.row() && !b.row()!.sending, "B sees the attempt, no sender");
  deliver();
  await submitted;
  await new Promise((r) => setTimeout(r, 40));
  expect(studio.requests, "A's late «yours» dispatched nothing").toEqual([]);
  await b.c.forgetFromRow(b.row()!.attempt.attemptId);
  await until(() => !b.row(), "forgotten");
  b.type("old text with an edit");
  await b.c.submit(enter);
  await until(() => studio.admissions === 1, "B's sent");
  expect([...studio.rows.values()].map((row) => row.text)).toEqual(["old text with an edit"]);
});

// Rewritten to version 5: a begin the arbiter never answers has NO in-page way out (the page never gives
// up; declared: the field stays locked until the helper restarts). Asserted: the field stays locked with
// its text, nothing is sent, and one line says this Mac's store has not answered yet.
it("a missing seal answer keeps the field locked, sends nothing, and says this Mac has not answered", async () => {
  const pg = await opened(helper(), { gate: (call) => (call === "begin" ? new Promise<void>(() => {}) : undefined) });
  pg.attempts.timing.slow = 40;
  const studio = studioOfChat();
  const a = field(pg, studio, { ...existing, text: "keep this text" });
  void a.c.submit(enter);
  await new Promise((r) => setTimeout(r, 80));
  const remounted = field(pg, studio, existing);
  expect({ locked: remounted.locked(), text: a.c.latest.current.text, requests: studio.requests.length }).toEqual({ locked: true, text: "keep this text", requests: 0 });
  expect(pg.memory.keptDraftsNotice("Studio")).toBe("Su questo Mac il salvataggio per «Studio» non ha ancora risposto: il campo resta fermo finché non risponde.");
});


// Rewritten to the cut: model controls are not switched off by an attempt; the content was fixed at
// the gesture. Asserted: a model chosen during the round trip changes nothing of what is sent.
it("changing the model through the composer sends nothing during a seal", async () => {
  const slow = slowWriter();
  const at = helper(undefined, { write: slow.write });
  const pg = await opened(at);
  const studio = studioOfChat();
  const original = { provider: "codex", model: "original", effort: "", fast: false };
  const f = field(pg, studio, { ...existing, text: "with original model", selection: original });
  slow.hold();
  await f.c.submit(enter);
  await until(() => f.locked());
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  Object.assign(f.c, {
    pick: (_state: any, selection: any) => ({ touched: true, picked: selection, selection }),
    modelState: () => ({ selection: f.c.latest.current.selection }),
    touched: { current: false },
    picked: { current: null },
    chatNow: { current: null },
    chatModelOf: (value: any) => value,
    settled: (_state: any, value: any) => ({ picked: value, selection: value }),
  });
  const choose = real(f.c, source, "  const choose = (s: ModelSelection) =>", "  useEffect(() => {\n    void store.load();", "choose");
  choose({ provider: "codex", model: "different-model", effort: "", fast: false });
  slow.release();
  await until(() => studio.admissions === 1, "sent");
  expect(sent(studio).filter((r) => r.method === "queue.add").map((r) => r.selection.model)).toEqual(["original"]);
});

// Green as written, adapted to the harness: «Apri»'s typed Return during an active call takes only the
// voice branch, never the arbiter's.
it("Apri's ordinary typed voice Return takes only the voice branch", async () => {
  const pg = await page(helper().store, { apri: true });
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "typed during the call" });
  const voice: string[] = [];
  Object.assign(f.c, {
    toOther: false,
    inCall: true,
    call: { phase: "active" },
    voiceSession: () => ({ text: async (value: string) => void voice.push(value) }),
    sendToOther: () => {
      throw new Error("voice Return entered continuity");
    },
  });
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  f.c.sendToVoice = real(f.c, source, "  const sendToVoice = async () =>", "  const finishEdit =", "sendToVoice");
  await f.c.submit(enter);
  expect({ voice, requests: studio.requests }).toEqual({ voice: ["typed during the call"], requests: [] });
});

// Rewritten on the merged tree: this Mac's page sends its message and its row's edit as before, and its
// idle parent's Stop names the chats it started (orchestra.stopStarted, with the chat's last turn as drawn).
it("local controls send the original message or edit; local idle parent keeps its child Stop", async () => {
  const pg = await page(helper().store, { apri: true });
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: false, computer: null } });
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "local text" });
  const calls: any[] = [];
  Object.assign(f.c, {
    toOther: false,
    ARBITER: false,
    otherPage: null,
    inOtherWindow: () => false,
    launcherUndelivered: () => undefined,
    messageSelection: () => ({}),
    queuedMessages: [],
    dispatch: { current: null },
    running: false,
    hasContent: true,
    loading: false,
    client: { ...f.c.client, request: async (command: unknown) => void calls.push(command) },
  });
  await f.c.submit(enter);
  const row = { id: crypto.randomUUID(), conversationId: "chat-a", revision: 2, text: "before edit", attachments: [], selection: { provider: "codex" } };
  Object.defineProperty(f.c, "editing", { value: row });
  f.c.queuedMessages = [row];
  f.c.finishEdit = () => {};
  f.c.queue = { ...f.c.queue, edit: async (message: any, change: any) => void calls.push({ method: "queue.edit", id: message.id, text: change.text }) };
  f.c.latest.current = { ...f.c.latest.current, text: "edited locally" };
  await f.c.submit(enter);
  const { composerStop } = await import("../stopSubject");
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const stopShown = real({ conversation: { id: "chat-a" }, client: f.c.client, setStopAsked: () => {}, otherComputer: () => "Studio", undelivered: () => undefined, stopAnswerLine: () => "" }, source, "  function stopShown(", "  async function submit(", "stopShown");
  stopShown(composerStop({ runId: null, lastTurnId: "turn-1" }, { stoppingChats: true }), null);
  await turns();
  expect(calls).toMatchObject([
    { method: "run.start", conversationId: "chat-a", text: "local text" },
    { method: "queue.edit", id: row.id, text: "edited locally" },
    { method: "orchestra.stopStarted", conversationId: "chat-a", turnId: "turn-1" },
  ]);
});

// Rewritten: a Return never waits, and the field is locked during another gesture's round trip.
// Asserted: a Return during that round trip does nothing; one during a model pick is refused at once;
// text typed afterwards is never sent by either.
it("a Return received during sealing cannot wake later and send newly typed text", async () => {
  const slow = slowWriter();
  const at = helper(undefined, { write: slow.write });
  const pg = await opened(at);
  const studio = studioOfChat();
  const a = field(pg, studio, { ...existing, text: "first text" });
  slow.hold();
  await a.c.submit(enter);
  await until(() => a.locked());
  a.stop();
  const b = field(pg, studio, existing);
  b.c.configuring.current = new Promise<boolean>(() => {});
  await b.c.submit(enter);
  slow.release();
  await until(() => studio.admissions === 1, "the first");
  b.type("typed after both Returns");
  await new Promise((r) => setTimeout(r, 30));
  expect([...studio.rows.values()].map((row) => row.text)).toEqual(["first text"]);
});

// Green as written: the real model store reading its saved loadout; the launcher's Return is refused.
it("the launcher cannot seal the startup model placeholder before its saved preference loads", async () => {
  const pg = await opened();
  let saved!: (value: unknown) => void;
  const selected = { provider: "claude", model: "claude-sonnet-4-6", effort: "", fast: false };
  const modelStore = new ModelStore({
    request: ({ method }: { method: string }) => (method === "loadout.get" ? new Promise((r) => (saved = r)) : Promise.resolve({ models: [], errors: {} })),
  } as any);
  const loading = modelStore.load();
  const studio = new Studio();
  const launcher = field(pg, studio, { key: "new", text: "start with my model", selection: modelStore.defaultSelection() });
  launcher.c.store = modelStore;
  await launcher.c.submit(enter);
  saved({ slots: [selected, null, null, null, null], defaultSlot: 0 });
  await loading;
  expect(modelStore.defaultSelection()).toEqual(selected);
  expect(studio.requests).toEqual([]);
  expect(launcher.errors.at(-1)).toBe("Sto ancora leggendo il modello scelto: non è partito niente.");
});

// Rewritten to the cut: the project control is not switched off by an attempt; the destination was fixed
// at the gesture. Asserted: the project changed during the round trip, what is sent is the gesture's.
it("the launcher project control can change during a seal", async () => {
  const slow = slowWriter();
  const at = helper(undefined, { write: slow.write });
  const pg = await opened(at);
  const studio = new Studio();
  const launcher = field(pg, studio, { key: "new", text: "for project A", cwd: "/project-A" });
  slow.hold();
  await launcher.c.submit(enter);
  await until(() => launcher.locked());
  launcher.c.cwd = "/project-B";
  slow.release();
  await until(() => studio.requests.length > 0, "sent");
  expect({ displayedProject: launcher.c.cwd, sentProject: studio.requests[0].cwd }).toEqual({ displayedProject: "/project-B", sentProject: "/project-A" });
});

// Rewritten: a begin the arbiter refuses (its write failed) leaves the field the person's, as it was.
it("a refused seal restores editable text and sends nothing", async () => {
  const pg = await opened(helper(undefined, { write: async () => Promise.reject(new Error("disk")) }));
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "keep after refusal" });
  await f.c.submit(enter);
  await until(() => f.errors.length, "said");
  expect(f.c.latest.current.text).toBe("keep after refusal");
  expect(f.type(" editable")).toBe(true);
  expect(studio.requests).toEqual([]);
});

// Rewritten: during the gesture's round trip nothing is inserted into the field; version 5.1 («a lock
// defers, it never drops»): the file the person dropped is added once the lock has ended. Asserted with
// the REAL addFiles, as a handler kept from an earlier render: no upload starts while the key is locked,
// the message sent carries no file, and the file is in the field afterwards.
it("a retained pre-seal attachment handler cannot start an upload while the store says sealing", async () => {
  const slow = slowWriter();
  const at = helper(undefined, { write: slow.write });
  const pg = await opened(at);
  const studio = studioOfChat();
  const f = field(pg, studio, { ...existing, text: "with no files" });
  const uploads: string[] = [];
  const context = Object.assign(Object.create(f.c), {
    held: false,
    busy: false,
    MAX_ATTACHMENTS: 10,
    MAX_ATTACHMENT_BYTES: 100,
    MAX_MESSAGE_ATTACHMENT_BYTES: 100,
    totalSize: () => 0,
    pending: { current: new Map() },
    storeSource: async (_client: unknown, source: { file: File }) => {
      uploads.push(`${source.file.name}${f.locked() ? " while locked" : ""}`);
      return { id: "finished-upload", name: source.file.name, size: 1, type: "text/plain" };
    },
    prepareInline: async () => {},
  });
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const addFiles = real(context, source, "  async function addFiles(sources: AttachSource[])", "  /**\n   * The Stop of the work", "addFiles");
  slow.hold();
  await f.c.submit(enter);
  await until(() => f.locked());
  await addFiles([{ file: new File(["a"], "selected.txt", { type: "text/plain" }) }]);
  expect(uploads, "nothing while the key is locked").toEqual([]);
  slow.release();
  await until(() => studio.admissions === 1);
  await until(() => f.c.latest.current.files.some((file: { id: string }) => file.id === "finished-upload"), "the file added once the lock ended");
  expect(uploads).toEqual(["selected.txt"]);
  expect([...studio.rows.values()].map((row) => row.attachments?.length ?? 0), "the message sent carries no file").toEqual([0]);
});
