import { test } from "node:test";
import assert from "node:assert/strict";
import { JobQueue } from "../src/queue.ts";
import { FakeClock, Worker } from "../src/worker.ts";

test("il worker svuota la coda e tiene il diario", async () => {
  const clock = new FakeClock();
  const q = new JobQueue(100);
  let flaky = 0;
  const w = new Worker(q, { ok: () => {}, flaky: () => {
    if (flaky++ < 1) throw new Error("ancora no");
  } }, clock);
  q.enqueue("ok", null, 0);
  q.enqueue("flaky", null, 0);
  await w.drain(50);
  assert.deepEqual(q.stats(), { waiting: 0, running: 0, done: 2, dead: 0 });
  assert.match(w.journal.join("\n"), /fallito \(ancora no\) → waiting/);
});

test("un tipo senza gestore finisce tra i morti", async () => {
  const q = new JobQueue(10);
  const w = new Worker(q, {}, new FakeClock());
  q.enqueue("ignoto", null, 0, { maxAttempts: 1 });
  await w.drain(10);
  assert.equal(q.dead.length, 1);
});
