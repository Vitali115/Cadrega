import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { carrierFor, type Computer } from "./computer-file";
import { Session, type SessionOptions } from "./session";

const called = vi.hoisted(() => ({ direct: vi.fn(), relay: vi.fn() }));
vi.mock("node:net", async (actual) => ({ ...await actual<typeof import("node:net")>(), connect: called.direct }));
vi.mock("./relay-socket", () => ({ openRelaySocket: called.relay }));

const computer: Computer = {
  name: "Studio",
  pin: "A".repeat(43),
  identity: "/fixture",
  remote: { host: "fixture.invalid", port: 1 },
  relay: { url: "ws://127.0.0.1:1", room: "fixture", ticket: "fixture" },
};
function sessionFor(over: Partial<SessionOptions> = {}) {
  return new Session({
    carrier: carrierFor(computer),
    hostFingerprint: computer.pin,
    identity: {} as SessionOptions["identity"],
    eager: false,
    dialTimeout: 1000,
    backoff: () => 1000,
    ...over,
  });
}
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => vi.resetAllMocks());

it("retiring a session cancels a pending direct socket without starting the relay", async () => {
  const direct = new PassThrough();
  called.direct.mockReturnValue(direct);
  called.relay.mockRejectedValue(new Error("fixture ended"));
  const session = sessionFor();
  const answer = session.get().catch(() => undefined);
  expect(called.direct).toHaveBeenCalledTimes(1);
  session.close("retired");
  // If cancellation did not reach the socket, simulate the eventual direct failure.
  const cancelled = direct.destroyed;
  if (!cancelled) direct.destroy(new Error("direct road unavailable"));
  await answer;
  await nextTurn();
  expect(called.relay).not.toHaveBeenCalled();
  expect(cancelled).toBe(true);
  await expect(session.get()).rejects.toThrow("closing");
  expect(called.direct).toHaveBeenCalledTimes(1);
});

it("a direct failure settling after retirement cannot start a relay fallback", async () => {
  // Unlike PassThrough.destroy, this keeps the attempt pending until the test reports its error.
  const direct = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  called.direct.mockReturnValue(direct);
  called.relay.mockRejectedValue(new Error("fixture ended"));
  const session = sessionFor();
  const answer = session.get().catch(() => undefined);
  expect(called.direct).toHaveBeenCalledTimes(1);
  session.close("retired");
  await answer;
  expect(direct.destroy).toHaveBeenCalledTimes(1);
  direct.emit("error", new Error("the pending direct road failed"));
  await nextTurn();
  expect(called.relay).not.toHaveBeenCalled();
});

it("a pairing replaced during the direct attempt is checked before fallback", async () => {
  const direct = new PassThrough();
  called.direct.mockReturnValue(direct);
  called.relay.mockRejectedValue(new Error("fixture ended"));
  const mayDial = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const session = sessionFor({ mayDial });
  const answer = session.get().catch(() => undefined);
  await nextTurn();
  expect(called.direct).toHaveBeenCalledTimes(1);
  direct.destroy(new Error("direct road unavailable"));
  await answer;
  expect(mayDial).toHaveBeenCalledTimes(2);
  expect(called.relay).not.toHaveBeenCalled();
  expect(session.state).toEqual({ kind: "closed", why: "retired" });
});

it("retiring a session aborts its pending relay dial", async () => {
  let relaySignal: AbortSignal | undefined;
  called.relay.mockImplementation((_url, options) => {
    relaySignal = options.signal;
    return new Promise((_resolve, reject) => relaySignal?.addEventListener("abort", () => reject(relaySignal?.reason), { once: true }));
  });
  const session = sessionFor({ carrier: carrierFor({ ...computer, remote: undefined }) });
  const answer = session.get().catch(() => undefined);
  expect(called.relay).toHaveBeenCalledTimes(1);
  session.close("retired");
  await answer;
  expect(relaySignal?.aborted).toBe(true);
  expect(called.direct).not.toHaveBeenCalled();
});
