import { useEffect, useLayoutEffect, useRef } from "react";
import type { Client } from "@cadrega/client";
import { visualRef, type SurfaceContext, type SurfaceOverlay } from "@cadrega/contracts";
import { shell } from "../surfaces/bridge";
import { holdVisualViewer, isAsked, listenForWidgetRequests, widgetViewer } from "./openWidget";
import { viewerGrants } from "../surfaces/viewerGrants";
import { holdChatRevealer } from "./locate";

/** In the shell, «Vai alla chat» asks the window for the chat at the message: its native
 * timeline scrolls to the widget's turn and block (a web one is told by the mailbox). */
const revealInShell = (conversationId: string, item: { id: string; run?: string }) =>
  void shell.request({ action: "conversation.select", conversationId, item }).catch(() => {});
import { WidgetViewerLayer } from "./WidgetViewer";

/**
 * In the native shell the viewer covers the window, so a surface (the Widget tab, a chat's
 * timeline) does not draw it: it hands the request to the overlay surface (`overlay.open` kind
 * `widget`), which draws the same layer over the whole window.
 */
export function useWidgetViewerInOverlay(context?: SurfaceContext) {
  // A detail may have gone back to the grid by the time the grant is revoked.
  // Acknowledge after the hosting page's commit, even without a detail mounted.
  const grants = useRef<ReturnType<typeof viewerGrants> | null>(null);
  useEffect(() => {
    if (!context) return;
    grants.current ??= viewerGrants((surface) => void shell.request({ action: "surface.closed", surface }).catch(() => {}));
    grants.current.drawn(context);
  }, [context]);
  // «Apri» on this page's timeline comes to the viewer (visual/viewer.ts), and so does the
  // documented `cadrega:open-widget` event of this page.
  useEffect(() => holdVisualViewer(), []);
  useEffect(() => listenForWidgetRequests(), []);
  useEffect(() => holdChatRevealer(revealInShell), []);
  useEffect(
    () =>
      widgetViewer.subscribe(() => {
        const request = widgetViewer.get();
        if (!request) return;
        // Send just the selected visual across the wire, never the whole grid.
        // The overlay can draw it while it pages through the filtered list.
        const visual = request.visual ?? request.entries?.find((entry) => isAsked(entry, request))?.visual;
        queueMicrotask(() => widgetViewer.set(null));
        void shell
          .request({
            action: "overlay.open",
            kind: "widget",
            args: {
              conversationId: request.conversationId,
              ...(request.itemId ? { itemId: request.itemId } : {}),
              ...(visual ? { visual } : {}),
              ...(request.list ? { list: request.list } : {}),
              ...(request.owner ? { owner: request.owner } : {}),
            },
          })
          .catch(() => {});
      }),
    [],
  );
}

type WidgetArgs = Extract<SurfaceOverlay, { kind: "widget" }>["args"];

/** The overlay surface's layer: the viewer on the widget named, closed by emptying its cell. */
export function WidgetOverlayLayer({ client, args, live, onOpenChat, onClose }: { client: Client; args: WidgetArgs; live: boolean; onOpenChat: (conversationId: string) => void; onClose: () => void }) {
  const leave = useRef(onClose);
  leave.current = onClose;
  useEffect(() => holdChatRevealer(revealInShell), []);
  useLayoutEffect(() => {
    const visual = visualRef(args.visual);
    widgetViewer.set({
      conversationId: args.conversationId,
      ...(args.itemId ? { itemId: args.itemId } : {}),
      ...(visual ? { visual } : {}),
      list: args.list ?? (args.conversationId ? { conversationId: args.conversationId } : {}),
      ...(args.owner ? { owner: args.owner } : {}),
    });
    const off = widgetViewer.subscribe(() => {
      if (!widgetViewer.get()) leave.current();
    });
    return () => {
      off();
      widgetViewer.set(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Its live page only once the shell gave it a place among the window's eight (`live`).
  return <WidgetViewerLayer client={client} live={live} onOpenChat={onOpenChat} />;
}
