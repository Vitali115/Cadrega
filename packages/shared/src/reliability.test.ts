import { afterEach, expect, it, vi } from "vitest";
import { WorkerRequests } from "./worker-requests";
import { boundedResponse } from "./io";
import { cleanup } from "./cleanup";
afterEach(() => vi.useRealTimers());
it("rolls back a failed postMessage and bounds outstanding worker requests", async () => {
  const send = vi.fn().mockImplementationOnce(() => {
    throw new Error("DataCloneError");
  });
  const pending = new WorkerRequests({
    name: "test",
    send,
    atCapacity: "refuse",
    limit: 1,
    timeoutMs: 1000,
    timedOut() {},
  });
  await expect(pending.call({ method: "save" })).rejects.toThrow(
    "DataCloneError",
  );
  expect(pending.size).toBe(0);
  const next = pending.call<number>({ method: "get" });
  await expect(pending.call({ method: "get" })).rejects.toThrow(
    "queue is full",
  );
  pending.settle(2, 42);
  await expect(next).resolves.toBe(42);
  expect(pending.size).toBe(0);
});
it("terminates an unresponsive worker and rejects all waiters without retries", async () => {
  vi.useFakeTimers();
  const timedOut = vi.fn();
  const pending = new WorkerRequests({
    name: "database",
    send() {},
    atCapacity: "refuse",
    limit: 2,
    timeoutMs: 100,
    timedOut,
  });
  const results = Promise.allSettled([pending.call({}), pending.call({})]);
  await vi.advanceTimersByTimeAsync(100);
  expect((await results).map((r) => r.status)).toEqual([
    "rejected",
    "rejected",
  ]);
  expect(timedOut).toHaveBeenCalledOnce();
  pending.settle(1, "late response");
  await expect(pending.call({})).rejects.toThrow("outcome may be unknown");
  expect(pending.size).toBe(0);
});
it("cancels an oversized response while reading it", async () => {
  const cancel = vi.fn();
  let pulls = 0;
  const response = new Response(
    new ReadableStream({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(8));
      },
      cancel,
    }),
  );
  await expect(boundedResponse(response, 10)).rejects.toThrow("exceeds");
  expect(cancel).toHaveBeenCalledOnce();
  expect(pulls).toBeLessThanOrEqual(3);
});
it("closes later resources after a failure and reports every failed close", async () => {
  const done: number[] = [];
  await expect(
    cleanup([
      () => {
        done.push(1);
        throw new Error("first");
      },
      async () => {
        done.push(2);
        throw new Error("second");
      },
      () => {
        done.push(3);
      },
    ]),
  ).rejects.toMatchObject({ errors: [expect.any(Error), expect.any(Error)] });
  expect(done).toEqual([1, 2, 3]);
});

it("times the head, including after a healthy backlog takes longer than the deadline", async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const timedOut = vi.fn();
  const queue = new WorkerRequests({ name: "worker", atCapacity: "wait", limit: 2, timeoutMs: 100, send, timedOut });
  const calls = Array.from({ length: 10 }, (_, i) => queue.call({ i }));
  const done = Promise.allSettled(calls);
  for (let id = 1; id <= 7; id++) {
    await vi.advanceTimersByTimeAsync(90);
    queue.settle(id, id);
  }
  expect(timedOut).not.toHaveBeenCalled();
  const drain = queue.drain();
  const stopped = expect(drain).rejects.toThrow("outcome may be unknown");
  await vi.advanceTimersByTimeAsync(100);
  await stopped;
  expect(timedOut).toHaveBeenCalledOnce();
  const reason = timedOut.mock.calls[0]![0];
  expect((await done).slice(7)).toEqual(Array(3).fill({ status: "rejected", reason }));
  expect(send.mock.calls.map(([m]) => m.i)).toEqual([0,1,2,3,4,5,6,7,8]);
  queue.settle(8, "late");
  await expect(queue.call({})).rejects.toBe(reason);
});

it("snapshots waiting writes, skips an uncloneable message, and ignores replies to unposted calls", async () => {
  const send = vi.fn();
  const queue = new WorkerRequests({ name: "worker", atCapacity: "wait", limit: 1, timeoutMs: 1000, send, timedOut() {} });
  const first = queue.call({});
  const write = { args: [{ text: "original" }] };
  const second = queue.call(write);
  write.args[0]!.text = "reused";
  await expect(queue.call({ invalid() {} })).rejects.toThrow();
  const third = queue.call({});
  queue.settle(2, "unsolicited");
  expect(send).toHaveBeenCalledTimes(1);
  queue.settle(1, 1);
  expect(send.mock.calls[1]).toEqual([{ id: 2, args: [{ text: "original" }] }]);
  queue.settle(2, 2);
  queue.settle(3, 3);
  await expect(Promise.all([first, second, third])).resolves.toEqual([1, 2, 3]);
});
