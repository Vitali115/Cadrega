// Stage 3, version 5.1, the page's LOCK: A LOCK DEFERS; IT NEVER DROPS AND IT NEVER LIES. One test per
// rule, each over every way into it this page has (not one sequence replayed): the real arbiter in a
// temporary folder, the real page modules, Composer's real update and addFiles; Studio is synthetic.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DRAFTS_FILE, draftsStore } from "../../../desktop/drafts-store";
import { field, helper, page, real, sealer, Studio, turns, until } from "./continuityHarness";

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  // The arbiter may still be landing its last write (a temporary file, then a rename) when the test
  // ends: under a loaded machine the folder was found not empty once (ENOTEMPTY). Tried again.
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 });
});
const make = (options?: Parameters<typeof helper>[1]) => {
  const at = helper(undefined, options);
  folders.push(at.folder);
  return at;
};
const enter = { key: "Enter", preventDefault() {} };
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}
const onDisk = async (folder: string, key: string) => {
  const loaded = (await helper(folder).store.load()) as { state: string; drafts?: Record<string, { text?: string }> };
  return loaded.state === "open" ? loaded.drafts?.[key]?.text : undefined;
};

// ── 1. IT NEVER LIES ─────────────────────────────────────────────────────────────────────────────
// A field that takes the person's typing has it on this Mac, or says it is not saved (its line); while
// the page is still coming to hold the drafts, the field is locked and takes nothing.
type Way = { name: string; open: () => Promise<{ pg: Awaited<ReturnType<typeof page>>; folder: string; holds: boolean }> };
const ways: Way[] = [
  {
    name: "the first read answered",
    open: async () => {
      const at = make();
      const pg = await page(at.store);
      await pg.memory.loadKeptDrafts();
      return { pg, folder: at.folder, holds: true };
    },
  },
  {
    name: "a navigation abandoned during the first read (the read refused for that document is asked again)",
    open: async () => {
      const at = make();
      const entered = gate(), available = gate();
      const store = draftsStore(at.folder, { ...sealer(), available: async () => (entered.release(), await available.promise, true) }, () => {});
      const pg = await page(store);
      const loading = pg.memory.loadKeptDrafts();
      await entered.promise;
      pg.abandon();
      available.release();
      await loading;
      await until(() => !pg.attempts.isLocked("new"), "held again");
      return { pg, folder: at.folder, holds: true };
    },
  },
  {
    name: "a navigation abandoned after the read (its save refused: the page no longer holds the drafts)",
    open: async () => {
      const at = make();
      const pg = await page(at.store);
      await pg.memory.loadKeptDrafts();
      pg.abandon();
      return { pg, folder: at.folder, holds: false };
    },
  },
  {
    name: "no secure store on this Mac",
    open: async () => {
      const at = make();
      const store = draftsStore(at.folder, { ...sealer(), available: async () => false }, () => {});
      const pg = await page(store);
      await pg.memory.loadKeptDrafts();
      return { pg, folder: at.folder, holds: false };
    },
  },
  {
    name: "a file that cannot be read",
    open: async () => {
      const at = make();
      writeFileSync(join(at.folder, DRAFTS_FILE), "damaged");
      const pg = await page(at.store);
      await pg.memory.loadKeptDrafts();
      return { pg, folder: at.folder, holds: false };
    },
  },
  {
    name: "a page that is not the composer surface's",
    open: async () => {
      const at = make();
      const pg = await page(at.store, { side: true });
      await pg.memory.loadKeptDrafts();
      return { pg, folder: at.folder, holds: false };
    },
  },
];
for (const way of ways)
  it(`never lies, ${way.name}: typing taken is on this Mac or its field says it is not saved`, async () => {
    const { pg, folder, holds } = await way.open();
    const f = field(pg, new Studio(), { key: "new" });
    const taken = f.type("una bozza");
    await until(async () => !taken || (await onDisk(folder, "new")) === "una bozza" || pg.memory.keptDraftUnsaved("new"), "saved or said");
    const stored = (await onDisk(folder, "new")) === "una bozza";
    expect(!taken || stored || pg.memory.keptDraftUnsaved("new"), "taken, not on this Mac, and not said").toBe(true);
    expect(pg.memory.holdsDrafts(), "holds the drafts").toBe(holds);
    if (holds) expect(stored, "a page that holds the drafts saves").toBe(true);
  });

