import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Event, Session } from "@cadrega/contracts";
import {
  SESSION_LOST_SAID,
  sessionLostAsker,
  sessionLostContext,
  sessionLostSaid,
  sessionLostText,
  turnWords,
  type ProviderContext,
  type SessionLostDetail,
} from "./types";
import { MAX_FRAME_BYTES, ProviderFrameTooLarge, RpcRequestError } from "./json-rpc";
import { codex } from "./codex";
import { codexSessionLost } from "./codex-session";
import { claudeSessionLost } from "./claude";
import { antigravitySessionLost } from "./antigravity";
import { grokSessionLost } from "./grok";
import { opencode, opencodeSessionLost } from "./opencode";
import { OpenCodeHttpError } from "./opencode-client";
import { FakeOpencode, fakeOpencodeHome } from "./fixtures/opencode-fake";

// A session the provider no longer has, or whose resume answer Cadrega cannot read, goes on in a
// fresh one with the core's word (types.ts `sessionLost`, D5 of the History Continuity spec). The
// native words below are the ones the installed CLIs answered on 13 Dec 2026 to an id they never had.

const OLD_BRIDGE = "[Cadrega session bridge: 2 turns you missed]\nOLD BRIDGE BODY\n\n";
const NEW_BRIDGE = "[Cadrega session bridge: this is a new session]\nNEW BRIDGE BODY\n\n";
const WORDS = "continua da dove eravamo";
const session = (nativeId: string, provider = "codex"): Session => ({
  bindingId: "binding",
  conversationId: "c",
  provider: provider as Session["provider"],
  providerInstanceId: provider,
  workspace: "/tmp",
  generation: 1,
  nativeId,
  runtimeSignature: provider,
  model: "m",
  lastTurnEndSeq: 4,
  legacy: false,
});

