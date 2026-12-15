import { useEffect, useRef, useState } from "react";
import { watchAgentTint } from "./agentTintWatch";
import { Client, httpTransport } from "@cadrega/client";
import { FloatingChat, type FloatingFrame } from "./FloatingChat";
import { TooltipLayer } from "./Tooltip";
import { appearanceStore } from "./appearance";
import { styleStore } from "./styles/store";
import { useVisualTheme } from "./visual/followTheme";
import { messageQueue } from "./queue";
import { stashStore } from "./stashState";
import { NEW_CHAT, workspaceStore } from "./workspaceState";
import { useConversation } from "./ui";
import type { ChatOverlayContext, ChatOverlaySize } from "./chatOverlay";
import { CodePoolProvider } from "./code/CodePoolProvider";
import "./chat-overlay.css";
import { isArtifactsShortcut } from "./artifacts/shortcut";

/** The app's own layers: while one is open the view keeps its room. */
const LAYERS =
  '.menu, [data-cx-menu], [data-popover-keep], [role="dialog"], [role="menu"], [role="listbox"], dialog[open], .runtime-catalog';

/**
 * The whole document of the view stacked over a native page: the floating chat
 * and nothing else. The main window says which conversation it is for, where the
 * chat rests and the room it floats in; this side draws the chat pinned to the
 * view's bottom-right corner and reports, each time it changes, how large the chat
 * is and how far it has moved, so the view can follow it.
 */
