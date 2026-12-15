import type { Client } from "@cadrega/client";
import { approvalSubject, type OrchestraTreeState } from "@cadrega/contracts";
import { allowMore, moreChats } from "../orchestraChats";
import { allowMoreBudget, moreBudget } from "../orchestraSpend";
import { sidebarStore } from "../sidebarState";
import type { NotchActions } from "./bind";

/**
 * What the island's buttons do, through the same calls the rest of the window
 * makes: `approval.resolve` as the pill and the chat's card, «Concedi» as
 * Orchestra's rows (orchestraSpend.tsx, orchestraChats.tsx), `voice.stop` as
 * the composer, a reminder taken or put off as the sidebar's menus (sidebarState.ts). The window gives what only it can do: open a chat, open
 * Settings, and its own call.
 */
export function notchActions(
  client: Client,
  own: Pick<NotchActions, "open" | "openProviders"> & Partial<Pick<NotchActions, "ownCall">>,
): NotchActions {
  const tree = async (id: string) => {
    try {
      return (await client.request<{ tree?: OrchestraTreeState }>({ method: "orchestra.chats", conversationId: id })).tree;
    } catch {
      return undefined;
    }
  };
  return {
    ...own,
    deliver: (conversationId, resume, since) => {
      const current = client.conversations.get().find(c => c.id === conversationId);
      if (!current?.orchestraHeld || String(current.orchestraHeld.since) !== since || (current.orchestraHeld.reason === "paused") !== resume) return;
      const command = resume ? { method: "orchestra.resume" as const, conversationId }
        : { method: "orchestra.deliver" as const, conversationId, turnId: current.lastTurnId };
      void client.request(command).catch(error => client.error.set(String(error)));
    },
    resolve: (id, allow, optionId) =>
      void client.request({ method: "approval.resolve", ...approvalSubject(client.approvals.get(), id), id, allow, ...(optionId ? { optionId } : {}) }).catch((error) => client.error.set(String(error))),
    more: async (root, what) => {
      const t = await tree(root.id);
      if (what === "budget") return moreBudget(t, root);
      return t ? moreChats(t) : null;
    },
    allowMore: (root, what, amount) => void (what === "budget" ? allowMoreBudget(client, root.id, amount) : allowMore(client, root.id, amount)),
    stopVoice: (id) => void client.request({ method: "voice.stop", conversationId: id }).catch((error) => client.error.set(String(error))),
    // The sidebar's own ops, applied in this page at once and sent (docs/sidebar.md «Per dopo»).
    takeLater: (id) => sidebarStore(client).takeLater(id),
    remind: (id, until) => sidebarStore(client).remind(id, until),
  };
}
