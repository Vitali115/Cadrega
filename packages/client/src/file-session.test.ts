import { afterEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import type { FileContent, WorkspaceChangedPush } from "@cadrega/contracts";
import {
  AUTOSAVE_MS,
  EDIT_LIMIT_BYTES,
  FileListStore,
  FileSession,
  LIST_MAX_WAIT_MS,
  LIST_REFRESH_MS,
  flushFileSessions,
  normalizeEol,
  onStaleEditState,
  readOnlyReason,
  unsavedFileCount,
} from "../../../apps/renderer/src/code/fileSession";

/** Sessions are registered for the quit flush: each test's go away with it. */
const created: FileSession[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const session of created.splice(0)) session.dispose();
});
const track = (session: FileSession) => (created.push(session), session);

interface Deferred {
  command: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}
function fakeClient() {
  const calls: Deferred[] = [];
  const watchers = new Set<(c: WorkspaceChangedPush) => void>();
  const client = {
    request: vi.fn(
      (command: Record<string, unknown>) =>
        new Promise((resolve, reject) => calls.push({ command, resolve, reject })),
    ),
    watchFolder: vi.fn((_cwd: string, listener: (c: WorkspaceChangedPush) => void) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    }),
  };
  const changed = (paths?: string[]) => {
    for (const fn of watchers) fn({ type: "workspace.changed", cwd: "/w", ...(paths ? { paths } : {}) });
  };
  const next = (method: string) => {
    const index = calls.findIndex((c) => c.command.method === method);
    if (index < 0) throw new Error(`no pending ${method}; pending: ${calls.map((c) => c.command.method)}`);
    return calls.splice(index, 1)[0];
  };
  return { client: client as unknown as Client, calls, changed, next, watchers };
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const content = (text: string, version: string, extra: Partial<FileContent> = {}): FileContent => ({
  path: "a.ts",
  size: text.length,
  binary: false,
  text,
  truncated: false,
  version,
  eol: "lf",
  ...extra,
});

async function opened(text = "one\n", version = "v1") {
  const fake = fakeClient();
  const session = track(new FileSession(fake.client, "/w", "a.ts"));
  const release = session.retain();
  fake.next("files.read").resolve(content(text, version));
  await flush();
  return { ...fake, session, release };
}

it("reads the file once and follows the folder while shown", async () => {
  const { session, watchers, release, calls } = await opened();
  expect(session.get()).toMatchObject({ loading: false, base: "one\n", text: "one\n", version: "v1", dirty: false, generation: 1 });
  expect(watchers.size).toBe(1);
  const again = session.retain();
  expect(calls).toHaveLength(0);
  again();
  release();
});

it("saves 400 ms after the last edit, with the version it was read at", async () => {
  vi.useFakeTimers();
  const { session, calls, next } = await opened();
  session.edit("one\ntwo\n");
  vi.advanceTimersByTime(AUTOSAVE_MS - 50);
  session.edit("one\ntwo\nthree\n");
  vi.advanceTimersByTime(AUTOSAVE_MS - 50);
  expect(calls).toHaveLength(0);
  vi.advanceTimersByTime(60);
  const write = next("files.write");
  expect(write.command).toMatchObject({ path: "a.ts", text: "one\ntwo\nthree\n", expectedVersion: "v1" });
  expect(write.command.eol).toBeUndefined();
  expect(session.get()).toMatchObject({ saving: true, dirty: true });
  write.resolve({ path: "a.ts", version: "v2", size: 14 });
  await flush();
  expect(session.get()).toMatchObject({ saving: false, dirty: false, version: "v2", base: "one\n" });
});

it("shows a missing recovery copy while acknowledging a confirmed project save", async () => {
  const { session, next } = await opened();
  session.edit("new");
  const saved = session.save();
  next("files.write").resolve({ path: "a.ts", version: "v2", size: 3, recoveryWarning: "Copia di recupero non disponibile" });
  await saved;
  expect(session.get()).toMatchObject({ dirty: false, saveError: null, recoveryWarning: "Copia di recupero non disponibile" });
});

