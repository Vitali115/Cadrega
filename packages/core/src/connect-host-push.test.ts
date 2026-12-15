import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RELAY_URL } from "../../contracts/src/computers";
import {
  hostEventLine, pushCapabilitiesLine, pushResponseLine, readPushCommand, type HostPushCommand,
} from "../../connect/src/host-events";
import { connectHost, type ConnectHost, type MobilePushHostBridge } from "./connect-host";

const mock = vi.hoisted(() => ({ spawn: vi.fn(), direct: false, bridge: "" }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawn: mock.spawn }));
vi.mock("../../connect/src/app-files", async original => ({
  ...await original<typeof import("../../connect/src/app-files")>(),
  readConnectSettings: async () => ({ reachable: true, bridge: mock.bridge, direct: mock.direct, revision: "x" }),
}));

const opaque = () => randomBytes(16).toString("base64url");
const pin = () => randomBytes(32).toString("base64url");
const pins = { peerPin: pin(), selfPin: pin() };
const input = { ...pins, installationId: opaque(), link: opaque(), env: "development" as const, topic: "app.cadrega.ios",
  tokenHex: "af".repeat(32), key: pin(), expectedRevision: 0 };
const cap = pushCapabilitiesLine({ envs: ["development"] })!;
const ready = hostEventLine({ kind: "registered" });

class Child extends EventEmitter {
  pid = 1234;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  commands: HostPushCommand[] = [];
  constructor() {
    super();
    this.stdin.on("data", data => {
      const command = readPushCommand(data.toString().trim());
      if (command) this.commands.push(command);
    });
    this.stdin.on("finish", () => this.emit("exit", 0));
  }
  answer(id: string) {
    this.stdout.write(pushResponseLine({ id, code: "pending", revision: 3, validUntilMs: 1000 })!);
  }
}

async function rig(work: (host: ConnectHost, child: Child, children: Child[], log: () => string) => Promise<void>, bridge = DEFAULT_RELAY_URL) {
  const dataDir = mkdtempSync(join(tmpdir(), "core-push-"));
  const children: Child[] = [];
  mock.direct = false;
  mock.bridge = bridge;
  mock.spawn.mockImplementation(() => {
    const child = new Child();
    children.push(child);
    return child;
  });
  const host = connectHost({
    dataDir, connectBundle: "fixture", direct: true,
    record: () => ({ dataDir, url: "http://127.0.0.1:1", build: "fixture", startedAt: 1, remote: "a".repeat(64), pid: 12 }),
  });
  try {
    await host.reconcile();
    await work(host, children[0]!, children, () => readFileSync(join(dataDir, "connect", "host.log"), "utf8"));
  } finally {
    vi.useRealTimers();
    await host.close();
    mock.spawn.mockReset();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe("Core's private push bridge", () => {
  it("discards the entire private prefix before host.log on either pipe, even for malformed lines", () =>
    rig(async (host, child, _children, log) => {
      const bridge: MobilePushHostBridge = host;
      const listener = vi.fn();
      const unsubscribe = bridge.onPushCapabilities(listener);
      child.stdout.write(ready + cap);
      expect(bridge.pushCapabilities()).toEqual(["development"]);
      expect(listener).toHaveBeenCalledWith(["development"]);
      const pending = bridge.pushRegister(input);
      const command = child.commands[0]!;
      expect(command).toMatchObject({ t: "register", input });
      expect(Buffer.from(command.id, "base64url")).toHaveLength(16);
      const sensitive = JSON.stringify({ ...input, box: "private-box", nonce: "private-nonce", error: "private-error" });
      for (const stream of [child.stdout, child.stderr]) {
        for (const prefix of ["connect-push-res ", "connect-push-cap ", "connect-push-cmd ", "connect-push?", "connect-push"]) {
          stream.write(prefix.slice(0, 4));
          stream.write(prefix.slice(4) + sensitive + "\n");
        }
        stream.write("connect-push-res " + "x".repeat(14_000) + sensitive + "\n");
      }
      child.stderr.write("diagnostic kept\n");
      child.stdout.write('connect-push-res {"code":"verified","revision":4,"id":"' + command.id + '","box":"private-box"}\n');
      child.answer(opaque());
      child.answer(command.id);
      expect(await pending).toEqual({ code: "pending", revision: 3, validUntilMs: 1000 });
      const saved = log();
      expect(saved).toContain("registered");
      expect(saved).toContain("diagnostic kept");
      for (const secret of [command.id, input.tokenHex, input.key, "connect-push", "private-box", "private-error", "private-nonce"])
        expect(saved).not.toContain(secret);
      unsubscribe();
      child.stdout.write(hostEventLine({ kind: "lost" }));
      expect(bridge.pushCapabilities()).toEqual([]);
      expect(listener).toHaveBeenCalledTimes(1);
    }, DEFAULT_RELAY_URL + ":443/"));

  it("does not pass credentials before capability, on custom bridges or during backpressure", () =>
    rig(async (host, child) => {
      child.stdout.write(ready + cap);
      expect(host.pushCapabilities()).toEqual([]);
      expect((await host.pushRegister(input)).code).toBe("unavailable");
      expect((await host.pushConfirm({ ...pins, link: input.link, nonce: opaque(), expectedRevision: 1 })).code).toBe("unavailable");
      Object.defineProperty(child.stdin, "writableNeedDrain", { value: true });
      expect((await host.pushStatus(pins)).code).toBe("throttled");
      expect(child.commands).toEqual([]);
    }, "wss://custom.example"));

  it("bounds concurrent commands, resolves on timeout and releases slots", () =>
    rig(async (host, child) => {
      vi.useFakeTimers();
      const pending = Array.from({ length: 32 }, () => host.pushStatus(pins));
      expect(child.commands).toHaveLength(32);
      expect(new Set(child.commands.map(command => command.id)).size).toBe(32);
      expect((await host.pushStatus(pins)).code).toBe("throttled");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await Promise.all(pending)).toEqual(Array(32).fill({ code: "unavailable", revision: 0 }));
      const next = host.pushStatus(pins);
      child.answer(child.commands.at(-1)!.id);
      expect((await next).code).toBe("pending");
    }));

  it("invalidates old promises and capabilities on replacement, unexpected exit and shutdown", () =>
    rig(async (host, first, children) => {
      first.stdout.write(ready + cap);
      const pending = host.pushRegister(input);
      mock.direct = true;
      await host.reconcile();
      expect((await pending).code).toBe("unavailable");
      expect(host.pushCapabilities()).toEqual([]);
      const second = children[1]!;
      second.stdout.write(ready);
      first.stdout.write(cap);
      expect((await host.pushRegister(input)).code).toBe("unavailable");
      second.stdout.write(cap);
      const next = host.pushDrop({ ...pins, installationId: input.installationId });
      first.answer(second.commands[0]!.id);
      second.emit("exit", 1);
      expect(await next).toEqual({ code: "unavailable", revision: 0 });
      expect(host.pushCapabilities()).toEqual([]);
      await host.close();
      expect((await host.pushStatus(pins)).code).toBe("unavailable");
    }));
});
