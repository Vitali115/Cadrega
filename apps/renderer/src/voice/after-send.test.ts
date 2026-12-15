import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendTranscript } from "@cadrega/client";
import type { DictationCleanup } from "@cadrega/contracts";
import { DictationTake } from "./dictation";
import { messageSelection } from "../chatModel";
import { leftAfterSend } from "../artifactReferences";

/**
 * Settings › Dictation › «When you end with Return» (15 November 2026): with the
 * Composer's own onText, submit and Enter handler, a changed cleanup after Send is
 * held for review («review», the default) or sent exactly once («send»); refused,
 * late and unchanged cleanups, a dictation not ended with Send, and a held Enter
 * behave the same in both.
 */
const file = "apps/renderer/src/Composer.tsx";
const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(predicate: (n: ts.Node) => boolean) {
  let found: ts.Node | undefined;
  const walk = (n: ts.Node) => {
    if (!found && predicate(n)) found = n;
    else if (!found) ts.forEachChild(n, walk);
  };
  walk(source);
  if (!found) throw new Error("production callback not found");
  return found;
}
const textMethod = find((n) => ts.isMethodDeclaration(n) && n.name.getText(source) === "onText") as ts.MethodDeclaration;
const submitMethod = find((n) => ts.isFunctionDeclaration(n) && n.name?.text === "submit");
const keyHandler = find((n) => ts.isJsxAttribute(n) && n.name.getText(source) === "onKeyDown" && n.getText(source).includes("void submit(e)")) as ts.JsxAttribute;
const evaluate = (code: string, vars: Record<string, unknown>) =>
  new Function(...Object.keys(vars), ts.transpileModule(`return (${code});`, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } }).outputText)(
    ...Object.values(vars),
  );

let processor: { onaudioprocess: (event: unknown) => void } | undefined;
const node = () => ({ connect() {}, disconnect() {} });
class Context {
  sampleRate = 24000;
  destination = {};
  resume = async () => {};
  close = async () => {};
  createMediaStreamSource = node;
  createGain = () => ({ ...node(), gain: { value: 1 } });
  createScriptProcessor = () => (processor = node() as never);
}
const takes: DictationTake[] = [];
const tick = () => new Promise((r) => setTimeout(r, 0));
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }], getAudioTracks: () => [{ stop() {} }] }) } });
});
afterEach(() => {
  for (const take of takes.splice(0)) take.cancel();
  vi.unstubAllGlobals();
});

/** The composer: its real callbacks over a fake field and a fake core. */
function composer(take: DictationTake) {
  const latest = { current: { text: "", files: [], selection: { provider: "codex", model: "fake" } } };
  const request = vi.fn(async (_r: { method: string; text?: string }) => ({}));
  const queue = { add: vi.fn(), edit: vi.fn(), send: vi.fn(), through: new Set() };
  const update = (change: object) => {
    latest.current = { ...latest.current, ...change };
  };
  const voice = { get busy() { return take.busy; }, get state() { return take.phase; }, toggle: () => take.finish("insert") };
  const submit = evaluate(submitMethod.getText(source), {
    inCall: false, voice, editing: null, busy: false, loading: false, hasContent: true, imagine: undefined, cwd: "/fake", latest,
    running: false, conversation: { id: "conv", canSteer: false }, setBusy: () => {}, queue, inChatQuestions: false,
    dispatch: { current: null }, reply: null, edit: undefined, update, client: { request }, simple: false,
    messageSelection, leftAfterSend, configuring: { current: null }, sending: { current: false }, sendHeld: () => false, sendToOther: async () => false, otherPage: null,
  });
  const onText = evaluate(`(text,intent)=>${textMethod.body!.getText(source)}`, { latest, appendTranscript, input: { current: null }, flushSync: (fn: () => void) => fn(), update, sendNow: { current: submit } });
  // The field's busy state too: its key handler does nothing while a message goes (Composer.tsx).
  const key = evaluate((keyHandler.initializer as ts.JsxExpression).expression!.getText(source), { submit, editing: null, latest, busy: false, held: false, lockedNow: false });
  const sent = () => request.mock.calls.map(([r]) => r.text);
  return { latest, request, queue, onText, key, submit, sent };
}
const enter = (repeat = false) => ({ key: "Enter", repeat, shiftKey: false, ctrlKey: false, metaKey: false, nativeEvent: { isComposing: false }, preventDefault() {} });

async function dictate(afterSend: "review" | "send", result: DictationCleanup, intent: "insert" | "send") {
  const take = new DictationTake();
  takes.push(take);
  const c = composer(take);
  take.attach(c.onText);
  const client = { transport: { transcribe: async () => ({ text: result.raw }), prepareDictation: async () => {}, cleanDictation: async () => result } };
  await take.start({ client: client as never, cwd: "/fake", cleanup: true, afterSend });
  processor!.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(0.1) } });
  take.finish(intent);
  await vi.waitFor(() => expect(take.phase).toBe("idle"));
  await tick();
  return { take, c };
}

const changed: DictationCleanup = { raw: "Ehm, apri il file.", text: "Apri il file.", cleaned: true, removed: true };
const same: Record<string, DictationCleanup> = {
  refused: { raw: "Ehm, apri il file.", text: "Ehm, apri il file.", cleaned: false, kept: "refused", reason: "rifiutata" },
  late: { raw: "Ehm, apri il file.", text: "Ehm, apri il file.", cleaned: false, kept: "timeout", reason: "tardi" },
  unchanged: { raw: "apri il file", text: "Apri il file.", cleaned: true, removed: false },
};

it("review (the default): a changed text after Send lands with «Originale», unsent", async () => {
  const { take, c } = await dictate("review", changed, "send");
  expect(c.sent()).toEqual([]);
  expect(c.latest.current.text).toBe("Apri il file.");
  expect(take.state.get().review).toMatchObject({ raw: "Ehm, apri il file.", text: "Apri il file.", cleaned: true, at: 0 });
});

it("send: a changed text after Send is sent exactly once", async () => {
  const { c } = await dictate("send", changed, "send");
  expect(c.sent()).toEqual(["Apri il file."]);
  expect(c.latest.current.text).toBe("");
});

for (const afterSend of ["review", "send"] as const) {
  for (const [name, result] of Object.entries(same))
    it(`${afterSend}: a ${name} cleanup after Send goes once, as it is`, async () => {
      const { c } = await dictate(afterSend, result, "send");
      expect(c.sent()).toEqual([result.text]);
    });
  it(`${afterSend}: a dictation not ended with Send always lands, unsent`, async () => {
    const { take, c } = await dictate(afterSend, changed, "insert");
    expect(c.sent()).toEqual([]);
    expect(c.latest.current.text).toBe("Apri il file.");
    expect(take.state.get().review).toMatchObject({ at: 0 });
  });
  it(`${afterSend}: a held Enter never sends what a dictation put in the field; a fresh press does`, async () => {
    const { c } = await dictate(afterSend, changed, "insert");
    c.key(enter(true));
    c.key(enter(true));
    await tick();
    expect(c.sent()).toEqual([]);
    c.key(enter(false));
    await vi.waitFor(() => expect(c.sent()).toEqual(["Apri il file."]));
  });
}
