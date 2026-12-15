/**
 * The File tab's documents (design §7): one editing session per (folder, file),
 * shared by every surface that shows the file, as synara does. Codex shows no
 * "unsaved" state, so the buffer saves itself 400 ms after the last edit; each
 * save carries the version it was based on and the core refuses it if the file
 * changed on disk meanwhile (an agent, the terminal). Then the session keeps
 * the buffer and reports a conflict for the person to settle («Ricarica» or
 * «Sovrascrivi»): the buffer is never dropped without being asked. A clean
 * buffer follows the disk by itself on `workspace.changed`.
 *
 * Also the folder's file list for the tree, cached per folder so switching
 * between File tabs paints the tree at once.
 *
 * No Pierre import here: the logic is plain and tested in Node
 * (packages/client/src/file-session.test.ts).
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Client } from "@cadrega/client";
import type { FileContent, FileList, FileWriteResult, WorkspaceChangedPush } from "@cadrega/contracts";

import { readOnlyReason, type FileReadOnlyReason } from "../../../../packages/shared/src/file-eligibility";
export { EDIT_LIMIT_BYTES, readOnlyReason, type FileReadOnlyReason } from "../../../../packages/shared/src/file-eligibility";

/** Quiet time after the last edit before the buffer is written. */
export const AUTOSAVE_MS = 400;
/** A session nobody shows stays this long, so reopening the tab is instant. */
export const SESSION_IDLE_MS = 30_000;
/** Folder changes arrive in bursts while an agent works: the list refetches once per burst. */
export const LIST_REFRESH_MS = 600;
/**
 * …but never later than this after the first notice of a burst: an agent that
 * writes a file every half second would otherwise keep new files out of the
 * tree until it stops.
 */
export const LIST_MAX_WAIT_MS = 2000;
export interface FileSessionState {
  cwd: string;
  path: string;
  /** Nothing read yet (and no error). */
  loading: boolean;
  /** The last read failed (missing file, permissions); the buffer, if any, is kept. */
  error: string | null;
  /** What the core said about the file when it was last read. */
  size: number;
  binary: boolean;
  truncated: boolean;
  eol: FileContent["eol"];
  /** Why the file opens read-only, or null when it can be edited here. */
  readOnly: FileReadOnlyReason | null;
  /**
   * The text surfaces start from, with "\n" line endings. Replaced only by a
   * load or a reload from disk, never by a save, so a mounted editor is not
   * reset under the cursor; `generation` counts the replacements.
   */
  base: string | null;
  generation: number;
  /** The buffer: the latest text of any surface. */
  text: string | null;
  /** The version on disk the buffer was read from or last saved as. */
  version: string | null;
  /** The buffer differs from what was last read or saved. */
  dirty: boolean;
  saving: boolean;
  /** A save was refused because the file changed on disk (or was removed: current null). */
  conflict: { current: string | null } | null;
  /** The last save failed for another reason; the next edit or ⌘S tries again. */
  saveError: string | null;
  saveAsError?: string;
  recoveryWarning?: string;
}

type Listener = () => void;
type Timer = ReturnType<typeof setTimeout>;

/**
 * The editor works on "\n" lines; a CRLF file is shown with "\n" and written
 * back with "\r\n" by the core (files.write `eol`), so the endings survive.
 */
export const normalizeEol = (text: string, eol: FileContent["eol"]) =>
  eol === "crlf" ? text.replace(/\r\n/g, "\n") : text;

const message = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error: /, "");
const isConflict = (error: unknown): error is { code: "conflict"; current: string | null; recoveryWarning?: string } =>
  !!error && typeof error === "object" && (error as { code?: unknown }).code === "conflict";

const editorSealed = () => globalThis.window?.cadregaDesktop?.files?.sealed?.() ?? false;
const noSubscription = () => {};
const observeSeal = (changed: () => void) =>
  globalThis.window?.cadregaDesktop?.files?.onSealChanged?.(changed) ?? noSubscription;
export const useEditorSealed = () => useSyncExternalStore(observeSeal, editorSealed, editorSealed);

