import type { ForkProviderSeed } from "@cadrega/contracts";
import { personEnvironment } from "../../shared/src/person-environment";
import { RpcRequestError } from "./json-rpc";
import { MISTRAL_ERRORS } from "./failure";
import { closeMistralSession, deleteMistralSession, initializeMistral, record, requireMistralAuth, startMistral, string } from "./mistral-protocol";

/** A `mistral-assistant` checkpoint: Vibe's message id (`assistant-<uuid>`), one bounded token. */
const CHECKPOINT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/** The messages of a session in order, as its `session/load` replays them (one id per message). */
export interface MistralEntry {
  role: "user" | "assistant";
  id: string;
}

/**
 * Where a fork at the checkpoint cuts: `session/fork` keeps the whole turn its `_meta.messageId`
 * opens, and that id must be a USER entry's (an assistant id is refused: «Cannot find user entry»).
 * So the cut is the last user entry before the checkpoint's assistant message; none when that turn
 * is the session's newest (the whole session is the fork). `users`: the user messages the fork keeps.
 */
export function mistralForkPoint(entries: MistralEntry[], checkpoint: string): { messageId?: string; users: number } {
  let at = -1;
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i]!.role === "assistant" && entries[i]!.id === checkpoint) {
      at = i;
      break;
    }
  if (at < 0) throw new Error("The Mistral Vibe checkpoint no longer exists in the source session");
  let user = -1;
  for (let i = at; i >= 0; i--)
    if (entries[i]!.role === "user") {
      user = i;
      break;
    }
  if (user < 0) throw new Error("Mistral Vibe has no message of the person before this checkpoint: nothing to fork from");
  const users = entries.slice(0, user + 1).filter((entry) => entry.role === "user").length;
  const newest = !entries.slice(at + 1).some((entry) => entry.role === "user");
  return newest ? { users: entries.filter((entry) => entry.role === "user").length } : { messageId: entries[user]!.id, users };
}

/** What the person reads when Vibe refuses the fork, by its code. */
function forkError(error: unknown): Error {
  if (!(error instanceof RpcRequestError)) return error instanceof Error ? error : new Error(String(error));
  if (error.code === MISTRAL_ERRORS.sessionOpenElsewhere)
    return new Error("The Mistral Vibe session of this chat is still open (its turn is running): fork it once the turn has ended.");
  if (error.code === MISTRAL_ERRORS.invalidParams && /^session not found\b/i.test(error.message))
    return new Error("Mistral Vibe no longer has the source session of this chat: it cannot be forked natively.");
  if (error.code === MISTRAL_ERRORS.invalidParams)
    return new Error(`Mistral Vibe refused this fork point. No newer context was copied. (${error.message})`);
  return error;
}

/**
 * A native fork of a Mistral Vibe session at a turn's end (`mistral-assistant`: the turn's last
 * assistant message), on a short-lived `vibe-acp`: no model request, the source untouched. The
 * source is loaded (its replay names its messages), forked at the user entry that opened the
 * checkpoint's turn (`_meta.messageId`, which Vibe reads there and only there), and the copy is
 * loaded back and counted. Both sessions are closed before the process ends, so the chats that
 * resume them never meet -31011.
 */
export async function forkMistral(seed: ForkProviderSeed, cwd: string, env: NodeJS.ProcessEnv = personEnvironment()): Promise<string> {
  if (seed.checkpoint.kind !== "mistral-assistant" || !CHECKPOINT.test(seed.checkpoint.id)) throw new Error("Wrong Mistral Vibe checkpoint kind");
  const source = seed.sourceSessionId;
  const proc = await startMistral(seed.sourceWorkspace, env, { processGroup: true });
  const rpc = proc.rpc;
  const entries: MistralEntry[] = [];
  let reading: string | undefined;
  rpc.onMessage = (message) => {
    // Nothing runs a turn here: any request of Vibe's is refused, not left waiting.
    if (message.id !== undefined && message.method) {
      try {
        rpc.send({ id: message.id, error: { code: -32601, message: `Unsupported client method during a fork: ${message.method}` } });
      } catch {}
      return;
    }
    const p = record(message.params);
    if (message.method !== "session/update" || !reading || p.sessionId !== reading) return;
    const update = record(p.update);
    const role = update.sessionUpdate === "user_message_chunk" ? "user" : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
    const id = string(update.messageId);
    if (!role || !id) return;
    const last = entries.at(-1);
    if (last?.id === id && last.role === role) return;
    if (entries.length < 1_000_000) entries.push({ role, id });
  };
  let forked: string | undefined;
  let verified = false;
  let opened = false;
  try {
    const init = await initializeMistral(rpc);
    if (record(record(init.agentCapabilities).sessionCapabilities).fork === undefined)
      throw new Error("This Mistral Vibe cannot fork sessions natively. Update Mistral Vibe.");
    await requireMistralAuth(rpc);
    reading = source;
    await rpc.request("session/load", { sessionId: source, cwd: seed.sourceWorkspace, mcpServers: [] }, 120_000);
    opened = true;
    reading = undefined;
    const point = mistralForkPoint(entries, seed.checkpoint.id);
    const result = record(
      await rpc.request(
        "session/fork",
        // Vibe reads the cut from `_meta` alone: a top-level messageId is dropped and the whole session copied.
        { sessionId: source, cwd, mcpServers: [], ...(point.messageId ? { _meta: { messageId: point.messageId } } : {}) },
        120_000,
      ),
    );
    forked = string(result.sessionId);
    if (!forked || forked === source) throw new Error("Mistral Vibe did not create an independent session");
    entries.length = 0;
    reading = forked;
    await rpc.request("session/load", { sessionId: forked, cwd, mcpServers: [] }, 120_000);
    reading = undefined;
    const kept = entries.filter((entry) => entry.role === "user").length;
    if (kept !== point.users) throw new Error("The Mistral Vibe fork did not keep exactly the turns up to the selected one");
    verified = true;
    return forked;
  } catch (error) {
    throw forkError(error);
  } finally {
    reading = undefined;
    // A copy that is not the one asked for is not left behind.
    if (forked) await (verified ? closeMistralSession(rpc, forked) : deleteMistralSession(rpc, forked).catch(() => {}));
    if (opened) await closeMistralSession(rpc, source);
    await proc.dispose();
  }
}