it("writes one at a time and sends edits made meanwhile right after, from the new version", async () => {
  vi.useFakeTimers();
  const { session, next, calls } = await opened();
  session.edit("a");
  const saved = session.save();
  const first = next("files.write");
  session.edit("ab");
  vi.advanceTimersByTime(AUTOSAVE_MS);
  // No second write while the first is out.
  expect(calls).toHaveLength(0);
  first.resolve({ path: "a.ts", version: "v2", size: 1 });
  await flush();
  const second = next("files.write");
  expect(second.command).toMatchObject({ text: "ab", expectedVersion: "v2" });
  second.resolve({ path: "a.ts", version: "v3", size: 2 });
  await saved;
  expect(session.get()).toMatchObject({ dirty: false, version: "v3", saving: false });
});

it("keeps the buffer on a conflict until the person reloads or overwrites", async () => {
  vi.useFakeTimers();
  const { session, next } = await opened();
  session.edit("mine");
  void session.save();
  next("files.write").reject(Object.assign(new Error("changed"), { code: "conflict", current: "v9" }));
  await flush();
  expect(session.get()).toMatchObject({ conflict: { current: "v9" }, text: "mine", dirty: true, saving: false });
  // Nothing is written while the conflict is open.
  session.edit("mine!");
  vi.advanceTimersByTime(AUTOSAVE_MS * 3);
  const overwrite = session.overwrite();
  const write = next("files.write");
  expect(write.command).toMatchObject({ text: "mine!", expectedVersion: "v9" });
  write.resolve({ path: "a.ts", version: "v10", size: 5 });
  await overwrite;
  expect(session.get()).toMatchObject({ conflict: null, dirty: false, version: "v10" });
});

it("reload replaces the buffer with the disk and starts a new generation", async () => {
  const { session, next } = await opened();
  session.edit("mine");
  void session.save();
  next("files.write").reject(Object.assign(new Error("changed"), { code: "conflict", current: "v9" }));
  await flush();
  const reloading = session.reload();
  next("files.read").resolve(content("theirs", "v9"));
  await reloading;
  expect(session.get()).toMatchObject({ text: "theirs", base: "theirs", version: "v9", dirty: false, conflict: null, generation: 2 });
});

it("follows the disk when clean, ignores its own save, and reports a conflict when dirty", async () => {
  vi.useFakeTimers();
  const { session, next, changed, calls } = await opened();
  // Another file: nothing to do.
  changed(["b.ts"]);
  expect(calls).toHaveLength(0);
  // Its own write echoes back as a change with the same version.
  session.edit("mine");
  void session.save();
  next("files.write").resolve({ path: "a.ts", version: "v2", size: 4 });
  await flush();
  changed(["a.ts"]);
  next("files.read").resolve(content("mine", "v2"));
  await flush();
  expect(session.get()).toMatchObject({ generation: 1, text: "mine" });
  // Someone else writes while the buffer is clean: it follows.
  changed(["a.ts"]);
  next("files.read").resolve(content("agent", "v3"));
  await flush();
  expect(session.get()).toMatchObject({ generation: 2, base: "agent", text: "agent", version: "v3" });
  // And while it is dirty: a conflict, the buffer stays.
  session.edit("agent + mine");
  changed();
  next("files.read").resolve(content("agent 2", "v4"));
  await flush();
  expect(session.get()).toMatchObject({ text: "agent + mine", conflict: { current: "v4" }, generation: 2 });
  vi.advanceTimersByTime(AUTOSAVE_MS * 2);
  expect(calls).toHaveLength(0);
});

it("looks at the disk after a save when a notice came during it", async () => {
  const { session, next, changed } = await opened();
  session.edit("mine");
  void session.save();
  const write = next("files.write");
  changed(["a.ts"]);
  write.resolve({ path: "a.ts", version: "v2", size: 4 });
  await flush();
  next("files.read").resolve(content("mine", "v2"));
  await flush();
  expect(session.get()).toMatchObject({ dirty: false, conflict: null, version: "v2" });
});

