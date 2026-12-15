import { menuBounds } from "../menuBounds";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import type { ImagineGeneration, ImagineOutput } from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { useFrontOnly } from "../composerSession";
import { intlLocale, tPlural, useT } from "../i18n";
import { mediaActions } from "../media/mediaActions";
import { glyphs } from "./ImagineControls";
import { imagineStore, type ImagineStore } from "./store";
import { Media, thumbURL } from "./media";

/**
 * Every creation, as grok.com's library (screenshots 2026-10-28 10.14–10.17):
 * Tutti, Apprezzati and one view per tag; Visualizza (Piatto / Raggruppato by
 * session, Tutto / Immagini / Video, Completo / Compatto); Seleziona to tag,
 * download or delete. Colours are the composer's, as on the rest of the page.
 */

type Item = { g: ImagineGeneration; o: ImagineOutput };
type View = "all" | "liked" | `tag:${string}`;
interface Display {
  category: "flat" | "grouped";
  media: "all" | "image" | "video";
  density: "full" | "compact";
}
const DISPLAY_KEY = "cadrega.imagine.library";
function readDisplay(): Display {
  try {
    return { category: "flat", media: "all", density: "full", ...JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? "{}") };
  } catch {
    return { category: "flat", media: "all", density: "full" };
  }
}

const icon = {
  all: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {[4.6, 12, 19.4].flatMap((y) => [4.6, 12, 19.4].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.9" />))}
    </svg>
  ),
  heart: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M12 20.5s-9-5.4-9-12a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 6.6-9 12-9 12Z" />
    </svg>
  ),
  heartFill: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 20.5s-9-5.4-9-12a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 6.6-9 12-9 12Z" />
    </svg>
  ),
  view: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="3" width="7.6" height="7.6" rx="1.8" />
      <rect x="13.4" y="3" width="7.6" height="7.6" rx="1.8" />
      <rect x="3" y="13.4" width="7.6" height="7.6" rx="1.8" />
      <rect x="13.4" y="13.4" width="7.6" height="7.6" rx="1.8" />
    </svg>
  ),
  select: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M3.5 3l17.5 7.6-7.4 2.3-2.3 7.6L3.5 3Z" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="10.5" cy="10.5" r="7" />
      <path d="M15.8 15.8l5.2 5.2" />
    </svg>
  ),
  tag: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M4 12.2V5a1 1 0 0 1 1-1h7.2l7.8 7.8-8 8L4 12.2Z" />
      <circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  ),
  grouped: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <rect x="3.5" y="8" width="17" height="11.5" rx="2.5" />
      <path d="M6 4.5h12M7.5 12.5h4" strokeLinecap="round" />
    </svg>
  ),
  full: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3.5" y="4" width="17" height="16" rx="3" />
      <path d="M12 4v16" />
    </svg>
  ),
  photos: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <rect x="6" y="3.5" width="14.5" height="14.5" rx="3" />
      <path d="M3.5 8v9.5a3 3 0 0 0 3 3H16" strokeLinecap="round" />
    </svg>
  ),
};

/** Grok's dropdown with captions and icons, on the composer's surface. */
export function ListMenu({
  anchor,
  onClose,
  label,
  children,
  align = "start",
}: {
  anchor: HTMLElement;
  onClose: () => void;
  label: string;
  children: ReactNode;
  align?: "start" | "end";
}) {
  const root = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  // A composer footer's: closed once it is parked, nothing shown or heard (composerSession.ts).
  const front = useFrontOnly(onClose);
  useLayoutEffect(() => {
    const m = root.current!.getBoundingClientRect(), a = anchor.getBoundingClientRect();
    // The room it has: the window, or what of its page shows (menuBounds.ts).
    const b = menuBounds(anchor);
    const left = align === "end" ? a.right - m.width : a.left;
    setStyle({ top: Math.min(a.bottom + 8, b.bottom - m.height - 8), left: Math.max(b.left + 8, Math.min(left, b.right - m.width - 8)) });
  }, [anchor]);
  useLayoutEffect(() => {
    if (!front) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  });
  if (!front) return null;
  return createPortal(
    <div ref={root} className="ig-menu ig-list-menu" data-side="bottom" style={style} role="menu" aria-label={label}>
      {children}
    </div>,
    document.body,
  );
}
function MenuRow({ glyph, label, checked, onSelect }: { glyph?: ReactNode; label: string; checked?: boolean; onSelect: () => void }) {
  return (
    <div role="menuitemradio" aria-checked={!!checked} className="ig-menu-item ig-list-row" onClick={onSelect}>
      {glyph && <span className="ig-glyph">{glyph}</span>}
      <span>{label}</span>
      {checked && <span className="ig-menu-check">{glyphs.check}</span>}
    </div>
  );
}

