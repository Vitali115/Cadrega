import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";

const file = "apps/renderer/src/Composer.tsx";
const source = readFileSync(file, "utf8");
function callback(code: string, name: string, bindings: Record<string, unknown>) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: string | undefined;
  function find(n: ts.Node) {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n.getText(tree);
    else if (ts.isVariableDeclaration(n) && n.name.getText(tree) === name && n.initializer) found = n.initializer.getText(tree);
    else ts.forEachChild(n, find);
  }
  find(tree);
  if (!found) throw new Error(name);
  const js = ts.transpileModule(`return (${found})`, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
  return new Function(...Object.keys(bindings), js)(...Object.values(bindings));
}

function deferred() {
  let finish!: () => void;
  const answer = new Promise<void>(resolve => { finish = resolve; });
  return { answer, finish };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

import { inputPage } from "./input-page-fake";
import { committedRange, listenForDraftCommits } from "../renderer/src/surfaces/sideDraftInput";
import { leftAfterSend } from "../renderer/src/artifactReferences";

it.each([
  { side: false, moved: false }, { side: true, moved: false }, { side: true, moved: true },
])("does not acknowledge text into the read-only field while sending (side: $side, focus moved: $moved)", async ({ side, moved }) => {
  const page = inputPage();
  const field = Object.assign(page.add("first message"), {
    readOnly: false,
    matches: (selector: string) => selector === "textarea.composer-input",
    closest: () => ({ getAttribute: () => "child", hasAttribute: () => false }),
  });
  page.focus(field);
  document.body.dataset.composerFront = "child";
  const events = new EventTarget();
  Object.assign(document, {
    executeCommand: undefined,
    execCommand: () => false, // Chromium's insertText on a read-only textarea.
    dispatchEvent: events.dispatchEvent.bind(events),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  const latest = { current: { text: "first message", selection: { model: "default" }, files: [] } };
  const update = (change: object) => {
    latest.current = { ...latest.current, ...change };
    field.value = latest.current.text;
  };
  const remove = listenForDraftCommits((_chat, text, mark) => {
    if (!moved) return update({ text: latest.current.text + text });
    // The real callback registered by the mounted child, now behind another field.
    return callback(source, "commit", {
      input: { current: field }, busy: field.readOnly, latest, update, committedRange,
      flushSync: (change: () => void) => change(),
    })(text, mark);
  });
  const sent: string[] = [], ack = deferred(), begun = deferred();
  const submit = callback(source, "submit", {
    latest, sending: { current: false }, sendHeld: () => false, sendToOther: async () => false, otherPage: null, inCall: false, voice: {}, editing: null, leftAfterSend,
    imagine: undefined, busy: false, loading: false, hasContent: true, cwd: "/fake",
    conversation: { id: "child" }, configuring: { current: null }, running: false,
    client: { request: async ({ text }: { text: string }) => { sent.push(text); begun.finish(); await ack.answer; } },
    setBusy: (busy: boolean) => { field.readOnly = busy; },
    reply: null, simple: false, edit: undefined, messageSelection() {}, update,
  });
  const pending = submit();
  await begun.answer;
  expect(field.readOnly).toBe(true);
  if (moved) page.focus(page.add("another field"));
  const receipt = await page.field.insert({ chat: "child", text: " second message", ...(side ? { draft: true } : {}) });
  const displayedWhilePending = field.value;
  ack.finish();
  await pending;
  remove();
  expect({ sent, receipt, displayedWhilePending, final: field.value }).toEqual({
    sent: ["first message"], receipt: "read-only", displayedWhilePending: "first message", final: "",
  });
});