let sessionCount = 0;

export class FileSession {
  /**
   * Unique to this session object. Pierre keeps an editor's document per
   * edit-state key after the editor goes (an LRU of 100): a key reused by a
   * later session for the same file would bring back the text of the one
   * before, not the disk's.
   */
  readonly id = ++sessionCount;
  revision = 0;
  get absolutePath() { return this.path.startsWith("/") ? this.path : this.cwd.replace(/\/$/, "") + "/" + this.path; }
  private diskReceipt(version: string, source: "read" | "write" = "read", revision = this.revision) {
    globalThis.window?.cadregaDesktop?.files?.saved?.(this.absolutePath, version, String(this.id), revision, source);
  }
  private state: FileSessionState;
  private listeners = new Set<Listener>();
  /** The text as it is on disk at `version` (what a clean buffer equals). */
  private saved: string | null = null;
  private timer: Timer | undefined;
  private idle: Timer | undefined;
  private users = 0;
  private unwatch: (() => void) | undefined;
  private writing: Promise<void> | null = null;
  /** A change notice came while a save was in flight: look at the disk after it. */
  private recheck = false;
  private reading: Promise<void> | null = null;
  private disposed = false;
  /**
   * Moves when a write is sent and when it is answered. A disk read that
   * started before a save finished may carry the text from before it: the
   * read is then repeated instead of being taken for someone else's change.
   */
  private writeSeq = 0;
  /** Retained across transport failure until an ordered disk read resolves the outcome. */
  private publishing?: string;
  /** Numbers the disk reads: only the latest one's answer is used. */
  private readSeq = 0;

  constructor(
    private client: Client,
    readonly cwd: string,
    readonly path: string,
    private onDispose: (session: FileSession) => void = () => {},
  ) {
    globalThis.window?.cadregaDesktop?.files?.owner?.(String(this.id), true);
    live.add(this);
    this.state = {
      cwd,
      path,
      loading: true,
      error: null,
      size: 0,
      binary: false,
      truncated: false,
      eol: "none",
      readOnly: null,
      base: null,
      generation: 0,
      text: null,
      version: null,
      dirty: false,
      saving: false,
      conflict: null,
      saveError: null,
    };
  }

  get = () => this.state;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(patch: Partial<FileSessionState>) {
    const wasDirty = this.state.dirty;
    const edited = patch.text !== undefined && patch.text !== this.state.text;
    if (edited) this.revision++;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
    if (wasDirty !== this.state.dirty || (edited && this.state.dirty)) unsavedChanged(this);
  }
  /** The key a surface gives Pierre's editor for this session's draft and undo history. */
  get editKey() {
    return `files:${this.cwd}\0${this.path}\0${this.id}`;
  }

