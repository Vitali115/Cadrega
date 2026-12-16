// Stage 3, the cut, version 4 (point 4) and 4.1: another Computer's page saves a field's typed draft to
// this Mac ONLY as the direct consequence of the person's change in that field: never on mount,
// unmount, focus or blur, never for a model that followed the chat or the loadout, never for a field
// emptied by its send. And each save names the key's CLEAR NUMBER known when the person made the
// change: one made before a send (or a «Nuovo tentativo») emptied the draft is refused and not sent
// again; the field keeps its text, and the person's next change there is saved.
//
// The arbiter is the REAL one (apps/desktop/drafts-store.ts, a temporary folder); the page modules are
// the real ones (memory.ts, attempts.ts); the Composer code is Composer.tsx's own, evaluated.
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { field, helper, page, Studio } from "./continuityHarness";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
const enter = { key: "Enter", shiftKey: false, preventDefault() {} } as any;
const until = async (ok: () => boolean, what = "condition") => {
  for (let i = 0; i < 1000; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`never: ${what}`);
};
/** What a new start of the helper finds, once it matches (a durable write takes its time under load). */
const eventually = async (folder: string, expected: unknown) => {
  let found: unknown;
  for (let i = 0; i < 200; i++) {
    found = await helper(folder).store.load();
    try {
      expect(found).toMatchObject(expected as object);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  expect(found).toMatchObject(expected as object);
};
/** A statement block of Composer.tsx, from `start` to `end`, run against `ctx`. */
function run(ctx: any, start: string, end: string) {
  const at = source.indexOf(start);
  expect(at, start).toBeGreaterThan(-1);
  const text = source.slice(at, source.indexOf(end, at));
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("ctx", `with(ctx){${js}}`)(ctx);
}
/** The text between the bracket at `open` and its match. */
function block(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("([{".includes(text[i]!)) depth++;
    else if (")]}".includes(text[i]!) && --depth === 0) return text.slice(open, i + 1);
  }
  throw new Error("unbalanced");
}

it("no effect of Composer.tsx saves a field's draft to this Mac: every update an effect makes is the page's only", () => {
  const effects: string[] = [];
  for (const hook of ["useEffect(", "useLayoutEffect("]) {
    for (let at = source.indexOf(hook); at >= 0; at = source.indexOf(hook, at + 1)) effects.push(block(source, at + hook.length - 1));
  }
  expect(effects.length).toBeGreaterThan(10);
  const found: string[] = [];
  for (const effect of effects) {
    for (let at = effect.search(/\bupdate\(/); at >= 0; ) {
      const call = block(effect, effect.indexOf("(", at));
      found.push(call);
      // Handlers an effect registers, run later by the person's own gesture: a message put back (a steer
      // taken back, a fork), the person's dictation committed into the field, an artifact the person
      // attached from a gallery of the page («Allega alla chat», Artefatti v3).
      const person = effect.includes("fills.get(target)") || effect.includes("draftEditors.set(key, commit)") || effect.includes("onAttachArtifactRequest(");
      if (!person) expect(call.replace(/\s+/g, " "), "an effect's update keeps the page's copy only").toMatch(/, false, false\)$/);
      const next = effect.slice(at + call.length).search(/\bupdate\(/);
      at = next < 0 ? -1 : at + call.length + next;
    }
  }
  expect(found.length, "the model that follows the chat, the loadout, the Bot's own selection").toBeGreaterThanOrEqual(3);
  // The follow-up of a model pick (what the chat saved) is not the person's change either.
  expect(source).toContain("if (after.selection !== latest.current.selection) update({ selection: after.selection }, false, false);");
  // The page's copy emptied after a send: on the page only (the arbiter emptied it on this Mac).
  expect(source).toContain('keepDraft(key, { ...draft, text: "", modes: undefined, files: draft.files.filter((file) => file.loading), chats: [], ...(clear !== undefined ? { clear } : {}) }, false, false);');
  // «Nuovo tentativo» (version 5.1: by its receipt, inside the key's lock): the page's copy shows what the
  // arbiter now holds, on the page only; the field shows it without a save.
  expect(source).toContain("keepDraft(key, draftGiven(draft?.files ?? [], given, clear, draft?.selection), false, false);");
  expect(source).toMatch(/return onDraftGiven\(\(givenKey, given, clear\) => \{[^}]*?\}[^}]*?latest\.current = next;\s*setDraft\(next\);/);
  // Focus and blur never touch a draft.
  for (const handler of source.match(/on(Focus|Blur)=\{[^}]*\}/g) ?? []) expect(handler).not.toMatch(/update|keepDraft/);
});

