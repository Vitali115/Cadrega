// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-rejections.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { logStrayRejections } from "./stray-rejections";

it("keeps running when the rejection reason cannot be converted to a string", () => {
  const module = fileURLToPath(new URL("./stray-rejections.ts", import.meta.url));
  const script = `
    import { logStrayRejections } from ${JSON.stringify(module)};
    logStrayRejections();
    void Promise.reject(Object.create(null));
    setTimeout(() => console.log("alive"), 10);
  `;
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], {encoding: "utf8", timeout: 3000});
  expect(out.error).toBeUndefined();
  expect({status: out.status, stdout: out.stdout.trim(), diagnostic: out.stderr}).toMatchObject({
    status: 0, stdout: "alive", diagnostic: expect.stringContaining("unhandled rejection 1"),
  });
});
it("counts over twenty and writes only the minute count for the excess", () => {
  vi.useFakeTimers();
  const emitter = new EventEmitter();
  const say = vi.fn();
  const listener = logStrayRejections(emitter, say);
  try {
    for (let i = 0; i < 24; i++) emitter.emit("unhandledRejection", new Error("failure " + i));
    expect(listener.count()).toBe(24);
    expect(say).toHaveBeenCalledTimes(21);
    vi.advanceTimersByTime(60_000);
    expect(say).toHaveBeenCalledWith("Cadrega core: 4 more unhandled rejections in the last minute (24 since the start)");
    vi.advanceTimersByTime(60_000);
    expect(say).toHaveBeenCalledTimes(22);
  } finally {
    listener.stop();
    vi.useRealTimers();
  }
});

