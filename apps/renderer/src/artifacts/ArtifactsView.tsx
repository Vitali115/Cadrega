import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { artifactReferenceKey, type ArtifactReference, type CanvasArtifactSummary, type Conversation, type Provider, type SpazioPageSummary } from "@cadrega/contracts";
import { formatNumber, intlLocale, t, tPlural, useT } from "../i18n";
import { useCellSelector } from "../ui";
import type { CxItem } from "../CxMenu";
import type { WorkspaceStore } from "../workspaceState";
import { readView, useKeptState, useViewVisit, visitView, writeView } from "../tabView";
import { Gallery } from "../gallery/Gallery";
import type { GalleryAction, GalleryInfo } from "../gallery/types";
import { Confirm } from "../Confirm";
import { ChatMark } from "../orchestraChats";
import { PROVIDER_NAMES } from "../store/parts";
import { openWidget } from "../widgets/openWidget";
import { useAssetKey, useWidgetFreshness, useWidgetPages } from "../widgets/widgetData";
import { prepareWidgetViewer } from "../widgets/useDetailPage";
import { detailHasPlace, scopeMenu, WidgetDetail, widgetCaption, widgetInfo, widgetQuery, widgetReference, WidgetThumb } from "../widgets/WidgetsTab";
import { useAttachOffer } from "./attach";
import { canvasActions, mediaItemActions, pageActions, widgetItemActions, type ArtifactActionContext, type ConfirmAsk } from "./artifactActions";
import { artifactPins, usePins } from "./pins";
import {
  ALL_ARTIFACTS,
  artifactCounts,
  artifactItems,
  chatLookup,
  isAllScope,
  itemProjects,
  itemProviders,
  NONE,
  PagingUntilShown,
  useCanvases,
  useSpazioPages,
  validScope,
  type ArtifactFilter,
  type ArtifactItem,
  type ArtifactScope,
} from "./artifactData";
import { CanvasStackThumb } from "./CanvasStackThumb";
import { PageSheetThumb } from "./PageSheetThumb";
import { PagePreview } from "./PagePreview";
import { CanvasAlbum } from "./CanvasAlbum";
import "../widgets/widgets.css";
import "./artifacts.css";

/**
 * Artefatti (Artefatti v3): every canvas, Spazio page and widget, and the pinned media, the pinned
 * first, then newest, in the gallery (docs/galleria.md). Two places: the whole window beside the
 * sidebar (`global`, as Immagini is), and a tab of a chat's panel (`panel`), whose cards drag onto
 * that chat's composer. A canvas opens as its album in the same gallery (its boards, by page); a
 * page, a widget and a media fly into the detail. Each tile's actions are ONE list per kind
 * (artifactActions.ts): its right-click menu, the toolbar's capsule and «⋯».
 */
export type ArtifactsMode = "global" | "panel";
export interface ArtifactsViewProps {
  client: Client;
  mode: ArtifactsMode;
  /** The chat whose panel holds the tab: «Questa chat», «Allega alla chat», the panel canvases open in. */
  conversationId?: string;
  /** Its view kept under this key (tabView.ts); the global view keeps one of its own. */
  viewKey?: string;
  onOpenChat: (conversationId: string) => void;
  /** «Allega alla chat»: given, it attaches; absent, a composer of this page is asked (panel mode only). */
  onAttach?: (ref: ArtifactReference) => void;
  /** Whether a widget may go live in the detail (WidgetsTab's `live`). */
  live?: boolean;
}

const SEGMENTS = ["all", "canvas", "page", "widget"] as const;
type Segment = (typeof SEGMENTS)[number];
const isSegment = (v: unknown): v is Segment => SEGMENTS.includes(v as Segment);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isString = (v: unknown): v is string => typeof v === "string";
const isChoice = (v: unknown): v is string | null => v === null || typeof v === "string";