  /**
   * A surface shows the file: read it (once), follow the folder's change
   * notices. The returned function lets go; the session stays a while after
   * the last one, and never goes away with a buffer still to write.
   */
  retain(): () => void {
    this.users++;
    clearTimeout(this.idle);
    this.idle = undefined;
    if (!this.unwatch)
      this.unwatch = this.client.watchFolder(this.cwd, (change) => this.changed(change));
    // A failed first read (the file was missing, say) is tried again by the next surface.
    if ((this.state.loading || (this.state.error && this.state.base === null)) && !this.reading)
      void this.load();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.users > 0) return;
      // Whatever is pending goes to disk now rather than 400 ms later.
      if (this.timer) void this.save();
      this.scheduleDispose();
    };
  }
  private scheduleDispose() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.users > 0) return;
      // Still something to write (or a conflict nobody settled): keep it for the next surface.
      if (this.state.dirty || this.writing) return this.scheduleDispose();
      this.dispose();
    }, SESSION_IDLE_MS);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.idle);
    this.unwatch?.();
    this.unwatch = undefined;
    this.listeners.clear();
    live.delete(this);
    globalThis.window?.cadregaDesktop?.files?.owner?.(String(this.id), false);
    if (this.state.dirty) unsavedChanged();
    staleEditState(this.editKey);
    this.onDispose(this);
  }

  private async read(): Promise<FileContent> {
    return this.client.request<FileContent>({ method: "files.read", cwd: this.cwd, path: this.path });
  }
  /** The disk's file becomes the buffer (first load, «Ricarica», a clean external change). */
  private adopt(content: FileContent) {
    if (content.version) this.diskReceipt(content.version);
    const text = content.text === null ? null : normalizeEol(content.text, content.eol);
    this.publishing = undefined;
    this.saved = text;
    clearTimeout(this.timer);
    this.timer = undefined;
    // A mounted editor takes the new text in place; one kept by Pierre for a
    // surface that is gone would come back with the old text instead.
    if (this.state.generation > 0) staleEditState(this.editKey);
    this.set({
      loading: false,
      error: null,
      size: content.size,
      binary: content.binary,
      truncated: content.truncated,
      eol: content.eol,
      readOnly: readOnlyReason(content),
      base: text,
      generation: this.state.generation + 1,
      text,
      version: content.version,
      dirty: false,
      conflict: null,
      saveError: null,
      recoveryWarning: undefined,
    });
  }
  private load() {
    const seq = ++this.readSeq;
    this.reading = this.read()
      .then(
        (content) => {
          if (!this.disposed && seq === this.readSeq) this.adopt(content);
        },
        (error: unknown) => {
          if (!this.disposed) this.set({ loading: false, error: message(error) });
        },
      )
      .finally(() => (this.reading = null));
    return this.reading;
  }

  /**
   * Every change of a surface's text. False when there was nothing new (the
   * editor echoing a reload from disk), so the caller can tell a person's
   * edit from it.
   */
  edit(text: string): boolean {
    if (this.state.readOnly || this.state.text === null) return false;
    if (text === this.state.text || globalThis.window?.cadregaDesktop?.files?.admitEdit?.() === false) return false;
    const dirty = text !== this.saved || this.publishing !== undefined || this.state.conflict !== null;
    this.set({ text, dirty });
    clearTimeout(this.timer);
    this.timer = undefined;
    // An open conflict waits for the person's choice; nothing is written meanwhile.
    if (dirty && !this.state.conflict)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.save();
      }, AUTOSAVE_MS);
    return true;
  }

  /**
   * Writes the buffer now (⌘S, the autosave). One write at a time per file:
   * edits made during a write go out right after it, from the version it
   * produced. Resolves when the buffer is on disk or the save has failed.
   */
  save(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.writing) {
      // The running write's follow-up picks up the latest buffer.
      return this.writing;
    }
    if (!this.state.dirty || this.state.conflict || this.state.readOnly) return Promise.resolve();
    return this.startWrite(this.state.version);
  }
  private startWrite(expected: string | null) {
    this.writing = this.writeLoop(expected).finally(() => {
      this.writing = null;
      if (this.state.saving) this.set({ saving: false });
      if (this.recheck) {
        this.recheck = false;
        void this.checkDisk();
      }
    });
    return this.writing;
  }
  private async writeLoop(expected: string | null) {
    let expectedVersion = expected;
    let reconciled = false;
    while (!this.disposed && this.state.text !== null) {
      if (this.publishing !== undefined) {
        // Workspace reads wait for previously accepted writes to this file.
        try {
          const content = await this.read();
          if (this.disposed || content.text === null || content.truncated || content.binary) return;
          if (content.version) this.diskReceipt(content.version);
          const disk = normalizeEol(content.text, content.eol);
          if (disk !== this.publishing && disk !== this.saved && disk !== this.state.text) {
            this.publishing = undefined;
            this.saved = disk;
            this.set({conflict:{current:content.version}, dirty:true});
            return;
          }
          this.saved = disk;
          this.publishing = undefined;
          expectedVersion = content.version;
          this.set({version:expectedVersion, dirty:disk !== this.state.text, saveError:null});
        } catch (error) { this.set({saveError:message(error), dirty:true}); return; }
        reconciled = true;
      }
      if (this.state.text === this.saved) return;
      const text = this.state.text;
      const revision = this.revision;
      this.publishing = text;
      this.set({ saving: true });
      this.writeSeq++;
      try {
        const result = await this.client.request<FileWriteResult>({
          method: "files.write",
          cwd: this.cwd,
          path: this.path,
          text,
          expectedVersion,
          ...(this.state.eol === "crlf" ? { eol: "crlf" as const } : {}),
        });
        this.publishing = undefined;
        this.diskReceipt(result.version, "write", revision);
        this.saved = text;
        expectedVersion = result.version;
        this.set({
          version: result.version,
          size: result.size,
          dirty: this.state.text !== text,
          conflict: null,
          saveError: null,
          recoveryWarning: result.recoveryWarning,
        });
      } catch (error) {
        if (isConflict(error)) {
          this.publishing = undefined;
          this.set({ conflict: { current: error.current ?? null }, recoveryWarning: error.recoveryWarning, saving: false, dirty:true });
          return;
        }
        this.set({ saveError: message(error), dirty:true });
        if (reconciled) return;
      } finally {
        this.writeSeq++;
      }
    }
  }

  async saveAs() {
    if (this.state.text === null) return;
    try {
      const path = await globalThis.window?.cadregaDesktop?.files?.saveAs?.(this.cwd, this.path, this.state.text);
      if (path) this.set({ saveAsError: undefined });
    } catch (error) {
      this.set({ saveAsError: message(error) });
    }
  }

  /** «Ricarica»: the disk wins, the buffer (and its edits) is replaced. */
  async reload() {
    if (editorSealed()) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const seq = ++this.readSeq;
    try {
      if (this.writing) await this.writing;
      if (editorSealed() || this.disposed || seq !== this.readSeq) return;
      const writes = this.writeSeq;
      const content = await this.read();
      if (!this.disposed && seq === this.readSeq && writes === this.writeSeq && !this.writing && !editorSealed()) this.adopt(content);
    } catch (error) {
      if (!this.disposed && seq === this.readSeq) this.set({ error: message(error) });
    }
  }
  /** «Sovrascrivi»: the buffer wins over what is on disk now. */
  overwrite(): Promise<void> {
    if (editorSealed()) return Promise.resolve();
    const conflict = this.state.conflict;
    if (!conflict || this.writing || this.state.text === null) return this.writing ?? Promise.resolve();
    this.set({ conflict: null, saveError: null, dirty: true });
    // `saved` no longer describes the disk; force at least one write.
    this.saved = null;
    return this.startWrite(conflict.current);
  }

  /** A notice for the folder: this file may have changed. */
  private changed(change: WorkspaceChangedPush) {
    if (change.paths && !change.paths.includes(this.path)) return;
    if (this.state.loading) return;
    if (this.writing) {
      this.recheck = true;
      return;
    }
    void this.checkDisk();
  }
  /** Compares the disk with the buffer's version: a clean buffer follows, a dirty one reports a conflict. */
  private async checkDisk(): Promise<void> {
    if (this.disposed) return;
    const seq = ++this.readSeq,
      writes = this.writeSeq;
    let content: FileContent | null = null,
      failure: unknown;
    try {
      content = await this.read();
    } catch (error) {
      failure = error;
    }
    // A newer read is on its way, or the session is gone: this answer is old.
    if (this.disposed || seq !== this.readSeq) return;
    if (this.writing) {
      this.recheck = true;
      return;
    }
    // A save was sent or answered while this read was out: what it read may
    // predate the save. Read again rather than revert the buffer to it.
    if (writes !== this.writeSeq) return this.checkDisk();
    if (!content) {
      // Removed or unreadable: an unsaved buffer turns into a conflict (it may be re-created by «Sovrascrivi»).
      if (this.state.dirty) this.set({ conflict: { current: null } });
      else this.set({ error: message(failure) });
      return;
    }
    if (content.version !== null && content.version === this.state.version) {
      this.diskReceipt(content.version);
      return;
    }
    if (!this.state.dirty) return this.adopt(content);
    if (content.version) this.diskReceipt(content.version);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.set({ conflict: { current: content.version } });
  }
}

