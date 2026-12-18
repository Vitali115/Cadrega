import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ForkProviderSeed } from "@cadrega/contracts";

/** The source session, turn by turn: Vibe's user and assistant entry ids, as its replay names them. */
const SOURCE = [
  ["user-1", "assistant-1"],
  ["user-2", "assistant-2a", "assistant-2b"],
  ["user-3", "assistant-3"],
];
const mock = vi.hoisted(() => ({
  rpc: null as any,
  handlers: {} as Record<string, (params: any, rpc: any) => any>,
  /** The turns the fork keeps, as the mock's session/fork decided them. */
  kept: 0,
}));
vi.mock("./json-rpc", async (importOriginal) => {
  const real = await importOriginal<typeof import("./json-rpc")>();
  const replay = (rpc: any, sessionId: string, turns: string[][]) => {
    for (const [user, ...assistants] of turns) {
      // A message may come in several chunks with one id.
      rpc.onMessage({ method: "session/update", params: { sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "a" }, messageId: user } } });
      rpc.onMessage({ method: "session/update", params: { sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "b" }, messageId: user } } });
      for (const assistant of assistants)
        rpc.onMessage({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" }, messageId: assistant } } });
    }
    rpc.onMessage({ method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", used: 1, size: 2 } } });
  };
  const defaults: Record<string, (params: any, rpc: any) => any> = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {}, close: {}, delete: {} } } }),
    "_auth/status": () => ({ authenticated: true, authState: "os_keyring" }),
    "session/load": (params, rpc) => {
      if (params.sessionId === "source") replay(rpc, "source", SOURCE);
      else if (params.sessionId === "forked")
        // The fork's replay renames its entries (imported-N): only their count says what it kept.
        replay(
          rpc,
          "forked",
          SOURCE.slice(0, mock.kept).map((turn, t) => turn.map((_, i) => `imported-${t}-${i}`)),
        );
      return { configOptions: [] };
    },
    "session/fork": (params) => {
      const at = SOURCE.findIndex((turn) => turn[0] === params._meta?.messageId);
      mock.kept = params._meta?.messageId === undefined ? SOURCE.length : at + 1;
      if (params._meta?.messageId !== undefined && at < 0) throw new real.RpcRequestError(-32602, "Cannot find user entry");
      return { sessionId: "forked", modes: {}, configOptions: [] };
    },
  };
  return {
    ...real,
    JsonRpcProcess: class {
      onMessage: (m: any) => void = () => {};
      onExit: (e: Error) => void = () => {};
      requests: { method: string; params: any }[] = [];
      sent: any[] = [];
      disposed = false;
      constructor(
        public binary: string,
        public args: string[],
        public cwd: string,
        public env: any,
        public protocol: string,
        public options: any,
      ) {
        mock.rpc = this;
      }
      send(message: any) {
        this.sent.push(message);
      }
      async dispose() {
        this.disposed = true;
      }
      async request(method: string, params: any) {
        this.requests.push({ method, params });
        const handler = mock.handlers[method] ?? defaults[method];
        return handler ? handler(params, this) : {};
      }
    },
  };
});

import { RpcRequestError } from "./json-rpc";
import { forkMistral, mistralForkPoint } from "./mistral-fork";
import { forkNative } from "./fork";

let root: string;
let env: Record<string, string>;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cadrega-mistral-fork-"));
  const binary = join(root, "vibe-acp");
  await writeFile(binary, "#!/bin/sh\n", { mode: 0o755 });
  await mkdir(join(root, "vibe"), { recursive: true });
  env = { HOME: root, PATH: "/nonexistent", VIBE_HOME: join(root, "vibe"), CADREGA_MISTRAL_DIR: join(root, "cadrega-mistral"), CADREGA_MISTRAL_BINARY: binary };
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  mock.rpc = null;
  mock.handlers = {};
  mock.kept = 0;
});
const seed = (id: string, kind = "mistral-assistant"): ForkProviderSeed => ({
  provider: "mistral",
  sourceSessionId: "source",
  sourceWorkspace: "/work/source",
  checkpoint: { kind: kind as "mistral-assistant", id },
});
const requests = (method: string) => mock.rpc.requests.filter((r: any) => r.method === method);