for (const kind of [
  { name: "a chat of Studio", key: "chat-a", conversation: { id: "chat-a" } },
  { name: "Studio's launcher", key: "new", conversation: undefined },
  { name: "a Bot's chat on Studio", key: "chat-bot", conversation: { id: "chat-bot" }, simple: true },
] as const) {
  it(`${kind.name}: mounting, a model that follows, and unmounting save nothing; the person's change is saved`, async () => {
    const at = helper();
    await at.store.load(); // the first read of the file, before a save of this process (version 5: «reading» until then)
    await at.store.save(kind.key, { text: "di prima", files: [], selection: { provider: "codex" } }, 0);
    const saves: unknown[] = [];
    const pg = await page(at.store, { gate: (call, args) => void (call === "save" && saves.push(args)) });
    await pg.memory.loadKeptDrafts();
    const studio = new Studio();
    // Mounted: the field reads the draft the page loaded.
    const f = field(pg, studio, { key: kind.key, conversation: kind.conversation });
    expect(f.c.latest.current.text).toBe("di prima");
    const other = { provider: "claude", model: "altro", effort: "", fast: false };
    Object.assign(f.c, {
      simple: "simple" in kind,
      ownSelection: other,
      followChat: () => ({ selection: other, picked: null }),
      followLoadout: () => ({ selection: { ...other, model: "dal loadout" } }),
      modelState: () => ({}),
      chatSelection: other,
      catalog: { models: [] },
      loadout: null,
      picked: { current: null },
      store: { ...f.c.store, defaultSelection: () => other },
      useEffect: (fn: () => void) => fn(),
    });
    // The mount's effects, as Composer.tsx has them.
    run(f.c, "  useEffect(() => {\n    if (simple && ownSelection)", "  // The button shows what the chat runs on");
    run(f.c, "  useEffect(() => {\n    if (simple || edit) return;\n    const next = followChat(", "  const selection = draft.selection,");
    run(f.c, "  useEffect(() => {\n    const next = followLoadout(", "  /**\n   * An attached chat sits");
    expect(f.c.latest.current.selection.provider, "the field follows").toBe("claude");
    // Unmounted.
    f.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(saves, "nothing reached this Mac").toEqual([]);
    expect((await helper(at.folder).store.load()) as any).toMatchObject({ drafts: { [kind.key]: { text: "di prima", selection: { provider: "codex" } } } });
    // Mounted again, the person types: that is saved, with the model the field shows (version 5.3: the
    // field unmounted is gone; what it still did goes to the key's field mounted now).
    const again = field(pg, studio, { key: kind.key, conversation: kind.conversation });
    expect(again.type(" e poi")).toBe(true);
    await until(() => saves.length === 1, "one save");
    await eventually(at.folder, { drafts: { [kind.key]: { text: "di prima e poi", selection: { provider: "claude" } } } });
  });
}

it("the field emptied by its send is not saved again; another field's different text on the same page stays on its screen", async () => {
  const at = helper();
  const saves: Array<[string, unknown, number]> = [];
  const pg = await page(at.store, { gate: (call, args) => void (call === "save" && saves.push(args as any)) });
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  const sender = field(pg, studio, { key: "new", cwd: "/progetto" });
  const second = field(pg, studio, { key: "new", cwd: "/progetto" });
  sender.type("T");
  second.type("V di un'altra vista");
  // The sender's field shows T again (the person put it back): the last save on this page is T.
  sender.c.update({ text: "T" });
  await until(() => saves.length === 3, "three saves");
  await sender.c.submit(enter);
  await until(() => studio.requests.some((r) => r.method === "queue.send") || sender.errors.length > 0, "sent");
  expect(sender.errors).toEqual([]);
  await until(() => !sender.row(), "done");
  expect(sender.c.latest.current.text, "the sender's field emptied").toBe("");
  expect(second.c.latest.current.text, "the other field's text stays on its screen").toBe("V di un'altra vista");
  expect(saves, "no save for the emptying").toHaveLength(3);
  expect(pg.memory.keptDrafts.onShow<any>("new")?.text ?? "", "the page's copy, which was T, emptied").toBe("");
  const restarted = helper(at.folder);
  expect(((await restarted.store.load()) as any).drafts, "on this Mac: nothing to send again").toEqual({});
});