// ── Registry ────────────────────────────────────────────────────────────────

const sessions = new WeakMap<Client, Map<string, FileSession>>();
/** Every session not disposed yet, of any client: what a quit must flush. */
const live = new Set<FileSession>();

/**
 * Pierre's editor keeps a surface's document under its edit-state key after
 * the surface goes. When the session's text is replaced from disk (or the
 * session ends), that kept document is stale: the File tab clears it here
 * (it owns the Pierre import).
 */
const staleListeners = new Set<(key: string) => void>();
export function onStaleEditState(listener: (key: string) => void): () => void {
  staleListeners.add(listener);
  return () => staleListeners.delete(listener);
}
function staleEditState(key: string) {
  for (const listener of staleListeners) listener(key);
}

// ── Edits not on disk yet, at reload and quit ───────────────────────────────

/** Files whose buffer is not on disk (waiting, being written, refused). */
export function unsavedFileCount() {
  return unsavedFileNames().length;
}

function unsavedFileNames() {
  return [...live].filter(session => session.get().dirty).map(session => session.absolutePath);
}
/**
 * Writes every pending buffer now instead of after the autosave pause, and
 * resolves when the writes are answered, with the files still unsaved (a
 * conflict or a failed save waits for the person).
 */
export async function flushFileSessions(): Promise<number> {
  await Promise.allSettled([...live].map((session) => session.save()));
  return unsavedFileCount();
}
function dirtySnapshot(changed?: FileSession) {
  const dirty = [...live].filter(session => session.get().dirty);
  const documents = dirty.map(session => {
    const state = session.get();
    const text = state.text ?? "";
    const bytes = !changed || session === changed ? (state.eol === "crlf" ? text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n") : text) : undefined;
    return { owner: String(session.id), revision: session.revision, file:{cwd:session.cwd, path:session.path}, bytes };
  });
  return { names: dirty.map(session => session.absolutePath), documents };
}
function unsavedChanged(changed?: FileSession) {
  const { names, documents } = dirtySnapshot(changed);
  globalThis.window?.cadregaDesktop?.files?.setUnsaved?.(names, documents);
}
/**
 * A reload or close with edits still in the air: they are sent now and the
 * unload is held back, so the page does not go (and take the buffers with
 * it) before the core has them. In the desktop app main decides what
 * happens next: it waits for the flush and then reloads or closes, or asks
 * the person when a file cannot be saved.
 */
function installUnloadGuard() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  window.addEventListener("beforeunload", (event) => {
    if (!unsavedFileCount()) return;
    void flushFileSessions();
    event.preventDefault();
    // Older engines ask for returnValue to show their prompt.
    event.returnValue = "";
  });
  // Nothing can wait any more here; at least the writes are on their way.
  window.addEventListener("pagehide", () => void flushFileSessions());
  window.cadregaDesktop?.files?.onFlush?.(async () => { await flushFileSessions(); return dirtySnapshot(); });
}
installUnloadGuard();
const sessionKey = (cwd: string, path: string) => `${cwd}\0${path}`;

