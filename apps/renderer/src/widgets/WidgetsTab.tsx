import { useCallback, useEffect, useMemo, useState } from "react";
import { useKeptState } from "../tabView";
import type { Client } from "@cadrega/client";
import { artifactReferenceKey, widgetKey, type ArtifactReference, type Conversation, type Provider, type WidgetEntry } from "@cadrega/contracts";
import { formatNumber, intlLocale, t, tPlural, useT } from "../i18n";
import { widgetItemActions } from "../artifacts/artifactActions";
import { artifactPins, usePinKeys } from "../artifacts/pins";
import { useAttachOffer } from "../artifacts/attach";
import { widgetWidth } from "../artifactReferences";
import { findConversation, Icon, useCellSelector } from "../ui";
import type { CxItem } from "../CxMenu";
import { ChatMark } from "../orchestraChats";
import { timeLabel } from "../media/chatMedia";
import { PROVIDER_NAMES } from "../store/parts";
import { Gallery } from "../gallery/Gallery";
import type { GalleryAction, GalleryInfo, GalleryItem } from "../gallery/types";
import { prepareWidgetViewer, useDetailPage } from "./useDetailPage";
import { openWidget, type WidgetListQuery } from "./openWidget";
import { stillURL, useAssetKey, useStills, useWidgetFreshness, useWidgetPages } from "./widgetData";
import { blockOf, goToMessage } from "./locate";
import { openInCanvas } from "./widgetActions";
import { StillPicture } from "./StillPicture";
import { LiveWidget, pageKey } from "./WidgetViewer";
import "./widgets.css";

/**
 * The Widget panel (docs/visivi.md, «Il pannello Widget»), beside Media: every widget any chat
 * showed, the person's chats, the started ones and the Bots', newest first, in the gallery
 * (docs/galleria.md) as their stills. A search on the widget's title and its chat's, and a filter
 * by project or this chat. The list comes a page at a time from the core; a widget shown where
 * nothing could take a still gets one made when its tile first mounts. Opened, a widget flies into
 * the detail as its still and, landed, is LIVE there: the same visual block the window-wide viewer
 * mounts, the only one of the panel. The native tab borrows the viewer's place from the
 * shell and returns it while a full-window viewer is open.
 */

/** A widget as the gallery holds it. */
export interface WidgetItem extends GalleryItem {
  entry: WidgetEntry;
}

/** Whose widgets the panel shows: every chat's, this chat's, or a project's. */
export type WidgetScope = { conversationId?: string; cwd?: string; label: string };
export const ALL_CHATS: WidgetScope = {
  get label() {
    return t("widgets.scope.allChats");
  },
};
const validScope = (v: unknown): v is WidgetScope =>
  !!v && typeof v === "object" && typeof (v as WidgetScope).label === "string" && ["conversationId", "cwd"].every((k) => (v as Record<string, unknown>)[k] === undefined || typeof (v as Record<string, unknown>)[k] === "string");
const isAll = (scope: WidgetScope) => !scope.conversationId && scope.cwd === undefined;

/** The gallery's items: newest first as the core gives them, each at its page's size (the still's height where the page has none). */
export function widgetItems(entries: readonly WidgetEntry[], heights: ReadonlyMap<string, number> = new Map()): WidgetItem[] {
  return entries.map((entry) => {
    const id = widgetKey(entry);
    const height = entry.visual.height ?? heights.get(id);
    return {
      id,
      title: entry.visual.title || t("widgets.defaultTitle"),
      width: entry.visual.width,
      ...(height ? { height } : {}),
      ...(entry.createdAt !== undefined ? { createdAt: entry.createdAt } : {}),
      entry,
    };
  });
}

/** What the core is asked: the search typed (once it rests) and the scope. */
export function widgetQuery(search: string, scope: WidgetScope): WidgetListQuery {
  return { ...(search.trim() ? { search } : {}), ...(scope.conversationId ? { conversationId: scope.conversationId } : {}), ...(scope.cwd !== undefined ? { cwd: scope.cwd } : {}) };
}

/** Projects for the filter: the folders of the chats that have one, by name. */
export function widgetProjects(conversations: readonly Conversation[]) {
  const seen = new Map<string, string>();
  for (const c of conversations) if (!c.projectless && !c.bot && c.cwd && !seen.has(c.cwd)) seen.set(c.cwd, c.cwd.split("/").filter(Boolean).at(-1) ?? c.cwd);
  return [...seen].sort((a, b) => a[1].localeCompare(b[1], intlLocale()));
}

