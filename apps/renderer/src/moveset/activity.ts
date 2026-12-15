import type { Client } from "@cadrega/client";
import { askedChats, type Conversation } from "@cadrega/contracts";
import { sidebarHeld, sidebarStore } from "../sidebarState";
import { movesetActive } from "../sidebarView";

/**
 * The chats the moveset moves between.
 *
 * With the sidebar in Activity, the rows it shows, in their order. With it in
 * Projects, a project's chats are never walked through (each one is a load and a
 * window left behind): from any chat the moves go to the active chats of Activity,
 * Richiede input, In corso, Completate, in that order. None beside it, nothing
 * happens but a little resistance.
 */
export function activeChats(client: Client, conversations: Conversation[]) {
  const approvals = client.approvals.get();
  const attention = new Set(approvals.map((a) => a.conversationId));
  // The chats the sidebar holds among Completate are walked as it shows them.
  return movesetActive(conversations, sidebarStore(client).state.get(), attention, askedChats(approvals), sidebarHeld(client)).map((c) => c.id);
}

/**
 * The chats a swipe walks: the active ones only (Richiede input, In corso,
 * Completate, and the Bots at work), in Activity in the order its rows show them,
 * the Bots first. Past the last one there is nothing: a bounce, never an older
 * chat or a new one. A chat in front that is not one of them stands outside the
 * row: → goes to the first active chat, ← to the last.
 */
export function movesetOrder(client: Client, conversations: Conversation[], selected: string) {
  const active = activeChats(client, conversations);
  let order = active;
  // Activity's rows in their order, when Activity itself is shown: «Per dopo» over it shows other
  // rows, and the moveset never walks those (decision 12): there it walks as from Projects.
  const view = sidebarStore(client).state.get().view;
  if (view.groupBy === "status" && !view.later) {
    const shown: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("#sidebar .sb-thread[data-chat]")) {
      const id = el.dataset.chat!;
      if (el.offsetParent !== null && active.includes(id) && !shown.includes(id)) shown.push(id);
    }
    order = [...active.filter((id) => !shown.includes(id)), ...shown];
  }
  if (order.includes(selected) || !order.length) return order.includes(selected) ? order : [selected];
  return [order[order.length - 1]!, selected, order[0]!];
}