/** The one session of a file in a folder, created on first use. */
export function fileSession(client: Client, cwd: string, path: string): FileSession {
  let map = sessions.get(client);
  if (!map) sessions.set(client, (map = new Map()));
  const key = sessionKey(cwd, path);
  let session = map.get(key);
  if (!session) {
    const own = map;
    session = new FileSession(client, cwd, path, (gone) => {
      if (own.get(key) === gone) own.delete(key);
    });
    map.set(key, session);
  }
  return session;
}
/** A session already open, if any (for a tab's undo state, say). */
export const peekFileSession = (client: Client, cwd: string, path: string) =>
  sessions.get(client)?.get(sessionKey(cwd, path));

/** A file's session held for as long as the calling component shows it. */
export function useFileSession(client: Client, cwd: string, path: string | null) {
  const session = path ? fileSession(client, cwd, path) : null;
  useEffect(() => session?.retain(), [session]);
  const subscribe = useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]);
  const get = useCallback(() => session?.get() ?? null, [session]);
  const state = useSyncExternalStore(subscribe, get, get);
  return { session, state };
}

// ── The folder's file list ──────────────────────────────────────────────────

export interface FileListState {
  list: FileList | null;
  error: string | null;
}

/**
 * files.list per folder, kept between mounts. A notice naming a path the list
 * does not have (a new file) refetches it once the burst is over; notices
 * about listed files (edits) do not, since the tree only shows names.
 */
