
import { readFileSync, rmSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { durableWrite } from "../../../desktop/drafts-store";
import { field, helper, page, real, Studio, turns, until } from "./continuityHarness";

const folders: string[] = [];
const make = (options: Parameters<typeof helper>[1] = {}) => {
  const at = helper(undefined, options);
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

it("a model-only follow on an empty field cannot hide its rejected deletion", async () => {
  const writing = gate(), rejectWrite = gate(), replied = gate();
  let hold = false;
  const at = make({
    write: async (path, data) => {
      if (!hold) return durableWrite(path, data);
      writing.release();
      await rejectWrite.promise;
      throw new Error("disk write failed");
    },
  });
  const pg = await page(at.store, { after: (method) => {
    if (hold && method === "save") replied.release();
  } });
  await pg.memory.loadKeptDrafts();
  const f = field(pg, new Studio(), { key: "new" });
  f.type("must stay deleted");
  await until(async () => {
    const disk = await at.store.load();
    return disk.state === "open" && (disk.drafts.new as any)?.text === "must stay deleted";
  });
  hold = true;
  f.c.update({ text: "" });
  await writing.promise;
  f.c.update({ selection: { provider: "codex", model: "another" } }, false, false);
  rejectWrite.release();
  await replied.promise;
  await turns();
  const disk = await helper(at.folder).store.load();
  expect(disk).toMatchObject({ drafts: { new: { text: "must stay deleted" } } });
  expect(f.c.latest.current.text).toBe("");
  expect(pg.memory.keptDraftUnsaved("new")).toBe(true);
});

it("an old notHolder save reply cannot disable saving after the holder has read again", async () => {
  const at = make();
  const refusal = gate(), deliver = gate();
  const pg = await page(at.store, { after: async (method, answer) => {
    if (method === "save" && (answer as { notHolder?: boolean }).notHolder) {
      refusal.release();
      await deliver.promise;
    }
  } });
  await pg.memory.loadKeptDrafts();
  const f = field(pg, new Studio(), { key: "new" });
  f.type("T");
  await until(async () => (await at.store.load() as any).drafts.new?.text === "T");
  pg.abandon();
  f.type(" U");
  await refusal.promise;
  await until(() => pg.attempts.attemptsNow().state === "open");
  await f.c.submit({ key: "Enter", preventDefault() {} });
  await until(() => f.errors.length > 0, "notHolder Return reacquired without dispatch");
  await until(async () => (await at.store.load() as any).drafts.new?.text === "T U");
  deliver.release();
  await turns();
  f.c.update({ text: "" });
  const disk = await at.store.load();
  expect(f.c.latest.current.text).toBe("");
  expect(disk.state === "open" && !!disk.drafts.new && !pg.memory.keptDraftUnsaved("new")).toBe(false);
});

it("a file pasted under a lock is applied to the remounted field before its next typing", async () => {
  const at = make();
  const captured = gate(), deliver = gate(), uploaded = gate();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const original = field(pg, studio, { key: "new" });
  const load = pg.bridge.drafts.load;
  pg.bridge.drafts.load = async () => {
    const answer = await load();
    captured.release();
    await deliver.promise;
    return answer;
  };
  const reading = pg.memory.reloadKeptDrafts({ key: "new" });
  await captured.promise;
  expect(original.locked()).toBe(true);
  Object.assign(original.c, {
    pending: { current: new Map() },
    MAX_ATTACHMENTS: 8, MAX_ATTACHMENT_BYTES: 1024, MAX_MESSAGE_ATTACHMENT_BYTES: 1024,
    totalSize: () => 0,
    storeSource: async () => {
      uploaded.release();
      return { id: "file-final", name: "pasted.txt", size: 1, type: "text/plain" };
    },
    prepareInline: async () => {},
  });
  const addFiles = real(original.c, "  async function addFiles(", "  /**\n   * The Stop of the work", "addFiles");
  const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
  const start = source.indexOf("onPaste={(e) => {", source.indexOf("readOnly={busy || lockedNow}")) + "onPaste={".length;
  const end = source.indexOf("\n            }}", start) + "\n            }".length;
  const script = ts.transpileModule("const paste = " + source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const paste = new Function("ctx", "with(ctx){" + script + ";return paste;}")({
    busy: false, lockedNow: true, rawPaste: { current: -10000 }, addFiles,
    clipboardSources: () => [{ file: { name: "pasted.txt", size: 1, type: "text/plain", lastModified: 0 } }],
  });
  paste({ preventDefault() {}, clipboardData: {} });
  original.stop();
  const remounted = field(pg, studio, { key: "new" });
  deliver.release();
  await reading;
  await uploaded.promise;
  await until(async () => (await at.store.load() as any).drafts.new?.files?.[0]?.id === "file-final");
  expect(remounted.type("draft with pasted file")).toBe(true);
  await until(async () => (await at.store.load() as any).drafts.new?.text === "draft with pasted file");
  const disk = await at.store.load();
  expect(disk).toMatchObject({ drafts: { new: { text: "draft with pasted file", files: [{ id: "file-final" }] } } });
});
