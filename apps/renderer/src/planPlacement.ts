import type { Client } from "@cadrega/client";
import type { PlanPlacement } from "@cadrega/contracts";
import { useCell } from "./ui";
import { appearanceStore } from "./appearance";
import { inOtherWindow } from "./inWindow";
import { workspaceStore } from "./workspaceState";
import { useActivityOpen } from "./activityWindow";

/**
 * Where a turn's plan shows (docs/piano-di-turno.md, «Dove sta il piano»): one choice for every
 * chat, the core's (`Appearance.planPlacement`), so the native timeline, the chat page and the
 * Riepilogo read the same and the plan is never drawn twice.
 *
 * - "chat" (the default): above the live row, in the chat; the Riepilogo has no «Piano».
 * - "panel": in the chat's Riepilogo while that chat's Riepilogo is pinned open; with it closed,
 *   in the chat, so a plan at work is never hidden. It comes back to the Riepilogo when that opens.
 *
 * A page of another Computer inside this window reads none of this Mac's choices: its plan stays
 * in its chat (the native reader draws it there too).
 */
export function planInPanel(placement: PlanPlacement | undefined, pinned: boolean): boolean {
  return placement === "panel" && pinned;
}

const CHAT_ONLY: PlanPlacement = "chat";

/** This Mac's choice; another Computer's page, always the chat. */
export function usePlanPlacement(client: Client): PlanPlacement {
  const other = inOtherWindow();
  const appearance = useCell(appearanceStore(client).state);
  if (other) return CHAT_ONLY;
  return appearance.planPlacement ?? CHAT_ONLY;
}

/** Whether this chat's plan shows in its Riepilogo now (and so not in the chat). */
export function usePlanInPanel(client: Client, conversationId: string | undefined): boolean {
  const placement = usePlanPlacement(client);
  const pinned = useActivityOpen(client, conversationId);
  return planInPanel(placement, pinned);
}

/**
 * The plan's arrow: to the Riepilogo (it opens, pinned, if it was closed, so the plan is seen where
 * it went), or back to the chat (the Riepilogo stays as it is). Saved in the appearance, as the
 * shell's own arrow on the native card saves it.
 */
export function movePlan(client: Client, conversationId: string | undefined, to: PlanPlacement) {
  if (inOtherWindow()) return;
  appearanceStore(client).update({ planPlacement: to });
  if (to !== "panel" || !conversationId) return;
  const store = workspaceStore(client);
  if (!store.activity.get().has(conversationId)) store.setActivity(conversationId, true);
}
