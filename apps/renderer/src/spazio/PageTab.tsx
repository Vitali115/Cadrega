import { useEffect, useMemo, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, QueuedMessage, SpazioPageSummary } from "@cadrega/contracts";
import { t, useT } from "../i18n";
import { useCell } from "../ui";
import { workspaceStore, type WorkspaceTab } from "../workspaceState";
import { PagesEmpty } from "./PagesEmpty";
import { PagesToolbar } from "./PagesToolbar";
import { PageView } from "./PageView";
import { SpazioCard } from "./SpazioCard";
import { SpIcon, tintClass } from "./SpazioUI";
import { SpMenu, type SpMenuItem } from "./SpMenu";
import { activityLabel, spazioStore } from "./store";
import "./spazio.css";
import "./page.css";

/**
 * A Pagina tab beside a chat (docs/spazio.md): one of Spazio's pages, edited
 * here while the chat's agent works on it, with the chat floating over it in the
 * full view. Without a page, the tab is the pages' home: this chat's, its
 * project's, all of them, and the Cestino.
 */
export function PageTab({ client, tab, conversation }: { client: Client; tab: WorkspaceTab; conversation?: Conversation }) {
  const t = useT();
  const workspace = workspaceStore(client);
  const store = spazioStore(client);
  const pageId = tab.spazio?.pageId;
  useEffect(() => void store.loadPages(), [store]);
  const trail = trails.get(tab.id) ?? [];
  const open = (id: string, title: string) => workspace.setSpazioPage(tab.id, id, title || t("spazio.untitled"));
  const home = () => {
    trails.delete(tab.id);
    workspace.setSpazioPage(tab.id, null, t("spazio.pages.title"));
  };
  const showTag = (tag: string) => {
    homeFilters.set(tab.id, `tag:${tag}`);
    home();
  };
  // A link followed inside the tab is remembered, so the arrow leads back to it.
  const follow = (id: string) => {
    if (pageId) trails.set(tab.id, [...trail, pageId].slice(-30));
    open(id, store.title(id));
  };
  const back = () => {
    const previous = trail.at(-1);
    if (!previous) return home();
    trails.set(tab.id, trail.slice(0, -1));
    open(previous, store.title(previous));
  };
  return (
    <div className="spz-page is-tab">
      {pageId ? (
        <PageView
          key={pageId}
          client={client}
          id={pageId}
          onOpenPage={follow}
          onShowPages={home}
          onShowTag={showTag}
          onBack={back}
          backLabel={trail.length ? t("spazio.page.backTo", { title: store.title(trail.at(-1)!) || t("spazio.untitled") }) : t("spazio.page.allPages")}
          onTitle={(title) => workspace.rename(tab.id, title)}
          onRunPrompt={conversation && !conversation.bot ? (text) => sendPrompt(client, conversation.id, text, pageId) : undefined}
        />
      ) : (
        <PagesHome client={client} conversation={conversation} onOpen={open} filter={homeFilters.get(tab.id) ?? null} onFilter={(f) => homeFilters.set(tab.id, f)} />
      )}
    </div>
  );
}

/** The pages each Pagina tab came through, for its arrow back (kept while the app runs). */
const trails = new Map<string, string[]>();
/** The filter each Pagina tab's home shows, kept while a page is open in it. */
const homeFilters = new Map<string, Filter>();

/**
 * A Prompt block sent to the chat beside its page, with a link back to the page so
 * the agent can read what the prompt points at. A chat at work takes it next, as
 * the composer's queue does.
 */
async function sendPrompt(client: Client, conversationId: string, prompt: string, pageId: string) {
  const c = client.conversations.get().find((x) => x.id === conversationId);
  if (!c || !prompt) return;
  const title = spazioStore(client).title(pageId) || t("spazio.untitled");
  const text = `${prompt}\n\n${t("spazio.prompt.fromPage", { title: title.replace(/[[\]]/g, ""), id: pageId })}`;
  const selection = { provider: c.provider, providerInstanceId: c.providerInstanceId, model: c.model, effort: c.effort ?? "", fast: !!c.fast };
  try {
    if (c.state === "running" || c.state === "approval") {
      const queued = await client.request<QueuedMessage>({ method: "queue.add", id: crypto.randomUUID(), conversationId: c.id, text, selection });
      await client.request({ method: "queue.send", conversationId: c.id, id: queued.id, revision: queued.revision, mode: c.canSteer ? "steer" : "next_turn" });
    } else await client.request({ method: "run.start", conversationId: c.id, text });
  } catch (error) {
    client.error.set(String(error).replace(/^Error: /, ""));
  }
}

