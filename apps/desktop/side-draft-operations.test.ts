// Exercise the composer's production callbacks as modello-composer.test.ts does.
// Keep a send or upload unresolved across the old 500 ms cutoff.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { leftAfterSend } from "../renderer/src/artifactReferences";

const file = "apps/renderer/src/Composer.tsx";
const source = readFileSync(file, "utf8");
function callback(code: string, name: string, bindings: Record<string, unknown>) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: string | undefined;
  function find(n: ts.Node) {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n.getText(tree);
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

it.each([false, true])("an upload settles after the side field has been hidden for 501 ms (reshown before completion: %s)", async reshow => {
  vi.useFakeTimers();
  const latest = { current: { files: [] as { id: string; loading?: boolean }[] } };
  const slots = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => slots.get(key) ?? null,
    setItem: (key: string, value: string) => slots.set(key, value),
  });
  const { keptDrafts } = await import("../renderer/src/surfaces/memory");
  const pending = { current: new Map() };
  const upload = deferred(), error = vi.fn();
  const addFiles = callback(source, "addFiles", {
    busy: false, held: false, toOther: false, simple: false, imagine: undefined, latest, pending,
    update: (change: object | ((now: typeof latest.current) => object)) => {
      Object.assign(latest.current, typeof change === "function" ? change(latest.current) : change);
      keptDrafts.save("child", { files: latest.current.files.filter(f => !f.loading) });
    },
    storeSource: async () => { await upload.answer; return { id: "ready" }; },
    prepareInline: async () => {}, MAX_ATTACHMENTS: 10, MAX_ATTACHMENT_BYTES: 100, MAX_MESSAGE_ATTACHMENT_BYTES: 100,
    totalSize: () => 0, client: { error: { set: error } },
  });
  const uploading = addFiles([{ file: { name: "sample", size: 1, type: "text/plain", lastModified: 1 } }]);
  expect(latest.current.files[0]?.loading).toBe(true);
  // Keep the same mounted field, as the composer pool does while its upload is alive.
  await vi.advanceTimersByTimeAsync(501);
  if (reshow) {
    latest.current = keptDrafts.onShow("child", latest.current)!;
    expect(latest.current.files[0]?.loading).toBe(true);
  }
  upload.finish();
  await uploading;
  latest.current = keptDrafts.onShow("child", latest.current)!;
  expect(latest.current.files.map(f => [f.id, !!f.loading])).toEqual([["ready", false]]);
  expect(pending.current.size).toBe(0);
  expect(error).not.toHaveBeenCalled();
});

async function sends(code: string, promote: boolean) {
  const ack = deferred(), requests: string[] = [];
  const request = async (r: { method: string; text: string }) => {
    if (r.method === "run.start") requests.push(r.text);
    await ack.answer;
  };
  function field() {
    const latest = { current: { text: "send once", selection: { model: "old" }, files: [] } };
    return { latest, submit: callback(code, "submit", {
      latest, sending: { current: false }, sendHeld: () => false, sendToOther: async () => false, otherPage: null, inCall: false, voice: {}, editing: null, leftAfterSend,
      imagine: undefined, busy: false, loading: false, hasContent: true, cwd: "/fake",
      conversation: { id: "child" }, configuring: { current: null }, running: false,
      client: { request }, setBusy() {}, reply: null, simple: false, edit: undefined,
      messageSelection() {}, update: (change: object) => Object.assign(latest.current, change),
    }) };
  }
  const first = field();
  const sending = first.submit();
  await vi.advanceTimersByTimeAsync(501);
  expect(requests).toEqual(["send once"]);
  first.latest.current.selection = { model: "current" };
  const again = (promote ? field() : first).submit();
  ack.finish();
  await Promise.all([sending, again]);
  return { requests, text: first.latest.current.text, model: first.latest.current.selection.model };
}

it.each([false, true])("retains main-line send admission and clears after a model change (second field: %s)", async promote => {
  vi.useFakeTimers();
  const reference = execFileSync("git", ["show", "692717a2:" + file], { encoding: "utf8" });
  const baseline = await sends(reference, promote);
  expect(baseline).toEqual({ requests: promote ? ["send once", "send once"] : ["send once"], text: "", model: "current" });
  expect(await sends(source, promote)).toEqual(baseline);
});
