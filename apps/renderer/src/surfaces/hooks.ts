/**
 * What every surface of the native shell does to stand alone in its page: a client of
 * its own, the look, the workspace on its chat, the keys it leaves to the window and
 * the layers the window must not cover (docs/shell.md, "Surfaces in the renderer").
 */
import { useEffect, useRef, useState } from "react";
import { watchAgentTint } from "../agentTintWatch";
import { Client, httpTransport } from "@cadrega/client";
import { useCell } from "../ui";
import { appearanceStore } from "../appearance";
import { styleStore } from "../styles/store";
import { useVisualTheme } from "../visual/followTheme";
import { messageQueue } from "../queue";
import { photoURL } from "../bots/BotMark";
import { workspaceStore, NEW_CHAT } from "../workspaceState";
import { domOccluded, trackLayout } from "../chatOverlay";
import { botsPlaceRequest, scrollsSideways, shortcutRequest, visibleRect, type Box, type ScrollerRect } from "./protocol";
import { shell, surfaceContext } from "./bridge";
import { setChatOpener } from "../orchestraChats";
import { setCallNav } from "../voice/callNav";

export const useSurfaceContext = () => useCell(surfaceContext);

/** Another chat in front, or the new chat's page for none. */
export const selectChat = (id: string) => void shell.request({ action: "conversation.select", conversationId: id || NEW_CHAT }).catch(() => {});
// A started chat's «open», from the summary or the Subagenti, is the same request.
setChatOpener(selectChat);
// The call's pill in a page of the shell: the call's chat is the shell's to bring forward.
if (shell.present)
  setCallNav({
    openChat: (conversationId) => void shell.request({ action: "call.openChat", conversationId }).catch(() => {}),
  });

/** The surface's own connection to the core, with what the window would start for it. */
export function useSurfaceClient() {
  const [client] = useState(() => new Client(httpTransport()));
  useEffect(() => {
    void client.refresh();
    photoURL.set((id) => client.transport.attachmentURL?.(id));
    const stop = messageQueue(client).start();
    return () => {
      stop();
      client.dispose();
    };
  }, [client]);
  return client;
}

/** The person's appearance and style, read again when the window's theme changes or the surface comes back on screen. */
export function useSurfaceLook(client: Client, visible: boolean, theme: string | undefined) {
  useVisualTheme(client);
  useEffect(() => {
    void appearanceStore(client).load();
    styleStore(client).load();
    // The sub-agents' marks follow Settings › Providers › Sub-agents in this window, once
    // its appearance is being read (not at the client's birth: the page starts as before).
    return watchAgentTint(client);
  }, [client]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    if (!visible) return;
    void appearanceStore(client).reload();
    void styleStore(client).refresh();
  }, [client, visible, theme]);
}

/**
 * The chat a surface follows. Parked, its stream follows none: nothing streams into a
 * page nobody sees, while the timeline it drew stays laid out for the way back. Back on
 * screen, the same chat selected again keeps that window and reads the latest page.
 * A surface opened parked reads its chat once first, so it is ready to be shown.
 * `rereadWhen` (bot-remoto): asked as it comes back on screen; false, the chat already read is
 * followed again without its latest page (which would replace the records the reader has paged in
 * above it), and the page reads it itself once the reader is back at the tail.
 */
export function useFollowedChat(client: Client, conversationId: string, visible: boolean, rereadWhen?: () => boolean) {
  const read = useRef<string | null>(null);
  // The first page, including a genuinely empty one. Subsequent refreshes must
  // leave the mounted transcript and its scroll anchor in place.
  const [first, setFirst] = useState<{ chat: string; state: "ready" | "failed" }>();
  const reread = useRef(rereadWhen);
  reread.current = rereadWhen;
  // One step after the other: a page told it is parked while it still reads its chat
  // would follow none before the chat answered, and the read would never finish.
  const steps = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let stale = false;
    const step = async () => {
      // An in-flight read must finish, but a burst of swipes can supersede
      // several queued shows before it does. Only the last one still matters.
      if (stale) return;
      if (visible && read.current === conversationId && reread.current && !reread.current()) {
        await client.transport.watch?.(conversationId);
        return;
      }
      try {
        if (visible || read.current !== conversationId) {
          await client.select(conversationId);
          if (read.current !== conversationId) setFirst({ chat: conversationId, state: "ready" });
          read.current = conversationId;
        }
      } catch (error) {
        if (read.current !== conversationId) setFirst({ chat: conversationId, state: "failed" });
        throw error;
      } finally {
        if (!stale && !visible && conversationId) await client.transport.watch?.("");
      }
    };
    const run = (steps.current = steps.current.catch(() => {}).then(step));
    run.catch((error) => {
      if (!stale) client.error.set(String(error));
    });
    return () => {
      stale = true;
    };
  }, [client, conversationId, visible]);
  return first?.chat === conversationId ? first.state : "loading";
}