/** A tag is a filter too: `tag:<name>`. */
type Filter = "chat" | "project" | "all" | "trash" | `tag:${string}`;
function emptyState(kind: "chat" | "project" | "all" | "trash" | "tag", t: ReturnType<typeof useT>): { title: string; text: string } {
  switch (kind) {
    case "chat":
      return { title: t("spazio.empty.chat.title"), text: t("spazio.empty.chat.text") };
    case "project":
      return { title: t("spazio.empty.project.title"), text: t("spazio.empty.project.text") };
    case "all":
      return { title: t("spazio.empty.all.title"), text: t("spazio.empty.all.text") };
    case "trash":
      return { title: t("spazio.empty.trash.title"), text: t("spazio.empty.trash.text") };
    case "tag":
      return { title: t("spazio.empty.tag.title"), text: t("spazio.empty.tag.text") };
  }
}

/** The tab without a page: the bar (the filters, the view, the search, a new page), then the pages to open, as cards or rows. */
function PagesHome({
  client,
  conversation,
  onOpen,
  filter: initial,
  onFilter,
}: {
  client: Client;
  conversation?: Conversation;
  onOpen: (pageId: string, title: string) => void;
  /** The filter chosen last in this tab, or a tag's pages asked from a page. */
  filter: Filter | null;
  onFilter: (filter: Filter) => void;
}) {
  const t = useT();
  const store = spazioStore(client);
  const pages = useCell(store.pages);
  const trashed = useCell(store.trashed);
  const layout = useCell(store.layout);
  const chatId = conversation && !conversation.bot ? conversation.id : undefined;
  const project = conversation?.cwd && !conversation.projectless ? conversation.cwd : undefined;
  // Every tag on a page is a filter, the most used first.
  const tagged = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of pages) for (const tag of p.tags ?? []) count.set(tag, (count.get(tag) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [pages]);
  const filters: { id: Filter; label: string }[] = [
    ...(chatId ? [{ id: "chat" as const, label: t("spazio.filter.thisChat") }] : []),
    ...(project ? [{ id: "project" as const, label: t("spazio.filter.project") }] : []),
    { id: "all", label: t("spazio.filter.all") },
    ...tagged.map((tag) => ({ id: `tag:${tag}` as const, label: `#${tag}` })),
    { id: "trash", label: t("spazio.filter.trash") },
  ];
  // It opens on the closest pages there are: this chat's, else the project's, else all.
  const [filter, setFilter] = useState<Filter | null>(initial);
  // A tag filter whose tag has gone falls back, as no filter chosen does.
  const chosen = filter && (!filter.startsWith("tag:") || tagged.includes(filter.slice(4))) ? filter : null;
  const shown: Filter =
    chosen ?? (chatId && pages.some((p) => p.conversationId === chatId) ? "chat" : project && pages.some((p) => p.project === project) ? "project" : "all");
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ page: SpazioPageSummary; x: number; y: number } | null>(null);
  const untitled = t("spazio.untitled");
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base =
      shown === "trash"
        ? trashed
        : shown.startsWith("tag:")
          ? pages.filter((p) => (p.tags ?? []).some((tag) => tag.toLowerCase() === shown.slice(4).toLowerCase()))
          : pages.filter((p) => (shown === "chat" ? p.conversationId === chatId : shown === "project" ? p.project === project : !p.parentId));
    return base
      .filter((p) => !q || (p.title || untitled).toLowerCase().includes(q))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.trashedAt ?? b.updatedAt) - (a.trashedAt ?? a.updatedAt));
  }, [pages, trashed, shown, query, chatId, project, untitled]);
  const link = { ...(chatId ? { conversationId: chatId } : {}), ...(project ? { project } : {}) };
  const create = async () => {
    const page = await store.create(link);
    onOpen(page.id, page.title);
  };
  const open = (p: SpazioPageSummary) => !p.trashedAt && onOpen(p.id, p.title);
  const items = (p: SpazioPageSummary): SpMenuItem[] =>
    p.trashedAt
      ? [
          { label: t("spazio.action.restore"), icon: "back", onSelect: () => void store.restore(p.id) },
          { kind: "sep" },
          { label: t("spazio.action.deletePermanently"), icon: "trash", danger: true, onSelect: () => void store.remove(p.id) },
        ]
      : [
          { label: t("common.open"), icon: "page", onSelect: () => open(p) },
          p.pinned
            ? { label: t("spazio.action.unpin"), icon: "unpin", onSelect: () => void store.pin(p.id, false) }
            : { label: t("spazio.action.pin"), icon: "pin", onSelect: () => void store.pin(p.id, true) },
          { label: t("spazio.action.copyLink"), icon: "link", onSelect: () => void navigator.clipboard.writeText(`spazio:page/${p.id}`) },
          { kind: "sep" },
          { label: t("common.delete"), icon: "trash", danger: true, onSelect: () => void store.trash(p.id) },
        ];
  const empty = emptyState(shown.startsWith("tag:") ? "tag" : (shown as "chat" | "project" | "all" | "trash"), t);
  // Where a page can be made (not in the Cestino, under a tag or a search) the empty home invites to.
  const inviting = !query && (shown === "chat" || shown === "project" || shown === "all");
  return (
    <div className="spz-home">
      <PagesToolbar
        filters={filters}
        filter={shown}
        onFilter={(id) => {
          setFilter(id as Filter);
          onFilter(id as Filter);
        }}
        layout={layout}
        onLayout={(next) => store.setLayout(next)}
        query={query}
        onQuery={setQuery}
        onCreate={() => void create()}
      />
      {!list.length ? (
        <PagesEmpty title={query ? t("spazio.empty.searchTitle") : empty.title} text={query ? undefined : empty.text} onCreate={inviting ? () => void create() : undefined} />
      ) : layout === "grid" ? (
        <div className="spz-cards" role="list" aria-label={t("spazio.pages.title")}>
          {list.map((p) => (
            <SpazioCard key={p.id} page={p} menuOpen={menu?.page.id === p.id} onOpen={() => open(p)} onMenu={(x, y) => setMenu({ page: p, x, y })} />
          ))}
        </div>
      ) : (
        <div className="spz-list" role="table" aria-label={t("spazio.pages.title")}>
          <div className="spz-list-head" role="row">
            <span role="columnheader">{t("spazio.table.name")}</span>
            <span role="columnheader">{shown === "trash" ? t("spazio.table.deleted") : t("spazio.table.lastActivity")}</span>
          </div>
          {list.map((p) => (
            <div key={p.id} className="spz-row" role="row" tabIndex={0} onDoubleClick={() => open(p)} onKeyDown={(e) => e.key === "Enter" && open(p)}>
              <span className="spz-row-name" role="cell">
                <span className={`spz-tile ${tintClass(p.color)}`}>
                  <SpIcon name="page" size={17} />
                </span>
                <button type="button" className="spz-row-open" onClick={() => open(p)}>
                  {p.title || untitled}
                </button>
                {p.pinned && <SpIcon name="pin" size={14} className="spz-row-pin" />}
              </span>
              <span className="spz-row-muted" role="cell">
                {activityLabel(p.trashedAt ?? p.updatedAt)}
              </span>
              <button
                type="button"
                className={`spz-row-more ${menu?.page.id === p.id ? "is-open" : ""}`}
                aria-label={t("spazio.action.moreFor", { title: p.title || untitled })}
                aria-haspopup="menu"
                aria-expanded={menu?.page.id === p.id}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ page: p, x: r.right - 220, y: r.bottom + 4 });
                }}
              >
                <SpIcon name="more" size={17} />
              </button>
            </div>
          ))}
        </div>
      )}
      {menu && <SpMenu at={{ x: menu.x, y: menu.y }} width={220} items={items(menu.page)} onClose={() => setMenu(null)} />}
    </div>
  );
}