it("never lies: until a first read to hold the drafts has answered, every field is locked and takes nothing", async () => {
  const at = make();
  const open = gate();
  const pg = await page(at.store, { gate: (call) => (call === "load" ? open.promise : undefined) });
  const loading = pg.memory.loadKeptDrafts(20);
  await loading;
  const f = field(pg, new Studio(), { key: "new" });
  expect(f.locked()).toBe(true);
  expect(f.type("presto")).toBe(false);
  open.release();
  await until(() => !f.locked(), "held");
  expect(f.type("dopo")).toBe(true);
  await until(async () => (await onDisk(at.folder, "new")) === "dopo", "saved");
});

// ── 2. RELEASED ONLY WHEN EVERYTHING THAT TOOK IT HAS BEEN APPLIED; NO OLD SNAPSHOT OVER A NEWER FACT ──
// Two reads on their way, of a key or of everything, in every pairing: one answered and applied, the
// field is still locked; both, it is free.
const pairs: Array<[string | undefined, string | undefined]> = [
  ["new", "new"],
  [undefined, undefined],
  ["new", undefined],
  [undefined, "new"],
];
for (const [first, second] of pairs)
  it(`a lock is counted: reads of ${first ?? "everything"} and ${second ?? "everything"}, one applied, the field still locked`, async () => {
    const at = make();
    const held: Array<() => void> = [];
    let hold = false;
    const pg = await page(at.store, { after: (call) => (call === "load" && hold ? new Promise<void>((r) => held.push(r)) : undefined) });
    await pg.memory.loadKeptDrafts();
    const f = field(pg, new Studio(), { key: "new" });
    hold = true;
    const one = pg.memory.reloadKeptDrafts(first === undefined ? {} : { key: first });
    const two = pg.memory.reloadKeptDrafts(second === undefined ? {} : { key: second });
    await until(() => held.length === 2, "both reads on their way back");
    held[0]();
    await one;
    expect(f.locked(), "one read applied, the other still out").toBe(true);
    expect(f.type("x")).toBe(false);
    held[1]();
    await two;
    expect(f.locked()).toBe(false);
  });

// A read the arbiter answered BEFORE a receipt of this page that changed the key's field, delivered after
// it: never applied to that key. Each receipt that changes a field: a begin (the field emptied) and a
// «Nuovo tentativo» (the draft given back).
it("a read answered before a begin's receipt, delivered after it, never puts the sent text back", async () => {
  const at = make();
  const begin = gate(), readOut = gate(), readBack = gate();
  let holdRead = false;
  const pg = await page(at.store, {
    gate: (call) => (call === "begin" ? begin.promise : undefined),
    after: (call) => (call === "load" && holdRead ? (readOut.release(), readBack.promise) : undefined),
  });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new" });
  f.type("T");
  await until(async () => (await onDisk(at.folder, "new")) === "T", "T stored");
  const submitted = f.c.submit(enter);
  // A read of everything asked while the begin waits on its way: the arbiter answers it first (T, before the begin).
  holdRead = true;
  const read = pg.memory.reloadKeptDrafts();
  await readOut.promise;
  begin.release();
  await submitted;
  await until(() => f.c.latest.current.text === "" && studio.admissions === 1, "T sent, the field emptied");
  readBack.release();
  await read;
  expect(f.c.latest.current, "the older read did not put T back").toMatchObject({ text: "", clear: 1 });
});