it("a second composer document's save is refused (version 4.2: it does not hold the drafts); after the send and a restart the draft is empty", async () => {
  const at = helper();
  const pgB = await page(at.store);
  await pgB.memory.loadKeptDrafts();
  const pgA = await page(at.store);
  await pgA.memory.loadKeptDrafts();
  const studio = new Studio();
  await until(() => pgA.attempts.attemptsNow().state === "open" && pgB.attempts.attemptsNow().state === "open", "the arbiter read");
  const a = field(pgA, studio, { key: "new", cwd: "/progetto", text: "T" });
  const b = field(pgB, studio, { key: "new", cwd: "/progetto" });
  // B, the earlier document, types T: never stored, said so on its field.
  b.type("T");
  await until(() => pgB.memory.keptDraftUnsaved("new"), "B's save refused");
  await a.c.submit(enter);
  await until(() => studio.requests.some((r) => r.method === "queue.send"), "A's Return sent");
  await until(() => !pgA.attempts.attemptsNow().attempts.new, "done");
  expect(b.c.latest.current.text, "B's text stays on B's screen").toBe("T");
  expect(pgB.memory.clearNow("new"), "B learned no number: it holds nothing").toBe(0);
  expect(((await helper(at.folder).store.load()) as any).drafts).toEqual({});
  b.type(" e poi");
  await new Promise((r) => setTimeout(r, 30));
  expect(((await helper(at.folder).store.load()) as any).drafts, "nor its next change").toEqual({});
});

it("one fact: a field keeping content based on an older clear number, once changed, is refused; the page reads again, shows what is stored and says so", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const notices: string[] = [];
  pg.memory.onKeptDraftsNotice(() => {
    const said = pg.memory.keptDraftsNotice("Studio");
    if (said) notices.push(said);
  });
  const studio = new Studio();
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  // Two views of the launcher in the one document: one sends T, the other shows other text (based on 0).
  const a = field(pg, studio, { key: "new", cwd: "/progetto", text: "T" });
  const b = field(pg, studio, { key: "new", cwd: "/progetto", text: "T!" });
  await a.c.submit(enter);
  await until(() => studio.requests.some((r) => r.method === "queue.send") && !pg.attempts.attemptsNow().attempts.new, "A's send done");
  expect(a.c.latest.current.clear, "A's field emptied WITH its begin's number").toBe(1);
  expect(b.c.latest.current.clear ?? 0, "B's content keeps the number it was based on").toBe(0);
  // An attach's end, or any change, on B's older content: refused; the page reads again.
  b.c.update({ files: [{ id: "file-1", name: "a.png", size: 1, type: "image/png" }] }, true);
  await until(() => notices.length > 0, "said");
  expect(notices.at(-1)).toBe("Questa pagina era rimasta indietro: ora mostra quello che è salvato su questo Mac. Non è partito niente.");
  expect(b.c.latest.current, "B shows what is stored, with its number").toMatchObject({ text: "", clear: 1 });
  expect(((await helper(at.folder).store.load()) as any).drafts, "nothing of before the send comes back").toEqual({});
  b.type("di nuovo");
  await eventually(at.folder, { drafts: { new: { text: "di nuovo" } } });
});

it("«Nuovo tentativo» gives the draft back with its number: the person's next change is saved", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  const a = field(pg, studio, { key: "new", cwd: "/progetto", text: "T" });
  await a.c.submit(enter);
  await until(() => pg.attempts.attemptsNow().attempts.new?.sending === false, "held");
  await a.c.newAttemptFromRow(pg.attempts.attemptsNow().attempts.new!.attempt.attemptId);
  expect(a.c.latest.current, "the field shows the attempt's content, with the number «Nuovo tentativo» gave").toMatchObject({ text: "T", clear: 2 });
  a.type("2");
  await eventually(at.folder, { drafts: { new: { text: "T2" } } });
});
