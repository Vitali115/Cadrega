import type { Client } from "@cadrega/client";
import { voiceSession } from "../voice/session";
import type { NotchActions } from "./bind";

/**
 * The window's own voice session as the island's call: its mute, its speaker,
 * its levels (read every frame by the bars and the orb) and its stop. A call
 * that another window owns is not here: the island shows its phase and can
 * open or end it.
 */
export function ownCall(client: Client): NonNullable<NotchActions["ownCall"]> {
  const session = voiceSession(client);
  return (conversationId) => {
    const s = session.state.get();
    if (s.phase === "idle" || s.conversationId !== conversationId) return null;
    // Each acts only while the window's session is still this chat's (review R2b).
    const mine = () => {
      const now = session.state.get();
      return now.phase !== "idle" && now.conversationId === conversationId;
    };
    return {
      data: { muted: s.micMuted, speaker: !s.outMuted, levels: () => session.levels() },
      handlers: {
        onMute: () => mine() && session.toggleMic(),
        onSpeaker: () => mine() && session.toggleOut(),
        onEnd: () => void (mine() && session.stop()),
      },
    };
  };
}

/** Re-reads the island's call whenever the window's own session changes (mute, speaker). */
export function followOwnCall(client: Client, refresh: () => void) {
  return voiceSession(client).state.subscribe(refresh);
}