it("cuts at the user entry that opened the checkpoint's turn, and copies the whole session at the newest turn", () => {
  const entries = SOURCE.flatMap(([user, ...assistants]) => [{ role: "user" as const, id: user! }, ...assistants.map((id) => ({ role: "assistant" as const, id }))]);
  expect(mistralForkPoint(entries, "assistant-1")).toEqual({ messageId: "user-1", users: 1 });
  expect(mistralForkPoint(entries, "assistant-2a")).toEqual({ messageId: "user-2", users: 2 });
  expect(mistralForkPoint(entries, "assistant-2b")).toEqual({ messageId: "user-2", users: 2 });
  expect(mistralForkPoint(entries, "assistant-3")).toEqual({ users: 3 });
  expect(() => mistralForkPoint(entries, "assistant-gone")).toThrow(/no longer exists/);
  expect(() => mistralForkPoint([{ role: "assistant", id: "a" }], "a")).toThrow(/no message of the person/);
});

it("forks natively with _meta.messageId (never a top-level one), checks the copy and closes both sessions", async () => {
  const id = await forkMistral(seed("assistant-2b"), "/work/fork", env);
  expect(id).toBe("forked");
  const fork = requests("session/fork")[0].params;
  expect(fork).toEqual({ sessionId: "source", cwd: "/work/fork", mcpServers: [], _meta: { messageId: "user-2" } });
  expect(fork).not.toHaveProperty("messageId");
  expect(requests("session/load").map((r: any) => [r.params.sessionId, r.params.cwd])).toEqual([
    ["source", "/work/source"],
    ["forked", "/work/fork"],
  ]);
  expect(requests("session/close").map((r: any) => r.params.sessionId)).toEqual(["forked", "source"]);
  expect(requests("session/delete")).toHaveLength(0);
  expect(mock.rpc.options).toEqual({ processGroup: true });
  expect(mock.rpc.disposed).toBe(true);
  expect(existsSync(mock.rpc.env.VIBE_HOME)).toBe(false);
});

it("omits the cut when the checkpoint is the session's newest turn, and is reached through forkNative", async () => {
  // forkNative reads the person's environment: this test's command and folders are named in it.
  for (const name of ["CADREGA_MISTRAL_BINARY", "CADREGA_MISTRAL_DIR", "VIBE_HOME"]) vi.stubEnv(name, env[name]!);
  try {
    expect(await forkNative(seed("assistant-3"), "/work/fork")).toBe("forked");
  } finally {
    vi.unstubAllEnvs();
  }
  const fork = requests("session/fork")[0].params;
  expect(fork).toEqual({ sessionId: "source", cwd: "/work/fork", mcpServers: [] });
  expect(mock.rpc.binary).toBe(env.CADREGA_MISTRAL_BINARY);
});

it("deletes a copy that did not keep exactly the selected turns", async () => {
  mock.handlers["session/fork"] = () => {
    mock.kept = SOURCE.length; // Vibe copied everything, whatever was asked.
    return { sessionId: "forked" };
  };
  await expect(forkMistral(seed("assistant-1"), "/work/fork", env)).rejects.toThrow(/did not keep exactly/);
  expect(requests("session/delete").map((r: any) => r.params.sessionId)).toEqual(["forked"]);
  expect(requests("session/close").map((r: any) => r.params.sessionId)).toEqual(["source"]);
  expect(mock.rpc.disposed).toBe(true);
});

it("says plainly when the source is still open in another process (-31011), or the checkpoint is gone", async () => {
  mock.handlers["session/load"] = () => {
    throw new RpcRequestError(-31011, "This session is open in another Vibe window. Close it there, then try again.");
  };
  await expect(forkMistral(seed("assistant-1"), "/work/fork", env)).rejects.toThrow(/still open \(its turn is running\)/);
  expect(requests("session/close")).toHaveLength(0);
  expect(mock.rpc.disposed).toBe(true);
  mock.handlers = {};
  await expect(forkMistral(seed("assistant-gone"), "/work/fork", env)).rejects.toThrow(/no longer exists/);
  expect(requests("session/fork")).toHaveLength(0);
  await expect(forkMistral(seed("x", "grok-prompt"), "/work/fork", env)).rejects.toThrow(/Wrong Mistral Vibe checkpoint/);
  await expect(forkMistral(seed("bad id with spaces"), "/work/fork", env)).rejects.toThrow(/Wrong Mistral Vibe checkpoint/);
});
