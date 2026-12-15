import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { connectHost } from "./connect-host";
import { CHILD_STOP_MS, CORE_SHUTDOWN_MS } from "./shutdown";

/**
 * GPT-6.2 Astra's second reading of e7a126d9 (review-tests/second-host.review.test.ts), copied as
 * she wrote it: R2, R3, R5, R6, R13 (R4, a rotation at close, went with the rotation) against the one owner of the core's children
 * (connect-host.ts). Adapted: the record the core gives its host carries `remote` (the remote
 * credential, 64 hex), no `token` (R1); R13 reads the core's deadline from the one place both
 * numbers come from (shutdown.ts) and checks server.ts uses it, where her version read a number
 * written in server.ts.
 */
const hooks = vi.hoisted(() => ({ spawn: vi.fn(), bridge: "ws://127.0.0.1:1", reachable: true }));
vi.mock("node:child_process", async (load) => ({ ...(await load<typeof import("node:child_process")>()), spawn: hooks.spawn }));
vi.mock("../../connect/src/app-files", async (load) => ({
  ...(await load<typeof import("../../connect/src/app-files")>()),
  readConnectSettings: async () => ({ reachable: hooks.reachable, bridge: hooks.bridge }),
}));
class Child extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4242;
  ended = false;
  kill = vi.fn((_signal?: string) => {
    this.exit();
    return true;
  });
  exit() {
    if (!this.ended) {
      this.ended = true;
      this.emit("exit", 0);
      this.stdout.end();
      this.stderr.end();
    }
  }
}
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  hooks.spawn.mockReset();
  hooks.bridge = "ws://127.0.0.1:1";
  hooks.reachable = true;
  vi.useRealTimers();
});
function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "review-lifecycle-"));
  dirs.push(dataDir);
  const children: Child[] = [];
  hooks.spawn.mockImplementation(() => {
    const c = new Child();
    children.push(c);
    return c;
  });
  const owner = connectHost({ dataDir, connectBundle: "fixture", record: () => ({ dataDir, url: "http://127.0.0.1:1", build: "fixture", startedAt: 1, remote: "f".repeat(64), pid: 2 }) });
  async function cleanup() {
    for (const c of children) c.exit();
    await owner.close();
  }
  return { owner, children, cleanup };
}
const tick = () => new Promise<void>((r) => setImmediate(r));

it("R2 close while a bridge change is waiting for exit never opens the replacement host", async () => {
  const { owner, children, cleanup } = rig();
  try {
    await owner.reconcile();
    hooks.bridge = "ws://127.0.0.1:2";
    const change = owner.reconcile();
    await tick();
    expect(children[0]!.stdin.writableEnded).toBe(true);
    const closed = owner.close();
    children[0]!.exit();
    await Promise.all([closed, change]);
    expect({ starts: children.length, state: owner.state.state }).toEqual({ starts: 1, state: "off" });
  } finally {
    await cleanup();
  }
});

it("R3 every caller of close waits for the same exit before publishing off", async () => {
  const { owner, children, cleanup } = rig();
  try {
    await owner.reconcile();
    const first = owner.close();
    let reported = false;
    const second = owner.close().then(() => {
      reported = true;
    });
    await tick();
    const early = reported || owner.state.state === "off";
    children[0]!.exit();
    await Promise.all([first, second]);
    expect(early).toBe(false);
  } finally {
    await cleanup();
  }
});

it("R5 a host that fails to spawn has an error handler and settles shutdown", async () => {
  const { owner, children, cleanup } = rig();
  try {
    await owner.reconcile();
    expect(children[0]!.listenerCount("error")).toBeGreaterThan(0);
  } finally {
    await cleanup();
  }
});

it("R6 losing the relay before 30 s interrupts the healthy interval", async () => {
  const { owner, children, cleanup } = rig();
  vi.useFakeTimers();
  try {
    await owner.reconcile();
    children[0]!.exit();
    await vi.advanceTimersByTimeAsync(1001);
    expect(children).toHaveLength(2);
    children[1]!.stdout.write('connect-event {"kind":"registered"}\n');
    children[1]!.stdout.write('connect-event {"kind":"lost"}\n');
    await vi.advanceTimersByTimeAsync(30001);
    children[1]!.exit();
    await vi.advanceTimersByTimeAsync(1001);
    expect(children).toHaveLength(2);
  } finally {
    await cleanup();
  }
});

it("R13 a blocked host gets the promised escalation while the core still exists", async () => {
  const server = readFileSync(join(__dirname, "server.ts"), "utf8");
  // The core's own deadline is the constant, not a number of its own.
  expect(server).toContain("async function close(remainingMs = CORE_SHUTDOWN_MS)");
  const deadline = CORE_SHUTDOWN_MS;
  expect(CHILD_STOP_MS).toBeLessThan(deadline);
  vi.useFakeTimers();
  const { owner, children, cleanup } = rig();
  try {
    await owner.reconcile();
    const stop = owner.close();
    await vi.advanceTimersByTimeAsync(deadline);
    const escalated = children[0]!.kill.mock.calls.some(([signal]) => signal === "SIGKILL");
    children[0]!.exit();
    await stop;
    expect(escalated).toBe(true);
  } finally {
    await cleanup();
  }
});
