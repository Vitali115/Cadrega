import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ActivityKind, BotPulse, Conversation } from "@cadrega/contracts";
import { useCell } from "../ui";
import type { BotAvatarState } from "./BotAvatar3d";

/** A turn that ended shows its outcome this long (Grok Bot: 8 s), then the Bot rests. */
export const SETTLED_MS = 8000;

/** Tools as Grok Bot's activity verbs (`GVe`): what the avatar does while one runs. */
const TOOL: Partial<Record<ActivityKind, BotAvatarState>> = {
  command: "running",
  "file.read": "reading",
  "file.change": "coding",
  search: "searching",
  web: "searching",
  image: "reading",
  agent: "orbit",
  plan: "thinking",
  goal: "thinking",
  compaction: "progress",
  mcp: "working",
  tool: "working",
};

/**
 * What a Bot's avatar shows, Grok Bot's way (`wO`): a running turn shows what
 * it is doing (text streaming, thinking, a tool, a message to another Bot);
 * waiting for the person is "blocked"; a turn that ended in the last 8 s shows
 * its outcome; otherwise the Bot rests.
 */
export function avatarStateOf(c: Conversation | undefined, pulse: BotPulse | undefined, now = Date.now()): BotAvatarState {
  if (!c) return "idle";
  if (c.state === "approval" || pulse?.doing === "approval") return "waiting";
  if (c.runId) {
    if (pulse?.event?.type === "sent" && now - pulse.event.at < 1600) return "sending";
    if (pulse?.event?.type === "received" && now - pulse.event.at < 1200) return "receiving";
    switch (pulse?.doing) {
      case "writing":
        return "streaming";
      case "reasoning":
        return "thinking";
      case "agents":
        return "orbit";
      case "tool":
        return (pulse.tool && Object.hasOwn(TOOL, pulse.tool) && TOOL[pulse.tool]) || "working";
      default:
        return "working";
    }
  }
  const ended = pulse?.event?.type === "ended" ? pulse.event : undefined;
  if (ended && now - ended.at < SETTLED_MS)
    return ended.status === "failed" ? "failed" : ended.status === "interrupted" ? "idle" : "done";
  return "idle";
}

/** The state of one Bot's avatar, following its conversation and its pulses. */
export function useBotAvatarState(client: Client, c: Conversation | undefined): BotAvatarState {
  const pulse = useCell(client.pulses)[c?.id ?? ""];
  const [now, setNow] = useState(Date.now);
  // Moments end on their own: wake when the next one does.
  const event = pulse?.event;
  useEffect(() => {
    if (!event) return;
    const left = Math.max(0, event.at + (event.type === "ended" ? SETTLED_MS : 1600) - Date.now());
    if (!left) return;
    const t = setTimeout(() => setNow(Date.now()), left + 20);
    return () => clearTimeout(t);
  }, [event]);
  return avatarStateOf(c, pulse, Math.max(now, Date.now()));
}
