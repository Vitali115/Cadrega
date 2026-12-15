import type { WorkerPoolManager } from "@pierre/diffs/worker";
import { expect, it, vi } from "vitest";
import { CODE_POOL_IDLE_MS, getCodePool, holdCodePool, subscribeCodePool } from "../code/CodePoolProvider";

it("observes without starting a pool and reuses it until the last surface has been idle for 30 s", () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  const create = vi.fn(() => ({ terminate }) as unknown as WorkerPoolManager);
  const seen: (WorkerPoolManager | undefined)[] = [];
  const unsubscribe = subscribeCodePool(() => seen.push(getCodePool()));
  try {
    expect(getCodePool()).toBeUndefined();
    const first = holdCodePool(create);
    const second = holdCodePool(create);
    expect(seen).toEqual([first.pool]);
    first.release();
    first.release();
    vi.advanceTimersByTime(CODE_POOL_IDLE_MS);
    expect(terminate).not.toHaveBeenCalled();
    second.release();
    vi.advanceTimersByTime(CODE_POOL_IDLE_MS - 1);
    const reopened = holdCodePool(create);
    expect(reopened.pool).toBe(first.pool);
    expect(create).toHaveBeenCalledTimes(1);
    reopened.release();
    vi.advanceTimersByTime(CODE_POOL_IDLE_MS);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(getCodePool()).toBeUndefined();
    expect(seen.at(-1)).toBeUndefined();
  } finally {
    unsubscribe();
    vi.useRealTimers();
  }
});