const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
let formattersLocale = "";
let dayTime!: Intl.DateTimeFormat;
let timeOnly!: Intl.DateTimeFormat;
function dateFormatters() {
  const locale = intlLocale();
  if (locale !== formattersLocale) {
    formattersLocale = locale;
    dayTime = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    timeOnly = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  }
  return { dayTime, timeOnly };
}
/** «14:32» today, «3 dic, 14:32» before. */
export function shortWhen(at: number, now = Date.now()) {
  if (!at) return "";
  const d = new Date(at),
    n = new Date(now);
  const fmt = dateFormatters();
  return d.toDateString() === n.toDateString() ? fmt.timeOnly.format(at) : fmt.dayTime.format(at);
}
function originLabel(origin: CanvasArtifactSummary["origin"]): string {
  switch (origin) {
    case "created":
      return t("artifacts.origin.created");
    case "imported":
      return t("artifacts.origin.imported");
    case "agent":
      return t("artifacts.origin.agent");
    case "duplicated":
      return t("artifacts.origin.duplicated");
  }
}
/** An environment's name: the provider's, as Settings › Providers says it. */
export const providerName = (provider: string) => PROVIDER_NAMES[provider as Provider] ?? provider;

// ————— References —————

export function canvasReference(canvas: CanvasArtifactSummary): ArtifactReference {
  return { kind: "canvas", id: canvas.id, title: canvas.title || t("artifacts.kind.canvas"), pages: canvas.pages, boards: canvas.boards };
}
export function pageReference(page: SpazioPageSummary): ArtifactReference {
  return { kind: "page", id: page.id, title: page.title || t("artifacts.untitled.page"), ...(page.project ? { project: page.project } : {}), ...(page.color ? { color: page.color } : {}) };
}
export function artifactReference(item: ArtifactItem): ArtifactReference {
  switch (item.kind) {
    case "canvas":
      return canvasReference(item.canvas);
    case "page":
      return pageReference(item.page);
    case "widget":
      return widgetReference(item.entry);
    case "media":
      return item.media;
  }
}

// ————— Captions and info —————

export function artifactCaption(item: ArtifactItem) {
  switch (item.kind) {
    case "widget":
      return item.fromPin ? { primary: item.title, secondary: t("artifacts.view.caption.pinnedWidget") } : widgetCaption(item);
    case "canvas": {
      const c = item.canvas;
      return {
        primary: item.title,
        secondary: t("artifacts.view.caption.canvas", {
          pages: tPlural("artifacts.unit.pagesShort", c.pages),
          boards: tPlural("artifacts.unit.boardsShort", c.boards),
          when: shortWhen(c.updatedAt),
        }),
      };
    }
    case "page": {
      const p = item.page;
      return {
        primary: item.title,
        secondary: t("artifacts.view.caption.page", {
          blocks: tPlural("artifacts.unit.blocks", p.blocks),
          when: shortWhen(p.updatedAt),
        }),
      };
    }
    case "media":
      return { primary: item.title, secondary: t("artifacts.view.caption.media", { when: shortWhen(item.at) }) };
  }
}

export function artifactInfo(item: ArtifactItem): GalleryInfo {
  if (item.kind === "widget") return widgetInfo(item);
  if (item.kind === "media") return { name: item.title, kind: t("artifacts.kind.media"), when: item.at, ...(item.media.mimeType ? { badge: item.media.mimeType.split("/").at(-1)!.toUpperCase() } : {}), rows: [{ label: t("artifacts.info.pinned"), value: shortWhen(item.at) }] };
  if (item.kind === "canvas") {
    const c = item.canvas;
    const origin = originLabel(c.origin);
    return {
      name: item.title,
      kind: t("artifacts.kind.canvas"),
      detail: c.project ? base(c.project) : origin,
      when: c.updatedAt,
      facts: [tPlural("artifacts.unit.pagesShort", c.pages), tPlural("artifacts.unit.boardsShort", c.boards), tPlural("artifacts.unit.notes", c.notes)],
      rows: [
        { label: t("artifacts.info.origin"), value: origin },
        ...(c.project ? [{ label: t("artifacts.info.project"), value: base(c.project) }] : []),
        { label: t("artifacts.info.modified"), value: shortWhen(c.updatedAt) },
        ...(c.createdAt ? [{ label: t("artifacts.info.created"), value: shortWhen(c.createdAt) }] : []),
      ],
    };
  }
  const p = item.page;
  return {
    name: item.title,
    kind: t("artifacts.kind.page"),
    ...(p.project ? { detail: base(p.project) } : {}),
    when: p.updatedAt,
    facts: [tPlural("artifacts.unit.blocks", p.blocks)],
    rows: [
      ...(p.project ? [{ label: t("artifacts.info.project"), value: base(p.project) }] : []),
      ...(p.tags?.length ? [{ label: t("artifacts.info.tags"), value: p.tags.join(" · ") }] : []),
      { label: t("artifacts.info.pageModifiedBy"), value: p.updatedBy.kind === "agent" ? t("artifacts.info.authorAgent") : t("artifacts.info.authorYou") },
      { label: t("artifacts.info.pageModified"), value: shortWhen(p.updatedAt) },
    ],
  };
}

