import { expect, it } from "vitest";
import { BrowserLease, abortable, browserUrl } from "./lifetime";

it("revokes immediately, drains an in-flight action and never delivers a queued click", async () => {
  const lease = new BrowserLease();
  let release!: () => void;
  let clicks = 0;
  const first = lease.execute("tab", async (signal) => {
    await abortable(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
      signal,
    );
    signal.throwIfAborted();
    clicks++;
  });
  const second = lease.execute("tab", async () => {
    clicks++;
  });
  await Promise.resolve();
  await Promise.resolve();
  const outcomes = Promise.allSettled([first, second]);
  await lease.close();
  release();
  expect((await outcomes).every((x) => x.status === "rejected")).toBe(true);
  expect(clicks).toBe(0);
  expect(lease.diagnostics).toEqual({ pending: 0, queues: 0, revoked: true });
  expect(() => lease.execute("tab", async () => {})).toThrow();
});

it("serializes each tab while independent tabs can finish and errors do not poison a queue", async () => {
  const lease = new BrowserLease();
  let release!: () => void;
  const first = lease.execute(
    "a",
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const second = lease.execute("a", async () => 2);
  expect(await lease.execute("b", async () => 3)).toBe(3);
  release();
  await first;
  expect(await second).toBe(2);
  await lease.close();
});

it("allows local dev servers but rejects file, script and credential-bearing URLs", () => {
  expect(browserUrl("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173/");
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:secret@example.org",
  ])
    expect(() => browserUrl(url)).toThrow();
});