export function ChatOverlayApp() {
  return (
    <CodePoolProvider>
      <ChatOverlayView />
    </CodePoolProvider>
  );
}
function ChatOverlayView() {
  const bridge = window.cadregaDesktop!.chat!;
  const [client] = useState(() => new Client(httpTransport()));
  const [context, setContext] = useState<ChatOverlayContext>();
  useVisualTheme(client);
  useEffect(() => {
    document.body.classList.add("chat-overlay");
    void client.refresh();
    void appearanceStore(client).load();
    styleStore(client).load();
    // The sub-agents' marks follow Settings › Providers › Sub-agents in this window.
    const untint = watchAgentTint(client);
    const stop = messageQueue(client).start();
    return () => {
      untint();
      stop();
      client.dispose();
    };
  }, [client]);
  useEffect(() => {
    const off = bridge.on("context", (value) =>
      setContext(value as ChatOverlayContext),
    );
    void bridge.ready();
    return off;
  }, [bridge]);
  const visible = !!context?.visible,
    conversationId = context?.conversationId ?? "";
  // Only this chat's record: another chat's change draws nothing here.
  const conversation = useConversation(client, conversationId);
  // The other view may have changed what this one loaded a while ago.
  useEffect(() => {
    if (!visible) return;
    void stashStore(client).reload();
    void appearanceStore(client).reload();
    void styleStore(client).refresh();
  }, [client, visible]);
  // What opens from this chat (an agent's row) opens in its panel: the main
  // window's, which the core shares with this view.
  useEffect(() => void workspaceStore(client).load(), [client]);
  useEffect(() => workspaceStore(client).follow(conversationId || NEW_CHAT), [client, conversationId]);
  // Hidden, it follows no conversation: nothing streams into a view nobody sees.
  useEffect(() => {
    void client.select(visible ? conversationId : "").catch(() => {});
  }, [client, visible, conversationId]);
  const known = !!conversation;
  useEffect(() => {
    if (visible && conversationId && !known) void client.refresh();
  }, [client, visible, conversationId, known]);
  // The main window's shortcuts, while the keyboard is here.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // ⌥⌘A: Artefatti, in the window (artifacts/shortcut.ts). Before the ⌥ rule below: it is a ⌥ key.
      if (isArtifactsShortcut(event) && !document.querySelector(".runtime-catalog")) {
        event.preventDefault();
        void bridge.emit({ type: "shortcut", key: "a" });
        return;
      }
      if ((!event.metaKey && !event.ctrlKey) || event.altKey) return;
      if (document.querySelector(".runtime-catalog")) return;
      if (event.key === "n" || event.key === "b" || event.key === "k" || event.key === "i") {
        event.preventDefault();
        void bridge.emit({ type: "shortcut", key: event.key });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [bridge]);

  // The view is as large as the chat, and takes the room above and to the left of
  // it only while the pointer is on the chat, one of its menus is open or it
  // moves: a click on the page next to the chat has to reach the page.
  const report = useRef({
    frame: null as FloatingFrame | null,
    inside: false,
    sent: "",
    expanded: false,
    /** Until when a pointer beyond this view's edges is doubted: the view was
     * asked to grow and its new size has not reached this page yet. */
    growing: 0,
    anchor: "right" as ChatOverlaySize["anchor"],
    width: 0,
  });
  const send = () => {
    const r = report.current;
    if (!r.frame) return;
    const value: ChatOverlaySize = {
      anchor: r.anchor,
      width: r.width,
      shown: r.frame.width,
      height: r.frame.height,
      dx: r.frame.dx,
      dy: r.frame.dy,
      expanded: r.inside || r.frame.busy || !!document.querySelector(LAYERS),
    };
    const key = JSON.stringify(value);
    if (key === r.sent) return;
    r.sent = key;
    if (value.expanded && !r.expanded) r.growing = performance.now() + 300;
    r.expanded = value.expanded;
    void bridge.size(value).catch(() => {});
  };
  useEffect(() => {
    if (!visible) return;
    report.current.sent = "";
    const pointer = (event: PointerEvent) => {
      // The view grew around the pointer but this page still has its old size:
      // the pointer seems to be outside it. It is not; wait for the new size.
      if (
        performance.now() < report.current.growing &&
        (event.clientX < 0 ||
          event.clientY < 0 ||
          event.clientX >= innerWidth ||
          event.clientY >= innerHeight)
      )
        return;
      const target = event.target as Element | null,
        next =
          event.type !== "pointerleave" &&
          !!target?.closest?.(`.floating-chat, ${LAYERS}`);
      // A press that began on the chat keeps the room until it is released.
      if (!next && event.buttons) return;
      if (next !== report.current.inside) {
        report.current.inside = next;
        send();
      }
    };
    const mutation = new MutationObserver(() => send());
    mutation.observe(document.body, { childList: true, subtree: true });
    const resized = () => (report.current.growing = 0);
    window.addEventListener("resize", resized);
    document.addEventListener("pointermove", pointer);
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("pointerup", pointer);
    document.documentElement.addEventListener("pointerleave", pointer);
    return () => {
      mutation.disconnect();
      window.removeEventListener("resize", resized);
      document.removeEventListener("pointermove", pointer);
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("pointerup", pointer);
      document.documentElement.removeEventListener("pointerleave", pointer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, visible, conversationId]);
  if (!context || !visible) return null;
  // A conversation this view has not heard of yet: wait rather than offer a new chat.
  if (conversationId && !conversation) return null;
  return (
    <div
      className="chat-overlay-panel"
      style={
        {
          "--chat-window-height": `${context.windowHeight}px`,
        } as React.CSSProperties
      }
    >
      <FloatingChat
        client={client}
        conversation={conversation}
        directory={context.directory}
        projects={context.projects}
        onDirectory={(cwd) => void bridge.emit({ type: "directory", cwd })}
        onNewProject={() => void bridge.emit({ type: "newProject" })}
        onCreated={(id) => bridge.emit({ type: "created", id })}
        geometry={context.geometry}
        onGeometry={(geometry) => {
          report.current.anchor = geometry.anchor;
          report.current.width = geometry.width;
          void bridge.emit({ type: "geometry", geometry });
        }}
        chats={context.chats}
        onSelectChat={(id) => void bridge.emit({ type: "selectChat", id })}
        onSideChat={() => void bridge.emit({ type: "sideChat" })}
        onView={(action) => void bridge.emit({ type: "view", action })}
        overlay={{
          room: context.room,
          onFrame: (frame, geometry) => {
            report.current.frame = frame;
            report.current.anchor = geometry.anchor;
            report.current.width = geometry.width;
            send();
          },
        }}
      />
      <TooltipLayer />
    </div>
  );
}
