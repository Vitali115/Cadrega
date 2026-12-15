import { once } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { projectEvents } from "./read-lease";
import { until, within } from "./rig";

/**
 * A reader's stream (read-lease.ts `projectEvents`) and its reader's pace: pull, never push. The
 * Computer's side is a PassThrough that keeps what is written into it until it is read (as an
 * HTTP/2 stream keeps it under its window); the reader is a Writable that takes, or never takes.
 */
const EVENT = 1024;
const event = (n: number) => `data: ${JSON.stringify({ type: "events", events: [{ type: "item.delta", conversationId: "a", itemId: "i", text: "x".repeat(EVENT), seq: n }] })}\n\n`;

describe("a reader's stream waits for its reader", () => {
  it("a reader that never takes: what it was given up to its buffer's mark, nothing more read from the Computer, then the stream cut at the bound", async () => {
    const from = new PassThrough();
    // Never calls back: what it was given is never taken.
    const to = new Writable({ highWaterMark: 16 * 1024, write: () => {} });
    const sent = 1000;
    for (let n = 0; n < sent; n++) from.write(event(n));
    const unread = () => from.readableLength + from.writableLength;
    const before = unread();
    const one = Buffer.byteLength(event(0));
    const started = Date.now();
    const done = projectEvents("a", from, to, { drain: 300 });
    await until(() => to.writableLength >= 16 * 1024);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Held here: the events up to the reader's mark and the one that passed it, no more; the rest
    // stayed with the Computer, never read.
    expect(to.writableLength).toBeLessThanOrEqual(16 * 1024 + one);
    expect(before - unread()).toBe(to.writableLength);
    expect(to.destroyed).toBe(false);
    await until(() => to.destroyed, 3000);
    await within(done, 1000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(unread()).toBeGreaterThan(before - 16 * 1024 - one);
  });

  it("a reader that takes slowly, within the bound, gets every event in order and the end", async () => {
    const from = new PassThrough();
    let text = "";
    const to = new Writable({
      highWaterMark: 4 * 1024,
      write: (chunk: Buffer, _encoding, taken) => {
        text += chunk.toString("utf8");
        setTimeout(taken, 2);
      },
    });
    const done = projectEvents("a", from, to, { drain: 1000 });
    for (let n = 0; n < 60; n++) from.write(event(n));
    from.end();
    await done;
    await once(to, "finish");
    // Ended as whole, never cut.
    expect(to.writableFinished).toBe(true);
    const seqs = [...text.matchAll(/"seq":(\d+)/g)].map((m) => Number(m[1]));
    expect(seqs).toEqual(Array.from({ length: 60 }, (_, n) => n));
  });

  it("a reader that goes while it is waited for: the wait ends with it", async () => {
    const from = new PassThrough();
    const to = new Writable({ highWaterMark: 1024, write: () => {} });
    for (let n = 0; n < 50; n++) from.write(event(n));
    const done = projectEvents("a", from, to, { drain: 60_000 });
    await until(() => to.writableLength > 0);
    to.destroy();
    await within(done, 1000);
  });
});
