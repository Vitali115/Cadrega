import { Cell } from "@cadrega/client";
import type { CxItem } from "./CxMenu";

/**
 * «Rigenera titolo» (docs/sidebar.md, «Il titolo»): the menus set `retitleRequest`; the request
 * that writes the title lives in retitleRequest.ts, mounted with the rename dialog
 * (RenameDialog.tsx), never in the code a paired Computer's composer page reaches
 * (packages/connect/src/helper-table.test.ts), as for «Rinomina».
 */
export const retitleRequest = new Cell<string | null>(null);
/** The chats whose title is being written now: their item says so and cannot be pressed again. */
export const retitling = new Cell<ReadonlySet<string>>(new Set());

/** The menu's item, right after «Rinomina»: dimmed and saying so while the title is written. */
export function retitleItem(conversationId: string, busy: boolean): CxItem {
  return busy
    ? { key: "retitle", label: "Rigenerazione del titolo…", icon: "refresh", disabled: true }
    : { key: "retitle", label: "Rigenera titolo", icon: "refresh", onSelect: () => retitleRequest.set(conversationId) };
}