describe("the contract", () => {
  const signal = new AbortController().signal;
  it("asks the core once a turn, whatever comes after", () => {
    const sessionLost = vi.fn(() => ({ instruction: "FRESH" }));
    const ask = sessionLostAsker({ sessionLost, signal });
    expect(ask({ reason: "not_found", method: "thread/resume" })).toEqual({ instruction: "FRESH" });
    expect(ask({ reason: "not_found", method: "thread/resume" })).toBeUndefined();
    expect(ask({ reason: "frame_too_large", method: "thread/resume", bytes: 2, limit: 1 })).toBeUndefined();
    expect(sessionLost).toHaveBeenCalledTimes(1);
  });
  it("prefers sessionLost, and falls back to sessionUnreadable only for an oversized answer", () => {
    const sessionUnreadable = vi.fn(() => ({ instruction: "LEGACY" }));
    // The older word answers a frame too large, never a session that is gone (its notice speaks of sizes).
    expect(sessionLostAsker({ sessionUnreadable, signal })({ reason: "not_found", method: "sdk.resume" })).toBeUndefined();
    expect(sessionUnreadable).not.toHaveBeenCalled();
    expect(
      sessionLostAsker({ sessionUnreadable, signal })({ reason: "frame_too_large", method: "thread/resume", bytes: 20, limit: 16 }),
    ).toEqual({ instruction: "LEGACY" });
    expect(sessionUnreadable).toHaveBeenCalledWith({ method: "thread/resume", bytes: 20, limit: 16 });
    const sessionLost = vi.fn(() => ({ instruction: "NEW", textPrefix: "P" }));
    expect(
      sessionLostAsker({ sessionLost, sessionUnreadable, signal })({ reason: "frame_too_large", method: "thread/resume", bytes: 20, limit: 16 }),
    ).toEqual({ instruction: "NEW", textPrefix: "P" });
    expect(sessionUnreadable).toHaveBeenCalledTimes(1);
    // Neither: nothing replaces the session.
    expect(sessionLostAsker({ signal })({ reason: "not_found", method: "x" })).toBeUndefined();
  });
  it("never asks once the turn is stopped", () => {
    const controller = new AbortController();
    controller.abort();
    const sessionLost = vi.fn(() => ({ instruction: "FRESH" }));
    expect(sessionLostAsker({ sessionLost, signal: controller.signal })({ reason: "not_found", method: "m" })).toBeUndefined();
    expect(sessionLost).not.toHaveBeenCalled();
  });
  it("tells the provider's words on one line, masked and bounded", () => {
    const told: SessionLostDetail[] = [];
    const ask = sessionLostAsker({ sessionLost: (d) => (told.push(d), undefined), signal });
    const key = "sk-ant-api03-" + "A".repeat(90);
    ask({ reason: "not_found", method: "sdk.resume", said: `No conversation found\n  with ${key} ${"x".repeat(600)}` });
    expect(told[0]!.said).not.toContain(key);
    expect(told[0]!.said).toContain("[REDACTED");
    expect(told[0]!.said).not.toContain("\n");
    expect(Array.from(told[0]!.said!).length).toBeLessThanOrEqual(SESSION_LOST_SAID);
    expect(sessionLostSaid("🙂".repeat(400)).endsWith("…")).toBe(true);
    expect(Array.from(sessionLostSaid("🙂".repeat(400)))).toHaveLength(SESSION_LOST_SAID);
  });
  it("puts the new bridge in place of the old one, never beside it", () => {
    const c = { text: OLD_BRIDGE + WORDS, bridgePrefix: OLD_BRIDGE };
    expect(turnWords(c)).toBe(WORDS);
    expect(sessionLostText(c, { instruction: "I", textPrefix: NEW_BRIDGE })).toBe(NEW_BRIDGE + WORDS);
    expect(sessionLostText(c, { instruction: "I", textPrefix: "" })).toBe(WORDS);
    // No new prefix: the text as it was.
    expect(sessionLostText(c, { instruction: "I" })).toBe(OLD_BRIDGE + WORDS);
    // No bridge given, or one the text does not start with: nothing is cut.
    expect(sessionLostText({ text: WORDS }, { instruction: "I", textPrefix: NEW_BRIDGE })).toBe(NEW_BRIDGE + WORDS);
    expect(sessionLostText({ text: WORDS, bridgePrefix: "elsewhere" }, { instruction: "I", textPrefix: NEW_BRIDGE })).toBe(NEW_BRIDGE + WORDS);
  });
  it("gives the fresh try no session, the core's instruction and text, and nothing more to ask", () => {
    const c = {
      text: OLD_BRIDGE + WORDS,
      bridgePrefix: OLD_BRIDGE,
      instruction: "OLD",
      session: session("gone"),
      sessionLost: () => ({ instruction: "x" }),
      sessionUnreadable: () => ({ instruction: "y" }),
    } as unknown as ProviderContext;
    const fresh = sessionLostContext(c, { instruction: "NEW", textPrefix: NEW_BRIDGE });
    expect(fresh).toMatchObject({ session: null, instruction: "NEW", text: NEW_BRIDGE + WORDS, bridgePrefix: NEW_BRIDGE });
    expect(fresh.sessionLost).toBeUndefined();
    expect(fresh.sessionUnreadable).toBeUndefined();
    // Twice over: still one bridge.
    expect(sessionLostContext(fresh, { instruction: "NEWER", textPrefix: NEW_BRIDGE }).text).toBe(NEW_BRIDGE + WORDS);
  });
});

