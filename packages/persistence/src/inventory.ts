import { instanceId } from "../../contracts/src/chat-record";
import type { Conversation, Session, Turn } from "@cadrega/contracts";

export type InventoryCursor = { value: import("node:sqlite").SQLInputValue; text: boolean; rowid: string };
export type InventoryPage = { conversations: Conversation[]; nextKey?: InventoryCursor | string };

export const RECENT_CONVERSATIONS = 1000;

/** Page by immutable id: recovering or relocating a chat cannot move it across the cursor. */
export async function* inventory(storage: {
  inventoryPage(cursor: {after?: InventoryCursor | string}): InventoryPage | Promise<InventoryPage>;
}) {
  let after: InventoryCursor | string | undefined;
  for (;;) {
    const page = await storage.inventoryPage({after});
    yield* page.conversations;
    if (page.nextKey === undefined) return;
    after = page.nextKey;
  }
}

export type StartupSummary = {
  last?: Pick<Turn, "id" | "startedAt" | "status" | "selection" | "sessionBindingId" | "workspace">;
  ran?: string;
  ranFor?: string;
  session?: Pick<Session, "bindingId">;
};
// Indexed by position, never by decoded chat id (two physical rows can share one).
export type StartupInventoryPage = InventoryPage & { startup: (StartupSummary | null)[] };
export const STARTUP_TURNS = 20;

/** sameInstance without the account schemas. The individual read supplies its
 * diagnostic wrapper to identify a malformed selection at the original position. */
export function startupModel(
  recent: Turn[],
  last: Turn,
  read: <T>(index: number, use: () => T) => T = (_, use) => use(),
) {
  for (let i = recent.length - 1; i >= 0; i--) {
    const t = recent[i]!;
    if (read(i, () => t.effectiveModel && t.selection.provider === last.selection.provider &&
      instanceId(t.selection) === instanceId(last.selection)))
      return { ran: t.effectiveModel!, ranFor: read(i, () => t.selection.model) };
  }
  return {};
}

export async function* startupInventory(storage: {
  inventoryPage(cursor: { after?: InventoryCursor | string }): Promise<InventoryPage>;
  startupInventoryPage?(cursor: { after?: InventoryCursor | string }): Promise<StartupInventoryPage>;
}) {
  let after: InventoryCursor | string | undefined;
  for (;;) {
    let batch: StartupInventoryPage | undefined;
    if (storage.startupInventoryPage) {
      try { batch = await storage.startupInventoryPage({ after }); }
      catch { /* Retry through the original reads, including mandatory inventory errors. */ }
    }
    const page: InventoryPage = batch ?? await storage.inventoryPage({ after });
    for (const [i, stored] of page.conversations.entries())
      yield { stored, summary: batch?.startup[i] };
    if (page.nextKey === undefined) return;
    after = page.nextKey;
  }
}