it("shows CRLF files with \\n and writes them back as CRLF", async () => {
  const fake = fakeClient();
  const session = track(new FileSession(fake.client, "/w", "a.ts"));
  session.retain();
  fake.next("files.read").resolve(content("a\r\nb\r\n", "v1", { eol: "crlf" }));
  await flush();
  expect(session.get().text).toBe("a\nb\n");
  session.edit("a\nb\nc\n");
  void session.save();
  expect(fake.next("files.write").command).toMatchObject({ text: "a\nb\nc\n", eol: "crlf" });
});

it("opens large, binary and odd files read-only and never writes them", async () => {
  expect(readOnlyReason(content("x", "v", { readOnly: "large" }))).toBe("large");
  expect(readOnlyReason(content("x", "v", { binary: true }))).toBe("binary");
  expect(readOnlyReason(content("x", "v", { eol: "cr" }))).toBe("eol");
  expect(readOnlyReason(content("x", "v"))).toBeNull();
  // Past the renderer's editing limit, though the core would save it.
  expect(readOnlyReason(content("x", "v", { size: EDIT_LIMIT_BYTES + 1 }))).toBe("large");
  expect(readOnlyReason(content("x", "v", { size: EDIT_LIMIT_BYTES }))).toBeNull();
  expect(normalizeEol("a\r\nb", "crlf")).toBe("a\nb");
  const fake = fakeClient();
  const session = track(new FileSession(fake.client, "/w", "a.ts"));
  session.retain();
  fake.next("files.read").resolve(content("x", null as never, { readOnly: "large", truncated: true }));
  await flush();
  session.edit("y");
  await session.save();
  expect(fake.calls).toHaveLength(0);
  expect(session.get()).toMatchObject({ readOnly: "large", text: "x" });
});

it("flushes a pending edit when the last surface lets go", async () => {
  vi.useFakeTimers();
  const { session, release, next } = await opened();
  session.edit("mine");
  release();
  expect(next("files.write").command).toMatchObject({ text: "mine" });
});

it("refetches the file list only for names it does not know", async () => {
  vi.useFakeTimers();
  const fake = fakeClient();
  const store = new FileListStore(fake.client, "/w");
  const stop = store.subscribe(() => {});
  fake.next("files.list").resolve({ root: "/w", files: ["a.ts", "node_modules/"], ignored: ["node_modules/"] });
  await flush();
  expect(store.get().list?.files).toEqual(["a.ts", "node_modules/"]);
  fake.changed(["a.ts", "node_modules/x/y.js"]);
  vi.advanceTimersByTime(LIST_REFRESH_MS * 2);
  expect(fake.calls).toHaveLength(0);
  fake.changed(["b.ts"]);
  fake.changed(["c.ts"]);
  vi.advanceTimersByTime(LIST_REFRESH_MS);
  expect(fake.calls.filter((c) => c.command.method === "files.list")).toHaveLength(1);
  stop();
});

it("does not take a disk read older than a save that finished meanwhile", async () => {
  vi.useFakeTimers();
  const { session, next, changed } = await opened();
  // A notice sends a read that stays out…
  changed(["a.ts"]);
  const staleRead = next("files.read");
  // …while an edit is saved and answered.
  session.edit("one\ntwo\n");
  vi.advanceTimersByTime(AUTOSAVE_MS);
  next("files.write").resolve({ path: "a.ts", version: "v2", size: 8 });
  await flush();
  // The old read answers with the text from before the save: not adopted…
  staleRead.resolve(content("one\n", "v1"));
  await flush();
  expect(session.get()).toMatchObject({ text: "one\ntwo\n", version: "v2", dirty: false, conflict: null, generation: 1 });
  // …the disk is read again instead.
  next("files.read").resolve(content("one\ntwo\n", "v2"));
  await flush();
  expect(session.get()).toMatchObject({ text: "one\ntwo\n", version: "v2", generation: 1 });
});