describe("what counts as lost, provider by provider", () => {
  const rpc = (code: number, message: string, data?: unknown) => new RpcRequestError(code, message, data);
  it("Codex: a thread it no longer has, or an answer too large; never auth, network or limits", () => {
    expect(codexSessionLost(rpc(-32600, "no rollout found for thread id 019b0000-0000-7000-8000-000000000000"), "thread/resume")).toEqual({
      reason: "not_found",
      method: "thread/resume",
      said: "no rollout found for thread id 019b0000-0000-7000-8000-000000000000",
    });
    expect(codexSessionLost(rpc(-32600, "thread not found: abc"), "thread/resume")?.reason).toBe("not_found");
    expect(codexSessionLost(rpc(-32600, "no thread with id: abc"), "thread/resume")?.reason).toBe("not_found");
    const big = new ProviderFrameTooLarge("thread/resume", 20_000_000, MAX_FRAME_BYTES, "response");
    expect(codexSessionLost(big, "thread/resume")).toMatchObject({ reason: "frame_too_large", method: "thread/resume", limit: MAX_FRAME_BYTES });
    for (const error of [
      rpc(-32600, "This thread was created with a different ChatGPT account or workspace. Sign in with the original account to resume it."),
      rpc(-32600, "invalid session id: invalid character: expected an optional prefix of `urn:uuid:`"),
      rpc(-32603, "stream disconnected before completion: error sending request for url"),
      rpc(-32603, "Rate limit reached for gpt-5 in organization"),
      rpc(-32603, "Your access token could not be refreshed. Please log out and sign in again."),
      rpc(-32603, "unexpected status 500 Internal Server Error"),
      new Error("no rollout found for thread id x"), // not Codex's answer: a local error
    ])
      expect(codexSessionLost(error, "thread/resume")).toBeUndefined();
  });
  it("Claude: «No conversation found with session ID», from its error result or its exit; nothing else", () => {
    const result = {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      num_turns: 0,
      errors: ["No conversation found with session ID: 11111111-2222-4333-8444-555555555555"],
    };
    expect(claudeSessionLost(result)).toEqual({
      reason: "not_found",
      method: "sdk.resume",
      said: "No conversation found with session ID: 11111111-2222-4333-8444-555555555555",
    });
    expect(
      claudeSessionLost(new Error("Claude Code returned an error result: No conversation found with session ID: 1111")),
    ).toMatchObject({ reason: "not_found", said: "No conversation found with session ID: 1111" });
    expect(
      claudeSessionLost(new Error("Claude Code process exited with code 1. stderr: No conversation found with session ID: 1111")),
    ).toMatchObject({ reason: "not_found" });
    for (const evidence of [
      { ...result, errors: ["Invalid API key · Please run /login"] },
      { ...result, errors: ["API Error: 429 rate_limit_error"] },
      { ...result, errors: ["Connection error."] },
      { ...result, errors: ["API Error: 500 Internal server error"] },
      { ...result, is_error: false, subtype: "success", result: "No conversation found with session ID: x" }, // the model's words
      { type: "assistant", message: { content: [{ type: "text", text: "No conversation found with session ID: x" }] } },
      new Error("Claude Code process exited with code 1. stderr: OAuth token has expired"),
    ])
      expect(claudeSessionLost(evidence)).toBeUndefined();
  });
  it("Antigravity: a session/resume or session/load agy says it has no such session; never auth, quota or a read it may retry", () => {
    expect(antigravitySessionLost(rpc(-32002, "Session not found: 00000000-1111-4222-8333-444444444444"), "session/load")).toEqual({
      reason: "not_found",
      method: "session/load",
      said: "Session not found: 00000000-1111-4222-8333-444444444444",
    });
    expect(antigravitySessionLost(rpc(-32603, "unknown session abc"), "session/resume")?.reason).toBe("not_found");
    for (const [error, method] of [
      [rpc(-32603, "Failed to read session 0000; retry, or load it with session/load"), "session/resume"],
      [rpc(-32000, "Authentication required"), "session/load"],
      [rpc(-32603, "RESOURCE_EXHAUSTED: quota exceeded", { code: "RESOURCE_EXHAUSTED" }), "session/load"],
      [rpc(-32603, "fetch failed: ECONNRESET"), "session/load"],
      [rpc(-32602, "model not found"), "session/load"],
      [rpc(-32002, "Session not found: 0000"), "session/prompt"],
    ] as const)
      expect(antigravitySessionLost(error, method)).toBeUndefined();
  });
  it("Grok: a session/load whose files are gone; never auth, network or limits", () => {
    expect(
      grokSessionLost(rpc(-32603, "Path not found.", { detail: "No such file or directory (os error 2)", code: "FS_NOT_FOUND" }), "session/load"),
    ).toEqual({ reason: "not_found", method: "session/load", said: "Path not found. No such file or directory (os error 2)" });
    expect(grokSessionLost(rpc(-32603, "Session not found: x"), "session/load")?.reason).toBe("not_found");
    for (const [error, method] of [
      [rpc(-32603, "Path not found.", { code: "FS_NOT_FOUND" }), "session/new"],
      [rpc(-32000, "Unauthorized", { code: "UNAUTHENTICATED" }), "session/load"],
      [rpc(-32603, "rate limited", { code: "RATE_LIMITED", status: 429 }), "session/load"],
      [new Error("missing native session"), "session/load"],
    ] as const)
      expect(grokSessionLost(error, method)).toBeUndefined();
  });
  it("OpenCode: the server's NotFoundError for the session; never another 404, auth or a 500", () => {
    expect(
      opencodeSessionLost(new OpenCodeHttpError("GET", "/session/ses_x", 404, '{"name":"NotFoundError","data":{"message":"Session not found: ses_x"}}')),
    ).toEqual({ reason: "not_found", method: "GET /session/:id", said: "Session not found: ses_x" });
    for (const error of [
      new OpenCodeHttpError("GET", "/session/ses_x", 404, '{"name":"NotFound","path":"/session/ses_x"}'),
      new OpenCodeHttpError("GET", "/session/ses_x", 401, '{"error":"unauthorized"}'),
      new OpenCodeHttpError("GET", "/session/ses_x", 500, '{"name":"UnknownError","data":{"message":"Session not found"}}'),
      new TypeError("fetch failed"),
    ])
      expect(opencodeSessionLost(error)).toBeUndefined();
  });
});

