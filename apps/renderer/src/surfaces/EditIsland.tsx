import { useEffect, useLayoutEffect, useRef } from "react";
import type { Cell, Client } from "@cadrega/client";
import type { Conversation, Item } from "@cadrega/contracts";
import { Composer } from "../Composer";
import { useCell, useConversation } from "../ui";
import { shell } from "./bridge";
import { useFollowedChat, useIslandScrollers, useScrollerReport, useShellShortcuts, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

type Rect = [number, number, number, number];
/** What a Composer opens outside itself: its menus, the catalog, a picker, a picture. */
const PORTALS = ".menu,.runtime-catalog,.modal-backdrop,.attachment-lightbox,.model-picker-layer";

/**
 * A person's message edited in place in the native timeline (`/?surface=island&kind=edit`,
 * docs/shell.md, "The timeline: web islands"): the real Composer, as UserMessage mounts it in
 * the web timeline (`.user-turn.is-editing`, the message's text, files and chats, its own send
 * path, its keyboard and input methods), alone in a page as wide as the row, in a `.leaf` as wide
 * as the column so its container queries are the timeline's. The list pins it where the bubble
 * was; the page tells its height for the generation of its width (`island.size`), where it shows
 * with its menus (`island.box`), and when it closes (`island.closed`: sent, or Escape).
 */
export function EditIsland({ conversationId, itemId }: { conversationId: string; itemId: string }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  useSurfaceLook(client, true, context.theme);
  useFollowedChat(client, conversationId, true);
  useShellShortcuts();
  useIslandScrollers();
  useScrollerReport();
  useEffect(() => {
    document.body.classList.add("surface-island", "surface-island-edit");
  }, []);
  useCell(client.ids);
  const cell = client.items.get(itemId);
  const conversation = useConversation(client, conversationId);
  const width = context.island?.width,
    leaf = context.island?.leaf ?? width;
  return (
    <section className="leaf only-pane island-leaf" style={leaf ? { width: leaf } : undefined}>
      {cell && conversation && width && <Editor client={client} conversation={conversation} cell={cell} width={width} generation={context.island?.generation ?? 0} />}
    </section>
  );
}

function Editor({ client, conversation, cell, width, generation }: { client: Client; conversation: Conversation; cell: Cell<Item>; width: number; generation: number }) {
  const item = useCell(cell);
  const root = useRef<HTMLDivElement>(null);
  // Its height for its generation, as the visual islands tell theirs.
  const told = useRef("");
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const tell = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      const line = `${generation}:${height}`;
      if (line === told.current || height <= 0) return;
      told.current = line;
      void shell.request({ action: "island.size", generation, height }).catch(() => {});
    };
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(el);
    return () => observer.disconnect();
  }, [generation]);
  // Where it shows with what it opened (a menu below it, the catalog): the shell shows the
  // page there and gives it the pointer there.
  const box = useRef("");
  useLayoutEffect(() => {
    const tell = () => {
      const rects = [root.current, ...document.querySelectorAll<HTMLElement>(PORTALS)].filter((e): e is HTMLElement => !!e).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) return;
      const left = Math.min(...rects.map((r) => r.left)),
        top = Math.min(...rects.map((r) => r.top)),
        right = Math.max(...rects.map((r) => r.right)),
        bottom = Math.max(...rects.map((r) => r.bottom));
      const rect: Rect = [left, top, right - left, bottom - top];
      const line = rect.join();
      if (line === box.current) return;
      box.current = line;
      void shell.request({ action: "island.box", rect }).catch(() => {});
    };
    tell();
    const resize = new ResizeObserver(tell);
    if (root.current) resize.observe(root.current);
    const mutations = new MutationObserver(tell);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class"] });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);
  return (
    <div ref={root} className="user-turn is-editing" data-item-id={item.id} style={{ width }}>
      <Composer
        client={client}
        conversation={conversation}
        cwd={conversation.cwd}
        onCreated={async () => {}}
        edit={{
          id: item.id,
          text: item.text,
          files: item.attachments ?? [],
          chats: item.chats,
          artifacts: item.artifacts,
          onClose: (sent?: boolean) => void shell.request({ action: "island.closed", sent: !!sent }).catch(() => {}),
        }}
      />
    </div>
  );
}