const sameProjects = (a: readonly (readonly [string, string])[], b: readonly (readonly [string, string])[]) =>
  a === b || (a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]));

/** The filter button's menu: every chat, this chat (when the tab is a chat's), the projects. */
export function scopeMenu(scope: WidgetScope, setScope: (scope: WidgetScope) => void, ownChat: string | undefined, projects: readonly (readonly [string, string])[]): CxItem[] {
  const allLabel = t("widgets.scope.allChats");
  const thisLabel = t("widgets.scope.thisChat");
  return [
    { label: allLabel, checked: isAll(scope), onSelect: () => setScope({ label: allLabel }) },
    ...(ownChat ? [{ label: thisLabel, checked: scope.conversationId === ownChat, onSelect: () => setScope({ conversationId: ownChat, label: thisLabel }) }] : []),
    ...(projects.length ? [{ kind: "separator" as const, key: "sep" }, { kind: "heading" as const, key: "projects", label: t("widgets.scope.projects") }] : []),
    ...projects.map(([cwd, name]) => ({ key: cwd, label: name, tip: cwd, checked: scope.cwd === cwd, onSelect: () => setScope({ cwd, label: name }) })),
  ];
}

/** What can be done with a widget, in the toolbar's capsule and the tile's menu (the gallery adds «Apri» and «Informazioni»). */
export function widgetActions(entry: WidgetEntry, { client, owner, onOpenChat }: { client: Client; owner?: string; onOpenChat: (conversationId: string) => void }): GalleryAction[] {
  return [
    {
      id: "chat",
      label: t("widgets.actions.goToChat"),
      icon: "chatBubble",
      primary: true,
      disabled: !entry.conversationId,
      onSelect: () => goToMessage(entry.conversationId, entry.itemId, onOpenChat, blockOf(entry), entry.runId),
    },
    { id: "canvas", label: t("widgets.actions.openInCanvas"), icon: "codexWriting", primary: true, onSelect: () => void openInCanvas(client, entry, owner) },
  ];
}

const tagsOf = (chat: WidgetEntry["chat"]) =>
  [chat.bot && t("widgets.tags.bot"), chat.started && t("widgets.tags.started"), chat.archived && t("widgets.tags.archived")].filter((tag): tag is string => !!tag);

/** A widget as an artifact reference (Artefatti v3): who showed it and its page's hash, never its HTML. */
export function widgetReference(entry: WidgetEntry): ArtifactReference {
  const v = entry.visual;
  return {
    kind: "widget",
    conversationId: entry.conversationId,
    itemId: entry.itemId,
    title: v.title || t("widgets.defaultTitle"),
    sha256: v.sha256,
    visualKind: v.kind === "board" ? "board" : "widget",
    ...(v.kind === "board" && v.artifactId ? { artifactId: v.artifactId } : {}),
    ...(v.kind === "board" && v.board ? { board: v.board } : {}),
    ...(entry.runId ? { runId: entry.runId } : {}),
    // At most what a still is made at: a wider one would be refused by the core.
    ...(widgetWidth(v.width) !== undefined ? { width: widgetWidth(v.width)! } : {}),
  };
}
const widgetDrag = (item: WidgetItem) => ({ ref: widgetReference(item.entry) });

/** What the info panel says of a widget. */
export function widgetInfo(item: WidgetItem): GalleryInfo {
  const { entry } = item;
  const v = entry.visual,
    chat = entry.chat;
  const tags = tagsOf(chat);
  return {
    name: v.title || t("widgets.defaultTitle"),
    kind: v.kind === "board" ? t("widgets.info.kindBoard") : t("widgets.info.kindWidget"),
    detail: (
      <span className="wg-info-chat">
        <ChatMark provider={chat.provider} size={13} />
        <span>{chat.title || t("widgets.info.chat")}</span>
      </span>
    ),
    ...(entry.createdAt !== undefined ? { when: entry.createdAt } : {}),
    facts: [item.height ? `${v.width} × ${item.height}` : `${v.width} px`],
    rows: [
      { label: t("widgets.info.chat"), value: chat.title || "—" },
      { label: t("widgets.info.provider"), value: PROVIDER_NAMES[chat.provider as Provider] ?? (chat.provider || "—") },
      ...(tags.length ? [{ label: t("widgets.info.tags"), value: tags.join(" · ") }] : []),
    ],
  };
}