/** The global view's key, so the window's Artefatti comes back as it was left. */
export const GLOBAL_VIEW = "global";

/** `chatLookup` with the facts it reads as one key (in no particular order), for `sameFacts`. */
function chatFacts(conversations: readonly Conversation[]) {
  const key = conversations
    .map((c) => `${c.id}\u0001${c.provider}\u0001${!c.projectless && !c.bot && c.cwd ? c.cwd : ""}`)
    .sort()
    .join("\u0000");
  return { key, lookup: chatLookup(conversations) };
}
const sameFacts = (a: { key: string }, b: { key: string }) => a.key === b.key;

/** Canvas opens the owning panel's collection. Retain the grid preferences but leave
 * any previous album, detail, search and restrictions behind when asking for all. */
export function openCollection(store: WorkspaceStore, segment: "widget" | "canvas") {
  store.showTool("artifacts");
  const { active, tabs } = store.state.get();
  if (!tabs.some((tab) => tab.id === active && tab.type === "artifacts")) return;
  visitView(`artifacts:${active}`, {
    segment, album: null, open: null, top: 0, typed: "",
    scope: ALL_ARTIFACTS, pinned: false, project: null, provider: null,
  });
}

export function ArtifactsView(props: ArtifactsViewProps) {
  const keep = `artifacts:${props.viewKey ?? (props.mode === "global" ? GLOBAL_VIEW : "panel")}`;
  const visit = useViewVisit(keep);
  return <Collection key={visit ?? keep} {...props} keep={keep} />;
}

function Collection(props: ArtifactsViewProps & { keep: string }) {
  const t = useT();
  const { keep } = props;
  // The album open, kept beside the grid's own view (written apart: a filter's change empties the grid's place, this does not).
  const [album, setAlbumState] = useState<string | null>(() => {
    const kept = readView(keep)?.album;
    return typeof kept === "string" ? kept : null;
  });
  const setAlbum = useCallback(
    (id: string | null) => {
      setAlbumState(id);
      writeView(keep, { album: id });
    },
    [keep],
  );
  const attach = useAttachOffer(props.client, { panel: props.mode === "panel", ...(props.conversationId ? { conversationId: props.conversationId } : {}), ...(props.onAttach ? { onAttach: props.onAttach } : {}) });
  // A road that cannot be undone asks first (a canvas's «Elimina», with the canvas app's words).
  const [question, setQuestion] = useState<ConfirmAsk | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className={`wg-view ar-view is-${props.mode}`} data-artifacts-mode={props.mode}>
      <div className="wg-gallery">
        {album ? (
          <CanvasAlbum key={album} client={props.client} canvasId={album} keep={`${keep}:album:${album}`} owner={owner(props)} onBack={() => setAlbum(null)} onAttach={attach} onOpenChat={props.onOpenChat} />
        ) : (
          <ArtifactsGrid {...props} keep={keep} onExplore={setAlbum} onAttach={attach} ask={setQuestion} />
        )}
      </div>
      {question && (
        <Confirm
          title={question.title}
          body={question.body}
          action={busy ? t("artifacts.view.deleting") : question.action}
          busy={busy}
          onCancel={() => setQuestion(null)}
          onConfirm={async () => {
            setBusy(true);
            try {
              await question.onConfirm();
            } catch (error) {
              props.client.error.set(String(error).replace(/^Error: /, ""));
            } finally {
              setBusy(false);
              setQuestion(null);
            }
          }}
        />
      )}
    </div>
  );
}

/**
 * A view kept by an earlier build with a project as its scope (`{ cwd }`, before the Progetto filter):
 * the project goes to the Progetto filter (unless one is chosen there already, which wins) and the
 * scope goes back to every chat. Never both: a project scope would narrow what the filter shows.
 */
