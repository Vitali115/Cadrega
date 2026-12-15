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

it("an upload completing in the parked side field cannot replace text already saved by the shown column", async () => {
  const latest = { current: { text: "before", files: [] as { id: string; loading?: boolean }[] } };
  const slots = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => slots.get(key) ?? null,
    setItem: (key: string, value: string) => slots.set(key, value),
  });
  const { keptDrafts } = await import("../renderer/src/surfaces/memory");
  const upload = deferred();
  // The original fixture supplied an unconditional writer. Bind the production
  // update and keepDraft here so the completion takes the real storage path.
  const drafts = new Map([["child", latest.current]]);
  const keepDraft = callback(source, "keepDraft", { drafts, keptDrafts, SURFACE: { surface: "composer" } });
  const update = callback(source, "update", { latest, key: "child", edit: undefined, keepDraft, nativeChat: true, setDraft() {}, servesOther: false, toOther: false });
  const addFiles = callback(source, "addFiles", {
    busy: false, held: false, toOther: false, simple: false, imagine: undefined, latest, pending: { current: new Map() },
    update,
    storeSource: async () => { await upload.answer; return { id: "ready" }; },
    prepareInline: async () => {}, MAX_ATTACHMENTS: 10, MAX_ATTACHMENT_BYTES: 100, MAX_MESSAGE_ATTACHMENT_BYTES: 100,
    totalSize: () => 0, client: { error: { set: vi.fn() } },
  });
  keptDrafts.save("child", latest.current);
  const pending = addFiles([{ file: { name: "sample", size: 1, type: "text/plain", lastModified: 1 } }]);
  vi.resetModules(); // The column has a separate renderer and the same storage.
  const { keptDrafts: columnDrafts } = await import("../renderer/src/surfaces/memory");
  const column = columnDrafts.onShow<typeof latest.current>("child");
  expect(column?.text).toBe("before");
  columnDrafts.save("child", { ...column, text: "new text saved in column" });
  expect(columnDrafts.onShow<typeof latest.current>("child")?.text).toBe("new text saved in column");
  upload.finish(); // The upload settles only after the column's edit is already persisted.
  await pending;
  expect(latest.current.files.map(f => [f.id, !!f.loading])).toEqual([["ready", false]]);
  expect(columnDrafts.onShow<typeof latest.current>("child")?.files).toEqual([]);
  expect(columnDrafts.onShow<typeof latest.current>("child")?.text).toBe("new text saved in column");
});

it.each(["read", "save"])("publishes a finished attachment against the field’s latest %s", async action => {
  let slot: string | null = null;
  vi.stubGlobal("localStorage", {
    getItem: () => slot,
    setItem: (_key: string, value: string) => { slot = value; },
  });
  const { keptDrafts } = await import("../renderer/src/surfaces/memory");
  const original = { text: "when upload began", files: [] };
  const edited = { text: "edited meanwhile", files: [] };
  keptDrafts.save("child", original);
  if (action === "save") keptDrafts.save("child", edited);
  else {
    slot = JSON.stringify(edited); // The other page saved the text.
    expect(keptDrafts.onShow("child", original)).toEqual(edited);
  }
  const completed = { ...edited, files: [{ id: "ready" }] };
  keptDrafts.saveUpload("child", completed);
  expect(slot).toBe(JSON.stringify(completed));
});
