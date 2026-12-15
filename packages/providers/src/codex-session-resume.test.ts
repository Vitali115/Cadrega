import { afterEach, beforeEach, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexSession } from "./codex-session";
import { MAX_FRAME_BYTES, ProviderFrameTooLarge, RpcRequestError } from "./json-rpc";
import type { SessionLostDetail } from "./types";

// A long Codex thread resumed through a fake app-server (docs/limits.md › «Frame dei provider»).
// Asked for the whole thread, the fake answers it as Codex 0.169.1 does: one line, 20 MB here,
// streamed in 1 MiB pieces so neither side holds a copy beyond its pipe. The real case was the
// Orchestra chat 3b9c9050 (2026-11-24): an 18.8 MB thread/resume answer, refused at every attempt.
const FAKE = String.raw`
const fs = require("node:fs");
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const w = (s) => new Promise((d) => (process.stdout.write(s) ? d() : process.stdout.once("drain", d)));
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const p = m.params || {};
  log({ method: m.method, excludeTurns: p.excludeTurns, developerInstructions: p.developerInstructions });
  if (m.method === "thread/resume") {
    if (process.env.FAKE_RESUME_ERROR) return w(JSON.stringify({ id: m.id, error: { code: -32600, message: "no rollout found for thread id " + p.threadId } }) + "\n");
    if (p.excludeTurns === true && !process.env.FAKE_IGNORE_EXCLUDE)
      return w(JSON.stringify({ id: m.id, result: { thread: { id: p.threadId, turns: [] }, model: "gpt-fake" } }) + "\n");
    await w('{"id":' + m.id + ',"result":{"thread":{"id":"' + p.threadId + '","turns":[{"id":"t1","items":[');
    const item = JSON.stringify({ type: "commandExecution", command: "ls", aggregatedOutput: "così è " + "x".repeat(1000) }) + ",";
    let piece = "";
    for (let sent = 0; sent < Number(process.env.FAKE_BYTES); sent += item.length) {
      piece += item;
      if (piece.length >= 1 << 20) { await w(piece); piece = ""; }
    }
    return w(piece + '{"type":"end"}]}]},"model":"gpt-fake"}}\n');
  }
  if (m.method === "thread/start") return w(JSON.stringify({ id: m.id, result: { thread: { id: "fresh-thread" }, model: "gpt-fake" } }) + "\n");
  return w(JSON.stringify({ id: m.id, result: {} }) + "\n");
});
`;
let dir: string;
const saved = { binary: process.env.CADREGA_CODEX_BINARY };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codex-resume-"));
  const binary = join(dir, "codex");
  writeFileSync(binary, `#!${process.execPath}\n${FAKE}`);
  chmodSync(binary, 0o755);
  process.env.CADREGA_CODEX_BINARY = binary;
});
const sessions: CodexSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
  if (saved.binary === undefined) delete process.env.CADREGA_CODEX_BINARY;
  else process.env.CADREGA_CODEX_BINARY = saved.binary;
  rmSync(dir, { recursive: true, force: true });
});
function session(env: Record<string, string> = {}) {
  const s = new CodexSession({
    cwd: dir,
    // A home of its own: the person's Codex configuration is never read.
    env: { PATH: process.env.PATH ?? "", CODEX_HOME: dir, FAKE_LOG: join(dir, "log.jsonl"), FAKE_BYTES: "20000000", ...env },
    permissionMode: "ask",
    instruction: "INSTRUCTION OF THE RESUMED THREAD",
    resume: "long-thread",
  });
  sessions.push(s);
  return s;
}
const asked = () =>
  readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { pid: number; method: string; excludeTurns?: boolean; developerInstructions?: string });

it("resumes a long thread without its turns, at every «riprendi»", async () => {
  // Twice, as two attempts at taking the chat up: before 26 Nov 2026 each one read the 20 MB
  // answer, failed the channel and killed its process, and the next did the same.
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = session();
    await s.start();
    expect(s.threadId).toBe("long-thread");
    expect(s.replaced).toBeUndefined();
    expect(s.closed).toBe(false);
  }
  const resumes = asked().filter((entry) => entry.method === "thread/resume");
  expect(resumes).toHaveLength(2);
  expect(resumes.every((entry) => entry.excludeTurns === true)).toBe(true);
}, 30_000);

