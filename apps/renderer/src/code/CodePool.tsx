/**
 * One highlighting worker pool per renderer process (the main window and the
 * chat view over native pages are two processes, so two pools). Nothing starts
 * until a code surface needs it; the pool stays 30 s after the last one leaves,
 * so reopening a tab or a preview is instant, then its workers are closed.
 * Highlights are cached by content (pierre.ts), not by surface: the same file
 * change in the Revisione tab, the turn card and its hover preview is highlighted
 * once.
 */
import { useSyncExternalStore } from "react";
import type { FileContents, FileDiffMetadata } from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import { IS_CHAT_OVERLAY } from "../chatOverlay";
import { CODE_THEMES, HIGHLIGHTER, PRELOADED_LANGS, codePoolSize } from "./pierre";
import { getCodePool, holdCodePool, subscribeCodePool } from "./CodePoolProvider";
export { CodePoolProvider, CODE_POOL_IDLE_MS, getCodePool } from "./CodePoolProvider";

/** Highlighted results kept, per kind (files, diffs). */
export const CODE_POOL_CACHE = 240;
export const CODE_POOL_SIZE = codePoolSize(navigator.hardwareConcurrency, IS_CHAT_OVERLAY);

function create(): WorkerPoolManager {
  return new WorkerPoolManager(
    {
      workerFactory: () => new DiffsWorker({ name: "cadrega-code" }),
      poolSize: CODE_POOL_SIZE,
      totalASTLRUCacheSize: CODE_POOL_CACHE,
    },
    {
      theme: CODE_THEMES,
      preferredHighlighter: HIGHLIGHTER,
      lineDiffType: "word-alt",
      maxLineDiffLength: 1000,
      tokenizeMaxLineLength: 1000,
      // The editor keeps the workers' highlighted rows only when they carry
      // token wrappers; without them, entering edit mode re-tokenizes the whole
      // file on the main thread (430 ms for 3000 lines, measured).
      useTokenTransformer: true,
      langs: PRELOADED_LANGS,
    },
  );
}

/** Only code surfaces load the worker factory and highlighter. */
export function acquireCodePool() {
  return holdCodePool(create);
}

/**
 * Highlights a diff into the pool's cache without mounting anything, so the
 * surface that shows it next paints coloured at once (hover intent, the next
 * file). Resolves true when the result is in the cache; false for a diff with
 * no cache key or when the workers could not start.
 */
export async function primeDiff(fileDiff: FileDiffMetadata): Promise<boolean> {
  if (!fileDiff.cacheKey) return false;
  const { pool, release } = acquireCodePool();
  try {
    if (pool.getDiffResultCache(fileDiff)) return true;
    await pool.primeDiffHighlightCache(fileDiff);
    return !!pool.getDiffResultCache(fileDiff);
  } catch {
    return false;
  } finally {
    release();
  }
}
/** The same for a whole file. */
export async function primeFile(file: FileContents): Promise<boolean> {
  if (!file.cacheKey) return false;
  const { pool, release } = acquireCodePool();
  try {
    if (pool.getFileResultCache(file)) return true;
    await pool.primeFileHighlightCache(file);
    return !!pool.getFileResultCache(file);
  } catch {
    return false;
  } finally {
    release();
  }
}

function subscribeAcquiring(changed: () => void) {
  const unsubscribe = subscribeCodePool(changed);
  const { release } = acquireCodePool();
  changed();
  return () => {
    unsubscribe();
    release();
  };
}

/**
 * The pool, held for as long as the calling component is mounted. Undefined on
 * the first render only: the pool starts when the component commits.
 */
export function useCodePool(): WorkerPoolManager | undefined {
  return useSyncExternalStore(subscribeAcquiring, getCodePool, () => undefined);
}
