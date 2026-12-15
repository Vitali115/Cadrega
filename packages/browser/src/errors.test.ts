import { expect, it } from "vitest";
import { z } from "zod";
import { BrowserError, asBrowserError } from "./errors";
import { BrowserLease, abortable, browserUrl } from "./lifetime";

it("keeps a BrowserError and serialises what the agent needs", () => {
  const error = new BrowserError("Covered", "A banner is in the way.", {
    phase: "target",
    retryable: true,
    details: { coveredBy: { tag: "div" } },
  });
  expect(asBrowserError(error)).toBe(error);
  expect(JSON.parse(JSON.stringify({ error }))).toEqual({
    error: {
      code: "Covered",
      message: "A banner is in the way.",
      phase: "target",
      retryable: true,
      effectMayHaveCommitted: false,
      coveredBy: { tag: "div" },
    },
  });
});

it("names invalid arguments with their paths", () => {
  const parsed = z.object({ tabId: z.string() }).safeParse({});
  const error = asBrowserError(parsed.error);
  expect(error.code).toBe("InvalidArguments");
  expect(error.message).toContain("tabId");
});

it("tells a lease deadline from the end of the turn", async () => {
  const timed = new BrowserLease();
  const late = timed.execute(
    "t",
    (signal) => abortable(new Promise(() => {}), signal),
    10,
  );
  await expect(late).rejects.toBeTruthy();
  expect(asBrowserError(await late.catch((e) => e)).code).toBe("Timeout");
  const ended = new BrowserLease();
  const pending = ended.execute("t", (signal) =>
    abortable(new Promise(() => {}), signal),
  );
  void ended.close();
  expect(asBrowserError(await pending.catch((e) => e)).code).toBe(
    "ControlEnded",
  );
});

it("maps CDP's vanished nodes and closed pages", () => {
  expect(asBrowserError(new Error("No node with given id found")).code).toBe(
    "StaleRef",
  );
  expect(asBrowserError(new Error("Browser tab is closed")).code).toBe(
    "TabClosed",
  );
  expect(asBrowserError("something odd").code).toBe("Internal");
});

it("rejects addresses it cannot load with a usable message", () => {
  expect(() => browserUrl("not a url")).toThrow(BrowserError);
  expect(() => browserUrl("file:///etc/passwd")).toThrow(/HTTP or HTTPS/);
  expect(browserUrl("https://example.test/a")).toBe("https://example.test/a");
});

it("finds the reason inside an aborted timer's AbortError", async () => {
  const { setTimeout: delay } = await import("node:timers/promises");
  const controller = new AbortController();
  const reason = new BrowserError("InterruptedByHuman", "The person took over.", { phase: "routing" });
  const waiting = delay(10000, undefined, { signal: controller.signal }).catch((e) => e);
  controller.abort(reason);
  expect(asBrowserError(await waiting).code).toBe("InterruptedByHuman");
  const timed = await delay(10000, undefined, { signal: AbortSignal.timeout(5) }).catch((e) => e);
  expect(asBrowserError(timed).code).toBe("Timeout");
});
