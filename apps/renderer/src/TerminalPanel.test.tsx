import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalOutput } from "@cadrega/contracts";
import { createTerminalPoller, TERMINAL_POLL_DELAYS_MS } from "./TerminalPanel";

const emptyChunk = (
  extra: Partial<TerminalOutput> = {},
): TerminalOutput => ({
  data: "",
  offset: 0,
  status: "running",
  reset: false,
  dropped: 0,
  ...extra,
});

describe("createTerminalPoller idle backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("backs off progressively 120 -> 250 -> 500 -> 1000 ms cap when idle", async () => {
    const timestamps: number[] = [];
    const poller = createTerminalPoller({
      read: async () => {
        timestamps.push(Date.now());
        return emptyChunk();
      },
      isPaused: () => false,
      onChunk: () => {},
      onError: () => {},
    });

    vi.setSystemTime(0);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(timestamps).toEqual([0]);

    for (const expectedDelay of [...TERMINAL_POLL_DELAYS_MS, 1000, 1000]) {
      const before = timestamps.length;
      await vi.advanceTimersByTimeAsync(expectedDelay - 1);
      expect(timestamps.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(timestamps.length).toBe(before + 1);
    }

    const deltas = timestamps.slice(1).map((t, i) => t - timestamps[i]!);
    expect(deltas).toEqual([120, 250, 500, 1000, 1000, 1000]);
    poller.dispose();
  });

  it("resets immediately to 120 ms on wake (user input or resize) even while waiting on the 1000 ms cap", async () => {
    const timestamps: number[] = [];
    const poller = createTerminalPoller({
      read: async () => {
        timestamps.push(Date.now());
        return emptyChunk();
      },
      isPaused: () => false,
      onChunk: () => {},
      onError: () => {},
    });

    vi.setSystemTime(0);
    poller.start();
    // Advance until capped at 1000 ms (polls at 0, 120, 370, 870, 1870).
    await vi.advanceTimersByTimeAsync(1870);
    expect(timestamps).toEqual([0, 120, 370, 870, 1870]);

    // 50 ms into the 1000 ms idle wait, user types or resizes -> wake pulls next poll to +120 ms.
    await vi.advanceTimersByTimeAsync(50);
    poller.wake();
    await vi.advanceTimersByTimeAsync(119);
    expect(timestamps).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(timestamps.at(-1)).toBe(1870 + 50 + 120);

    // Subsequent empty polls back off again: 250 -> 500 -> 1000 ms.
    await vi.advanceTimersByTimeAsync(250 + 500 + 1000);
    const tail = timestamps.slice(5);
    expect(tail.slice(1).map((t, i) => t - tail[i]!)).toEqual([250, 500, 1000]);
    poller.dispose();
  });

  it("resets to 120 ms when new bytes arrive, uses 16 ms for bursts >= 32 KB, and 1500 ms when exited", async () => {
    const queue: TerminalOutput[] = [
      emptyChunk(), // 0 -> +120
      emptyChunk(), // 120 -> +250
      emptyChunk(), // 370 -> +500
      emptyChunk(), // 870 -> +1000
      emptyChunk({ data: "prompt$ ", offset: 8 }), // 1870 -> resets to +120
      emptyChunk({ data: "x".repeat(32000), offset: 32008 }), // 1990 -> burst +16
      emptyChunk({ status: "exited", offset: 32008 }), // 2006 -> exited +1500
      emptyChunk({ status: "exited", offset: 32008 }), // 3506
    ];
    const timestamps: number[] = [];
    const poller = createTerminalPoller({
      read: async () => {
        timestamps.push(Date.now());
        return queue.shift() ?? emptyChunk({ status: "exited" });
      },
      isPaused: () => false,
      onChunk: () => {},
      onError: () => {},
    });

    vi.setSystemTime(0);
    poller.start();
    await vi.advanceTimersByTimeAsync(3506);
    const deltas = timestamps.slice(1).map((t, i) => t - timestamps[i]!);
    expect(deltas).toEqual([120, 250, 500, 1000, 120, 16, 1500]);
    poller.dispose();
  });

  it("stays at 120 ms when wake arrives during an in-flight empty read", async () => {
    let resolveRead: ((chunk: TerminalOutput) => void) | undefined;
    const timestamps: number[] = [];
    const poller = createTerminalPoller({
      read: () => {
        timestamps.push(Date.now());
        if (timestamps.length === 1) {
          return new Promise<TerminalOutput>((resolve) => {
            resolveRead = resolve;
          });
        }
        return Promise.resolve(emptyChunk());
      },
      isPaused: () => false,
      onChunk: () => {},
      onError: () => {},
    });

    vi.setSystemTime(0);
    poller.start();
    expect(timestamps).toEqual([0]);
    // User types while the first read is still in-flight.
    poller.wake();
    resolveRead!(emptyChunk());
    await vi.advanceTimersByTimeAsync(120);
    expect(timestamps).toEqual([0, 120]);
    poller.dispose();
  });
});