export function migrateProjectScope(keep: string) {
  const kept = readView(keep);
  const scope = kept?.scope as { cwd?: unknown; conversationId?: unknown } | undefined;
  if (!scope || typeof scope.cwd !== "string") return;
  const project = typeof kept?.project === "string" ? kept.project : scope.cwd;
  writeView(keep, { scope: ALL_ARTIFACTS, project });
}

/** The chat whose panel a canvas or a page opens in: the tab's own chat; none, whatever is in front. */
const owner = (props: Pick<ArtifactsViewProps, "mode" | "conversationId">) => (props.mode === "panel" ? props.conversationId : undefined);

function ArtifactsGrid({
  client,
  mode,
  conversationId,
  keep,
  onOpenChat,
  onExplore,
  onAttach,
  ask,
  live,
}: ArtifactsViewProps & { keep: string; onExplore: (canvasId: string) => void; onAttach?: (ref: ArtifactReference) => void; ask: (question: ConfirmAsk) => void }) {
  // Before any field is read: a project scope kept by an earlier build becomes the Progetto filter.
  const t = useT();
  useState(() => migrateProjectScope(keep));
  const [segment, setSegment] = useKeptState<Segment>(keep, "segment", "all", isSegment);
  const [typed, setTyped] = useKeptState(keep, "typed", "", isString);
  const [search, setSearch] = useState(typed);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const [scope, setScope] = useKeptState<ArtifactScope>(keep, "scope", ALL_ARTIFACTS, validScope);
  const [pinnedOnly, setPinnedOnly] = useKeptState(keep, "pinned", false, isBool);
  const [boardsInAll, setBoardsInAll] = useKeptState(keep, "boards", false, isBool);
  const [project, setProject] = useKeptState<string | null>(keep, "project", null, isChoice);
  const [provider, setProvider] = useKeptState<string | null>(keep, "provider", null, isChoice);
  const canvases = useCanvases(client);
  const pages = useSpazioPages(client);
  const pins = usePins(client);
  const pinStore = artifactPins(client);
  const assetKey = useAssetKey(client);
  // The chats' providers and projects, the facts the grid groups by: the same lookup (and no new
  // `artifactItems`) while none of them changes, whatever else a chat does.
  const chat = useCellSelector(client.conversations, chatFacts, sameFacts).lookup;
  // A project chosen is asked of the core with the widgets' page (as the Widget panel's scope was).
  const query = useMemo(() => widgetQuery(search, { ...scope, ...(project && project !== NONE ? { cwd: project } : {}) }), [search, scope, project]);
  const fresh = useWidgetFreshness(client);
  const widgets = useWidgetPages(client, query, fresh);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const learned = useCallback((id: string, height: number) => setHeights((h) => (h.get(id) === height ? h : new Map(h).set(id, height))), []);
  const ownChat = mode === "panel" && conversationId && chat(conversationId) ? conversationId : undefined;
  const filter: ArtifactFilter = { segment, search, scope, pinnedOnly, boardsInAll, project, provider };
  const sources = { canvases: canvases ?? [], pages: pages ?? [], widgets: widgets.entries, heights, widgetsDone: widgets.done, pins: pins ?? [], chat };
  const items = useMemo(
    () => artifactItems(sources, filter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvases, pages, widgets.entries, widgets.done, heights, pins, chat, segment, search, scope, pinnedOnly, boardsInAll, project, provider, t],
  );
  // What the two filters offer: what the view holds without them.
  const offered = useMemo(
    () => {
      const all = artifactItems(sources, { ...filter, project: null, provider: null });
      // Each filter its own «none»: «Senza progetto» follows the projects, «Senza chat» the chats.
      const projects = itemProjects(all, chat),
        providers = itemProviders(all, chat);
      return { projects: projects.projects, noProject: projects.none, providers: providers.providers, noChat: providers.none };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvases, pages, widgets.entries, widgets.done, pins, chat, segment, search, scope, pinnedOnly, boardsInAll, t],
  );
  const counts = useMemo(
    () => artifactCounts(sources, { search, scope, pinnedOnly, boardsInAll, project, provider }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvases, pages, widgets.entries, heights, pins, chat, search, scope, pinnedOnly, boardsInAll, project, provider],
  );
  const read = canvases !== null && pages !== null && pins !== null && (!widgets.loading || widgets.entries.length > 0);
  const withWidgets = (segment === "all" || segment === "widget") && !pinnedOnly;
  // A page that shows nothing new (board widgets alone, in «Tutti») asks the next one (PagingUntilShown).
  const paging = useRef(new PagingUntilShown());
  const latestWidgets = useRef(widgets);
  latestWidgets.current = widgets;
  const shownNow = useRef(0);
  shownNow.current = items.length;
  const moreWidgets = useCallback(() => {
    paging.current.ask(latestWidgets.current.entries.length, shownNow.current);
    latestWidgets.current.more();
  }, []);
  useEffect(() => {
    if (paging.current.seen({ entries: widgets.entries.length, shown: items.length, done: widgets.done || !withWidgets })) widgets.more();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widgets.entries.length, widgets.done, items.length, withWidgets]);
  const panelOwner = mode === "panel" ? conversationId : undefined;
  const placed = live ?? detailHasPlace();
  const [reload, setReload] = useState(0);
  // The window-wide viewer on a widget. One known only by its pin (its chat's pages not read here) is
  // opened by its page among its own chat's widgets, shown alone if that list no longer has it.
  const openLive = useCallback(
    (item: Extract<ArtifactItem, { kind: "widget" }>) => {
      const entry = item.entry;
      if (item.fromPin) return openWidget({ conversationId: entry.conversationId, itemId: entry.itemId, visual: entry.visual, list: { conversationId: entry.conversationId }, ...(panelOwner ? { owner: panelOwner } : {}) });
      openWidget({ conversationId: entry.conversationId, itemId: entry.itemId, list: query, entries: widgets.entries, ...(widgets.next !== undefined ? { next: widgets.next } : {}), ...(widgets.done ? { done: true } : {}), ...(panelOwner ? { owner: panelOwner } : {}) });
    },
    [query, widgets.entries, widgets.next, widgets.done, panelOwner],
  );

  const thumb = useCallback(
    (item: ArtifactItem) =>
      item.kind === "canvas" ? (
        <CanvasStackThumb client={client} canvas={item.canvas} />
      ) : item.kind === "page" ? (
        <PageSheetThumb page={item.page} />
      ) : item.kind === "media" ? (
        <MediaPinThumb client={client} media={item.media} />
      ) : (
        <WidgetThumb client={client} entry={item.entry} onHeight={learned} />
      ),
    [client, learned],
  );
  const actions = useCallback(
    (item: ArtifactItem): GalleryAction[] => {
      const ref = artifactReference(item);
      const ctx: ArtifactActionContext = { client, ...(panelOwner ? { owner: panelOwner } : {}), onOpenChat, ...(onAttach ? { onAttach } : {}), pins: pinStore, pinned: item.pinned, onExplore, ask, assetKey };
      switch (item.kind) {
        case "canvas":
          return canvasActions(item.canvas, ref, ctx);
        case "page":
          return pageActions(item.page, ref, ctx);
        case "widget":
          return widgetItemActions(item.entry, ref, ctx);
        case "media":
          return mediaItemActions({ id: item.media.id, name: item.media.name, ...(item.media.mimeType ? { type: item.media.mimeType } : {}), ...(item.media.conversationId ? { conversationId: item.media.conversationId } : {}) }, ref, ctx);
      }
    },
    [client, panelOwner, onOpenChat, onAttach, pinStore, onExplore, ask, assetKey, t],
  );
  const detail = useMemo(
    () => ({
      zoom: false,
      heading: (item: ArtifactItem) => ({ title: item.title }),
      render: (item: ArtifactItem, { settled }: { settled: boolean }) =>
        item.kind === "page" ? (
          <PagePreview client={client} page={item.page} settled={settled} />
        ) : item.kind === "widget" ? (
          <WidgetDetail client={client} entry={item.entry} settled={settled} live={live} reload={reload} onLive={() => openLive(item)} />
        ) : item.kind === "media" ? (
          <MediaPinThumb client={client} media={item.media} large />
        ) : (
          <CanvasStackThumb client={client} canvas={item.canvas} />
        ),
      // What only the opened item does, after its own actions: a widget's reload or its live view.
      actions: (item: ArtifactItem): GalleryAction[] =>
        item.kind !== "widget"
          ? []
          : placed
            ? [{ id: "reload", label: t("artifacts.view.reload"), icon: "refresh", primary: true, onSelect: () => setReload((n) => n + 1) }]
            : [{ id: "live", label: live === false ? t("artifacts.view.openLive") : t("artifacts.view.fullscreen"), icon: "expand", primary: true, onIntent: prepareWidgetViewer, onSelect: () => openLive(item) }],
    }),
    [client, placed, live, reload, openLive, t],
  );
  const drag = useCallback((item: ArtifactItem) => ({ ref: artifactReference(item) }), []);
  // A canvas opens as its album, in this same gallery.
  const onOpenItem = useCallback(
    (item: ArtifactItem) => {
      if (item.kind !== "canvas") return false;
      onExplore(item.canvas.id);
      return true;
    },
    [onExplore],
  );
  const pinned = useCallback((item: ArtifactItem) => item.pinned, []);
  const projectName = project === NONE ? t("artifacts.view.noProject") : project ? base(project) : undefined;
  const providerLabel = provider === NONE ? t("artifacts.view.noChat") : provider ? providerName(provider) : undefined;
  const filtered = !isAllScope(scope) || pinnedOnly || project !== null || provider !== null;
  const marked = filtered || (segment === "all" && boardsInAll);
  const filters: CxItem[] = [
    ...scopeMenu(scope, setScope, ownChat, []),
    { kind: "separator", key: "filters" },
    { key: "pinned", label: t("artifacts.view.pinnedOnly"), icon: "pin", checked: pinnedOnly, onSelect: () => setPinnedOnly(!pinnedOnly) },
    {
      key: "project",
      label: t("artifacts.info.project"),
      icon: "folder",
      trailing: projectName && <span className="cx-item-value">{projectName}</span>,
      ...(project && project !== NONE ? { tip: project } : {}),
      submenu: [
        { key: "all", label: t("artifacts.view.allProjects"), checked: project === null, onSelect: () => setProject(null) },
        ...(offered.projects.length || offered.noProject ? [{ kind: "separator" as const, key: "sep" }] : []),
        ...offered.projects.map(([cwd, name]): CxItem => ({ key: cwd, label: name, tip: cwd, checked: project === cwd, onSelect: () => setProject(cwd) })),
        ...(offered.noProject || project === NONE ? [{ key: NONE, label: t("artifacts.view.noProject"), checked: project === NONE, onSelect: () => setProject(NONE) }] : []),
      ],
    },
    {
      key: "provider",
      label: t("artifacts.view.environment"),
      icon: "laptop",
      trailing: providerLabel && <span className="cx-item-value">{providerLabel}</span>,
      ...(provider && provider !== NONE ? { glyph: <ChatMark provider={provider} size={15} /> } : {}),
      submenu: [
        { key: "all", label: t("artifacts.view.allEnvironments"), checked: provider === null, onSelect: () => setProvider(null) },
        ...(offered.providers.length || offered.noChat ? [{ kind: "separator" as const, key: "sep" }] : []),
        ...offered.providers.map((p): CxItem => ({ key: p, label: providerName(p), glyph: <ChatMark provider={p} size={15} />, checked: provider === p, onSelect: () => setProvider(p) })),
        ...(offered.noChat || provider === NONE ? [{ key: NONE, label: t("artifacts.view.noChat"), checked: provider === NONE, onSelect: () => setProvider(NONE) }] : []),
      ],
    },
    ...(segment === "all" ? [{ kind: "separator" as const, key: "boards-sep" }, { key: "boards", label: t("artifacts.view.showBoardsInAll"), checked: boardsInAll, onSelect: () => setBoardsInAll(!boardsInAll) }] : []),
  ];
  if (marked) {
    filters.push({ kind: "separator", key: "reset-sep" }, {
      key: "reset", label: t("artifacts.view.resetFilters"),
      onSelect: () => {
        setScope(ALL_ARTIFACTS);
        setProject(null);
        setProvider(null);
        setPinnedOnly(false);
        if (segment === "all") setBoardsInAll(false);
      },
    });
  }
  const scopeLabel = isAllScope(scope)
    ? t("artifacts.data.allChats")
    : scope.conversationId && scope.conversationId === ownChat
      ? t("artifacts.view.thisChat")
      : scope.label;
  const label = [t("artifacts.view.filterScope", { scope: scopeLabel }), projectName, providerLabel, pinnedOnly && t("artifacts.view.pinnedOnly")].filter(Boolean).join(" · ");
  const narrowed = !!search.trim() || filtered;
  return (
    <Gallery<ArtifactItem>
      label={t("artifacts.view.title")}
      title={t("artifacts.view.title")}
      keep={keep}
      items={read ? items : null}
      thumb={thumb}
      caption={artifactCaption}
      segments={{
        label: t("artifacts.view.segmentsLabel"),
        menuBelow: 420,
        value: segment,
        onChange: (value) => isSegment(value) && setSegment(value),
        options: [
          { value: "all", label: t("artifacts.view.segment.all"), ...(widgets.done ? { count: counts.all } : {}) },
          { value: "canvas", label: t("artifacts.view.segment.canvas"), count: counts.canvas },
          { value: "page", label: t("artifacts.view.segment.pages"), count: counts.page },
          { value: "widget", label: t("artifacts.view.segment.widget"), ...(widgets.done ? { count: counts.widget } : {}) },
        ],
      }}
      search={{ value: typed, onChange: setTyped, placeholder: t("artifacts.view.searchPlaceholder") }}
      filter={{ label, items: filters, active: marked }}
      actions={actions}
      info={artifactInfo}
      detail={detail}
      drag={drag}
      pinned={pinned}
      onOpenItem={onOpenItem}
      empty={{
        icon: "artifacts",
        title: t("artifacts.view.empty.title"),
        filtered: pinnedOnly ? t("artifacts.view.empty.filteredPinned") : t("artifacts.view.empty.filtered"),
        text: pinnedOnly ? t("artifacts.view.empty.textPinned") : t("artifacts.view.empty.text"),
      }}
      narrowed={narrowed}
      count={(n) => tPlural("artifacts.view.count", n, { count: formatNumber(n) })}
      {...(withWidgets ? { paging: { done: widgets.done, more: moreWidgets, loading: t("artifacts.view.loadingMore") } } : {})}
    />
  );
}

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv)$/i;
/** Whether a pinned media reference points to a video (rendered with `<video>`, not `<img>`). */
export function isVideoMedia(media: Pick<Extract<ArtifactReference, { kind: "media" }>, "name" | "mimeType">) {
  return media.mimeType ? /^video\//i.test(media.mimeType) : VIDEO_EXT.test(media.name);
}