export class FileListStore {
  private state: FileListState = { list: null, error: null };
  private known = new Set<string>();
  private listeners = new Set<Listener>();
  private unwatch: (() => void) | undefined;
  private timer: Timer | undefined;
  /** When the burst the pending refetch waits for began. */
  private burstStart = 0;
  private inFlight: Promise<void> | null = null;
  private again = false;

  constructor(
    private client: Client,
    readonly cwd: string,
  ) {}

  get = () => this.state;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.unwatch = this.client.watchFolder(this.cwd, (change) => this.changed(change));
      void this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.unwatch?.();
        this.unwatch = undefined;
        clearTimeout(this.timer);
        this.timer = undefined;
      }
    };
  };
  private set(next: FileListState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
  refresh(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    this.inFlight = this.client
      .request<FileList>({ method: "files.list", cwd: this.cwd })
      .then(
        (list) => {
          this.known = new Set(list.files);
          this.set({ list, error: null });
        },
        (error: unknown) => this.set({ list: this.state.list, error: message(error) }),
      )
      .finally(() => {
        this.inFlight = null;
        if (this.again) {
          this.again = false;
          void this.refresh();
        }
      });
    return this.inFlight;
  }
  /** Whether a notice can change the names in the tree. */
  private changed(change: WorkspaceChangedPush) {
    const paths = change.paths;
    if (paths && !change.head && paths.every((path) => this.covered(path))) return;
    const now = Date.now();
    if (!this.timer) this.burstStart = now;
    clearTimeout(this.timer);
    // Quiet for a moment, or the burst has lasted long enough: refetch.
    const wait = Math.max(0, Math.min(LIST_REFRESH_MS, this.burstStart + LIST_MAX_WAIT_MS - now));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, wait);
  }
  /** Listed, or inside an ignored folder the list shows only as "dir/". */
  private covered(path: string) {
    if (this.known.has(path)) return true;
    for (let cut = path.lastIndexOf("/"); cut > 0; cut = path.lastIndexOf("/", cut - 1))
      if (this.known.has(path.slice(0, cut + 1))) return this.state.list?.ignored?.includes(path.slice(0, cut + 1)) ?? false;
    return false;
  }
}

const lists = new WeakMap<Client, Map<string, FileListStore>>();
export function fileListStore(client: Client, cwd: string): FileListStore {
  let map = lists.get(client);
  if (!map) lists.set(client, (map = new Map()));
  let store = map.get(cwd);
  if (!store) map.set(cwd, (store = new FileListStore(client, cwd)));
  return store;
}
export function useFileList(client: Client, cwd: string): FileListState {
  const store = fileListStore(client, cwd);
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

// ── ⌘P ──────────────────────────────────────────────────────────────────────

/**
 * ⌘P asks the File tab for its filter. The tab may still be loading its chunk
 * when the key is pressed, so the request waits here for a moment instead of
 * being an event nobody hears.
 */
let focusRequestedAt = -Infinity;
const focusListeners = new Set<() => void>();
export function requestFilesFilterFocus() {
  focusRequestedAt = performance.now();
  for (const listener of focusListeners) listener();
}
/** Takes a pending ⌘P (less than 1.5 s old) and listens for the next ones. */
export function onFilesFilterFocus(listener: () => void): () => void {
  if (performance.now() - focusRequestedAt < 1500) {
    focusRequestedAt = -Infinity;
    queueMicrotask(listener);
  }
  const wrapped = () => {
    focusRequestedAt = -Infinity;
    listener();
  };
  focusListeners.add(wrapped);
  return () => focusListeners.delete(wrapped);
}
