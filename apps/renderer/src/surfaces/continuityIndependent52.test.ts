
import { readFileSync, rmSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { field, helper, page, real, Studio, until } from "./continuityHarness";

const folders: string[] = [];
const make = () => {
  const at = helper();
  folders.push(at.folder);
  return at;
};
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
afterEach(() => {
  vi.unstubAllGlobals();
  // The arbiter may still be landing its last write (a temporary file, then a rename) when the test
  // ends: under a loaded machine the folder was found not empty once (ENOTEMPTY). Tried again.
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 });
});

it("an old successful save cannot extinguish the warning for a newer failed save", async () => {
  const at = make();
  const firstSaved = gate(), deliverFirst = gate();
  let count = 0;
  const pg = await page(at.store, { after: async (method) => {
    if (method === "save" && ++count === 1) {
      firstSaved.release();
      await deliverFirst.promise;
    }
  } });
  await pg.memory.loadKeptDrafts();
  const f = field(pg, new Studio(), { key: "new" });
  f.type("T");
  await firstSaved.promise;
  pg.abandon();
  f.type(" + U");
  await until(() => pg.memory.keptDraftUnsaved("new"), "newer failed save is warned");
  deliverFirst.release();
  const disk = await at.store.load();
  expect(disk).toMatchObject({ drafts: { new: { text: "T" } } });
  expect(f.c.latest.current.text).toBe("T + U");
  expect(pg.memory.keptDraftUnsaved("new")).toBe(true);
});

const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
function textareaHandler(name: string, ctx: Record<string, unknown>) {
  const textarea = source.indexOf("readOnly={busy || lockedNow}");
  const start = source.indexOf(name + "={(e) => {", textarea) + name.length + 2;
  const end = source.indexOf("\n            }}", start) + "\n            }}".length;
  const arrow = source.slice(start, end).trim().slice(0, -1);
  const code = ts.transpileModule("const handler = " + arrow, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", 'with(ctx){' + code + ';return handler;}')(ctx);
}

it("a clipboard file pasted into the locked textarea still reaches deferred addFiles", async () => {
  const addFiles = vi.fn();
  const file = { name: "pasted.txt" };
  const clipboardSources = vi.fn(() => [{ file }]);
  const preventDefault = vi.fn();
  textareaHandler("onPaste", {
    busy: false, lockedNow: true, toOther: true, isLocked: () => true, key: "new",
    rawPaste: { current: -10000 }, clipboardSources, addFiles,
  })({ preventDefault, clipboardData: {} });
  expect(addFiles).toHaveBeenCalledWith([{ file }]);
});

it("a real keyboard Return attempts the locked-send guard and its notice", async () => {
  const submit = vi.fn();
  textareaHandler("onKeyDown", {
    busy: false, lockedNow: true, toOther: true, isLocked: () => true, key: "new", submit,
  })({ key: "Enter", nativeEvent: { isComposing: false }, preventDefault() {} });
  expect(submit).toHaveBeenCalledOnce();
});

it("local active voice retains the pre-lock change's clearing behavior on a pending voice acknowledgement", async () => {
  const ack = gate();
  const latest = { current: { text: "confirmed", files: [], chats: [] } };
  const text = vi.fn(() => ack.promise);
  const send = real({
    latest, toOther: false, client: {}, voiceSession: () => ({ text }),
    update(change: object | ((current: typeof latest.current) => object)) {
      latest.current = { ...latest.current, ...(typeof change === "function" ? change(latest.current) : change) };
    },
  }, "  const sendToVoice = ", "  const finishEdit = ", "sendToVoice");
  const sent = send();
  expect(text).toHaveBeenCalledWith("confirmed");
  latest.current.text = "typed during the call";
  ack.release();
  await sent;
  expect(latest.current.text).toBe("");
});