it("a read answered before a «Nuovo tentativo» receipt, delivered after it, never hides the draft given back", async () => {
  const at = make();
  const forget = gate(), readOut = gate(), readBack = gate();
  let holdRead = false;
  const pg = await page(at.store, {
    gate: (call) => (call === "forget" ? forget.promise : undefined),
    after: (call) => (call === "load" && holdRead ? (readOut.release(), readBack.promise) : undefined),
  });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  studio.faults.push({ method: "queue.send", kind: "lostBefore" });
  const f = field(pg, studio, { key: "new", text: "T" });
  await f.c.submit(enter);
  await until(() => !!f.row() && !f.row()!.sending, "T held");
  const asked = f.c.newAttemptFromRow(f.row()!.attempt.attemptId);
  holdRead = true;
  const read = pg.memory.reloadKeptDrafts();
  await readOut.promise;
  forget.release();
  await asked;
  expect(f.c.latest.current, "given back by its receipt, inside the key's lock").toMatchObject({ text: "T", clear: 2 });
  readBack.release();
  await read;
  expect(f.c.latest.current, "the older read did not empty it again").toMatchObject({ text: "T", clear: 2 });
  expect((pg.memory.keptDrafts.onShow("new") as { text?: string } | undefined)?.text, "nor the page's copy").toBe("T");
});

// ── 3. IT NEVER DROPS THE PERSON'S OWN WORK ─────────────────────────────────────────────────────────
// An upload started before a lock whose result (or failure) lands while the key is locked: applied when
// the lock ends, for every lock this page takes on a key.
type Lock = { name: string; take: (pg: Awaited<ReturnType<typeof page>>, f: ReturnType<typeof field>, hold: (call: string) => void) => Promise<() => Promise<unknown>> };
const locks: Lock[] = [
  {
    name: "a read of the key",
    take: async (pg, _f, hold) => {
      hold("load");
      const read = pg.memory.reloadKeptDrafts({ key: "new" });
      return () => read;
    },
  },
  {
    name: "a read of everything",
    take: async (pg, _f, hold) => {
      hold("load");
      const read = pg.memory.reloadKeptDrafts();
      return () => read;
    },
  },
  {
    name: "«Verifica e completa» (claim)",
    take: async (_pg, f, hold) => {
      hold("claim");
      const claimed = f.c.completeHeld(f.row()!.attempt.attemptId, "pointer");
      return () => claimed;
    },
  },
  {
    name: "«Dimentica» (forget)",
    take: async (_pg, f, hold) => {
      hold("forget");
      const forgot = f.c.forgetFromRow(f.row()!.attempt.attemptId);
      return () => forgot;
    },
  },
];
for (const lock of locks)
  for (const ending of ["result", "failure"] as const)
    it(`never drops: an upload's ${ending} landing while ${lock.name} holds the key is applied when it ends`, async () => {
      const at = make();
      let holding: string | undefined;
      const back = gate();
      const taken = gate();
      const pg = await page(at.store, { after: (call) => (call === holding ? (taken.release(), back.promise) : undefined) });
      await pg.memory.loadKeptDrafts();
      await until(() => pg.attempts.attemptsNow().state === "open");
      const studio = new Studio();
      studio.faults.push({ method: "queue.send", kind: "lostBefore" }, { method: "queue.send", kind: "lostBefore" });
      const f = field(pg, studio, { key: "new", text: "T" });
      await f.c.submit(enter);
      await until(() => !!f.row() && !f.row()!.sending, "T held, the field empty");
      const upload = gate(), started = gate();
      Object.assign(f.c, {
        pending: { current: new Map() },
        MAX_ATTACHMENTS: 8,
        MAX_ATTACHMENT_BYTES: 1024,
        MAX_MESSAGE_ATTACHMENT_BYTES: 1024,
        totalSize: () => 0,
        storeSource: async () => {
          started.release();
          await upload.promise;
          if (ending === "failure") throw new Error("upload failed");
          return { id: "final-id", name: "nota.txt", size: 1, type: "text/plain" };
        },
        prepareInline: async () => {},
      });
      const addFiles = real(f.c, "  async function addFiles(", "  /**\n   * The Stop of the work", "addFiles");
      const uploading = addFiles([{ file: { name: "nota.txt", type: "text/plain", size: 1, lastModified: 1 } }]);
      await started.promise;
      const end = await lock.take(pg, f, (call) => (holding = call));
      await taken.promise;
      expect(f.locked(), "the key is locked").toBe(true);
      upload.release();
      await uploading;
      back.release();
      await end();
      await until(() => !f.locked(), "unlocked");
      await turns();
      const files = f.c.latest.current.files;
      if (ending === "result") expect(files).toMatchObject([{ id: "final-id" }]);
      else expect(files, "no placeholder left loading for ever").toEqual([]);
    });

