/**
 * The review data every diff surface shares (design §4, §5, §6): the Revisione
 * tab, the turn's diff card, its hover preview and the live pill. One store
 * per Client, so two surfaces showing the same comparison make one request,
 * and the patch the preview fetched is the one the tab shows.
 *
 * What it does not do: parse. Surfaces call `parseReviewPatch(text,
 * store.patchKey(...), \`u${context}\`)` from pierre.ts, whose cache already
 * keeps parsed objects stable; this module holds only answers of the core.
 *
 * Freshness comes from events, never from a fast poll (design §1.4):
 * `workspace.diff` pushes for turn and chat scopes, `workspace.changed` for
 * folder scopes (a watch lease held only while a surface subscribes), window
 * focus, a reconnect, and a 30 s safety net while anything is subscribed.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Client } from "@cadrega/client";
import type {
  DiffScope,
  Push,
  ReviewContents,
  ReviewFile,
  ReviewFilePatch,
  ReviewSummary,
} from "@cadrega/contracts";
import type { FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs";
import { t } from "../i18n";
import { ByteLru, codeFile, isBlobId } from "./fileCache";

// ── Scopes ──────────────────────────────────────────────────────────────────

export type ReviewScopeKind = DiffScope["kind"];
/** What a surface knows: the level chosen plus the chat it belongs to. */
export interface ReviewScopeInput {
  kind: ReviewScopeKind;
  conversationId?: string;
  runId?: string;
  /** The chat's folder as the core resolves it (the conversation's cwd). */
  cwd?: string;
  base?: string;
}

/**
 * The RPC scope of a UI choice, or null when the chat lacks what it needs:
 * a turn needs its conversation and run, the whole chat its conversation,
 * the Git levels a folder.
 */
export function toDiffScope(input: ReviewScopeInput): DiffScope | null {
  const { kind, conversationId, runId, cwd, base } = input;
  switch (kind) {
    case "turn":
      return conversationId && runId ? { kind, conversationId, runId } : null;
    case "chat":
      return conversationId ? { kind, conversationId } : null;
    case "branch":
      // A leading "-" would be read by Git as an option; the schema refuses it.
      return cwd ? (base && !base.startsWith("-") ? { kind, cwd, base } : { kind, cwd }) : null;
    default:
      return cwd ? { kind, cwd } : null;
  }
}
/** One string per comparison; NUL cannot appear in ids, paths or refs. */
export function reviewScopeKey(scope: DiffScope): string {
  switch (scope.kind) {
    case "turn":
      return `turn\0${scope.conversationId}\0${scope.runId}`;
    case "chat":
      return `chat\0${scope.conversationId}`;
    case "branch":
      return `branch\0${scope.cwd}\0${scope.base ?? ""}`;
    default:
      return `${scope.kind}\0${scope.cwd}`;
  }
}
/**
 * A file row's identity in a summary, for React keys and "is this the same
 * row": a rename and a create of the same path are different rows.
 */
export const reviewFileKey = (file: Pick<ReviewFile, "path" | "previousPath" | "kind">) =>
  `${file.previousPath ?? ""}\0${file.path}\0${file.kind}`;
const scopeCwd = (scope: DiffScope) => ("cwd" in scope ? scope.cwd : undefined);
const scopeConversation = (scope: DiffScope) =>
  "conversationId" in scope ? scope.conversationId : undefined;

/**
 * The run of the chat's latest turn that changed files, from the diffs this
 * window knows (the loaded transcript and the live turn): the default of
 * «Ultimo turno». Null when none changed anything.
 */
export function latestChangedRun(client: Client, conversationId: string): string | null {
  let best: { runId: string; at: number } | null = null;
  for (const cell of client.diffs.values()) {
    const diff = cell.get();
    if (!diff || diff.conversationId !== conversationId || !diff.files) continue;
    if (!best || diff.updatedAt > best.at) best = { runId: diff.runId, at: diff.updatedAt };
  }
  return best?.runId ?? null;
}

// ── Summaries ───────────────────────────────────────────────────────────────