/**
 * The workspace's methods act on the panel of the chat in front: a surface puts its own
 * chat there, as it was saved, once the saved panels are read. Not by focus(), which
 * writes the whole document: ten surfaces doing so, each from its own copy, would undo
 * one another's changes and the shell's. Which chat is in front is the shell's to save.
 */
let scoping = 0;
export async function scopeWorkspace(client: Client, owner: string) {
  const store = workspaceStore(client),
    asked = ++scoping;
  await store.load();
  // A later call while this one waited has the last word.
  if (asked !== scoping || store.scope.get() === owner) return;
  store.scope.set(owner);
  store.state.set(store.panel(owner));
}

const NOT_TEXT = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image"]);
/**
 * The window's shortcuts, to the shell, when the page leaves them (protocol.ts says
 * which). Judged once the page has had the key: a handler mounted after this one still
 * comes first.
 */
export function useShellShortcuts() {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey && !event.altKey) return;
      const field = event.target as HTMLElement | null,
        editing =
          !!field?.isContentEditable ||
          field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLInputElement && !NOT_TEXT.has(field.type));
      // A field with text in it (chromeMotion.ts's `isWriting`).
      const writing =
        field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
          ? field.value !== ""
          : field?.tagName === "SELECT" || (!!field?.isContentEditable && !!field.textContent);
      setTimeout(() => {
        const open = !!document.querySelector(".runtime-catalog, .cx-backdrop, [data-cx-menu]");
        const request = event.metaKey || event.ctrlKey ? shortcutRequest(event, editing) : botsPlaceRequest(event, writing, open);
        if (request) void shell.request(request).catch(() => {});
      });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
}

/** A menu or a dialog of the page is open: the shell draws nothing over the surface meanwhile. */
/**
 * A tab page showing a Browser or Launcher home (tabHome.ts), said to its helper as it changes: the
 * shell's close that replaces such a home by a site is honoured at once only for a page that said so
 * (shell-host.ts `replaceHome`).
 */
export function useHomeReport(atHome: boolean) {
  useEffect(() => shell.home(atHome), [atHome]);
}

/**
 * Whether something of the page's own (a dialog, a menu, a list) would be painted over, to the
 * shell: the notch makes way for it (notch.rs). `detect`: the Settings page and the tabs ask the
 * narrower question the island asks (notch/quiet.ts), since the Settings page is itself a dialog.
 */
export function useOccludedReport(detect: () => boolean = domOccluded) {
  useEffect(() => {
    // Nothing said yet: every new document says its first state, «nothing open» included, so the
    // shell never keeps what a page before it said (review T1; the shell also forgets it, surfaces.rs `Said`).
    let last: boolean | null = null;
    return trackLayout([], () => {
      const now = detect();
      if (now === last) return;
      last = now;
      void shell.request({ action: "occluded", occluded: now }).catch(() => {});
    });
  }, []);
}

const box = (element: Element): ScrollerRect => {
  const r = element.getBoundingClientRect();
  return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
};

/**
 * What floats over the chat (the activity panel), to the shell: the deck of the agents'
 * pages keeps clear of it, as in the web build's window. Sent when it changes.
 */
export function useObstacleReport(selector = "[data-pip-obstacle]") {
  useEffect(() => {
    let sent = "";
    // Each obstacle is watched for its own size too: one that grows or shrinks with nothing
    // the page's watch hears (a style, a font that loads, a picture, text that wraps anew)
    // left the deck where the old size put it, over the panel or far below it.
    const sizes = new ResizeObserver(() => stop.schedule());
    let watched: Element[] = [];
    const stop = trackLayout([], () => {
      const all = [...document.querySelectorAll(selector)];
      if (all.length !== watched.length || all.some((e, i) => e !== watched[i])) {
        for (const e of watched) if (!all.includes(e)) sizes.unobserve(e);
        // Its border box, the rect reported: a padding or a border that changes counts too.
        for (const e of all) if (!watched.includes(e)) sizes.observe(e, { box: "border-box" });
        watched = all;
      }
      // What is laid out but not seen (a chat's footer the composer surface keeps aside) is no obstacle.
      const seen = all.filter((e) => e.checkVisibility?.({ visibilityProperty: true }) ?? true);
      const rects = seen.map(box).filter(([, , w, h]) => w > 0 && h > 0).slice(0, 16),
        key = JSON.stringify(rects);
      if (key === sent) return;
      sent = key;
      void shell.request({ action: "obstacles", rects }).catch(() => {});
    });
    return () => {
      stop();
      sizes.disconnect();
    };
  }, [selector]);
}