/** One button with its menu, open while it is shown. */
function WithMenu({ button, menu }: { button: (open: boolean, toggle: (e: React.MouseEvent<HTMLElement>) => void) => ReactNode; menu: (anchor: HTMLElement, close: () => void) => ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      {button(!!anchor, (e) => {
        const target = e.currentTarget;
        setAnchor((a) => (a ? null : target));
      })}
      {anchor && menu(anchor, () => setAnchor(null))}
    </>
  );
}

/** A tag's name typed in place: Electron has no window.prompt. */
export function NewTag({ onCreate }: { onCreate: (name: string) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  return (
    <form
      className="ig-new-tag"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onCreate(name.trim());
      }}
    >
      <span className="ig-glyph">{icon.tag}</span>
      <input
        autoFocus
        value={name}
        placeholder={t("imagine.library.newTag")}
        aria-label={t("imagine.library.newTagName")}
        maxLength={60}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (name.trim()) onCreate(name.trim());
        }}
      />
    </form>
  );
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return width;
}

const ratioOf = (o: ImagineOutput) => (o.width && o.height ? `${o.width} / ${o.height}` : "2 / 3");

export function ImagineLibrary({ client, store, composer }: { client: Client; store: ImagineStore; composer: ReactNode }) {
  const t = useT();
  const generations = useCell(store.generations);
  const library = useCell(store.library);
  const [view, setView] = useState<View>("all");
  const [display, setDisplayState] = useState<Display>(readDisplay);
  const setDisplay = (change: Partial<Display>) =>
    setDisplayState((d) => {
      const next = { ...d, ...change };
      localStorage.setItem(DISPLAY_KEY, JSON.stringify(next));
      return next;
    });
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const width = useWidth(scroller);
  const liked = useMemo(() => new Set(library.liked), [library.liked]);
  const tag = view.startsWith("tag:") ? library.tags.find((item) => `tag:${item.id}` === view) : undefined;
  useEffect(() => {
    if (view.startsWith("tag:") && !tag) setView("all");
  }, [view, tag]);

  const items = useMemo(() => {
    const inTag = tag ? new Set(tag.outputIds) : null;
    const q = query?.trim().toLowerCase();
    return generations.flatMap((g) =>
      g.outputs
        .filter((o) => (display.media === "all" ? true : display.media === "video" ? o.type.startsWith("video/") : !o.type.startsWith("video/")))
        .filter((o) => (view === "liked" ? liked.has(o.id) : inTag ? inTag.has(o.id) : true))
        .filter(() => !q || g.prompt.toLowerCase().includes(q))
        .map((o) => ({ g, o })),
    );
  }, [generations, display.media, view, liked, tag, query]);

  // Grouped: one section per session, the first prompt and every change made from it.
  const sessions = useMemo(() => {
    if (display.category !== "grouped") return [];
    const byId = new Map(generations.map((g) => [g.id, g]));
    const rootOf = (g: ImagineGeneration) => {
      let r = g;
      while (r.parentId && byId.has(r.parentId)) r = byId.get(r.parentId)!;
      return r;
    };
    const groups = new Map<string, { root: ImagineGeneration; items: Item[] }>();
    for (const item of items) {
      const root = rootOf(item.g);
      const group = groups.get(root.id) ?? { root, items: [] };
      group.items.push(item);
      groups.set(root.id, group);
    }
    return [...groups.values()];
  }, [display.category, items, generations]);

  // A few hundred tiles at a time, more as the end comes near: thousands of
  // creations never sit in the page at once.
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [view, display.category, display.media, display.density, query]);
  const sentinel = useRef<HTMLDivElement>(null);
  const more = items.length > shown;
  useEffect(() => {
    const el = sentinel.current, root = scroller.current;
    if (!el || !root || !more) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setShown((n) => n + PAGE), { root, rootMargin: "1600px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [more, shown]);
  const visible = items.slice(0, shown);
  const visibleSessions = useMemo(() => {
    let left = shown;
    const out: typeof sessions = [];
    for (const s of sessions) {
      if (left <= 0) break;
      out.push(s.items.length > left ? { ...s, items: s.items.slice(0, left) } : s);
      left -= s.items.length;
    }
    return out;
  }, [sessions, shown]);
  const columns = display.density === "compact" ? Math.max(3, Math.round(width / 200)) : Math.max(2, Math.round(width / 340));
  const open = (item: Item, el: HTMLElement) => {
    if (selecting) return toggle(item.o.id);
    void el;
    store.view.set({ page: "viewer", id: item.g.id, outputId: item.o.id, from: "library" });
  };
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const chosen = items.filter((i) => selected.has(i.o.id));
  const tile = (item: Item) => (
    <div
      key={item.o.id}
      className={`ig-library-tile ${selected.has(item.o.id) ? "is-selected" : ""}`}
      style={{ aspectRatio: display.density === "compact" ? "1 / 1" : ratioOf(item.o) }}
      onClick={(e) => open(item, e.currentTarget)}
      title={item.g.prompt}
    >
      <Media client={client} output={item.o} />
      {item.o.type.startsWith("video/") && <span className="ig-play" aria-hidden="true" />}
      <button
        type="button"
        className="ig-select-dot"
        role="checkbox"
        aria-checked={selected.has(item.o.id)}
        aria-label={t("imagine.library.select")}
        onClick={(e) => {
          e.stopPropagation();
          setSelecting(true);
          toggle(item.o.id);
        }}
      >
        {selected.has(item.o.id) && glyphs.check}
      </button>
    </div>
  );
  const grid = (list: Item[]) => {
    if (display.density === "compact")
      return (
        <div className="ig-library-grid" style={{ "--ig-columns": columns } as CSSProperties}>
          {list.map(tile)}
        </div>
      );
    const lanes: Item[][] = Array.from({ length: columns }, () => []);
    const heights = Array.from({ length: columns }, () => 0);
    // Masonry: each image into the shortest column, as grok.com lays its feed.
    for (const item of list) {
      const i = heights.indexOf(Math.min(...heights));
      lanes[i]!.push(item);
      heights[i]! += item.o.width && item.o.height ? item.o.height / item.o.width : 1.5;
    }
    return (
      <div className="ig-library-masonry" style={{ "--ig-columns": columns } as CSSProperties}>
        {lanes.map((lane, i) => (
          <div key={i} className="ig-library-lane">
            {lane.map(tile)}
          </div>
        ))}
      </div>
    );
  };
  const tagMenu = (anchor: HTMLElement, close: () => void) => (
    <ListMenu anchor={anchor} onClose={close} label={t("imagine.library.addToTagMenu")} align="end">
      {library.tags.length > 0 && <div className="ig-list-caption">{t("imagine.library.tags")}</div>}
      {library.tags.map((tagItem) => {
        const all = chosen.length > 0 && chosen.every((i) => tagItem.outputIds.includes(i.o.id));
        return (
          <MenuRow
            key={tagItem.id}
            glyph={icon.tag}
            label={tagItem.name}
            checked={all}
            onSelect={() => {
              void store.assignTag(tagItem.id, chosen.map((i) => i.o.id), all);
              close();
            }}
          />
        );
      })}
      <NewTag
        onCreate={(name) => {
          void store.createTag(name, chosen.map((i) => i.o.id));
          close();
        }}
      />
    </ListMenu>
  );

  return (
    <div className={`ig-library ${selecting ? "is-selecting" : ""}`}>
      <header className="ig-library-head">
        {selecting ? (
          <>
            <button type="button" className="ig-icon-button ig-head-round" aria-label={t("common.back")} onClick={() => store.view.set({ page: "home" })}>
              <Icon name="back" />
            </button>
            <button type="button" className="ig-pill" onClick={stopSelecting}>
              <Icon name="close" />
              <span>{tPlural("imagine.library.selectedCount", selected.size)}</span>
            </button>
            <span className="ig-bar-spacer" />
            <WithMenu
              button={(open, toggleMenu) => (
                <button type="button" className="ig-pill" aria-expanded={open} disabled={!selected.size} onClick={toggleMenu}>
                  <span className="ig-glyph">{icon.tag}</span>
                  <span>{t("imagine.library.addToTag")}</span>
                </button>
              )}
              menu={tagMenu}
            />
            <button
              type="button"
              className="ig-pill"
              disabled={!selected.size}
              onClick={async () => {
                for (const i of chosen) await mediaActions.saveAs(client, { id: i.o.id, name: i.o.name, size: i.o.size, type: i.o.type });
              }}
            >
              <Icon name="download" />
              <span>{t("imagine.download")}</span>
            </button>
            <button
              type="button"
              className="ig-pill"
              disabled={!selected.size}
              onClick={async () => {
                if (!confirm(tPlural("imagine.library.confirmDelete", selected.size))) return;
                await store.deleteOutputs([...selected]);
                stopSelecting();
              }}
            >
              <Icon name="cxTrash" />
              <span>{t("common.delete")}</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" className="ig-icon-button ig-head-round" aria-label={t("common.back")} onClick={() => store.view.set({ page: "home" })}>
              <Icon name="back" />
            </button>
            <nav className="ig-views" aria-label={t("imagine.library.views")}>
              <button type="button" className={`ig-pill ${view === "all" ? "is-on" : ""}`} aria-pressed={view === "all"} onClick={() => setView("all")}>
                <span className="ig-glyph is-small">{icon.all}</span>
                <span>{t("imagine.library.all")}</span>
              </button>
              <button type="button" className={`ig-pill ${view === "liked" ? "is-on" : ""}`} aria-pressed={view === "liked"} onClick={() => setView("liked")}>
                <span className="ig-glyph is-small">{icon.heart}</span>
                <span>{t("imagine.library.liked")}</span>
              </button>
              {library.tags.slice(0, 6).map((tagItem) => (
                <button key={tagItem.id} type="button" className={`ig-pill ${view === `tag:${tagItem.id}` ? "is-on" : ""}`} aria-pressed={view === `tag:${tagItem.id}`} onClick={() => setView(`tag:${tagItem.id}`)}>
                  <span>{tagItem.name}</span>
                </button>
              ))}
              <WithMenu
                button={(open, toggleMenu) => (
                  <button type="button" className="ig-pill is-round" aria-label={t("imagine.library.moreViews")} aria-expanded={open} onClick={toggleMenu}>
                    <Icon name="more" />
                  </button>
                )}
                menu={(anchor, close) => (
                  <ListMenu anchor={anchor} onClose={close} label={t("imagine.library.moreViews")}>
                    {library.tags.length > 0 && <div className="ig-list-caption">{t("imagine.library.tags")}</div>}
                    {library.tags.map((tagItem) => (
                      <div key={tagItem.id} className="ig-tag-row">
                        <MenuRow glyph={icon.tag} label={tagItem.name} checked={view === `tag:${tagItem.id}`} onSelect={() => { setView(`tag:${tagItem.id}`); close(); }} />
                        <button type="button" className="ig-icon-button" aria-label={t("imagine.library.deleteTagNamed", { name: tagItem.name })} title={t("imagine.library.deleteTag")} onClick={() => void store.deleteTag(tagItem.id)}>
                          <Icon name="close" />
                        </button>
                      </div>
                    ))}
                    <NewTag
                      onCreate={(name) => {
                        void store.createTag(name).then((created) => setView(`tag:${created.id}`));
                        close();
                      }}
                    />
                  </ListMenu>
                )}
              />
            </nav>
            <span className="ig-bar-spacer" />
            <WithMenu
              button={(open, toggleMenu) => (
                <button type="button" className="ig-pill" aria-expanded={open} onClick={toggleMenu}>
                  <span className="ig-glyph is-small">{icon.view}</span>
                  <span>{t("imagine.library.view")}</span>
                </button>
              )}
              menu={(anchor, close) => (
                <ListMenu anchor={anchor} onClose={close} label={t("imagine.library.view")} align="end">
                  <div className="ig-list-caption">{t("imagine.library.category")}</div>
                  <MenuRow glyph={glyphs.photo} label={t("imagine.library.flat")} checked={display.category === "flat"} onSelect={() => setDisplay({ category: "flat" })} />
                  <MenuRow glyph={icon.grouped} label={t("imagine.library.grouped")} checked={display.category === "grouped"} onSelect={() => setDisplay({ category: "grouped" })} />
                  <div className="ig-list-caption">{t("imagine.library.mediaType")}</div>
                  <MenuRow glyph={icon.photos} label={t("imagine.library.mediaAll")} checked={display.media === "all"} onSelect={() => setDisplay({ media: "all" })} />
                  <MenuRow glyph={glyphs.photo} label={t("imagine.library.mediaImages")} checked={display.media === "image"} onSelect={() => setDisplay({ media: "image" })} />
                  <MenuRow glyph={glyphs.video} label={t("imagine.controls.video")} checked={display.media === "video"} onSelect={() => setDisplay({ media: "video" })} />
                  <div className="ig-list-caption">{t("imagine.library.view")}</div>
                  <MenuRow glyph={icon.full} label={t("imagine.library.densityFull")} checked={display.density === "full"} onSelect={() => setDisplay({ density: "full" })} />
                  <MenuRow glyph={icon.view} label={t("imagine.library.densityCompact")} checked={display.density === "compact"} onSelect={() => setDisplay({ density: "compact" })} />
                </ListMenu>
              )}
            />
            <button type="button" className="ig-pill" onClick={() => setSelecting(true)}>
              <span className="ig-glyph is-small">{icon.select}</span>
              <span>{t("imagine.library.select")}</span>
            </button>
            {query === null ? (
              <button type="button" className="ig-pill is-round" aria-label={t("imagine.library.searchPlaceholder")} onClick={() => setQuery("")}>
                <span className="ig-glyph is-small">{icon.search}</span>
              </button>
            ) : (
              <label className="ig-search">
                <span className="ig-glyph is-small">{icon.search}</span>
                <input autoFocus value={query} placeholder={t("imagine.library.searchPlaceholder")} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery(null)} />
                <button type="button" aria-label={t("imagine.library.closeSearch")} onClick={() => setQuery(null)}>
                  <Icon name="close" />
                </button>
              </label>
            )}
          </>
        )}
      </header>
      <div ref={scroller} className="ig-library-scroll">
        {items.length === 0 ? (
          <div className="ig-empty">
            {view === "liked" ? t("imagine.library.emptyLiked") : tag ? t("imagine.library.emptyTag", { name: tag.name }) : query ? t("imagine.library.emptySearch") : t("imagine.library.empty")}
          </div>
        ) : display.category === "grouped" ? (
          visibleSessions.map((s) => (
            <section key={s.root.id} className="ig-session">
              <header className="ig-session-head">
                <span className="ig-session-prompt">{s.root.prompt || t("imagine.noPrompt")}</span>
                <span className="ig-session-meta">
                  {s.items.length} · {new Date(s.root.createdAt).toLocaleString(intlLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                </span>
              </header>
              {grid(s.items)}
            </section>
          ))
        ) : (
          grid(visible)
        )}
        {more && <div ref={sentinel} className="ig-library-more" aria-hidden="true" />}
      </div>
      <div className="ig-floating-composer">{composer}</div>
    </div>
  );
}
const PAGE = 240;

/** At the foot of the sidebar while Immagini is open: the latest four, and the
 * library behind them (grok.com's sidebar). */
export function ImagineRecent({ client }: { client: Client }) {
  const t = useT();
  const store = imagineStore(client);
  const generations = useCell(store.generations);
  useEffect(() => void store.load(), [store]);
  const recent = useMemo(
    () => generations.flatMap((g) => g.outputs.filter((o) => !o.type.startsWith("video/")).map((o) => ({ g, o }))).slice(0, 4),
    [generations],
  );
  return (
    <div className="ig-recent" aria-label={t("imagine.recent.label")}>
      {recent.map(({ g, o }) => (
        <button
          key={o.id}
          type="button"
          className="ig-recent-item"
          title={g.prompt}
          onClick={() => store.view.set({ page: "viewer", id: g.id, outputId: o.id, from: "library" })}
        >
          <img src={thumbURL(client, o.id)} alt="" draggable={false} decoding="async" />
        </button>
      ))}
      <button type="button" className="ig-recent-item is-all" aria-label={t("imagine.recent.all")} title={t("imagine.recent.all")} onClick={() => store.view.set({ page: "library" })}>
        <span className="ig-glyph">{icon.view}</span>
      </button>
    </div>
  );
}

export { icon as libraryIcons };