export interface ReviewSummaryState {
  scope: DiffScope | null;
  /** The last answer; kept through refreshes and errors, so nothing flashes. */
  summary: ReviewSummary | null;
  /** No answer yet (the skeleton's cue). Background refreshes do not set it. */
  loading: boolean;
  /** The last request failed; `summary` is the previous answer, if any. */
  error: string | null;
  /** A turn of this comparison is running: refreshes come at most every 400 ms. */
  live: boolean;
}
const NO_SCOPE: ReviewSummaryState = {
  scope: null,
  summary: null,
  loading: false,
  error: null,
  live: false,
};

/** Refreshes of a live turn: design §5 «Live», 400 ms. */
export const LIVE_REFRESH_MS = 400;
/** The safety net under the events while a surface subscribes. */
export const SAFETY_REFRESH_MS = 30_000;
/** Comparisons nobody shows, kept for an instant reopen. */
export const IDLE_SUMMARIES = 48;
/** Patch requests in flight at once; the rest wait by priority. */
export const PATCH_CONCURRENCY = 4;
/** Patch texts kept, in UTF-16 bytes (the unit of pierre.ts's parse cache). */
export const PATCH_CACHE_BYTES = 32 * 1024 * 1024;

interface SummaryEntry {
  key: string;
  scope: DiffScope;
  state: ReviewSummaryState;
  listeners: Set<() => void>;
  /** Stale since the last answer: refetched when shown. */
  stale: boolean;
  inflight: boolean;
  /** Invalidated while a request was out: one more after it. */
  again: boolean;
  timer?: ReturnType<typeof setTimeout>;
  lastStarted: number;
  lease?: () => void;
}

// ── Patches ─────────────────────────────────────────────────────────────────

/** What is on screen or under the pointer goes first. */
export const PATCH_PRIORITY = { background: 0, near: 1, visible: 2, hover: 3 } as const;
export type PatchPriority = keyof typeof PATCH_PRIORITY;
/** The summary row a patch is asked for (a ReviewFile fits). */
export type ReviewPatchFile = Pick<
  ReviewFile,
  "path" | "previousPath" | "kind" | "oldId" | "newId" | "oldMode" | "newMode"
>;
export interface PatchRequestOptions {
  /** Context lines: 3 in the tab (the default), 1 in the hover preview. */
  context?: number;
  priority?: PatchPriority;
  /** Aborting drops a queued request; one already sent still fills the cache. */
  signal?: AbortSignal;
}

/** A request given up: aborted by its caller, or for a comparison that changed. */
export class ReviewRequestCancelled extends Error {
  override name = "AbortError";
  constructor(readonly reason: "aborted" | "stale") {
    super(reason === "stale" ? t("code.store.reviewChanged") : t("code.store.requestCancelled"));
  }
}
export const isReviewCancel = (error: unknown): error is ReviewRequestCancelled =>
  error instanceof ReviewRequestCancelled;

interface Waiter {
  resolve(value: unknown): void;
  reject(error: unknown): void;
  priority: number;
}
interface Job {
  id: string;
  scopeKey: string;
  summaryKey: string;
  priority: number;
  /** Newer asks first among equals: the latest scroll position is what shows. */
  seq: number;
  running: boolean;
  waiters: Set<Waiter>;
  run(): Promise<unknown>;
}

const NULL_ID = /^0+$/;
/** A side's id usable as content identity: a full blob id, not Git's zeros. */
const contentId = (id: string | undefined) => (isBlobId(id) && !NULL_ID.test(id) ? id : undefined);

export class ReviewStore {
  private entries = new Map<string, SummaryEntry>();
  private subscribed = 0;
  private safety?: ReturnType<typeof setInterval>;
  /** Latest revision seen per run, and which runs are live, from the pushes. */
  private revisions = new Map<string, number>();
  private liveRuns = new Map<string, Set<string>>();

  private patches = new ByteLru<string, ReviewFilePatch>(PATCH_CACHE_BYTES);
  private jobs = new Map<string, Job>();
  private running = 0;
  private seq = 0;
  private loaders = new Map<string, (fileDiff: FileDiffMetadata) => Promise<FileDiffLoadedFiles>>();

  constructor(private client: Client) {
    client.pushes.add((push) => this.onPush(push));
    if (typeof window !== "undefined") window.addEventListener("focus", () => this.refreshAll());
  }

  // Summaries

