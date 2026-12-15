import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { build } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import { PING, PONG } from "../../../services/relay/src/protocol";
import { parsePush, pushResult, type PushCommand, type PushEnv } from "../../../services/relay/src/push-protocol";
import { standIn } from "./loopback-rig";
import { hostRoom } from "./room-rig";
import { DEFAULT_RELAY_URL, identityDir } from "./app-files";
import { connectHost } from "../../core/src/connect-host";
import { openMobilePushRoute } from "../../contracts/src/mobile-push-crypto";
import { trustDevice, forgetDevice } from "./trust";

const id = () => randomBytes(16).toString("base64url");
const link = id(), nonce = id(), tokenHex = "00".repeat(32);
const base = () => ({ id: id(), v: 1, revision: 12, env: "development", link } as const);
const begin = (): PushCommand => ({ ...base(), t: "push.begin", tokenHex });
const cap = JSON.stringify({ t: "push.cap", v: 1, envs: ["development"] });

async function run(work: (host: Awaited<ReturnType<typeof hostRoom>>, server: {
  connections: WebSocket[]; frames: string[]; changed: PushEnv[][]; log: string[];
}) => Promise<void>, allow = true) {
  const dir = await mkdtemp(join(tmpdir(), "push-agent-"));
  const connections: WebSocket[] = [], frames: string[] = [], changed: PushEnv[][] = [], log: string[] = [];
  const relay = await standIn(ws => {
    connections.push(ws);
    // An unsolicited advertisement before authentication does not opt in.
    ws.send(cap);
    ws.send(JSON.stringify({ t: "challenge", nonce: randomBytes(32).toString("base64url") }));
    ws.on("message", data => {
      const line = data.toString();
      if (line === PING) { ws.send(PONG); frames.push(line); return; }
      if (JSON.parse(line).t === "auth") {
        ws.send(JSON.stringify({ t: "ready" }));
        return;
      }
      frames.push(line);
    });
  });
  const host = await hostRoom(dir, relay.url, {
    keepAlive: 150, accept: carrier => carrier.destroy(), admits: async () => false,
    allowTestRelayOrigin: allow ? relay.url : undefined,
    onPushCapabilities: envs => changed.push(envs), log: line => log.push(line),
  });
  try {
    await host.ready;
    await work(host, { connections, frames, changed, log });
  } finally {
    await host.close();
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe("optional push v1 on the authenticated control socket", () => {
  it.each([true, false])("never probes a legacy relay or an unapproved custom origin (test allow=%s)", allow =>
    run(async ({ agent, room }, { connections, frames, changed }) => {
      if (!allow) connections[0]!.send(cap);
      await vi.waitFor(() => expect(frames).toContain(PING));
      expect(agent.pushCapabilities()).toEqual([]);
      expect((await agent.requestPush(room, begin())).code).toBe("unavailable");
      expect((await agent.requestPush(room, { ...base(), t: "push.drop" })).code).toBe("unavailable");
      expect(frames.every(frame => frame === PING)).toBe(true);
      expect(changed).toEqual([]);
    }, allow));

  it("uses the four exact frames, isolates replies by id and revision and keeps dial and ping alive after errors", () =>
    run(async ({ room, agent }, { connections, changed, frames, log }) => {
      const ws = connections[0]!;
      const sent = () => frames.flatMap(frame => parsePush(frame) ?? []);
      ws.send('{"t":"push.cap","v":1,"envs":["development"],"unknown":true}');
      ws.send('{"t":"push.cap","v":1,"envs":["production","production"]}');
      ws.send(cap);
      await vi.waitFor(() => expect(changed).toEqual([["development"]]));
      agent.pushCapabilities().splice(0);
      expect(agent.pushCapabilities()).toEqual(["development"]);
      expect((await agent.requestPush(room, { ...begin(), env: "production" })).code).toBe("unavailable");
      expect((await agent.requestPush({ ...room, room: id() }, begin())).code).toBe("unavailable");
      const commands: PushCommand[] = [
        begin(),
        { ...base(), t: "push.confirm", tokenHex, nonce },
        { ...base(), t: "push.send", tokenHex, eid: id(), box: randomBytes(48).toString("base64url"), ttl: 600 },
        { ...base(), t: "push.drop", env: "production" },
      ];
      const awaiting = commands.map(command => agent.requestPush(room, command));
      await vi.waitFor(() => expect(sent()).toEqual(commands));
      const wrong = pushResult(commands[0]!, { code: "configuration" });
      for (const patch of [{ id: id() }, { revision: 1 }, { tokenHex }, { code: "bad" }, { v: 2 }])
        ws.send(JSON.stringify({ ...wrong, ...patch }));
      ws.send('{"t":"push.result","oops":"' + tokenHex);
      const outcomes = [
        { code: "pending", validUntilMs: 200 }, { code: "verified", validUntilMs: 1234 },
        { code: "throttled", retryAfterMs: 50 }, { code: "accepted" },
      ] as const;
      for (let i = 3; i >= 0; i--) ws.send(JSON.stringify(pushResult(commands[i]!, outcomes[i]!)));
      expect(await Promise.all(awaiting)).toEqual(outcomes.map(outcome => ({ ...outcome, revision: 12 })));
      const conn = id();
      ws.send(JSON.stringify({ t: "dial", seat: id(), conn }));
      await vi.waitFor(() => expect(frames).toContain(JSON.stringify({ t: "refuse", conn })));
      await vi.waitFor(() => expect(frames).toContain(PING));
      expect(connections).toHaveLength(1);
      expect(log.join(" ")).not.toContain(tokenHex);
      ws.send('{"t":"push.cap","v":1,"envs":[]}');
      await vi.waitFor(() => expect(agent.pushCapabilities()).toEqual([]));
      expect((await agent.requestPush(room, begin())).code).toBe("unavailable");
    }));

  it("clears capabilities and pending work on loss, reconnect and explicit close", () =>
    run(async ({ room, agent }, { connections, changed, frames, log }) => {
      const ws = connections[0]!;
      ws.send(cap);
      await vi.waitFor(() => expect(agent.pushCapabilities()).toEqual(["development"]));
      const command = begin();
      const awaiting = agent.requestPush(room, command);
      await vi.waitFor(() => expect(frames.some(line => parsePush(line)?.id === command.id)).toBe(true));
      ws.terminate();
      expect(await awaiting).toEqual({ code: "unavailable", revision: 12 });
      expect(changed).toEqual([["development"], []]);
      await vi.waitFor(() => expect(log.filter(line => line.includes("relay knows"))).toHaveLength(2), { timeout: 3000 });
      expect((await agent.requestPush(room, begin())).code).toBe("unavailable");
      connections[1]!.send(cap);
      await vi.waitFor(() => expect(agent.pushCapabilities()).toEqual(["development"]));
      const next = agent.requestPush(room, begin());
      await agent.close();
      expect((await next).code).toBe("unavailable");
      expect(changed).toEqual([["development"], [], ["development"], []]);
    }));
});

// Exercise the actual supervisor, child entry point, trust watcher and crypto.
// Only this test bundle substitutes the WebSocket transport, always to loopback.
it("round-trips through host --core-from-stdin and drops on revocation without another RPC", async () => {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "push-pipe-")));
  const connectBundle = join(dataDir, "connect.mjs");
  const frames: PushCommand[] = [];
  const relay = await standIn(ws => {
    ws.send(JSON.stringify({ t: "challenge", nonce: randomBytes(32).toString("base64url") }));
    ws.on("message", data => {
      const line = data.toString();
      if (line === PING) return ws.send(PONG);
      if (JSON.parse(line).t === "auth") {
        ws.send('{"t":"ready"}');
        ws.send(cap);
        return;
      }
      const command = parsePush(line);
      if (!command) return;
      frames.push(command);
      const code = command.t === "push.begin" ? "pending" : command.t === "push.confirm" ? "verified" : "accepted";
      ws.send(JSON.stringify(pushResult(command, { code })));
    });
  });
  let selfPin = "";
  const host = connectHost({
    dataDir, connectBundle,
    headless: { bridge: DEFAULT_RELAY_URL, fingerprint(pin) { selfPin = pin; } },
    record: () => ({ dataDir, url: "http://127.0.0.1:1", remote: "d".repeat(64), build: "test", pid: process.pid, startedAt: 1 }),
  });
  try {
    await build({
      entryPoints: ["packages/connect/src/main.ts"], platform: "node", format: "esm", bundle: true,
      outfile: connectBundle, target: "node24", logLevel: "silent",
      banner: { js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);' },
      plugins: [{
        name: "loopback-only",
        setup(api) {
          api.onResolve({ filter: /^ws$/ }, args => args.importer.endsWith("relay-socket.ts") ? { path: "ws", namespace: "loopback" } : undefined);
          api.onLoad({ filter: /.*/, namespace: "loopback" }, () => ({
            resolveDir: process.cwd(),
            contents: `import WS from "ws"; export {createWebSocketStream} from "ws";
              export default class extends WS {
                constructor(url, options) { super(${JSON.stringify(relay.url)} + new URL(url).pathname, options); }
              }`,
          }));
        },
      }],
    });
    const peerPin = randomBytes(32).toString("base64url");
    await trustDevice(identityDir(dataDir), peerPin, "Test");
    await host.reconcile();
    await vi.waitFor(() => expect(host.pushCapabilities()).toEqual(["development"]), { timeout: 5000 });
    const installationId = id(), eid = id(), key = randomBytes(32).toString("base64url");
    const pins = { peerPin, selfPin };
    const topic = "app.cadrega.ios";
    const pending = await host.pushRegister({ ...pins, installationId, link, key, topic, env: "development", tokenHex, expectedRevision: 0 });
    expect(pending.code).toBe("pending");
    expect((await host.pushConfirm({ ...pins, link, nonce, expectedRevision: pending.revision })).code).toBe("verified");
    expect((await host.pushStatus({ ...pins, installationId })).code).toBe("verified");
    const route = { kind: "replyDone" as const, conversationId: "chat", issuedAtMs: Date.now(), validUntilMs: Date.now() + 60_000 };
    expect((await host.pushSend({ ...pins, installationId, link, eid, route, ttlSec: 30 })).code).toBe("accepted");
    const sent = frames.at(-1)!;
    if (sent.t !== "push.send") throw new Error("Missing send");
    expect(openMobilePushRoute({ v: 1, macPin: selfPin, visitorPin: peerPin, installationId, link, topic, env: "development" }, key, eid, sent.box)).toEqual(route);
    await forgetDevice(identityDir(dataDir), peerPin);
    await vi.waitFor(() => expect(frames.map(f => f.t)).toEqual(["push.begin", "push.confirm", "push.send", "push.drop"]), { timeout: 5000 });
    await host.close();
    const log = await readFile(join(dataDir, "connect", "host.log"), "utf8");
    expect(log).toContain("registered");
    for (const secret of ["connect-push", tokenHex, key, nonce, sent.box]) expect(log).not.toContain(secret);
  } finally {
    await host.close();
    await relay.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