it("uses only the latest of overlapping disk reads", async () => {
  const { session, next, changed, calls } = await opened();
  changed(["a.ts"]);
  changed(["a.ts"]);
  const [first, second] = calls.splice(0);
  second.resolve(content("new", "v3"));
  await flush();
  first.resolve(content("older", "v2"));
  await flush();
  expect(session.get()).toMatchObject({ text: "new", version: "v3" });
  expect(() => next("files.read")).toThrow();
});

it("gives each session its own edit-state key and retires it when the text is replaced or the session ends", async () => {
  const stale: string[] = [];
  const stop = onStaleEditState((key) => stale.push(key));
  const { session, next, changed, release } = await opened();
  // The first load replaces nothing.
  expect(stale).toEqual([]);
  // A clean buffer follows an agent's change: whatever Pierre kept for a closed editor is old now.
  changed(["a.ts"]);
  next("files.read").resolve(content("agent", "v2"));
  await flush();
  expect(stale).toEqual([session.editKey]);
  // A later session of the same file (the tab reopened after this one went) never reuses the key.
  release();
  session.dispose();
  expect(stale).toEqual([session.editKey, session.editKey]);
  const again = track(new FileSession(fakeClient().client, "/w", "a.ts"));
  expect(again.editKey).not.toBe(session.editKey);
  again.dispose();
  stop();
});

it("tells a person's edit from the editor echoing the buffer", async () => {
  const { session } = await opened();
  expect(session.edit("one\n")).toBe(false);
  expect(session.edit("two\n")).toBe(true);
  session.dispose();
});

it("counts the files not on disk and writes them all at once on a flush", async () => {
  vi.useFakeTimers();
  const a = await opened();
  const b = await opened("b\n");
  const before = unsavedFileCount();
  a.session.edit("A");
  b.session.edit("B");
  expect(unsavedFileCount()).toBe(before + 2);
  // No waiting for the autosave pause.
  const flushed = flushFileSessions();
  a.next("files.write").resolve({ path: "a.ts", version: "v2", size: 1 });
  b.next("files.write").reject(Object.assign(new Error("changed"), { code: "conflict", current: "v9" }));
  // The conflict stays unsaved: it waits for the person.
  expect(await flushed).toBe(before + 1);
  expect(b.session.get().conflict).toEqual({ current: "v9" });
  a.session.dispose();
  b.session.reload();
  b.next("files.read").resolve(content("theirs", "v9"));
  await flush();
  expect(unsavedFileCount()).toBe(before);
  b.session.dispose();
});

it("refetches the list at least every couple of seconds during a long burst", async () => {
  vi.useFakeTimers();
  const fake = fakeClient();
  const store = new FileListStore(fake.client, "/w");
  const stop = store.subscribe(() => {});
  fake.next("files.list").resolve({ root: "/w", files: ["a.ts"] });
  await flush();
  // A new file every 400 ms: the quiet pause never comes.
  for (let i = 0; i < 6; i++) {
    fake.changed([`new-${i}.ts`]);
    vi.advanceTimersByTime(400);
  }
  expect(LIST_MAX_WAIT_MS).toBeLessThanOrEqual(2400);
  expect(fake.calls.filter((c) => c.command.method === "files.list")).toHaveLength(1);
  stop();
});

it("keeps an unsaved buffer and its visible Save As error when quit seals the chooser", async () => {
  const {session} = await opened();
  const why = "Salvataggio sospeso durante la chiusura";
  const saveAs = vi.fn().mockRejectedValueOnce(new Error(why)).mockResolvedValueOnce("/copy");
  vi.stubGlobal("window", {cadregaDesktop: {files: {saveAs}}});
  try {
    session.edit("pending");
    await session.saveAs();
    expect(session.get()).toMatchObject({text:"pending",dirty:true,saveAsError:why});
    await session.saveAs();
    expect(session.get().saveAsError).toBeUndefined();
    expect(session.get().dirty).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
