import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { startNodeRelay } from "./node";
import { authMessage, parseControl, PING, PONG, randomId, type Attachment } from "./protocol";
import type { PushCommand, PushHost, PushOutcome } from "./push-protocol";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
const auth = (room: string, nonce: string) => JSON.stringify({
  t: "auth", key, sig: sign(null, Buffer.from(authMessage(room, nonce)), privateKey).toString("base64url"),
});
const base = { v: 1, env: "development", id: randomId(16), link: randomId(16), revision: 5 } as const;
const begin = { ...base, t: "push.begin", tokenHex: "ad".repeat(32) } as const;
const drop = { ...base, t: "push.drop" } as const;

/** The shipped Place against a fake RPC namespace. Reconstruct the object between
 * events to exercise hibernation with just the real attachments, storage and tags. */
function fixture() {
  const script = readFileSync(new URL("../deploy/worker.js", import.meta.url), "utf8")
    .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}")
    .replace(/export \{\s*Place,\s*PushGateway,\s*worker_default as default\s*\};/, "globalThis.Place=Place;");
  const state = { TextEncoder, TextDecoder, URL, crypto, btoa, atob, WebSocketRequestResponsePair: class {}, Place: undefined as any };
  runInNewContext(script, state);
  const room = randomId(32);
  const host = { room, hostKey: key };
  const sockets: Array<{ deserializeAttachment(): Attachment }> = [];
  function socket(role: Attachment["role"] = "host") {
    let a: Attachment = { id: randomId(8), role, room, nonce: randomId(32), until: Date.now() + 15000 };
    const ws = {
      serializeAttachment: (next: Attachment) => { a = structuredClone(next); },
      deserializeAttachment: () => structuredClone(a),
      send: vi.fn<(text: string) => void>(), close: vi.fn(),
    };
    sockets.push(ws);
    return ws;
  }
  const storage = new Map<string, string>();
  let alarm: number | null = null;
  const deferred: Promise<void>[] = [];
  const ctx = {
    setWebSocketAutoResponse() {},
    getWebSockets: (tag?: string) => sockets.filter(ws => !tag || ws.deserializeAttachment().role === tag),
    waitUntil: (work: Promise<void>) => deferred.push(work),
    storage: {
      get: vi.fn(async (field: string) => storage.get(field)),
      put: async (field: string, value: string) => storage.set(field, value),
      deleteAll: async () => { storage.clear(); alarm = null; },
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => { alarm = at; },
      deleteAlarm: async () => { alarm = null; },
    },
  };
  const gateway = {
    command: vi.fn<(_host: PushHost, _cmd: PushCommand) => Promise<PushOutcome>>(async () => ({ code: "accepted" })),
    invalidateRoom: vi.fn(async (_host: PushHost) => {}),
  };
  const eu = { idFromName: vi.fn((name: string) => name), get: vi.fn(() => gateway) };
  const env = {
    PUSH_ENABLED: "1", APNS_TOPIC: "app.cadrega.test", JURISDICTION: "eu",
    APNS_SANDBOX_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    APNS_SANDBOX_KEY_ID: "K123456789", APNS_SANDBOX_TEAM_ID: "T123456789",
    PUSH: { jurisdiction: vi.fn(() => eu) },
  };
  const message = (ws: ReturnType<typeof socket>, data: string) => new state.Place(ctx, env).webSocketMessage(ws, data);
  const login = async () => {
    const ws = socket();
    await message(ws, auth(room, ws.deserializeAttachment().nonce!));
    return ws;
  };
  const drain = async () => { await Promise.all(deferred.splice(0)); };
  return { ctx, storage, eu, gateway, host, env, socket, message, login, drain };
}

it("negotiates only after proof, preserves old ready and PONG, and restricts RPC to the enabled EU gateway", async () => {
  const f = fixture();
  const ws = await f.login();
  expect(ws.send.mock.calls).toEqual([['{"t":"ready"}'], ['{"t":"push.cap","v":1,"envs":["development"]}']]);
  // A pre-extension host reads CONTROL and ignores anything else after ready.
  expect(ws.send.mock.calls.map(([text]) => parseControl(text))).toEqual([{ t: "ready" }, undefined]);
  await f.message(ws, PING);
  expect(ws.send).toHaveBeenLastCalledWith(PONG);
  const held = ws.deserializeAttachment(), saved = [...f.storage];
  f.gateway.command.mockResolvedValueOnce({ code: "pending", validUntilMs: 456 });
  await f.message(ws, JSON.stringify(begin));
  await f.drain();
  expect(f.env.PUSH.jurisdiction).toHaveBeenCalledWith("eu");
  expect(f.eu.idFromName).toHaveBeenCalledExactlyOnceWith("apns:development:app.cadrega.test");
  expect(f.gateway.command).toHaveBeenCalledExactlyOnceWith(f.host, begin);
  expect(JSON.parse(ws.send.mock.calls.at(-1)![0])).toEqual({
    t: "push.result", v: 1, id: begin.id, revision: 5, code: "pending", validUntilMs: 456,
  });
  expect(ws.deserializeAttachment()).toEqual(held);
  expect([...f.storage]).toEqual(saved);
  expect([...f.storage.keys()].sort()).toEqual(["key", "wake"]);
  await f.message(ws, JSON.stringify({ ...begin, env: "production" }));
  await f.drain();
  expect(f.gateway.command).toHaveBeenCalledTimes(1);
});

