import type { ChatLaunch, ReadState } from "./continuity";

/** Accessors shared by the journal and the wire without loading the command schemas. */
export function instanceId(value: {
  provider: string;
  providerInstanceId?: string;
}) {
  return value.providerInstanceId ?? `${value.provider}:default`;
}

export const JOB_ASKER_TITLE_PREFIX = "From the agent of «";

/** A chat's launch, read only when it is its own (`launch.chat` is the chat's id); a copy's is none. */
export function launchOf(c: { id?: unknown; launch?: unknown }): ChatLaunch | undefined {
  const launch = c.launch as Partial<ChatLaunch> | undefined;
  return launch && typeof launch === "object" && typeof launch.id === "string" && typeof c.id === "string" && launch.chat === c.id ? (launch as ChatLaunch) : undefined;
}

/** A stored date, read only when it is a finite number: anything else an archive holds is none, never a throw. */
const dateOf = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/**
 * The pair of a chat's record. A record written before wire 4 has none, and reads as the one-time
 * migration says: no earlier outcome, 0/0; an earlier outcome (an end or a Bot's preview), 1/0 when the
 * earlier local rule called it unread (that outcome past `readAt`, or no `readAt`), else 1/1. A pure
 * function of the record: a second start and a rebuild of the journal read the same.
 */
export function readStateOf(c: { outcome?: unknown; seen?: unknown; readAt?: unknown; turnEndedAt?: unknown; preview?: unknown; bot?: unknown }): ReadState {
  if (typeof c.outcome === "number" && Number.isSafeInteger(c.outcome) && c.outcome >= 0) {
    const seen = typeof c.seen === "number" && Number.isSafeInteger(c.seen) && c.seen >= 0 ? c.seen : 0;
    return { outcome: c.outcome, seen: Math.min(seen, c.outcome) };
  }
  // A Bot's chat: its tile's rule on the line before wire 4 (crates/sidebar `bot_unread`), its
  // words past `readAt`; a Bot's turn that ended without words never lit it, nor does the upgrade.
  const previewAt = dateOf(c.preview && typeof c.preview === "object" ? (c.preview as { at?: unknown }).at : undefined);
  const readAt = dateOf(c.readAt);
  if (c.bot) {
    const at = previewAt;
    if (!(at !== undefined && at > 0)) return { outcome: 0, seen: 0 };
    return { outcome: 1, seen: at > (readAt ?? 0) ? 0 : 1 };
  }
  const last = Math.max(dateOf(c.turnEndedAt) ?? 0, previewAt ?? 0);
  if (!(last > 0)) return { outcome: 0, seen: 0 };
  return { outcome: 1, seen: readAt === undefined || last > readAt ? 0 : 1 };
}
