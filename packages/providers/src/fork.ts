import { codexBinary } from "./provider-binary";
import { codexArgs, codexEnvironment, verifyCodexIdentity, type CodexLaunch } from "./codex-instance";
import { claudeSdk } from "./claude-sdk";
import type { ForkProviderSeed } from "@cadrega/contracts";
import { claudeProjectName, relocateClaudeFork } from "./claude-project";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { forkMeta } from "./meta-fork";
import { forkGrok } from "./grok-fork";
import { forkOpencode } from "./opencode-fork";
import { forkMistral } from "./mistral-fork";
import { JsonRpcProcess } from "./json-rpc";
import { claudeEnvironment, type ClaudeLaunch } from "./claude-instance";
/**
 * The session's messages as the SDK reads them, up to `uuid`. Once the
 * session compacts again the SDK reads it from its latest compaction on, and
 * an earlier message is no longer in that view: the session is then read as
 * it was at that message, from its own transcript up to that line. The reader
 * is the SDK's, through an in-memory store; nothing is written.
 */
async function claudeSessionAt(sessionId: string, dir: string, uuid: string) {
  const { getSessionMessages } = await claudeSdk();
  const current = await getSessionMessages(sessionId, { dir });
  if (current.some((message) => message.uuid === uuid)) return current;
  if (!/^[a-f0-9-]{36}$/i.test(sessionId))
    throw new Error("Invalid Claude session ID");
  const home = resolve(
    process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
  );
  const file = join(
    home,
    "projects",
    claudeProjectName((await realpath(dir)).normalize("NFC")),
    sessionId + ".jsonl",
  );
  const entries: { type: string; uuid?: string }[] = [];
  let found = false;
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    entries.push(entry);
    if (entry.uuid === uuid) {
      found = true;
      break;
    }
  }
  if (!found) return current;
  return getSessionMessages(sessionId, {
    dir,
    sessionStore: { append: async () => {}, load: async () => entries },
  });
}
/** Runs in a dedicated worker. No model request, transcript injection or mutation of a source session. */
export async function forkNative(
  seed: ForkProviderSeed,
  cwd: string,
  launch?: CodexLaunch,
  claudeLaunch?: ClaudeLaunch,
): Promise<string> {
  if (seed.provider === "antigravity")
    throw new Error("Antigravity ACP forks use bounded Cadrega history and a fresh native session; a native session fork is unavailable.");
  if (seed.provider === "meta") return forkMeta(seed, cwd);
  if (seed.provider === "grok") return forkGrok(seed, cwd);
  if (seed.provider === "opencode") return forkOpencode(seed, cwd);
  if (seed.provider === "mistral") return forkMistral(seed, cwd);
  if (seed.provider === "demo") return crypto.randomUUID();
  if (seed.provider === "claude") {
    const { forkSession, getSessionMessages } = await claudeSdk();
    // This module runs in its own worker: transcript helpers read that worker's
    // environment rather than accepting a per-call config directory.
    if (claudeLaunch) {
      const env = claudeEnvironment(claudeLaunch);
      for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
      Object.assign(process.env, env);
    }
    if (seed.checkpoint.kind !== "claude-assistant")
      throw new Error("Wrong Claude checkpoint kind");
    const source = await claudeSessionAt(
      seed.sourceSessionId,
      seed.sourceWorkspace,
      seed.checkpoint.id,
    );
    const cut = source.findIndex(
      (message) => message.uuid === seed.checkpoint.id,
    );
    if (cut < 0 || source[cut]?.type !== "assistant")
      throw new Error(
        "Claude assistant checkpoint no longer exists in the source transcript",
      );
    const fork = await forkSession(seed.sourceSessionId, {
      dir: seed.sourceWorkspace,
      upToMessageId: seed.checkpoint.id,
    });
    if (fork.sessionId === seed.sourceSessionId)
      throw new Error("Claude did not create an independent session");
    const messages = await getSessionMessages(fork.sessionId, {
      dir: seed.sourceWorkspace,
    });
    if (
      messages.length !== cut + 1 ||
      messages.some(
        (m, i) =>
          m.type !== source[i]?.type ||
          JSON.stringify(m.message) !== JSON.stringify(source[i]?.message),
      )
    )
      throw new Error(
        "Claude fork did not preserve exactly the selected transcript prefix",
      );
    await relocateClaudeFork(fork.sessionId, seed.sourceWorkspace, cwd);
    const relocated = await getSessionMessages(fork.sessionId, { dir: cwd });
    if (
      relocated.length !== messages.length ||
      relocated.some((m, i) => m.uuid !== messages[i]?.uuid)
    )
      throw new Error(
        "Claude fork is not readable in the new worktree namespace",
      );
    // Inherited Cadrega turns keep their original native provenance. Their old UUIDs
    // must never be used as cursors into this UUID-remapped Claude transcript.
    return fork.sessionId;
  }
  if (seed.checkpoint.kind !== "codex-turn")
    throw new Error("Wrong Codex checkpoint kind");
  const rpc = new JsonRpcProcess(
    codexBinary(),
    ["app-server", ...codexArgs(launch)],
    cwd,
    codexEnvironment(launch),
  );
  try {
    await rpc.request("initialize", {
      clientInfo: { name: "cadrega_3_fork", version: "0.1.0" },
    });
    rpc.send({ method: "initialized" });
    await verifyCodexIdentity(rpc, launch);
    // The fork's turns stay out of its answer: with them a long thread's answer is the whole
    // thread on one line (18.8 MB for the Orchestra chat of 2026-11-24, docs/limits.md), and
    // only the newest turn's id is read, from thread/turns/list. A CLI that ignores the field
    // still sends its turns, and no minimum version is checked: the newest is read there first,
    // so a CLI without thread/turns/list still forks.
    const result = await rpc.request("thread/fork", {
      threadId: seed.sourceSessionId,
      lastTurnId: seed.checkpoint.id,
      cwd,
      excludeTurns: true,
    });
    const thread = result.thread;
    if (!thread?.id || thread.id === seed.sourceSessionId)
      throw new Error("Codex did not create an independent thread");
    const last: unknown =
      thread.turns?.at(-1)?.id ??
      (
        await rpc.request("thread/turns/list", {
          threadId: thread.id,
          limit: 1,
          sortDirection: "desc",
          itemsView: "notLoaded",
        })
      )?.data?.[0]?.id;
    if (last !== seed.checkpoint.id)
      throw new Error(
        "Codex did not acknowledge the exact selected turn boundary. Update the CLI.",
      );
    return thread.id;
  } finally {
    await rpc.dispose();
  }
}