/**
 * While the shell floats the chat over a tool, where its composer begins, from the page's
 * bottom: at rest the card shows that much, the composer alone (FloatingChat.tsx). The
 * page is drawn on the card's colour, which the shell paints under it.
 */
export function useFloatingReport(floating: boolean) {
  useEffect(() => {
    document.body.classList.toggle("surface-floating", floating);
    if (!floating) return;
    let sent = -1,
      watched: Element | null = null;
    // The composer grows with what is written: its own size is watched too.
    const resize = new ResizeObserver(() => report());
    const report = () => {
      const foot = document.querySelector(".followup-wrap, .new-agent-wrap");
      if (foot !== watched) {
        if (watched) resize.unobserve(watched);
        if (foot) resize.observe(foot);
        watched = foot;
      }
      if (!foot) return;
      const height = Math.max(0, Math.ceil(innerHeight - foot.getBoundingClientRect().top));
      if (height === sent) return;
      sent = height;
      void shell.request({ action: "composer", height }).catch(() => {});
    };
    const stop = trackLayout([], report);
    return () => {
      stop();
      resize.disconnect();
      document.body.classList.remove("surface-floating");
    };
  }, [floating]);
}

/**
 * What scrolls sideways in the page, to the shell: there a sideways two-finger move is
 * the page's, elsewhere the moveset's. Looked for once the page settles after a change
 * (a scroll, a resize, records arriving), at least a few times a second while it keeps
 * changing, and sent only when it differs.
 */
export function useScrollerReport() {
  useEffect(() => {
    let sent = "[]",
      timer: ReturnType<typeof setTimeout> | undefined,
      since = 0;
    const report = () => {
      timer = undefined;
      since = 0;
      const rects = sidewaysScrollers(),
        key = JSON.stringify(rects);
      if (key === sent) return;
      sent = key;
      void shell.request({ action: "scrollers", rects }).catch(() => {});
    };
    const settle = () => {
      const now = performance.now();
      since ||= now;
      clearTimeout(timer);
      timer = setTimeout(report, now - since > 400 ? 0 : 150);
    };
    const stop = trackLayout([], settle);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
}
/**
 * An island's boxes that scroll up and down, and whether each can go further either way, told
 * as they change (a scroll, a layout): the shell gives two fingers to the island when what is
 * under them can move their way as they begin, else to the list (a page at its end hands the
 * gesture back, as Chromium chains a nested scroller's).
 */
export function useIslandScrollers() {
  useEffect(() => {
    let sent = "[]",
      frame = 0;
    const report = () => {
      frame = 0;
      const list: [number, number, number, number, boolean, boolean][] = [];
      for (const element of document.body.getElementsByTagName("*")) {
        if (!(element instanceof HTMLElement) || element.scrollHeight <= element.clientHeight + 1) continue;
        const style = getComputedStyle(element);
        if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
        const r = element.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        list.push([r.left, r.top, r.width, r.height, element.scrollTop > 0.5, element.scrollTop < element.scrollHeight - element.clientHeight - 0.5]);
        if (list.length >= 32) break;
      }
      const key = JSON.stringify(list);
      if (key === sent) return;
      sent = key;
      void shell.request({ action: "island.scrollers", list }).catch(() => {});
    };
    const soon = () => (frame ||= requestAnimationFrame(report));
    document.addEventListener("scroll", soon, { capture: true, passive: true });
    const resize = new ResizeObserver(soon);
    resize.observe(document.body);
    const mutations = new MutationObserver(soon);
    mutations.observe(document.body, { subtree: true, childList: true, characterData: true });
    soon();
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", soon, { capture: true });
      resize.disconnect();
      mutations.disconnect();
    };
  }, []);
}

/** Every box that can move sideways and shows, cut by what clips it. */
function sidewaysScrollers() {
  const found: ScrollerRect[] = [],
    page: Box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (const element of document.body.getElementsByTagName("*")) {
    // The cheap test first: most boxes are as wide inside as out.
    if (!(element instanceof HTMLElement) || element.scrollWidth <= element.clientWidth + 1) continue;
    const style = getComputedStyle(element);
    if (style.visibility !== "visible" || !scrollsSideways(element.scrollWidth, element.clientWidth, style.overflowX)) continue;
    const clips: Box[] = [page];
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const clip = getComputedStyle(parent);
      if (clip.overflowX !== "visible" || clip.overflowY !== "visible") clips.push(parent.getBoundingClientRect());
    }
    const rect = visibleRect(element.getBoundingClientRect(), clips);
    if (rect) found.push(rect);
  }
  return found;
}
