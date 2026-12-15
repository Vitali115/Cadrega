import type { ModelSelection } from "@cadrega/contracts";

/**
 * A realtime voice the native composer asked for (apps/shell composer/host/events.rs
 * `start_voice`, told in the island page's context by notch.rs): the shell's composer has no
 * page of its own to hold a call (its microphone, its WebRTC or its socket), so the island's
 * page does, the window's one page that is always there, and draws the call it then owns.
 * `n` counts the window's asks (each is started once), `at` is the wall clock at the ask (a
 * page made again later does not start an old one).
 */
export interface VoiceStartAsk {
  n: number;
  at: number;
  /** The chat to call on; none: a new chat, in `cwd` or without a project. */
  chat?: string | null;
  cwd?: string | null;
  selection?: ModelSelection | null;
}
/** An ask older than this is the past: the composer has said so by then. */
export const VOICE_ASK_FRESH_MS = 30_000;
let started = 0;

/** Whether an ask is still to start: newer than the last one started here, and not old. Marks it started. */
export function freshVoiceAsk(ask: Pick<VoiceStartAsk, "n" | "at">, now: number) {
  if (ask.n <= started || now - ask.at > VOICE_ASK_FRESH_MS) return false;
  started = ask.n;
  return true;
}
/** For the checks: no ask started yet. */
export const resetVoiceAsks = () => {
  started = 0;
};

/**
 * Starts the call an ask names, as Composer.tsx `startVoice` does: on its chat; with no chat
 * and no folder, on a new chat the core makes in Recents; with a folder, on a chat made there
 * first. The chat it makes comes in front (`select`). Resolves with what went wrong, or null.
 */
export async function startAskedVoice(
  ask: VoiceStartAsk,
  deps: {
    start: (options: { conversationId?: string; selection?: ModelSelection; onConversation?: (id: string) => void }) => Promise<void>;
    create: (cwd: string, selection: ModelSelection | undefined) => Promise<{ id: string }>;
    select: (id: string) => void;
  },
): Promise<string | null> {
  const selection = ask.selection ?? undefined;
  try {
    if (ask.chat) await deps.start({ conversationId: ask.chat, selection });
    else if (!ask.cwd) await deps.start({ selection, onConversation: deps.select });
    else {
      const made = await deps.create(ask.cwd, selection);
      deps.select(made.id);
      await deps.start({ conversationId: made.id, selection });
    }
    return null;
  } catch (error) {
    return String(error).replace(/^Error: /, "");
  }
}
