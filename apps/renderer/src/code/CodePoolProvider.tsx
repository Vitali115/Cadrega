import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import type { WorkerPoolManager } from "@pierre/diffs/worker";

/** How long an unused pool lives, for the next surface to find it warm. */
export const CODE_POOL_IDLE_MS = 30_000;

interface Entry {
  pool: WorkerPoolManager;
  users: number;
  idle?: ReturnType<typeof setTimeout>;
}
let entry: Entry | undefined;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/** Holds the pool (creating it if needed) until the returned release is called. */
export function holdCodePool(create: () => WorkerPoolManager): { pool: WorkerPoolManager; release: () => void } {
  const current = (entry ??= { pool: create(), users: 0 });
  clearTimeout(current.idle);
  current.idle = undefined;
  current.users++;
  if (current.users === 1) notify();
  let released = false;
  return {
    pool: current.pool,
    release: () => {
      if (released) return;
      released = true;
      if (--current.users > 0) return;
      current.idle = setTimeout(() => {
        if (current.users > 0) return;
        current.pool.terminate();
        if (entry === current) entry = undefined;
        notify();
      }, CODE_POOL_IDLE_MS);
    },
  };
}

/** The live pool, if a surface has started one; never creates it. */
export const getCodePool = (): WorkerPoolManager | undefined => entry?.pool;

export function subscribeCodePool(changed: () => void) {
  listeners.add(changed);
  return () => listeners.delete(changed);
}

/**
 * Mounted once at the root of each renderer. It hands the process's pool, when
 * there is one, to every Pierre component below through Pierre's own context;
 * it does not start the pool, and closes it with the app.
 */
export function CodePoolProvider({ children }: { children: ReactNode }) {
  const pool = useSyncExternalStore(subscribeCodePool, getCodePool, () => undefined);
  useEffect(
    () => () => {
      // The root unmounts only when the page goes away (or in a test).
      if (entry && entry.users === 0) {
        clearTimeout(entry.idle);
        entry.pool.terminate();
        entry = undefined;
      }
    },
    [],
  );
  return <WorkerPoolContext value={pool}>{children}</WorkerPoolContext>;
}
