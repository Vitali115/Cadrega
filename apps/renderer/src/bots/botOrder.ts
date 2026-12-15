import type { Conversation } from "@cadrega/contracts";

/** Said since the person last read it, and not open right now. */
export const unread = (c: Conversation, selected: string) =>
  c.id !== selected && !!c.preview && c.preview.at > (c.readAt ?? 0);

/** The Bots in the order the sidebar shows them: the pinned tiles, then the rows.
 *  Deleted ones live in Settings › Deleted Bots. Apart from BotSidebar.tsx so the
 *  native shell's port (crates/sidebar) can be checked against it without React. */
export function orderedBots(conversations: Conversation[], pinned: string[]) {
  const bots = conversations.filter((c) => c.bot && !c.botDeletedAt);
  const tiles = pinned.toReversed().flatMap((id) => {
    const c = bots.find((c) => c.id === id);
    return c ? [c] : [];
  });
  return { tiles, rows: bots.filter((c) => !pinned.includes(c.id)) };
}