describe("Codex, through a fake app-server", () => {
  // The app-server as codex-cli 0.177.1 answers: thread/resume of a thread it has not, its exact error.
  const FAKE = String.raw`
const fs = require("node:fs");
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const w = (s) => new Promise((d) => (process.stdout.write(s) ? d() : process.stdout.once("drain", d)));
const answer = (id, result) => w(JSON.stringify({ id, result }) + "\n");
const refuse = (id, code, message) => w(JSON.stringify({ id, error: { code, message } }) + "\n");
const REFUSALS = {
  not_found: [-32600, "no rollout found for thread id "],
  auth: [-32600, "This thread was created with a different ChatGPT account or workspace. Sign in with the original account to resume it."],
  network: [-32603, "stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)"],
  rate: [-32603, "Rate limit reached for gpt-5 in organization org-x on tokens per min. Please try again in 20s."],
  server: [-32603, "unexpected status 500 Internal Server Error"],
};
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const p = m.params || {};
  log({ method: m.method, params: p });
  if (m.method === "thread/resume") {
    const refusal = REFUSALS[process.env.FAKE_RESUME];
    if (refusal) return refuse(m.id, refusal[0], refusal[0] === -32600 && process.env.FAKE_RESUME === "not_found" ? refusal[1] + p.threadId : refusal[1]);
    if (process.env.FAKE_RESUME === "huge") {
      await w('{"id":' + m.id + ',"result":{"thread":{"id":"' + p.threadId + '","turns":[{"id":"t1","items":[');
      const item = JSON.stringify({ type: "commandExecution", command: "ls", aggregatedOutput: "x".repeat(1000) }) + ",";
      let piece = "";
      for (let sent = 0; sent < 17500000; sent += item.length) {
        piece += item;
        if (piece.length >= 1 << 20) { await w(piece); piece = ""; }
      }
      return w(piece + '{"type":"end"}]}]},"model":"gpt-fake"}}\n');
    }
    return answer(m.id, { thread: { id: p.threadId }, model: "gpt-fake" });
  }
  if (m.method === "thread/start") {
    if (process.env.FAKE_START === "not_found") return refuse(m.id, -32600, "no rollout found for thread id fresh-thread");
    return answer(m.id, { thread: { id: "fresh-thread" }, model: "gpt-fake" });
  }
  if (m.method === "thread/inject_items") {
    if (process.env.FAKE_INJECT === "unsupported") return refuse(m.id, -32601, "Method not found");
    return answer(m.id, {});
  }
  if (m.method === "turn/start") {
    await answer(m.id, { turn: { id: "rt" } });
    await w(JSON.stringify({ method: "turn/started", params: { threadId: p.threadId, turn: { id: "rt" } } }) + "\n");
    return w(JSON.stringify({ method: "turn/completed", params: { threadId: p.threadId, turn: { id: "rt", status: "completed" } } }) + "\n");
  }
  return answer(m.id, {});
});
`;
  let dir: string;
  const saved = process.env.CADREGA_CODEX_BINARY;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codex-lost-"));
    const binary = join(dir, "codex");
    writeFileSync(binary, `#!${process.execPath}\n${FAKE}`);
    chmodSync(binary, 0o755);
    process.env.CADREGA_CODEX_BINARY = binary;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CADREGA_CODEX_BINARY;
    else process.env.CADREGA_CODEX_BINARY = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  const asked = () =>
    readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { pid: number; method: string; params: any });
  function context(fake: Record<string, string>, extra: Partial<ProviderContext> = {}) {
    const events: Event[] = [];
    const c: ProviderContext = {
      conversationId: "c",
      runId: "r",
      turnId: "t",
      provider: "codex",
      cwd: dir,
      model: "",
      text: OLD_BRIDGE + WORDS,
      bridgePrefix: OLD_BRIDGE,
      instruction: "INSTRUCTION OF THE RESUMED THREAD",
      session: session("lost-thread"),
      signal: new AbortController().signal,
      // A home of its own: the person's Codex configuration is never read.
      env: { CODEX_HOME: dir, FAKE_LOG: join(dir, "log.jsonl"), ...fake },
      emit: (event) => events.push(event),
      approve: async () => ({ allow: false }),
      ...extra,
    };
    return { c, events };
  }
  const sessions = (events: Event[]) => events.filter((e) => e.type === "session").map((e) => (e as { nativeId: string }).nativeId);
  const text = (entry: { params: any }) => entry.params.input[0].text as string;
  const injected = (entry: { params: any }) => entry.params.items[0].content[0].text as string;

  it("not_found: asks once, starts a fresh thread on the same process with the new instruction and bridge, and completes the turn", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD", textPrefix: NEW_BRIDGE }));
    const { c, events } = context({ FAKE_RESUME: "not_found" }, { sessionLost });
    await codex(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(sessionLost).toHaveBeenCalledWith({
      reason: "not_found",
      method: "thread/resume",
      said: "no rollout found for thread id lost-thread",
    });
    const log = asked();
    const resume = log.find((entry) => entry.method === "thread/resume")!;
    const start = log.find((entry) => entry.method === "thread/start")!;
    expect(start.pid).toBe(resume.pid);
    expect(start.params.developerInstructions).toBe("INSTRUCTION OF A FRESH THREAD");
    const injects = log.filter((entry) => entry.method === "thread/inject_items");
    expect(injects).toHaveLength(1);
    expect(injects[0]!.params.threadId).toBe("fresh-thread");
    expect(injected(injects[0]!)).toBe(NEW_BRIDGE.trim());
    expect(injected(injects[0]!)).not.toContain("OLD BRIDGE");
    const turn = log.find((entry) => entry.method === "turn/start")!;
    expect(turn.params.threadId).toBe("fresh-thread");
    expect(text(turn)).toBe(WORDS);
    expect(text(turn)).not.toContain("OLD BRIDGE");
    expect(sessions(events)).toEqual(["fresh-thread"]);
  }, 30_000);

  it("not_found with an older CLI refusing thread/inject_items: falls back inline with the new bridge only", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD", textPrefix: NEW_BRIDGE }));
    const { c, events } = context({ FAKE_RESUME: "not_found", FAKE_INJECT: "unsupported" }, { sessionLost });
    await codex(c);
    const log = asked();
    expect(log.filter((entry) => entry.method === "thread/inject_items")).toHaveLength(1);
    const turn = log.find((entry) => entry.method === "turn/start")!;
    expect(turn.params.threadId).toBe("fresh-thread");
    expect(text(turn).startsWith(NEW_BRIDGE + WORDS)).toBe(true);
    expect(text(turn)).not.toContain("OLD BRIDGE");
    expect(sessions(events)).toEqual(["fresh-thread"]);
  }, 30_000);

  it("not_found with an empty recovery textPrefix drops the old bridge without calling thread/inject_items", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD", textPrefix: "" }));
    const { c } = context({ FAKE_RESUME: "not_found" }, { sessionLost });
    await codex(c);
    const log = asked();
    expect(log.some((entry) => entry.method === "thread/inject_items")).toBe(false);
    const turn = log.find((entry) => entry.method === "turn/start")!;
    expect(turn.params.threadId).toBe("fresh-thread");
    expect(text(turn)).toBe(WORDS);
  }, 30_000);

  for (const kind of ["auth", "network", "rate", "server"])
    it(`${kind}: never asks, and the turn fails as it always has`, async () => {
      const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
      const sessionUnreadable = vi.fn(() => ({ instruction: "NEVER" }));
      const { c, events } = context({ FAKE_RESUME: kind }, { sessionLost, sessionUnreadable });
      await expect(codex(c)).rejects.toBeTruthy();
      expect(sessionLost).not.toHaveBeenCalled();
      expect(sessionUnreadable).not.toHaveBeenCalled();
      expect(asked().some((entry) => entry.method === "thread/start" || entry.method === "turn/start")).toBe(false);
      expect(sessions(events)).toEqual([]);
    }, 30_000);

  it("not_found twice (the fresh start refused as well): one question, no loop, the turn fails", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD", textPrefix: NEW_BRIDGE }));
    const { c } = context({ FAKE_RESUME: "not_found", FAKE_START: "not_found" }, { sessionLost });
    await expect(codex(c)).rejects.toBeInstanceOf(RpcRequestError);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(asked().filter((entry) => entry.method === "thread/start")).toHaveLength(1);
    expect(asked().some((entry) => entry.method === "turn/start")).toBe(false);
  }, 30_000);

  it("not_found with the core saying no: the resume's refusal stands", async () => {
    const sessionLost = vi.fn(() => undefined);
    const { c } = context({ FAKE_RESUME: "not_found" }, { sessionLost });
    await expect(codex(c)).rejects.toThrow("no rollout found for thread id lost-thread");
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(asked().some((entry) => entry.method === "thread/start")).toBe(false);
  }, 30_000);

  it("not_found with only the older sessionUnreadable: never asked, the turn fails as before", async () => {
    const sessionUnreadable = vi.fn(() => ({ instruction: "NEVER" }));
    const { c } = context({ FAKE_RESUME: "not_found" }, { sessionUnreadable });
    await expect(codex(c)).rejects.toThrow("no rollout found");
    expect(sessionUnreadable).not.toHaveBeenCalled();
  }, 30_000);

  it("frame_too_large goes through sessionLost too, with its sizes", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD", textPrefix: NEW_BRIDGE }));
    const { c } = context({ FAKE_RESUME: "huge" }, { sessionLost });
    await codex(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    const detail = (sessionLost.mock.calls[0] as unknown as [SessionLostDetail])[0];
    expect(detail).toMatchObject({ reason: "frame_too_large", method: "thread/resume", limit: MAX_FRAME_BYTES });
    expect(detail.bytes).toBeGreaterThan(MAX_FRAME_BYTES);
    const log = asked();
    expect(injected(log.find((entry) => entry.method === "thread/inject_items")!)).toBe(NEW_BRIDGE.trim());
    expect(text(log.find((entry) => entry.method === "turn/start")!)).toBe(WORDS);
  }, 60_000);

  it("frame_too_large with only the older sessionUnreadable: as before, and the text left as it was", async () => {
    const sessionUnreadable = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH THREAD" }));
    const { c } = context({ FAKE_RESUME: "huge" }, { sessionUnreadable });
    await codex(c);
    expect(sessionUnreadable).toHaveBeenCalledTimes(1);
    expect(sessionUnreadable).toHaveBeenCalledWith({ method: "thread/resume", bytes: expect.any(Number), limit: MAX_FRAME_BYTES });
    const log = asked();
    expect(log.find((entry) => entry.method === "thread/start")!.params.developerInstructions).toBe("INSTRUCTION OF A FRESH THREAD");
    expect(injected(log.find((entry) => entry.method === "thread/inject_items")!)).toBe(OLD_BRIDGE.trim());
    expect(text(log.find((entry) => entry.method === "turn/start")!)).toBe(WORDS);
  }, 60_000);

  it("a resume that works asks nothing", async () => {
    const sessionLost = vi.fn(() => ({ instruction: "NEVER" }));
    const { c, events } = context({ FAKE_RESUME: "ok" }, { sessionLost });
    await codex(c);
    expect(sessionLost).not.toHaveBeenCalled();
    const log = asked();
    expect(injected(log.find((entry) => entry.method === "thread/inject_items")!)).toBe(OLD_BRIDGE.trim());
    expect(text(log.find((entry) => entry.method === "turn/start")!)).toBe(WORDS);
    expect(sessions(events)).toEqual(["lost-thread"]);
  }, 30_000);
});

