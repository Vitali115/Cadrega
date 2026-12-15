import { test } from "node:test";
import assert from "node:assert/strict";
import { JobQueue } from "../src/queue.ts";

test("prima i più urgenti, a parità i più vecchi", () => {
  const q = new JobQueue();
  q.enqueue("a", 1, 0);
  q.enqueue("b", 2, 1, { priority: 5 });
  q.enqueue("c", 3, 2, { priority: 5 });
  assert.deepEqual([q.next(10)?.kind, q.next(10)?.kind, q.next(10)?.kind], ["b", "c", "a"]);
});

test("un lavoro fallito aspetta un tempo che raddoppia", () => {
  const q = new JobQueue(1000);
  const job = q.enqueue("a", null, 0);
  q.next(0);
  q.fail(job.id, "x", 0);
  assert.equal(job.notBefore, 1000);
  assert.equal(q.next(999), undefined);
  q.next(1000);
  q.fail(job.id, "x", 1000);
  assert.equal(job.notBefore, 3000);
});

test("dopo maxAttempts tentativi il lavoro è morto", () => {
  const q = new JobQueue(10);
  const job = q.enqueue("a", null, 0, { maxAttempts: 2 });
  let now = 0;
  const states: string[] = [];
  for (let i = 0; i < 3; i++) {
    const taken = q.next(now);
    if (!taken) break;
    states.push(q.fail(taken.id, "no", now));
    now += 1000;
  }
  assert.deepEqual(states, ["waiting", "dead"]);
  assert.equal(job.attempts, 2);
});

test("complete e fail vogliono un lavoro in esecuzione", () => {
  const q = new JobQueue();
  assert.throws(() => q.complete("nessuno"), /non in esecuzione/);
});
