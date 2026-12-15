/**
 * Stands in for "@pierre/diffs/worker/worker.js?worker" under Vitest (see
 * vitest.config.ts): the real worker module touches `self` when it loads, and
 * Node has no module workers. Tests that need highlighting use no pool.
 */
export default class PierreWorkerStub {
  constructor(readonly options?: { name?: string }) {}
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}