it("leaves an oversized resume answer for a fresh thread on the same process when the core agrees", async () => {
  // A CLI that ignores excludeTurns: the whole thread comes back, over the limit.
  const s = session({ FAKE_IGNORE_EXCLUDE: "1" });
  const told: ProviderFrameTooLarge[] = [];
  await s.start((unreadable) => {
    told.push(unreadable);
    return "INSTRUCTION OF A FRESH THREAD";
  });
  expect(s.threadId).toBe("fresh-thread");
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ method: "thread/resume", kind: "response", limit: MAX_FRAME_BYTES });
  expect(told[0]!.bytes).toBeGreaterThan(20_000_000);
  expect(s.replaced).toEqual({ threadId: "long-thread", method: "thread/resume", bytes: told[0]!.bytes, limit: MAX_FRAME_BYTES });
  const log = asked();
  const resume = log.find((entry) => entry.method === "thread/resume")!;
  const start = log.find((entry) => entry.method === "thread/start")!;
  // The same process read past the line and started the fresh thread with the new instruction.
  expect(start.pid).toBe(resume.pid);
  expect(start.developerInstructions).toBe("INSTRUCTION OF A FRESH THREAD");
  expect(s.closed).toBe(false);
}, 30_000);

it("without the core's word the oversized resume fails with its typed error, and nothing replaces it", async () => {
  const s = session({ FAKE_IGNORE_EXCLUDE: "1" });
  await expect(s.start(() => undefined)).rejects.toBeInstanceOf(ProviderFrameTooLarge);
  expect(asked().some((entry) => entry.method === "thread/start")).toBe(false);
  // The channel lived through it: the session can still be asked, and closed in order.
  expect(s.closed).toBe(false);
  expect(await s.request("ping", {})).toEqual({});
}, 30_000);

it("never replaces a resume refused for any other reason", async () => {
  const s = session({ FAKE_RESUME_ERROR: "1" });
  let asks = 0;
  await expect(s.start(() => { asks++; return "NEVER"; })).rejects.toBeInstanceOf(RpcRequestError);
  expect(asks).toBe(0);
  expect(asked().some((entry) => entry.method === "thread/start")).toBe(false);
});

it("leaves a thread Codex no longer has for a fresh one on the same process when the core agrees (`lost`)", async () => {
  // codex-cli 0.177.1's answer to a thread/resume of a thread it has not (13 Dec 2026).
  const s = session({ FAKE_RESUME_ERROR: "1" });
  const told: SessionLostDetail[] = [];
  let legacy = 0;
  await s.start(
    () => {
      legacy++;
      return "NEVER";
    },
    (detail) => {
      told.push(detail);
      return "INSTRUCTION OF A FRESH THREAD";
    },
  );
  expect(legacy).toBe(0);
  expect(told).toEqual([{ reason: "not_found", method: "thread/resume", said: "no rollout found for thread id long-thread" }]);
  expect(s.threadId).toBe("fresh-thread");
  expect(s.replaced).toEqual({ threadId: "long-thread", method: "thread/resume" });
  const log = asked();
  const resume = log.find((entry) => entry.method === "thread/resume")!;
  const start = log.find((entry) => entry.method === "thread/start")!;
  expect(start.pid).toBe(resume.pid);
  expect(start.developerInstructions).toBe("INSTRUCTION OF A FRESH THREAD");
});

it("hands an oversized resume answer to `lost` as frame_too_large, ahead of the older word", async () => {
  const s = session({ FAKE_IGNORE_EXCLUDE: "1" });
  const told: SessionLostDetail[] = [];
  let legacy = 0;
  await s.start(
    () => {
      legacy++;
      return "NEVER";
    },
    (detail) => {
      told.push(detail);
      return "INSTRUCTION OF A FRESH THREAD";
    },
  );
  expect(legacy).toBe(0);
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ reason: "frame_too_large", method: "thread/resume", limit: MAX_FRAME_BYTES });
  expect(told[0]!.bytes).toBeGreaterThan(20_000_000);
  expect(s.threadId).toBe("fresh-thread");
  expect(s.lost).toEqual(told[0]);
}, 30_000);
