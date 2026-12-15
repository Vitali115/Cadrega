import { useEffect, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { useCell } from "../ui";
import { panelSaid } from "../remoteWindow";

/**
 * What the tab pages of a chat of another Computer have in common inside this window (contract
 * T1: the Subagenti tab, and the Riepilogo's popover where it applies), besides the shell's own
 * hooks: the chat they follow, and the room their words take.
 */

/**
 * The window's look on a page of another Computer: this Mac's theme and style as the shell says
 * them, with Cadrega's own appearance otherwise; nothing read from that Computer's settings (the
 * product line: theme, style and zoom stay this Mac's on the other Computer's chats). The Media
 * view's, the Subagenti tab's, the browser viewer's and the Riepilogo's popover's; the composer
 * page's is the same (windowLook.ts).
 */
export { useWindowLook } from "./windowLook";

/**
 * Follows the chat for its subagents and lanes only (`Client.followLanes`): no page of its
 * timeline is read (the window's native timeline draws it). Parked, it follows none, as a parked
 * tab polls nothing; shown again, it follows the chat again.
 */
export function useFollowedLanes(client: Client, chat: string, visible: boolean) {
  useEffect(() => {
    if (!chat) return;
    if (visible) void client.followLanes(chat).catch((error) => client.error.set(String(error)));
    else void client.transport.watch?.("");
  }, [client, chat, visible]);
}

/**
 * The page's own column (surfaces.css `.remote-tab-page`): first, in its own room, what the page
 * says of its last gesture that was not sent (remoteWindow.ts `PANEL_STALE`); below it the body,
 * in flow, so nothing lies over the words.
 */
export function RemoteTabPage({ children }: { children?: ReactNode }) {
  const said = useCell(panelSaid);
  return (
    <div className="remote-tab-page">
      {said && (
        <div className="tool-view-empty remote-tab-said" role="status" data-remote-said="">
          {said}
        </div>
      )}
      {children}
    </div>
  );
}