  /** The current state of a comparison; the same object until it changes. */
  get(scope: DiffScope | null): ReviewSummaryState {
    return scope ? this.entry(scope).state : NO_SCOPE;
  }
  /**
   * Shows a comparison: fetches it if stale, keeps it fresh while subscribed
   * (a folder lease for the Git levels), and calls `listener` on changes.
   */
  subscribe(scope: DiffScope, listener: () => void): () => void {
    const entry = this.entry(scope);
    entry.listeners.add(listener);
    if (entry.listeners.size === 1) {
      if (++this.subscribed === 1) this.startSafetyNet();
      const cwd = scopeCwd(scope);
      if (cwd) entry.lease = this.client.watchFolder(cwd, () => this.invalidate(entry));
    }
    if ((entry.stale || !entry.state.summary) && !entry.inflight) this.schedule(entry);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      entry.listeners.delete(listener);
      if (entry.listeners.size) return;
      if (--this.subscribed === 0) this.stopSafetyNet();
      if (entry.lease) {
        entry.lease();
        entry.lease = undefined;
        // No notices without the lease: the next viewer checks again.
        entry.stale = true;
      }
      clearTimeout(entry.timer);
      entry.timer = undefined;
      // Most recently shown last, for the idle bound.
      this.entries.delete(entry.key);
      this.entries.set(entry.key, entry);
      this.evictIdle();
    };
  }
  /** Asks again now (the «Aggiorna» button), throttled only while live. */
  refresh(scope: DiffScope) {
    this.invalidate(this.entry(scope));
  }

  private entry(scope: DiffScope): SummaryEntry {
    const key = reviewScopeKey(scope);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        key,
        scope,
        state: { scope, summary: null, loading: true, error: null, live: this.isLive(scope) },
        listeners: new Set(),
        stale: true,
        inflight: false,
        again: false,
        lastStarted: -Infinity,
      };
      this.entries.set(key, entry);
      this.evictIdle();
    }
    return entry;
  }
  private evictIdle() {
    let idle = 0;
    for (const entry of this.entries.values()) if (!entry.listeners.size) idle++;
    for (const [key, entry] of this.entries) {
      if (idle <= IDLE_SUMMARIES) break;
      if (entry.listeners.size) continue;
      this.entries.delete(key);
      idle--;
    }
  }
  private setState(entry: SummaryEntry, patch: Partial<ReviewSummaryState>) {
    const next = { ...entry.state, ...patch };
    next.loading = !next.summary && !next.error;
    if (
      next.summary === entry.state.summary &&
      next.error === entry.state.error &&
      next.live === entry.state.live &&
      next.loading === entry.state.loading
    )
      return;
    entry.state = next;
    for (const listener of [...entry.listeners]) listener();
  }
  private invalidate(entry: SummaryEntry) {
    entry.stale = true;
    // Nobody shows it: the next subscriber refetches.
    if (entry.listeners.size) this.schedule(entry);
  }
  private schedule(entry: SummaryEntry) {
    if (entry.inflight) {
      entry.again = true;
      return;
    }
    if (entry.timer) return;
    // A timer even with no wait: a burst of notices in one task is one request.
    const wait = entry.state.live
      ? Math.max(0, entry.lastStarted + LIVE_REFRESH_MS - Date.now())
      : 0;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.listeners.size) void this.fetch(entry);
    }, wait);
  }
  private async fetch(entry: SummaryEntry) {
    entry.inflight = true;
    entry.again = false;
    entry.stale = false;
    entry.lastStarted = Date.now();
    try {
      const summary = await this.client.request<ReviewSummary>({
        method: "review.summary",
        scope: entry.scope,
      });
      const previous = entry.state.summary;
      // The same content keeps the same object: nothing downstream re-renders.
      const same =
        !!previous &&
        previous.key === summary.key &&
        previous.branch === summary.branch &&
        previous.head === summary.head &&
        previous.base === summary.base &&
        previous.mergeBase === summary.mergeBase &&
        previous.truncated === summary.truncated;
      if (!same) this.dropStale(entry.key, summary.key);
      this.setState(entry, { summary: same ? previous : summary, error: null });
    } catch (error) {
      this.setState(entry, { error: String(error).replace(/^Error: /, "") });
    } finally {
      entry.inflight = false;
      if (entry.again || entry.stale) this.schedule(entry);
    }
  }
  /**
   * `force` (a reconnect, where pushes may have been missed) asks everything
   * again; window focus skips settled turns, which only pushes can change.
   */
  private refreshAll(force = false) {
    for (const entry of this.entries.values()) if (force || !this.settled(entry)) this.invalidate(entry);
  }
  private startSafetyNet() {
    this.safety = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      for (const entry of this.entries.values())
        if (entry.listeners.size && !this.settled(entry)) this.invalidate(entry);
    }, SAFETY_REFRESH_MS);
  }
  /**
   * A finished turn's answer: its two ends are fixed snapshots, so it cannot
   * change without a `workspace.diff` push (reconciling, a late checkpoint).
   * A chat with 200 finished cards mounted must not ask 200 times per focus.
   */
  private settled(entry: SummaryEntry) {
    return (
      entry.scope.kind === "turn" && !entry.state.live && !!entry.state.summary && !entry.state.error
    );
  }
  private stopSafetyNet() {
    clearInterval(this.safety);
    this.safety = undefined;
  }
  private isLive(scope: DiffScope) {
    const conversationId = scopeConversation(scope);
    if (!conversationId) return false;
    const live = this.liveRuns.get(conversationId);
    if (scope.kind === "turn") {
      if (live?.has(scope.runId)) return true;
      return this.client.diffs.get(scope.runId)?.get()?.state === "live";
    }
    if (live?.size) return true;
    for (const cell of this.client.diffs.values()) {
      const diff = cell.get();
      if (diff?.conversationId === conversationId && diff.state === "live") return true;
    }
    return false;
  }
  private onPush(push: Push) {
    if (push.type === "reset") {
      // Events may have been missed while disconnected.
      this.revisions.clear();
      this.refreshAll(true);
      return;
    }
    if (push.type !== "events") return;
    for (const event of push.events) {
      if (event.type !== "workspace.diff") continue;
      const { diff } = event;
      if ((this.revisions.get(diff.runId) ?? -1) >= diff.revision) continue;
      this.revisions.set(diff.runId, diff.revision);
      let live = this.liveRuns.get(event.conversationId);
      if (diff.state === "live") {
        if (!live) this.liveRuns.set(event.conversationId, (live = new Set()));
        live.add(diff.runId);
      } else if (live) {
        live.delete(diff.runId);
        if (!live.size) this.liveRuns.delete(event.conversationId);
      }
      for (const entry of this.entries.values()) {
        const { scope } = entry;
        if (
          (scope.kind === "turn" && scope.runId === diff.runId) ||
          (scope.kind === "chat" && scope.conversationId === event.conversationId)
        ) {
          this.setState(entry, { live: this.isLive(scope) });
          this.invalidate(entry);
        }
      }
    }
  }

  // Patches

  /**
   * The cache key of a file's patch, also the key to give parseReviewPatch.
   * Full blob ids make it content-addressed, so the turn, the whole chat and
   * the hover preview share one entry; without them (a large untracked file)
   * it is tied to this comparison's answer.
   */
  patchKey(scope: DiffScope, summaryKey: string, file: ReviewPatchFile, context = 3): string {
    const tail = `${file.path}\0${file.previousPath ?? ""}\0${context}`;
    const oldId = contentId(file.oldId),
      newId = contentId(file.newId);
    const known =
      (oldId || file.kind === "create") && (newId || file.kind === "delete");
    return known
      ? `ids\0${oldId ?? "-"}\0${newId ?? "-"}\0${file.oldMode ?? ""}\0${file.newMode ?? ""}\0${tail}`
      : `scope\0${reviewScopeKey(scope)}\0${summaryKey}\0${tail}`;
  }
  /** A patch already fetched, for a first frame without a placeholder. */
  peekPatch(
    scope: DiffScope,
    summaryKey: string,
    file: ReviewPatchFile,
    context = 3,
  ): ReviewFilePatch | undefined {
    return this.patches.get(this.patchKey(scope, summaryKey, file, context));
  }
  /**
   * A file's patch. Identical asks share one request; asking again with a
   * higher priority moves a queued request forward.
   */
  patch(
    scope: DiffScope,
    summaryKey: string,
    file: ReviewPatchFile,
    options: PatchRequestOptions = {},
  ): Promise<ReviewFilePatch> {
    const context = options.context ?? 3,
      key = this.patchKey(scope, summaryKey, file, context),
      hit = this.patches.get(key);
    if (hit) return Promise.resolve(hit);
    return this.enqueue<ReviewFilePatch>(
      `patch\0${key}\0${reviewScopeKey(scope)}`,
      reviewScopeKey(scope),
      summaryKey,
      options,
      async () => {
        const result = await this.client.request<ReviewFilePatch>({
          method: "review.patch",
          scope,
          key: summaryKey,
          path: file.path,
          ...(file.previousPath ? { previousPath: file.previousPath } : {}),
          ...(options.context !== undefined ? { context } : {}),
        });
        // A live file may have changed since the summary: keyed by the ids the
        // patch carries, never by ids it does not match.
        // A pure rename or a mode change has no index line and no hunks: its
        // text depends only on the paths and modes, which the key holds.
        const matches =
          !key.startsWith("ids\0") ||
          (contentId(result.oldId) === contentId(file.oldId) &&
            contentId(result.newId) === contentId(file.newId)) ||
          (!result.oldId && !result.newId && !result.text.includes("\n@@"));
        if (matches) this.patches.set(key, result, result.text.length * 2);
        return result;
      },
    );
  }
  /** Old and new text of a file (show unchanged lines, editing inside a diff). */
  contents(
    scope: DiffScope,
    summaryKey: string,
    file: Pick<ReviewFile, "path" | "previousPath">,
    options: Omit<PatchRequestOptions, "context"> = {},
  ): Promise<ReviewContents> {
    const scopeKey = reviewScopeKey(scope);
    return this.enqueue<ReviewContents>(
      `contents\0${scopeKey}\0${summaryKey}\0${file.path}\0${file.previousPath ?? ""}`,
      scopeKey,
      summaryKey,
      { priority: "visible", ...options },
      () =>
        this.client.request<ReviewContents>({
          method: "review.contents",
          scope,
          key: summaryKey,
          path: file.path,
          ...(file.previousPath ? { previousPath: file.previousPath } : {}),
        }),
    );
  }
  /**
   * ReviewCodeView's `loadDiffFiles` for one comparison, the same function
   * for the same answer. Binary files and submodules have no text to show.
   */
  loadDiffFiles(scope: DiffScope, summaryKey: string) {
    const id = `${reviewScopeKey(scope)}\0${summaryKey}`;
    let loader = this.loaders.get(id);
    if (!loader) {
      if (this.loaders.size >= 64) this.loaders.clear();
      loader = async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
        const contents = await this.contents(
          scope,
          summaryKey,
          { path: fileDiff.name, previousPath: fileDiff.prevName },
          { priority: "hover" },
        );
        if (contents.old === null || contents.new === null)
          throw new Error(contents.submodule ? t("code.store.submodule") : t("code.diff.binaryFile"));
        const newFile = codeFile(fileDiff.name, contents.new, contents.newId);
        if (fileDiff.type === "rename-pure") return { oldFile: null, newFile };
        return {
          oldFile: codeFile(fileDiff.prevName ?? fileDiff.name, contents.old, contents.oldId),
          newFile,
        };
      };
      this.loaders.set(id, loader);
    }
    return loader;
  }

  private enqueue<T>(
    id: string,
    scopeKey: string,
    summaryKey: string,
    options: Omit<PatchRequestOptions, "context">,
    run: () => Promise<T>,
  ): Promise<T> {
    const { signal } = options,
      priority = PATCH_PRIORITY[options.priority ?? "visible"];
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(new ReviewRequestCancelled("aborted"));
      let job = this.jobs.get(id);
      if (!job) {
        job = {
          id,
          scopeKey,
          summaryKey,
          priority,
          seq: 0,
          running: false,
          waiters: new Set(),
          run,
        };
        this.jobs.set(id, job);
      }
      const waiter: Waiter = { resolve: resolve as (value: unknown) => void, reject, priority };
      job.waiters.add(waiter);
      job.priority = Math.max(job.priority, priority);
      job.seq = ++this.seq;
      const owner = job;
      signal?.addEventListener(
        "abort",
        () => {
          if (!owner.waiters.delete(waiter)) return;
          reject(new ReviewRequestCancelled("aborted"));
          if (owner.running) return;
          if (!owner.waiters.size) this.jobs.delete(owner.id);
          else owner.priority = Math.max(...[...owner.waiters].map((w) => w.priority));
        },
        { once: true },
      );
      this.pump();
    });
  }
  private pump() {
    while (this.running < PATCH_CONCURRENCY) {
      let best: Job | undefined;
      for (const job of this.jobs.values()) {
        if (job.running) continue;
        if (!best || job.priority > best.priority || (job.priority === best.priority && job.seq > best.seq))
          best = job;
      }
      if (!best) return;
      const job = best;
      job.running = true;
      this.running++;
      job.run().then(
        (value) => {
          for (const waiter of job.waiters) waiter.resolve(value);
        },
        (error) => {
          for (const waiter of job.waiters) waiter.reject(error);
        },
      ).finally(() => {
        this.running--;
        if (this.jobs.get(job.id) === job) this.jobs.delete(job.id);
        this.pump();
      });
    }
  }
  /** Queued asks for an older answer of a comparison will never be shown. */
  private dropStale(scopeKey: string, summaryKey: string) {
    for (const job of [...this.jobs.values()]) {
      if (job.running || job.scopeKey !== scopeKey || job.summaryKey === summaryKey) continue;
      this.jobs.delete(job.id);
      for (const waiter of job.waiters) waiter.reject(new ReviewRequestCancelled("stale"));
    }
  }
  /** For tests and diagnostics: requests queued and in flight. */
  get queueStats() {
    let queued = 0;
    for (const job of this.jobs.values()) if (!job.running) queued++;
    return { queued, running: this.running, cachedBytes: this.patches.bytes };
  }
}

