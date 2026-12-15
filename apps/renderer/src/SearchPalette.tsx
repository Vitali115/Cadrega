import { t, useT } from "./i18n";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./ui";
import "./search-palette.css";

export type SearchCategory = "agents" | "files" | "actions" | "settings";
export interface SearchItem {
  id: string;
  category: SearchCategory;
  /** Heading the row sits under; defaults to the category's own. */
  section?: string;
  icon?: string;
  label: string;
  project?: string;
  time?: string;
  shortcut?: string[];
  keywords?: string;
  run: () => void;
}

const FILTERS = ["all", "agents", "files", "actions", "settings"] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABELS: Record<Filter, string> = {
  get all() { return t("chat.searchPalette.all"); },
  get agents() { return t("chat.searchPalette.agents"); },
  get files() { return t("chat.shared.files"); },
  get actions() { return t("chat.searchPalette.actions"); },
  get settings() { return t("chat.shared.settings"); },
};
const SECTION_LABELS: Record<
  SearchCategory,
  [idle: string, searching: string]
> = {
  get agents(): [string, string] { return [t("chat.searchPalette.recentAgents"), t("chat.searchPalette.agents")]; },
  get files(): [string, string] { return [t("chat.searchPalette.recentFiles"), t("chat.shared.files")]; },
  get actions(): [string, string] { return [t("chat.shared.agent"), t("chat.shared.agent")]; },
  get settings(): [string, string] { return [t("chat.shared.settings"), t("chat.shared.settings")]; },
};

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Marks each query term inside the label without touching its markup. */
function highlight(text: string, query: string): ReactNode {
  const terms = fold(query).split(" ").filter(Boolean);
  if (!terms.length) return text;
  const lower = text.toLocaleLowerCase();
  const ranges: [number, number][] = [];
  for (const term of terms) {
    let at = lower.indexOf(term);
    while (at !== -1) {
      ranges.push([at, at + term.length]);
      at = lower.indexOf(term, at + term.length);
    }
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  const parts: ReactNode[] = [];
  let end = 0;
  for (const [start, stop] of ranges) {
    if (start < end) continue;
    parts.push(text.slice(end, start));
    parts.push(<mark key={start}>{text.slice(start, stop)}</mark>);
    end = stop;
  }
  parts.push(text.slice(end));
  return parts;
}

export function SearchPalette({
  items,
  onClose,
}: {
  items: SearchItem[];
  onClose: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null),
    panel = useRef<HTMLDivElement>(null),
    thumb = useRef<HTMLDivElement>(null),
    startedOutside = useRef(false),
    scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState<Filter>("all"),
    [active, setActive] = useState(0),
    [scrolled, setScrolled] = useState(false),
    [scrolling, setScrolling] = useState(false);

  const groups = useMemo(() => {
    const needle = fold(query),
      terms = needle.split(" ").filter(Boolean);
    const matched = items.flatMap((item) => {
      if (filter !== "all" && item.category !== filter) return [];
      const title = fold(item.label),
        haystack = fold(
          [item.label, item.project, item.keywords].filter(Boolean).join(" "),
        );
      if (needle && !terms.every((term) => haystack.includes(term))) return [];
      const score = !needle
        ? 0
        : title === needle
          ? 0
          : title.startsWith(needle)
            ? 1
            : terms.every((term) => title.includes(term))
              ? 2
              : 3;
      return [{ item, score }];
    });
    const sections = new Map<string, typeof matched>();
    for (const result of matched) {
      const label =
        result.item.section ??
        SECTION_LABELS[result.item.category][needle ? 1 : 0];
      if (!sections.has(label)) sections.set(label, []);
      sections.get(label)!.push(result);
    }
    return [...sections].map(([label, results]) => ({
      label,
      results: results.toSorted((a, b) => a.score - b.score),
    }));
  }, [t, items, query, filter]);
  const rows = groups.flatMap((group) => group.results.map((r) => r.item));

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    setActive(0);
    if (panel.current) panel.current.scrollTop = 0;
  }, [query, filter]);

  // The thumb floats over the rows: it never takes width away from them.
  const updateScrollbar = () => {
    const el = panel.current,
      bar = thumb.current;
    if (!el || !bar) return;
    setScrolled(el.scrollTop > 2);
    if (el.scrollHeight <= el.clientHeight) {
      bar.style.display = "none";
      return;
    }
    const height = Math.max(
      32,
      (el.clientHeight * el.clientHeight) / el.scrollHeight,
    );
    bar.style.display = "";
    bar.style.height = `${height}px`;
    bar.style.top = `${
      el.offsetTop +
      (el.scrollTop / (el.scrollHeight - el.clientHeight)) *
        (el.clientHeight - height)
    }px`;
  };
  useLayoutEffect(updateScrollbar);

  const select = (index: number) => {
    const item = rows[index];
    if (!item) return;
    onClose();
    item.run();
  };
  const moveFilter = (step: number) =>
    setFilter(
      FILTERS[
        (FILTERS.indexOf(filter) + step + FILTERS.length) % FILTERS.length
      ]!,
    );
  const reveal = (index: number) => {
    const row = panel.current?.querySelector<HTMLElement>(
        `[data-index="${index}"]`,
      ),
      frame = panel.current;
    if (!row || !frame) return;
    const r = row.getBoundingClientRect(),
      f = frame.getBoundingClientRect();
    if (r.top < f.top + 3) frame.scrollTop += r.top - f.top - 3;
    else if (r.bottom > f.bottom - 3)
      frame.scrollTop += r.bottom - f.bottom + 3;
  };
  const outside = (event: React.PointerEvent) => {
    if (event.target !== dialog.current) return false;
    const r = dialog.current.getBoundingClientRect();
    return (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    );
  };
  let index = -1;
  return (
    <dialog
      ref={dialog}
      className={`glass-search ${scrolled ? "is-scrolled" : ""} ${scrolling ? "is-scrolling" : ""}`}
      aria-label={t("chat.shared.search")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onPointerDown={(event) => (startedOutside.current = outside(event))}
      onPointerUp={(event) => {
        if (startedOutside.current && outside(event)) onClose();
        startedOutside.current = false;
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const direction =
          event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        if (direction && event.altKey) {
          event.preventDefault();
          moveFilter(direction);
        } else if (event.ctrlKey && event.key === "Tab") {
          event.preventDefault();
          moveFilter(event.shiftKey ? -1 : 1);
        } else if (
          event.ctrlKey &&
          event.altKey &&
          event.metaKey &&
          ["BracketLeft", "BracketRight"].includes(event.code)
        ) {
          event.preventDefault();
          moveFilter(event.code === "BracketLeft" ? -1 : 1);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!rows.length) return;
          const next =
            (active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) %
            rows.length;
          setActive(next);
          reveal(next);
        } else if (event.key === "Enter") {
          event.preventDefault();
          select(active);
        }
      }}
    >
      <div className="gs-input-wrap">
        <input
          ref={input}
          className="gs-input"
          type="text"
          placeholder={t("chat.searchPalette.searchAgentsCanvasFilesActions")}
          aria-label={t("chat.searchPalette.searchAgentsCanvasFilesActionsLabel")}
          role="combobox"
          aria-expanded="true"
          aria-controls="gs-results"
          aria-activedescendant={
            rows.length ? `gs-option-${active}` : undefined
          }
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="gs-filters" role="tablist" aria-label={t("chat.searchPalette.searchFilters")}>
        {FILTERS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            className="gs-filter"
            aria-selected={name === filter}
            tabIndex={name === filter ? 0 : -1}
            onClick={() => {
              setFilter(name);
              input.current?.focus({ preventScroll: true });
            }}
          >
            {FILTER_LABELS[name]}
          </button>
        ))}
      </div>
      <div
        ref={panel}
        className="gs-panel"
        role="tabpanel"
        onScroll={() => {
          updateScrollbar();
          setScrolling(true);
          clearTimeout(scrollTimer.current);
          scrollTimer.current = setTimeout(() => setScrolling(false), 650);
        }}
      >
        {rows.length ? (
          <div
            className="gs-results"
            id="gs-results"
            role="listbox"
            aria-label={t("chat.searchPalette.searchResults")}
          >
            {groups.map((group) => (
              <div className="gs-group" role="group" key={group.label}>
                <div className="gs-group-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.results.map(({ item }) => {
                  const at = ++index;
                  return (
                    <div
                      key={item.id}
                      id={`gs-option-${at}`}
                      data-index={at}
                      className="gs-result"
                      role="option"
                      aria-selected={at === active}
                      onPointerMove={(event) => {
                        if (event.pointerType !== "touch" && at !== active)
                          setActive(at);
                      }}
                      onPointerDown={(event) => {
                        // Keep the caret in the field while choosing with the mouse.
                        if (event.pointerType !== "touch")
                          event.preventDefault();
                      }}
                      onClick={() => select(at)}
                    >
                      <span className="gs-result-icon" aria-hidden="true">
                        {item.category === "agents" ? (
                          <span className="agent-dot" />
                        ) : (
                          <Icon name={item.icon ?? "cube"} />
                        )}
                      </span>
                      <span className="gs-result-content">
                        <span className="gs-result-label">
                          <span className="gs-result-title">
                            {highlight(item.label, query)}
                          </span>
                        </span>
                      </span>
                      {(item.project || item.time || item.shortcut) && (
                        <span className="gs-result-meta">
                          {item.project && (
                            <span
                              className={
                                item.category === "agents"
                                  ? "gs-result-project"
                                  : "gs-result-context"
                              }
                            >
                              {item.project}
                            </span>
                          )}
                          {item.time && (
                            <span className="gs-result-time">{item.time}</span>
                          )}
                          {item.shortcut && (
                            <span className="gs-shortcut">
                              {item.shortcut.map((key) => (
                                <kbd key={key}>{key}</kbd>
                              ))}
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className="gs-empty">
            <span>{t("chat.searchPalette.noResultsFound")}</span>
            <p>{t("chat.searchPalette.tryADifferentSearchOrAnotherFilter")}</p>
          </div>
        )}
      </div>
      <div ref={thumb} className="gs-scrollbar" aria-hidden="true" />
      <footer className="gs-footer" aria-hidden="true">
        <span>
          <span className="gs-footer-symbol">↑↓</span> {t("chat.shared.select")}
        </span>
        <span>
          <span className="gs-footer-symbol gs-return-symbol">↵</span> {t("chat.shared.open")}
        </span>
        <span className="gs-filter-hint" title="Alt + ← / → · Ctrl + Tab">
          <span className="gs-footer-shortcut">{t("chat.searchPalette.or")}</span> {t("chat.searchPalette.changeFilter")}
        </span>
      </footer>
    </dialog>
  );
}