/** The two lines under a tile with «Mostra metadati»: the title; the chat, its tags and the time. */
export function widgetCaption(item: WidgetItem) {
  const chat = item.entry.chat;
  return {
    primary: item.title,
    secondary: (
      <span className="wg-cap" title={chat.title}>
        <ChatMark provider={chat.provider} size={12} />
        <span className="wg-cap-chat">{chat.title}</span>
        {tagsOf(chat).map((tag) => (
          <span key={tag} className="wg-tag">
            {tag}
          </span>
        ))}
        {item.entry.createdAt ? <span className="wg-cap-time">{timeLabel(item.entry.createdAt)}</span> : null}
      </span>
    ),
  };
}

/** Can the detail show its own live page without borrowing the window's viewer? */
export function detailHasPlace() {
  return typeof window === "undefined" || !window.cadregaDesktop?.shell?.query;
}

export function WidgetsTab({ client, owner, onOpenChat, viewKey, live }: { client: Client; owner?: string; onOpenChat: (conversationId: string) => void; viewKey?: string; live?: boolean }) {
  const t = useT();
  // Its view kept by tab (tabView.ts): a page opened again shows the same search, scope, size, place and widget open.
  const keep = viewKey ? `widgets:${viewKey}` : undefined;
  const [typed, setTyped] = useKeptState(keep, "typed", "", (v): v is string => typeof v === "string");
  const [search, setSearch] = useState(typed);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const [scope, setScope] = useKeptState<WidgetScope>(keep, "scope", ALL_CHATS, validScope);
  const query = useMemo(() => widgetQuery(search, scope), [search, scope]);
  const fresh = useWidgetFreshness(client);
  const { entries, loading, done, next, more } = useWidgetPages(client, query, fresh);
  // The projects (by name) and whether the tab's chat is there: drawn again when those move only.
  const projects = useCellSelector(client.conversations, widgetProjects, sameProjects);
  const ownerThere = useCellSelector(client.conversations, (list) => !!findConversation(list, owner));
  const ownChat = owner && ownerThere ? owner : undefined;
  // Heights learned from stills made on first view, for the pages that came with none.
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const learned = useCallback((id: string, height: number) => setHeights((h) => (h.get(id) === height ? h : new Map(h).set(id, height))), []);
  const items = useMemo(() => widgetItems(entries, heights), [entries, heights, t]);
  // «Ricarica»: a new block for the widget in front.
  const [reload, setReload] = useState(0);
  const placed = live ?? detailHasPlace();
  // The window-wide viewer on a widget, moving through what the grid holds (the native shell's live page).
  const openLive = useCallback(
    (entry: WidgetEntry) =>
      openWidget({ conversationId: entry.conversationId, itemId: entry.itemId, list: query, entries, ...(next !== undefined ? { next } : {}), ...(done ? { done } : {}), ...(owner ? { owner } : {}) }),
    [query, entries, next, done, owner],
  );
  const thumb = useCallback((item: WidgetItem) => <WidgetThumb client={client} entry={item.entry} onHeight={learned} />, [client, learned]);
  const pins = artifactPins(client);
  const pinKeys = usePinKeys(client);
  const assetKey = useAssetKey(client);
  // «Allega alla chat»: the composer of the tab's chat (a new chat's when none), in this same page.
  const attach = useAttachOffer(client, { panel: true, ...(owner ? { conversationId: owner } : {}) });
  // ONE list (artifacts/artifactActions.ts): the tile's menu, the capsule, «⋯»; pinned like any artifact.
  const actions = useCallback(
    (item: WidgetItem) =>
      widgetItemActions(item.entry, widgetReference(item.entry), {
        client,
        ...(owner ? { owner } : {}),
        onOpenChat,
        ...(attach ? { onAttach: attach } : {}),
        pins,
        pinned: pinKeys.has(artifactReferenceKey(widgetReference(item.entry))),
        assetKey,
      }),
    [client, owner, onOpenChat, attach, pins, pinKeys, assetKey, t],
  );
  const pinned = useCallback((item: WidgetItem) => pinKeys.has(artifactReferenceKey(widgetReference(item.entry))), [pinKeys]);
  const detail = useMemo(
    () => ({
      zoom: false,
      // Its title over it, «8 di 16» under: what a widget is called says more than when it came.
      heading: (item: WidgetItem) => ({ title: item.title }),
      render: (item: WidgetItem, { settled }: { settled: boolean }) => <WidgetDetail client={client} entry={item.entry} settled={settled} live={live} reload={reload} onLive={() => openLive(item.entry)} />,
      actions: (item: WidgetItem): GalleryAction[] =>
        placed
          ? [{ id: "reload", label: t("widgets.actions.reload"), icon: "refresh", primary: true, onSelect: () => setReload((n) => n + 1) }]
          : [{ id: "live", label: live === false ? t("widgets.actions.openLive") : t("widgets.actions.fullScreen"), icon: "expand", primary: true, onIntent: prepareWidgetViewer, onSelect: () => openLive(item.entry) }],
    }),
    [client, placed, live, reload, openLive, t],
  );
  const narrowed = !!search.trim() || !isAll(scope);
  const scopeLabel = isAll(scope) ? t("widgets.scope.allChats") : scope.conversationId ? t("widgets.scope.thisChat") : scope.label;
  return (
    <div className="wg-view">
      <div className="wg-gallery">
        <Gallery<WidgetItem>
          label={t("widgets.title")}
          title={t("widgets.title")}
          keep={keep}
          // Nothing until the first read: no flash of «nothing here».
          items={loading && !entries.length ? null : items}
          thumb={thumb}
          caption={widgetCaption}
          search={{ value: typed, onChange: setTyped, placeholder: t("widgets.search.placeholder") }}
          // Its tip says the scope in force: the button is an icon.
          filter={{ label: t("widgets.filter.label", { scope: scopeLabel }), items: scopeMenu(scope, setScope, ownChat, projects), active: !isAll(scope) }}
          actions={actions}
          pinned={pinned}
          info={widgetInfo}
          drag={widgetDrag}
          detail={detail}
          empty={{
            icon: "codexWidget",
            title: t("widgets.empty.title"),
            filtered: t("widgets.empty.filtered"),
            text: t("widgets.empty.text"),
          }}
          narrowed={narrowed}
          count={(n) => tPlural("widgets.count", n, { count: formatNumber(n) })}
          paging={{ done, more, loading: t("widgets.paging.loading") }}
        />
      </div>
    </div>
  );
}