const stores = new WeakMap<Client, ReviewStore>();
export function reviewStore(client: Client): ReviewStore {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new ReviewStore(client)));
  return store;
}

// ── Hooks ───────────────────────────────────────────────────────────────────

/** A comparison's summary, kept fresh while the calling surface is mounted. */
export function useReviewSummary(client: Client, scope: DiffScope | null): ReviewSummaryState {
  const store = reviewStore(client),
    key = scope ? reviewScopeKey(scope) : "";
  // Callers rebuild the scope object on every render; its key is its identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => scope, [key]);
  const subscribe = useCallback(
    (listener: () => void) => (stable ? store.subscribe(stable, listener) : () => {}),
    [store, stable],
  );
  const get = useCallback(() => store.get(stable), [store, stable]);
  return useSyncExternalStore(subscribe, get, get);
}

export interface ReviewPatchState {
  patch: ReviewFilePatch | null;
  error: string | null;
}
/**
 * One file's patch for a surface that shows it (the hover preview, a card
 * row). The previous file's patch is not kept: a surface that wants the old
 * content to stay until the new one is ready keeps it itself.
 */
export function useReviewPatch(
  client: Client,
  scope: DiffScope | null,
  summaryKey: string | null | undefined,
  file: ReviewPatchFile | null | undefined,
  options: { context?: number; priority?: PatchPriority } = {},
): ReviewPatchState {
  const store = reviewStore(client),
    context = options.context ?? 3,
    priority = options.priority ?? "visible",
    key = scope && summaryKey && file ? store.patchKey(scope, summaryKey, file, context) : "";
  const [state, setState] = useState<ReviewPatchState & { key: string }>({
    key: "",
    patch: null,
    error: null,
  });
  useEffect(() => {
    if (!key || !scope || !summaryKey || !file) return;
    const controller = new AbortController();
    store.patch(scope, summaryKey, file, { context, priority, signal: controller.signal }).then(
      (patch) => setState({ key, patch, error: null }),
      (error) => {
        if (!isReviewCancel(error)) setState({ key, patch: null, error: String(error) });
      },
    );
    return () => controller.abort();
    // The key covers scope, answer, file and context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key, priority]);
  if (!key) return { patch: null, error: null };
  if (state.key === key) return state;
  return { patch: store.peekPatch(scope!, summaryKey!, file!, context) ?? null, error: null };
}
