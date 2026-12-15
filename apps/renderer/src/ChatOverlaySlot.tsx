import { useEffect, useRef } from "react";
import { Client } from "@cadrega/client";
import { stashStore } from "./stashState";
import {
  chatOccluded,
  panelMoving,
  trackLayout,
  type ChatContext,
  type ChatPlacement,
} from "./chatOverlay";
import { FLOATING, anchoredRight, fitGeometry } from "./floatingGeometry";

/**
 * Where the chat goes over a native page. Nothing is drawn here: this element
 * finds the panel, and the desktop app stacks the view that really draws the chat
 * over its room, the tool under the strip. One of the app's own menus or dialogs
 * over the chat takes the chat away with the page: a native view would paint over them.
 */
export function ChatOverlaySlot({
  client,
  context,
}: {
  client: Client;
  context: ChatContext;
}) {
  const bridge = window.cadregaDesktop?.chat,
    slot = useRef<HTMLDivElement>(null),
    latest = useRef(context);
  latest.current = context;
  const key = JSON.stringify(context);
  useEffect(() => {
    if (!bridge) return;
    let previous = "";
    const place = (value: ChatPlacement) => {
      const next = JSON.stringify(value);
      if (next === previous) return;
      previous = next;
      void bridge.place(value).catch(() => {});
    };
    const frame = slot.current?.closest(".workspace-panel-frame"),
      panel = slot.current?.closest(".workspace-panel");
    // As tall as the chat was last drawn, until the other view says otherwise.
    let chatHeight = 120;
    const offHeight = bridge.on("height", (value) => {
      if (typeof value === "number" && value > 0) chatHeight = value;
      stop.schedule();
    });
    const stop = trackLayout([slot.current, frame], () => {
      const box = frame?.getBoundingClientRect(),
        strip = frame
          ?.querySelector(":scope > .tools-header")
          ?.getBoundingClientRect();
      if (!box) return place({ context: latest.current, slot: null });
      const top = Math.round(strip ? strip.bottom : box.top),
        room = {
          x: Math.max(0, Math.round(box.left)),
          y: Math.max(0, top),
          width: Math.round(box.width),
          height: Math.round(box.bottom) - top,
        },
        geometry = fitGeometry(latest.current.geometry, room),
        width = geometry.minimized ? FLOATING.bubble : geometry.width,
        right = room.x + anchoredRight(geometry.anchor, geometry.width, room),
        bottom = room.y + room.height - FLOATING.margin;
      const shown =
        room.width >= 60 &&
        room.height >= 50 &&
        panel?.classList.contains("is-open") &&
        !panelMoving(panel) &&
        !chatOccluded(
          new DOMRect(
            right - width,
            bottom - chatHeight,
            width,
            chatHeight,
          ),
        );
      place({
        context: latest.current,
        slot: shown
          ? {
              room,
              panel: {
                x: Math.max(0, Math.round(box.left)),
                y: Math.max(0, Math.round(box.top)),
                width: Math.round(box.width),
                height: Math.round(box.height),
              },
            }
          : null,
      });
    });
    return () => {
      offHeight();
      stop();
    };
  }, [bridge, key]);
  // Leaving: the chat comes back to this document, with what the other view did.
  useEffect(
    () => () => {
      void bridge
        ?.place({ slot: null, context: latest.current })
        .catch(() => {});
      void stashStore(client).reload();
    },
    [bridge, client],
  );
  return <div ref={slot} className="chat-overlay-slot" hidden />;
}