/**
 * A pinned media drawn from its reference: the attachment's picture as the Media tab draws it, or
 * a video player for pinned videos; one whose file is gone says so (it stays pinned until it is
 * unpinned from its menu).
 */
export function MediaPinThumb({ client, media, large }: { client: Client; media: Extract<ArtifactReference, { kind: "media" }>; large?: boolean }) {
  const t = useT();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = client.transport.attachmentURL?.(media.id);
  if (!src || failedSrc === src)
    return (
      <span className="ar-unavailable" role="img" aria-label={t("artifacts.media.unavailableAria", { name: media.name })} data-key={artifactReferenceKey(media)}>
        <span className="ar-unavailable-title">{media.name}</span>
        <span className="ar-unavailable-note">{t("artifacts.media.unavailable")}</span>
      </span>
    );
  if (isVideoMedia(media)) {
    if (large)
      return (
        <video
          className="ar-media-large ar-media-video"
          src={src}
          aria-label={media.name}
          data-media-id={media.id}
          controls
          autoPlay
          loop
          playsInline
          onError={() => setFailedSrc(src)}
        />
      );
    return (
      <span className="ar-video-tile" data-media-id={media.id}>
        <video
          className="ar-media-video"
          src={src}
          muted
          loop
          playsInline
          preload="metadata"
          draggable={false}
          onPointerEnter={(e) => void e.currentTarget.play().catch(() => {})}
          onPointerLeave={(e) => e.currentTarget.pause()}
          onError={() => setFailedSrc(src)}
        />
        <span className="ar-video-play" aria-hidden="true" />
      </span>
    );
  }
  return <img className={large ? "ar-media-large" : undefined} src={src} alt={large ? media.name : ""} data-media-id={media.id} loading={large ? undefined : "lazy"} decoding="async" draggable={false} onError={() => setFailedSrc(src)} />;
}
