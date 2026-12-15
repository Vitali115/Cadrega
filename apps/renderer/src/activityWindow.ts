import { Cell, type Client } from "@cadrega/client";
import { useCell } from "./ui";
import { inOtherWindow } from "./inWindow";
import { workspaceStore } from "./workspaceState";
import { useRemoteWindow } from "./remoteWindow";

/**
 * Whether a chat's summary is pinned open: each chat its own, closed until opened there (one
 * choice for every chat, as Codex's, opened it everywhere; 2026-11-07). It is the core's, in
 * the chat's panel layout (`activity` in the workspace), so the native shell and every page
 * read the same and none keeps a copy of its own: a change shows here at once, through this
 * page's copy of the workspace, and reaches the others by the core.
 */
export function useActivityOpen(client: Client, conversationId: string | undefined): boolean {
  // A page of another Computer inside this window (contract T1): «pinned» is THIS window's, from
  // this Mac's shell (remoteWindow.ts `summaryPinned`), never that Computer's layout; its workspace
  // is not even opened for it.
  const other = inOtherWindow();
  const window = useRemoteWindow();
  const open = useCell(other ? NONE_PINNED : workspaceStore(client).activity);
  if (other) return !!conversationId && window.summaryPinned(conversationId);
  return !!conversationId && open.has(conversationId);
}
/** A page of another Computer reads no layout of its own: nothing pinned from there. */
const NONE_PINNED = new Cell<ReadonlySet<string>>(new Set());
export function toggleActivityPanel(client: Client, conversationId: string | undefined) {
  // A chat of another Computer is pinned by this window's shell, in its own record: never here.
  if (!conversationId || inOtherWindow()) return;
  const store = workspaceStore(client);
  store.setActivity(conversationId, !store.activity.get().has(conversationId));
}