it.each([{ JURISDICTION: "" }, { JURISDICTION: "us" }, { PUSH: undefined }, { APNS_TOPIC: "" },
  { PUSH_ENABLED: "0" }, { APNS_SANDBOX_TEAM_ID: "" }])("omits cap on missing or disabled configuration %#", async change => {
  const f = fixture();
  Object.assign(f.env, change);
  const ws = await f.login();
  expect(ws.send.mock.calls).toEqual([['{"t":"ready"}']]);
  expect(f.eu.get).not.toHaveBeenCalled();
});

it("refuses push before auth, on a pairing or window, and with forged host fields", async () => {
  const f = fixture();
  for (const role of ["host", "pair-host", "pair-window", "window", "accept"] as const) {
    const ws = f.socket(role);
    await f.message(ws, JSON.stringify(begin));
    expect(ws.close).toHaveBeenCalledTimes(1);
    expect(ws.send).not.toHaveBeenCalled();
  }
  const ws = await f.login();
  await f.message(ws, JSON.stringify({ ...begin, ...f.host }));
  expect(ws.close).toHaveBeenCalled();
  expect(f.gateway.command).not.toHaveBeenCalled();
});

it("survives provider failure and flag changes on an open socket, with drop and best-effort forget still enabled", async () => {
  const f = fixture(), ws = await f.login();
  const request = async (command: PushCommand) => {
    await f.message(ws, JSON.stringify(command));
    await f.drain();
    return JSON.parse(ws.send.mock.calls.at(-1)![0]);
  };
  f.gateway.command.mockRejectedValueOnce(new Error("secret provider error"));
  expect(await request(begin)).toEqual({ t: "push.result", id: begin.id, v: 1, revision: 5, code: "temporary" });
  f.env.PUSH_ENABLED = "0";
  expect((await request(begin)).code).toBe("disabled");
  expect((await request(drop)).code).toBe("accepted");
  expect(f.gateway.command).toHaveBeenCalledTimes(2);
  expect(ws.close).not.toHaveBeenCalled();
  let stop!: (error: Error) => void;
  const stopped = new Promise<void>((_resolve, fail) => { stop = fail; });
  f.gateway.invalidateRoom.mockImplementation(() => stopped);
  await f.message(ws, '{"t":"forget"}');
  expect(f.storage.size).toBe(0);
  expect(ws.close).toHaveBeenCalledOnce();
  expect(f.gateway.invalidateRoom).toHaveBeenCalledTimes(2);
  expect(f.gateway.invalidateRoom).toHaveBeenCalledWith(f.host);
  stop(new Error("unavailable"));
  await f.drain();
});

it("revalidates before forwarding and never sends a late result to a replaced host or its successor", async () => {
  const f = fixture();
  const first = await f.login();
  let read!: (key: string) => void;
  f.ctx.storage.get.mockImplementationOnce(() => new Promise(resolve => { read = resolve; }));
  await f.message(first, JSON.stringify(begin));
  const second = await f.login();
  read(key);
  await f.drain();
  expect(f.gateway.command).not.toHaveBeenCalled();
  let reply!: (result: PushOutcome) => void;
  f.gateway.command.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  await f.message(second, JSON.stringify(begin));
  expect(f.gateway.command).toHaveBeenCalledOnce();
  const third = await f.login();
  reply({ code: "accepted" });
  await f.drain();
  for (const ws of [first, second, third]) expect(ws.send.mock.calls).toHaveLength(2);
});

it("the Node relay still authenticates old and capability-aware hosts without advertising push or persisting extra data", async () => {
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  try {
    for (const modern of [false, true]) {
      const room = randomId(32);
      const ws = new WebSocket(relay.url + "/v1/rooms/" + room + "/host");
      const received: string[] = [];
      ws.onmessage = event => {
        const text = String(event.data);
        const frame = parseControl(text);
        if (frame?.t === "challenge") ws.send(auth(room, frame.nonce));
        else {
          received.push(text);
          if (frame?.t === "ready") ws.send(PING);
          if (modern && JSON.parse(text).t === "push.cap") ws.send(JSON.stringify(begin));
        }
      };
      await vi.waitFor(() => expect(received).toContain(PONG));
      expect(received).toEqual(['{"t":"ready"}', PONG]);
      expect(Object.keys(relay.kept()["room:" + room]).sort()).toEqual(["key", "wake"]);
      ws.close();
    }
  } finally { await relay.close(); }
});
