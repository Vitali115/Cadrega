import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCell } from "../ui";
import { VisualSlot } from "../visual/VisualBlock";
import { visualGate } from "../visual/visualGate";
import { shell } from "./bridge";
import { useFollowedChat, useShellShortcuts, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import { useWidgetViewerInOverlay } from "../widgets/overlay";
import { useIslandLocate } from "../widgets/locate";
import "./surfaces.css";

/**
 * A web island of the native timeline (`/?surface=island`, docs/shell.md, "The timeline:
 * web islands"): one row's part the list does not draw, alone in a page as wide as the list
 * lays it out (`island.width` in the context). The shell places the page in the list's flow,
 * clips it to the timeline and moves it as the list scrolls; the page never scrolls, and it
 * tells its height for the generation of the width it was laid out at.
 *
 * `visual`: a page an agent showed, the record's VisualSlot as the work log draws it, its gate
 * and its sandboxed frame the chat page's own. The list makes a page live while its turn still
 * runs (islands.rs), so the record may still be running here: the page is then drawn from the
 * core's stream as the agent writes it, as wide as the island (the list gives it the text's
 * width until the page has one of its own), and keeps its frame when the call ends. Nothing
 * here waits for the turn: this page has no `.chat-scroll`, so its gate never sees a stream
 * followed and settles 150 ms after the block is in view.
 */
export function IslandSurface({ conversationId, itemId }: { conversationId: string; itemId: string }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true;
  useSurfaceLook(client, visible, context.theme);
  useFollowedChat(client, conversationId, true);
  useShellShortcuts();
  // «Apri» on the island's page opens the Widget panel's viewer, over the window.
  useWidgetViewerInOverlay();
  const unseen = useUnseen(context.sight);
  useEffect(() => {
    document.body.classList.add("surface-island");
    // The shell pins this page from its own press or key on it (islands.rs `used`): a frame
    // taking the focus here is no evidence of the person (the third review of widget-vivi), and
    // this page never has the window's focus to give back.
    visualGate.judgeFocus = false;
  }, []);
  // The record, once the chat's window has it and the shell has told the island's width (a
  // page being written is laid out at it).
  useCell(client.ids);
  const cell = context.island ? client.items.get(itemId) : undefined;
  const root = useRef<HTMLDivElement>(null);
  // «Vai alla chat» to this widget: the shell scrolled the list here; the page flashes.
  useIslandLocate(conversationId, itemId, root);
  const generation = context.island?.generation ?? 0;
  const [told, setTold] = useState<[number, number] | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    // Nothing to tell until the record is there: an empty page is no height of the island's.
    if (!el || !cell) return;
    const tell = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (told && told[0] === generation && told[1] === height) return;
      setTold([generation, height]);
      void shell.request({ action: "island.size", generation, height }).catch(() => {});
    };
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(el);
    return () => observer.disconnect();
  }, [generation, told, cell]);
  // Once the part shows something (its still decoded, or its live page faded in, as the gate
  // marks it) and that frame is painted, the list stops drawing what stood in for it.
  const shown = useRef(false);
  useEffect(() => {
    const el = root.current;
    if (!el || !cell || shown.current) return;
    const check = () => {
      if (shown.current) return;
      const frame = el.querySelector<HTMLElement>(".visual-frame");
      const still = el.querySelector<HTMLImageElement>(".visual-still");
      const showing = frame?.dataset.live === "ready" || (still ? still.complete && still.naturalWidth > 0 : !!frame);
      // A part that draws nothing (a page that threw) has nothing to wait for either.
      if (!showing && el.childElementCount > 0) return;
      shown.current = true;
      mutations.disconnect();
      el.removeEventListener("load", check, true);
      requestAnimationFrame(() => requestAnimationFrame(() => void shell.request({ action: "island.shown" }).catch(() => {})));
    };
    const mutations = new MutationObserver(check);
    mutations.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-live"] });
    el.addEventListener("load", check, true);
    check();
    return () => {
      mutations.disconnect();
      el.removeEventListener("load", check, true);
    };
  }, [cell]);
  return (
    <div ref={root} className="island" data-unseen={unseen ? "" : undefined} style={context.island ? { width: context.island.width } : undefined}>
      {cell && <VisualSlot client={client} cell={cell} room={context.island?.width} />}
    </div>
  );
}

/**
 * The page not shown (`surface.sight` "near" or "away", or its document hidden): its live frame is
 * hidden (surfaces.css `.island[data-unseen]`) and its still shows in its place, as the gate's
 * «held» does. The sandboxed frame draws in a process of its own, which a hidden page does not stop
 * (the canvas boards did not stop either, docs/shell.md «Pages at rest»): an animated widget went on
 * at 4.5 % of a core, the helper's GPU process at 8 %, for nobody. A frame `visibility: hidden` is
 * not drawn and Chromium throttles it; its document is kept (no removal): a pressed widget keeps its
 * state. Shown again, the still stays under it 200 ms more (visual.css), while it draws again.
 */
export function useUnseen(sight: string | undefined): boolean {
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");
  useEffect(() => {
    const look = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", look);
    // Read again once listening: a change between the first render and now is heard by no listener
    // (the window shown in that moment would leave the island hidden behind its still).
    look();
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  return hidden || sight === "near" || sight === "away";
}