it("never drops: a change given while the key is locked is made when the lock ends, on the field as it is then", async () => {
  const at = make();
  const back = gate();
  let hold = false;
  const pg = await page(at.store, { after: (call) => (call === "load" && hold ? back.promise : undefined) });
  await pg.memory.loadKeptDrafts();
  const f = field(pg, new Studio(), { key: "new", text: "prima" });
  hold = true;
  const read = pg.memory.reloadKeptDrafts({ key: "new" });
  await until(() => f.locked());
  f.c.update((now: { text: string }) => ({ text: now.text + " e dopo" }));
  f.c.update({ selection: { provider: "claude" } });
  expect(f.c.latest.current.text, "nothing changes while locked").toBe("prima");
  back.release();
  await read;
  expect(f.c.latest.current).toMatchObject({ text: "prima e dopo", selection: { provider: "claude" } });
});

// ── Through the textarea's own handlers (Composer.tsx onKeyDown, onPaste) ──────────────────────────
const composerSource = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
function textarea(name: string, ctx: object) {
  const at = composerSource.indexOf("readOnly={busy || lockedNow}");
  const start = composerSource.indexOf(name + "={(e) => {", at) + name.length + 2;
  const end = composerSource.indexOf("\n            }}", start) + "\n            }}".length;
  const arrow = composerSource.slice(start, end).trim().slice(0, -1);
  const js = ts.transpileModule("const handler = " + arrow, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", "with(ctx){" + js + ";return handler;}")(ctx) as (event: object) => void;
}
it("through the textarea: a fresh Return on a locked field is told it was not taken, and a file pasted there is added when the lock ends", async () => {
  const at = make();
  const back = gate();
  let hold = false;
  const pg = await page(at.store, { after: (call) => (call === "load" && hold ? back.promise : undefined) });
  await pg.memory.loadKeptDrafts();
  await until(() => pg.attempts.attemptsNow().state === "open");
  const studio = new Studio();
  const f = field(pg, studio, { key: "new", text: "resta" });
  const uploads: string[] = [];
  Object.assign(f.c, {
    pending: { current: new Map() },
    MAX_ATTACHMENTS: 8,
    MAX_ATTACHMENT_BYTES: 1024,
    MAX_MESSAGE_ATTACHMENT_BYTES: 1024,
    totalSize: () => 0,
    storeSource: async (_client: unknown, source: { file: { name: string } }) => {
      uploads.push(`${source.file.name}${f.locked() ? " while locked" : ""}`);
      return { id: "pasted-id", name: source.file.name, size: 1, type: "text/plain" };
    },
    prepareInline: async () => {},
  });
  f.c.addFiles = real(f.c, "  async function addFiles(", "  /**\n   * The Stop of the work", "addFiles");
  hold = true;
  const read = pg.memory.reloadKeptDrafts({ key: "new" });
  await until(() => f.locked());
  const view = Object.assign(Object.create(f.c), { lockedNow: true, rawPaste: { current: -1e9 }, clipboardSources: () => [{ file: { name: "incollato.txt", type: "text/plain", size: 1, lastModified: 1 } }] });
  textarea("onKeyDown", view)({ key: "Enter", shiftKey: false, repeat: false, nativeEvent: { isComposing: false }, preventDefault() {} });
  await until(() => f.errors.length > 0, "the Return told");
  expect(f.errors.at(-1)).toBe("Questo Invio non è stato preso su questo Mac: non è partito niente.");
  textarea("onPaste", view)({ preventDefault() {}, clipboardData: {} });
  await turns();
  expect(uploads, "nothing while the key is locked").toEqual([]);
  back.release();
  await read;
  await until(() => f.c.latest.current.files.some((file: { id: string }) => file.id === "pasted-id"), "the pasted file added once the lock ended");
  expect(uploads).toEqual(["incollato.txt"]);
  expect(studio.requests, "nothing left this Mac").toEqual([]);
  expect(f.c.latest.current.text).toBe("resta");
});

// ── The unsaved line and holding, scoped (version 5.3) ─────────────────────────────────────────────
it("a refusal made before the page held the drafts again changes nothing: the page still holds them and the next erase is written", async () => {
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
  await until(async () => (await onDisk(at.folder, "new")) === "T", "T stored");
  pg.abandon();
  f.type(" U");
  await refusal.promise;
  await until(() => pg.attempts.attemptsNow().state === "open");
  await f.c.submit(enter);
  await until(() => f.errors.length > 0, "the Return refused, the page reading to hold the drafts again");
  await until(async () => (await onDisk(at.folder, "new")) === "T U", "held again, T U saved");
  deliver.release();
  await turns();
  expect(pg.memory.holdsDrafts(), "still holding").toBe(true);
  f.c.update({ text: "" });
  await until(async () => (await onDisk(at.folder, "new")) === undefined, "the erase written");
  expect(pg.memory.keptDraftUnsaved("new")).toBe(false);
});

it("a change that is not the person's leaves the unsaved line as it is: an erase this page could not write stays said", async () => {
  const at = make();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const f = field(pg, new Studio(), { key: "new" });
  f.type("scritto");
  await until(async () => (await onDisk(at.folder, "new")) === "scritto", "stored");
  // The page no longer holds the drafts (its token ended): the person erases the field, then the model follows.
  pg.abandon();
  f.c.update({ text: "" });
  await until(() => pg.memory.keptDraftUnsaved("new"), "the erase said as not saved");
  f.c.update({ selection: { provider: "codex", model: "un altro" } }, false, false);
  await turns();
  expect(pg.memory.keptDraftUnsaved("new"), "still said").toBe(true);
  expect(await onDisk(at.folder, "new"), "the text is still on this Mac").toBe("scritto");
});

it("what a lock deferred goes to the key's field mounted at the unlock, never to a field that is gone: a dictation and a model pick", async () => {
  const at = make();
  const back = gate();
  let hold = false;
  const pg = await page(at.store, { after: (call) => (call === "load" && hold ? back.promise : undefined) });
  await pg.memory.loadKeptDrafts();
  const old = field(pg, new Studio(), { key: "new" });
  old.type("prima");
  await until(async () => (await onDisk(at.folder, "new")) === "prima", "stored");
  hold = true;
  const read = pg.memory.reloadKeptDrafts({ key: "new" });
  await until(() => old.locked());
  // A dictation (a text made from the field's text) and a model pick, while locked.
  old.c.update({ text: "prima e detto" });
  old.c.update({ selection: { provider: "claude" } });
  // The field is rebuilt under the lock.
  old.stop();
  const rebuilt = field(pg, new Studio(), { key: "new" });
  back.release();
  await read;
  expect(rebuilt.c.latest.current).toMatchObject({ text: "prima e detto", selection: { provider: "claude" } });
  await until(async () => (await onDisk(at.folder, "new")) === "prima e detto", "saved from the field mounted now");
});