describe("OpenCode, through a fake server", () => {
  let fake: FakeOpencode;
  let home: Awaited<ReturnType<typeof fakeOpencodeHome>>;
  /** What GET /session/:id answers instead of the fake's own, by session id. */
  let refusals: Map<string, { status: number; body: unknown }>;
  beforeEach(async () => {
    home = await fakeOpencodeHome();
    fake = await new FakeOpencode().start();
    // OpenCode 1.19.6's own answer for a session it does not have (the fake's says only its name).
    refusals = new Map([["ses_gone", { status: 404, body: { name: "NotFoundError", data: { message: "Session not found: ses_gone" } } }]]);
    const handle = (fake as any).handle.bind(fake) as (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    (fake as any).handle = async (req: IncomingMessage, res: ServerResponse) => {
      const id = req.url?.match(/^\/session\/([^/?]+)/)?.[1];
      const refusal = req.method === "GET" && id ? refusals.get(decodeURIComponent(id)) : undefined;
      if (!refusal) return handle(req, res);
      fake.requests.push({ method: "GET", path: `/session/${id}`, query: new URLSearchParams(), body: undefined, auth: req.headers.authorization } as any);
      res.writeHead(refusal.status, { "Content-Type": "application/json" }).end(JSON.stringify(refusal.body));
    };
  });
  afterEach(async () => {
    await fake.close();
    await home.dispose();
  });
  function context(extra: Partial<ProviderContext> = {}) {
    const events: Event[] = [];
    const c: ProviderContext = {
      conversationId: "chat",
      runId: "run",
      turnId: "turn",
      provider: "opencode",
      cwd: home.work,
      model: "stub/m1",
      text: OLD_BRIDGE + WORDS,
      bridgePrefix: OLD_BRIDGE,
      instruction: "INSTRUCTION OF THE RESUMED SESSION",
      session: session("ses_gone", "opencode"),
      permissionMode: "ask",
      env: { CADREGA_OPENCODE_BINARY: home.binary, FAKE_OPENCODE_PORT: String(fake.port), FAKE_OPENCODE_ENV_DIR: home.envs },
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
      approve: async () => ({ allow: false }),
      ...extra,
    };
    return { c, events };
  }
  const answering = () => {
    fake.onPrompt = (sid, body) => {
      fake.echo(sid, body.messageID);
      fake.busy(sid);
      fake.answer(sid, body.messageID, { text: "ripreso" });
    };
  };

  it("not_found: asks once, opens a new session titled by the person's words, with the new instruction and bridge", async () => {
    answering();
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const { c, events } = context({ sessionLost });
    await opencode(c);
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(sessionLost).toHaveBeenCalledWith({ reason: "not_found", method: "GET /session/:id", said: "Session not found: ses_gone" });
    const created = fake.find("POST", "/session");
    expect(created).toHaveLength(1);
    expect(created[0]!.body.title).toBe(WORDS);
    const fresh = [...fake.sessions.keys()].find((id) => id !== "ses_gone")!;
    const [prompt] = fake.find("POST", `/session/${fresh}/prompt_async`);
    expect(prompt!.body.system).toContain("INSTRUCTION OF A FRESH SESSION");
    expect(prompt!.body.system).not.toContain("RESUMED");
    const words = prompt!.body.parts.filter((part: any) => part.type === "text").map((part: any) => part.text).join("");
    expect(words.startsWith(NEW_BRIDGE + WORDS)).toBe(true);
    expect(words).not.toContain("OLD BRIDGE");
    expect(events.filter((e) => e.type === "session").map((e) => (e as { nativeId: string }).nativeId)).toContain(fresh);
  }, 30_000);

  for (const [kind, status, body] of [
    ["auth", 401, { error: "unauthorized" }],
    ["server", 500, { name: "UnknownError", data: { message: "database is locked" } }],
    ["another 404", 404, { name: "NotFound", path: "/session/ses_gone" }],
  ] as const)
    it(`${kind}: never asks, and the turn fails as it always has`, async () => {
      answering();
      refusals.set("ses_gone", { status, body });
      const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
      const { c } = context({ sessionLost });
      await expect(opencode(c)).rejects.toBeTruthy();
      expect(sessionLost).not.toHaveBeenCalled();
      expect(fake.find("POST", "/session")).toHaveLength(0);
    }, 30_000);

  it("not_found with the core saying no: the turn fails with today's words, nothing created", async () => {
    answering();
    const sessionLost = vi.fn(() => undefined);
    const { c } = context({ sessionLost });
    await expect(opencode(c)).rejects.toThrow("OpenCode non trova più la sessione nativa di questa chat");
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(fake.find("POST", "/session")).toHaveLength(0);
  }, 30_000);

  it("not_found, then the fresh session refused as well: one question, no loop", async () => {
    answering();
    const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
    const handle = (fake as any).handle as (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    (fake as any).handle = async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method === "POST" && req.url?.split("?")[0] === "/session") {
        fake.requests.push({ method: "POST", path: "/session", query: new URLSearchParams(), body: undefined, auth: req.headers.authorization } as any);
        res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ name: "NotFoundError", data: { message: "Session not found" } }));
        return;
      }
      return handle(req, res);
    };
    const { c } = context({ sessionLost });
    await expect(opencode(c)).rejects.toBeTruthy();
    expect(sessionLost).toHaveBeenCalledTimes(1);
    expect(fake.find("POST", "/session")).toHaveLength(1);
    expect(fake.find("GET", "/session/ses_gone")).toHaveLength(1);
  }, 30_000);
});
