import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { widgetCursor, type VisualRef, type WidgetEntry, type WidgetPage } from "@cadrega/contracts";
import { getLocale, subscribeLocale, t, useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { ChatMark } from "../orchestraChats";
import { VisualBlock } from "../visual/VisualBlock";
import { dayLabel, timeLabel } from "../media/chatMedia";
import { closeWidget, holdVisualViewer, isAsked, listenForWidgetRequests, widgetViewer, type WidgetRequest } from "./openWidget";
import { joinPages, listQuery, stillURL, useAllowedChats, useAssetKey, useStills } from "./widgetData";
import { blockOf, goToMessage } from "./locate";
import { openInCanvas } from "./widgetActions";
import { StillPicture } from "./StillPicture";
import "./widgets.css";

/**
 * The widget viewer, over the gallery or the chat: the widget LIVE and usable at a good size,
 * ← and → through its list, Esc to close. Only the widget in front is live: it is the only
 * visual block mounted, so moving on unmounts it and the gate takes its page away (a heavy
 * page, 3D, is safe to pass through); the others are stills in the strip. A reload control
 * mounts it again. A page that stops answering is the gate's to judge, as in the timeline
 * (visualGate.ts: its thread held 5 s, silent 15 s, a WebGL context lost 2 s): its still
 * comes back with «Questo widget non risponde · Ricarica», and a press loads it again. The
 * page follows the theme as the timeline's do (useVisualTheme, in the window's root and in
 * every surface).
 */
/** Stills either side of the widget in front, in the strip. */
const STRIP = 6;

/** What the strip holds: a few before and after the widget in front, the one in front marked. */
export function viewerWindow(count: number, index: number, around = STRIP) {
  const start = Math.max(0, Math.min(index - around, count - 2 * around - 1));
  const end = Math.min(count, start + 2 * around + 1);
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
}

/** A page's identity, whatever item showed it: the same page shown twice is one page. */
export const pageKey = (visual: VisualRef) => (visual.kind === "board" ? `${visual.artifactId}/${visual.board}` : visual.sha256);

/** The page «Apri» gave, as an entry, while the list is read or when the list does not have it. */
function askedEntry(client: Client, request: WidgetRequest): WidgetEntry | undefined {
  if (!request.visual) return undefined;
  const chat = client.conversations.get().find((c) => c.id === request.conversationId);
  return {
    itemId: request.itemId ?? "",
    conversationId: request.conversationId,
    seq: 0,
    visual: request.visual,
    chat: { title: chat?.title ?? "", provider: chat?.provider ?? "", ...(chat?.bot ? { bot: true } : {}) },
  };
}

/** The layer of the window: drawn while a widget is open. */
export function WidgetViewerLayer({ client, live, onOpenChat, onClose }: { client: Client; live?: boolean; onOpenChat: (conversationId: string) => void; onClose?: () => void }) {
  const request = useCell(widgetViewer);
  useEffect(() => {
    const unlisten = listenForWidgetRequests();
    // «Apri» on this page's timeline comes here (visual/viewer.ts).
    const release = holdVisualViewer();
    return () => {
      unlisten();
      release();
    };
  }, []);
  if (!request) return null;
  return (
    <WidgetViewer
      key={`${request.conversationId}:${request.itemId ?? ""}:${request.visual ? pageKey(request.visual) : ""}:${JSON.stringify(request.list ?? {})}`}
      client={client}
      request={request}
      onOpenChat={onOpenChat}
      {...(live !== undefined ? { live } : {})}
      onClose={() => {
        // Only the viewer of the request in front closes it: a late close of one replaced since
        // must not take the new one away.
        if (widgetViewer.get() !== request) return;
        closeWidget();
        onClose?.();
      }}
    />
  );
}

/**
 * `live`: in the native shell, whether the viewer's live page has its place among the window's
 * live widget pages (timeline/islands.rs `VIEWER_SURFACE`: never more than eight, the viewer's
 * first), as the helper gave it to the overlay's page for this layer; until it has, and once it
 * is taken back, the widget shows as its still. Absent (the web build), the page's own gate
 * decides, where the viewer's block is first (`front`) within the same limit.
 */
/** Subscribes to locale changes with useState/useEffect so tests stubbing React hooks without useSyncExternalStore still run. */
function useViewerLocale() {
  const [, setLocale] = useState(getLocale);
  useEffect(() => {
    setLocale(getLocale());
    return subscribeLocale(setLocale);
  }, []);
}

export function WidgetViewer({ client, request, live, onOpenChat, onClose }: { client: Client; request: WidgetRequest; live?: boolean; onOpenChat: (conversationId: string) => void; onClose: () => void }) {
  useViewerLocale();
  // What the opener holds, or the page «Apri» gave: shown at once, the list read meanwhile.
  const [entries, setEntries] = useState<WidgetEntry[]>(() => request.entries ?? [askedEntry(client, request)].filter((e) => !!e));
  // The cursor of what comes after: the opener's, else read on from the last it gave.
  const [next, setNext] = useState<string | undefined>(() => {
    if (request.next !== undefined || request.done) return request.next;
    const last = request.entries?.at(-1);
    return last ? widgetCursor(last) : undefined;
  });
  const [index, setIndex] = useState(() => Math.max(0, (request.entries ?? []).findIndex((e) => isAsked(e, request))));
  const [missing, setMissing] = useState(false);
  const [reload, setReload] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(900);
  // Mounted: an action that ends after the viewer went (a canvas made late) does nothing to it.
  const mounted = useRef(true);
  // The focus: taken when it opens, kept inside while it shows (Tab, below), given back when it
  // closes to what had it, if that is still in the page.
  useEffect(() => {
    mounted.current = true;
    const before = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
    dialog.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
      if (before && before.isConnected !== false && typeof before.focus === "function") before.focus({ preventScroll: true });
    };
  }, []);
  // The list it moves through, read until the widget asked for is in it.
  useEffect(() => {
    if (request.entries?.some((e) => isAsked(e, request))) return;
    let live = true;
    void (async () => {
      let held: WidgetEntry[] = [];
      let before: string | undefined;
      for (let page = 0; page < 10; page++) {
        const read = await client.request<WidgetPage>(listQuery(request.list ?? { conversationId: request.conversationId }, before, 200));
        if (!live) return;
        held = joinPages(held, read.widgets, false);
        before = read.next;
        const at = held.findIndex((e) => isAsked(e, request));
        if (at >= 0 || before === undefined) {
          if (at >= 0) {
            setEntries(held);
            setNext(before);
            setIndex(at);
          } else if (!request.visual) {
            setEntries(held);
            setNext(before);
            setMissing(true);
          }
          // Not in the list, the page given: it stays, alone.
          return;
        }
      }
      if (!request.visual) setMissing(true);
    })().catch((error) => {
      if (!live) return;
      if (!request.visual) setMissing(true);
      client.error.set(String(error));
    });
    return () => {
      live = false;
    };
  }, [client, request]);
  // More as the end comes near.
  useEffect(() => {
    if (next === undefined || index < entries.length - 3) return;
    let live = true;
    void client
      .request<WidgetPage>(listQuery(request.list ?? { conversationId: request.conversationId }, next, 120))
      .then((read) => {
        if (!live) return;
        setEntries((held) => joinPages(held, read.widgets, false));
        setNext(read.next);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, index, entries.length, next]);
  // A chat deleted, a Bot sent to the Cestino: its widgets go from the viewer too, the one in
  // front with its live page (a page with no chat known, opened by «Apri», stays).
  const chatAllowed = useAllowedChats(client);
  const allowed = (e: WidgetEntry) => !e.conversationId || chatAllowed(e);
  useEffect(() => {
    if (entries.every(allowed)) return;
    const current = entries[index];
    const kept = entries.filter(allowed);
    const at = current ? kept.findIndex((e) => e.itemId === current.itemId && e.conversationId === current.conversationId) : -1;
    setEntries(kept);
    setIndex(at >= 0 ? at : Math.min(index, Math.max(0, kept.length - 1)));
    if (!kept.length) setMissing(true);
    // `allowed` is read from `chatAllowed`, the same predicate until a chat comes, goes or is binned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatAllowed, entries]);
  const entry = entries[index] && allowed(entries[index]!) ? entries[index] : undefined;
  const go = (step: number) => {
    setIndex((i) => Math.max(0, Math.min(entries.length - 1, i + step)));
  };
  // ← → Esc, as the image viewer. A page that has the keys keeps them (its own frame).
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Tab") trap(event);
      else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === "ArrowLeft" && !event.metaKey) {
        event.preventDefault();
        go(-1);
      } else if (event.key === "ArrowRight" && !event.metaKey) {
        event.preventDefault();
        go(1);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  // The room the page has: its own width when there is room, scaled into the stage when not.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setRoom(Math.max(240, element.clientWidth - 48));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Tab stays inside the dialog: past its last control to its first, and back.
  const trap = (event: KeyboardEvent) => {
    const root = dialog.current;
    if (!root) return;
    const controls = [...root.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), iframe, [tabindex]:not([tabindex="-1"])')];
    const active = document.activeElement;
    const first = controls[0],
      last = controls.at(-1);
    if (!first || !last) {
      event.preventDefault();
      root.focus();
    } else if (!root.contains(active) || (event.shiftKey && (active === first || active === root))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const title = entry?.visual.title || t("widgets.defaultTitle");
  return (
    <div ref={dialog} className="wv" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <button type="button" className="wv-backdrop" aria-label={t("common.close")} tabIndex={-1} onClick={onClose} />
      <div className="wv-sheet">
        <header className="wv-bar">
          {entry && (
            <div className="wv-meta">
              <span className="wv-title" title={title}>
                {title}
              </span>
              <span className="wv-chat" title={entry.chat.title}>
                <ChatMark provider={entry.chat.provider} size={14} />
                <span className="wv-chat-title">{entry.chat.title}</span>
                {entry.createdAt && (
                  <span className="wv-when">
                    {dayLabel(entry.createdAt)} · {timeLabel(entry.createdAt)}
                  </span>
                )}
              </span>
            </div>
          )}
          <div className="wv-actions">
            {entries.length > 1 && (
              <span className="wv-count">
                {t("widgets.viewer.position", { current: index + 1, total: `${entries.length}${next !== undefined ? "+" : ""}` })}
              </span>
            )}
            {entry && (
              <>
                {entry.conversationId && (
                  <button
                    type="button"
                    className="wv-action"
                    onClick={() => {
                      onClose();
                      goToMessage(entry.conversationId, entry.itemId, onOpenChat, blockOf(entry), entry.runId);
                    }}
                  >
                    <Icon name="chatBubble" />
                    {t("widgets.actions.goToChat")}
                  </button>
                )}
                <button type="button" className="wv-action" onClick={() => void openInCanvas(client, entry, request.owner).then((ok) => ok && mounted.current && onClose())}>
                  <Icon name="codexWriting" />
                  {t("widgets.actions.openInCanvas")}
                </button>
                <button type="button" className="wv-icon" aria-label={t("widgets.actions.reload")} title={t("widgets.actions.reload")} onClick={() => setReload((n) => n + 1)}>
                  <Icon name="refresh" />
                </button>
              </>
            )}
            <button type="button" className="wv-icon" aria-label={t("common.close")} title={t("widgets.viewer.closeShortcut")} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div ref={stage} className="wv-stage">
          <button type="button" className="wv-step is-prev" aria-label={t("widgets.viewer.previous")} disabled={index <= 0} onClick={() => go(-1)}>
            <Icon name="left" />
          </button>
          {entry ? (
            <div className="wv-page" style={{ width: Math.min(entry.visual.width, room) }}>
              {/* The only live block of the viewer: another page mounts a new block, the old one goes. */}
              {live === false ? (
                <WaitingStill client={client} entry={entry} />
              ) : (
                <LiveWidget key={`${pageKey(entry.visual)}:${entry.visual.sha256}:${reload}`} client={client} visual={entry.visual} />
              )}
            </div>
          ) : (
            <div className="wv-empty" role="status">{missing ? t("widgets.viewer.unavailable") : t("widgets.viewer.loading")}</div>
          )}
          <button type="button" className="wv-step is-next" aria-label={t("widgets.viewer.next")} disabled={index >= entries.length - 1} onClick={() => go(1)}>
            <Icon name="right" />
          </button>
        </div>
        {entries.length > 1 && (
          <div className="wv-strip" aria-label={t("widgets.viewer.otherWidgets")}>
            {viewerWindow(entries.length, index).map((i) => (
              <StripStill key={`${entries[i]!.conversationId}:${entries[i]!.itemId}`} client={client} entry={entries[i]!} front={i === index} onPick={() => setIndex(i)} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Keep an already-made cover under the live frame until its first paint. */
export function LiveWidget({ client, visual }: { client: Client; visual: VisualRef }) {
  const { posters, height } = useStills(client, { visual }, false);
  return <VisualBlock client={client} visual={visual.posters === posters ? visual : { ...visual, posters, height }} front />;
}

/** The widget in front while its live page waits for a place: its still, at the page's ratio. */
function WaitingStill({ client, entry }: { client: Client; entry: WidgetEntry }) {
  const t = useT();
  const key = useAssetKey(client);
  const { posters, height } = useStills(client, entry, false);
  const dark = stillURL(client, key, entry, posters.dark),
    light = stillURL(client, key, entry, posters.light);
  const h = height ?? entry.visual.height ?? Math.round(entry.visual.width * 0.6);
  return (
    <figure className="visual-block wv-waiting" aria-label={entry.visual.title || t("widgets.defaultTitle")} data-waiting-place="">
      <div className="visual-frame" style={{ aspectRatio: `${entry.visual.width} / ${h}` }}>
        {dark || light ? <StillPicture {...(dark ? { dark } : {})} {...(light ? { light } : {})} width={entry.visual.width} /> : <div className="visual-placeholder" role="status">{t("widgets.viewer.loading")}</div>}
      </div>
    </figure>
  );
}

/** A widget beside the one in front: its still, never its page. */
function StripStill({ client, entry, front, onPick }: { client: Client; entry: WidgetEntry; front: boolean; onPick: () => void }) {
  const t = useT();
  const key = useAssetKey(client);
  const { posters } = useStills(client, entry, !front);
  const dark = stillURL(client, key, entry, posters.dark),
    light = stillURL(client, key, entry, posters.light);
  const label = entry.visual.title || t("widgets.defaultTitle");
  return (
    <button type="button" className="wv-thumb" aria-current={front || undefined} aria-label={label} title={label} onClick={onPick}>
      {dark || light ? (
        <StillPicture {...(dark ? { dark } : {})} {...(light ? { light } : {})} width={entry.visual.width} />
      ) : (
        <Icon name="codexWidget" />
      )}
    </button>
  );
}