/** A tile's picture: the widget's still in the theme's variant, or the cube while there is none. Mounted, it asks for its still (one made on first view for an old widget). */
export function WidgetThumb({ client, entry, onHeight, warm = true }: { client: Client; entry: WidgetEntry; warm?: boolean; onHeight?: (id: string, height: number) => void }) {
  const key = useAssetKey(client);
  const { posters, asked, height } = useStills(client, entry, warm);
  useEffect(() => {
    if (height && !entry.visual.height) onHeight?.(widgetKey(entry), height);
  }, [height, entry, onHeight]);
  const dark = stillURL(client, key, entry, posters.dark),
    light = stillURL(client, key, entry, posters.light);
  return dark || light ? (
    <StillPicture {...(dark ? { dark } : {})} {...(light ? { light } : {})} width={entry.visual.width} />
  ) : (
    <span className="wg-placeholder" data-waiting={!asked || undefined}>
      <Icon name="codexWidget" />
    </span>
  );
}

/**
 * The opened widget in the detail's box (the page's proportions, never larger than its size). On
 * its way in or out its still; landed, its live page: the same visual block the viewer mounts,
 * first of the gate's (`front`), keyed by its page and «Ricarica» so that another widget or a
 * reload mounts a new block and the old one goes. A page that grows taller than its recorded
 * height (the gate sizes its frame as the page tells) scrolls inside the box. A page that stops
 * answering is the gate's to judge: its still comes back with «Questo widget non risponde ·
 * Ricarica». With no place for a live page (`live` false) the still, and «Apri dal vivo».
 */
export function WidgetDetail({ client, entry, settled, live, reload, onLive }: { client: Client; entry: WidgetEntry; settled: boolean; live?: boolean; reload: number; onLive: () => void }) {
  const t = useT();
  const placed = useDetailPage(live !== false);
  if (!settled || (!placed && live !== false))
    return (
      <div className="wg-detail is-still">
        <WidgetThumb client={client} entry={entry} warm={false} />
      </div>
    );
  if (!placed)
    return (
      <div className="wg-detail is-still" data-waiting-place="">
        <WidgetThumb client={client} entry={entry} warm={false} />
        <button type="button" className="wg-live" onClick={onLive}>
          <Icon name="expand" />
          {t("widgets.actions.openLive")}
        </button>
      </div>
    );
  return (
    <div className="wg-detail">
      <LiveWidget key={`${pageKey(entry.visual)}:${entry.visual.sha256}:${reload}`} client={client} visual={entry.visual} />
    </div>
  );
}
