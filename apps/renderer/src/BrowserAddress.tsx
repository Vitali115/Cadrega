import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { BrowserFailure, BrowserVisit } from "../../../packages/contracts/src/browser";
import {
  completed,
  displayUrl,
  edited,
  historyOf,
  idleField,
  keyed,
  prepare,
  searchQuery,
  searchUrl,
  suggest,
  type FieldKey,
  type FieldState,
  type Marks,
  type OmniboxRow,
  type OmniboxTab,
} from "../../../packages/browser/src/omnibox";
import { useT } from "./i18n";
import { Icon } from "./ui";

export { displayUrl, searchQuery, searchUrl };

/**
 * The address field of a browser tab and its suggestions (docs/browser.md, «Suggerimenti nel
 * campo indirizzo»), as the native shell's row draws them too:
 *
 * - idle it shows the page's host, centred; empty, "Cerca o inserisci un URL"; on Cadrega's own
 *   page for a failed load, what the person typed, with the failure's title on its right;
 * - a new tab puts the caret in it at once, with no list;
 * - a click lists the pages most gone to, then the searches made;
 * - typing lists the pages and past searches that match (packages/browser/src/omnibox.ts ranks
 *   them, here in the page), the best completed inline and selected, the text itself as a web
 *   search last; a page open in another tab of the chat says «Passa alla scheda»;
 * - ↑ ↓ choose, Enter opens, → or End accept the completion, ⌫ takes it away until more is
 *   typed, Esc closes the list and gives back what was typed, ⇧⌦ or the row's × forget it.
 */
export function AddressField({
  url,
  visits,
  tabs,
  selfId,
  failure,
  autoFocus,
  busy,
  onFocus,
  onNavigate,
  onSwitch,
  onForget,
  onForgetSearch,
  onOpenList,
  onRetry,
}: {
  /** The page's address; empty on a new tab. */
  url: string;
  visits: BrowserVisit[];
  /** The chat's open tabs: a page in one of them is offered as «Passa alla scheda». */
  tabs?: OmniboxTab[];
  selfId?: string;
  /** The page did not load: the field keeps what was typed, the row says the title. */
  failure?: BrowserFailure;
  /** A new tab: the caret goes in the field as soon as it shows. */
  autoFocus: boolean;
  busy: boolean;
  onFocus: () => void;
  /** `typed`: what the person typed in the field (an address chosen from the list counts as typed). */
  onNavigate: (target: string, typed: string) => void;
  onSwitch?: (tabId: string) => void;
  onForget: (url: string) => void;
  onForgetSearch?: (query: string) => void;
  /** The list opened: the history behind it is read again. */
  onOpenList: () => void;
  onRetry?: () => void;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [field, setField] = useState<FieldState>(() => idleField(url));
  /** The list was opened on the address as it is (a click, an arrow), nothing typed yet: it lists
   *  the pages most gone to, as the native row's does, not the page's own address. */
  const [fresh, setFresh] = useState(true);
  // The history, prepared once per change of it: each key then costs a millisecond or two.
  const prepared = useMemo(() => {
    const { pages, searches } = historyOf(visits);
    return prepare(pages, searches);
  }, [visits]);
  const shown = failure?.typed ?? url;
  // Another page arrived while the field was not being edited: it shows that one.
  useEffect(() => {
    if (!focused) setField(idleField(shown));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() =>
      input.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const found = useMemo(
    () =>
      field.open
        ? suggest(prepared, fresh ? "" : field.typed, { now: Date.now(), tabs, self: selfId, noCompletion: field.held })
        : null,
    [field.open, field.typed, field.held, fresh, prepared, tabs, selfId],
  );
  const rows = found?.rows ?? [];
  const value = field.typed + field.completion;
  // The completed part stays selected, so the next key replaces it.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || !field.completion || document.activeElement !== el) return;
    el.setSelectionRange(field.typed.length, value.length);
  }, [field.typed, field.completion, value.length]);
  const leave = () => {
    setField(idleField(shown));
    input.current?.blur();
  };
  /** The text as typed goes to navigate(), which tells an address from a search. */
  const go = (text: string) => {
    if (!text.trim()) return;
    const typed = field.typed;
    setField(idleField(text));
    input.current?.blur();
    onNavigate(text, typed.trim() ? typed : text);
  };
  const open = (row: OmniboxRow) => {
    if (row.kind === "page" && row.tabId && onSwitch) {
      leave();
      return onSwitch(row.tabId);
    }
    if (row.kind === "page") return go(row.url);
    // A search row: past or the text itself, with the browser's engine.
    const typed = field.typed;
    setField(idleField(row.query));
    input.current?.blur();
    onNavigate(searchUrl(row.query), typed.trim() ? typed : row.query);
  };
  const forget = (row: OmniboxRow) => {
    if (row.kind === "page") onForget(row.url);
    else if (row.past && onForgetSearch) onForgetSearch(row.query);
    setField((f) => ({ ...f, highlight: Math.min(f.highlight, rows.length - 2) }));
  };
  const edit = (next: string, inserting: boolean) => {
    if (!field.open) onOpenList();
    setFresh(false);
    const state = edited(field, next, inserting);
    // The completion for this text, if the field may show one: computed now, so it is selected
    // with the key that brought it.
    const now = suggest(prepared, next, { now: Date.now(), tabs, self: selfId, noCompletion: state.held });
    setField(completed(state, now.completion));
  };
  const idleHost = !focused && field.typed ? (failure?.typed ?? displayUrl(field.typed).split("/")[0]) : "";
  const listing = field.open && rows.length > 0;
  const rowWords = failure?.words === "row";
  return (
    <div
      className={`browser-address ${focused ? "is-focused" : ""} ${listing ? "is-listing" : ""} ${failure && !focused ? "is-failed" : ""}`}
      data-empty={value ? undefined : ""}
      data-placeholder={t("browser.address.placeholder")}
    >
      {idleHost && (
        <span className="browser-address-host" aria-hidden="true">
          {idleHost}
        </span>
      )}
      <input
        ref={input}
        className={idleHost ? "is-idle" : ""}
        aria-label={t("browser.address.placeholder")}
        role="combobox"
        aria-expanded={listing}
        aria-controls="browser-suggestions"
        aria-autocomplete="both"
        aria-activedescendant={
          listing && field.highlight >= 0 ? `browser-suggestion-${field.highlight}` : undefined
        }
        placeholder={t("browser.address.placeholder")}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          const native = event.nativeEvent as InputEvent;
          const text = event.target.value;
          edit(
            text,
            !!native.inputType?.startsWith("insert") &&
              event.target.selectionStart === text.length,
          );
        }}
        onFocus={() => {
          setFocused(true);
          onFocus();
        }}
        onBlur={() => {
          setFocused(false);
          setFresh(true);
          setField(idleField(shown));
        }}
        onPointerDown={(event) => {
          // A click opens the list; the first one also selects the whole address.
          if (document.activeElement !== event.currentTarget) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.select();
          }
          if (!field.open) {
            setField((f) => ({ ...f, open: true, highlight: -1 }));
            onOpenList();
          }
        }}
        onKeyDown={(event) => {
          const el = event.currentTarget;
          const atEnd = el.selectionEnd === el.value.length;
          let key: FieldKey | null = null;
          if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Escape" || event.key === "Enter") key = event.key;
          else if ((event.key === "ArrowRight" || event.key === "End") && atEnd && !event.shiftKey) key = event.key;
          else if ((event.key === "Delete" || event.key === "Backspace") && event.shiftKey && field.open && field.highlight >= 0) key = "ShiftDelete";
          else if (event.key === "Backspace" || event.key === "Delete") key = event.key;
          else if (event.key === "Tab") setField((f) => ({ ...f, open: false, highlight: -1 }));
          if (!key) return;
          if (key === "Enter" && busy) return event.preventDefault();
          if ((key === "ArrowDown" || key === "ArrowUp") && !field.open) onOpenList();
          const result = keyed(field, key, rows.length);
          if (!result) return;
          event.preventDefault();
          if (key === "Escape") event.stopPropagation();
          setField(result.state);
          const effect = result.effect;
          if (!effect) return;
          if (effect.kind === "open") open(rows[effect.row]!);
          else if (effect.kind === "go") go(effect.text);
          else if (effect.kind === "forget") forget(rows[effect.row]!);
          else if (effect.kind === "leave") leave();
        }}
      />
      {failure && !focused && (
        <span className={`browser-address-failure ${rowWords ? "is-row" : ""}`} role="status" title={failure.line}>
          <span className="browser-address-failure-title">{failure.title}</span>
          {rowWords && <span className="browser-address-failure-line">{failure.line}</span>}
        </span>
      )}
      {failure && !focused && rowWords && failure.retry && onRetry && (
        <button type="button" className="browser-held-keep" onClick={onRetry}>
          {t("common.retry")}
        </button>
      )}
      {failure && !focused && rowWords && failure.search && (
        <button
          type="button"
          className="browser-held-keep"
          onClick={() => {
            const query = failure.typed ?? displayUrl(failure.url).split("/")[0]!;
            onNavigate(searchUrl(query), query);
          }}
        >
          {t("common.search")}
        </button>
      )}
      {focused && value.trim() && (
        <button
          type="button"
          className="browser-address-go"
          aria-label={t("browser.address.go")}
          disabled={busy}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => (listing && field.highlight >= 0 ? open(rows[field.highlight]!) : go(value))}
        >
          <Icon name="cxArrowUpRight" />
        </button>
      )}
      {listing && (
        <div
          className="browser-suggestions"
          id="browser-suggestions"
          role="listbox"
          aria-label={t("browser.address.suggestions")}
          onPointerDown={(event) => event.preventDefault()}
        >
          {rows.map((row, index) => (
            <div
              id={`browser-suggestion-${index}`}
              key={row.kind === "page" ? `p:${row.url}` : `s:${row.past ? "past" : "web"}:${row.query}`}
              role="option"
              aria-selected={field.highlight === index}
              className={`browser-suggestion is-${row.kind === "page" ? "visit" : row.past ? "past" : "search"}`}
              onPointerMove={() => field.highlight !== index && setField((f) => ({ ...f, highlight: index }))}
              onClick={() => open(row)}
            >
              <span className="browser-suggestion-icon">
                {row.kind === "search" ? (
                  <Icon name={row.past ? "cxClock" : "cxSearch"} className="is-search" />
                ) : row.favicon ? (
                  <img src={row.favicon} alt="" />
                ) : (
                  <Icon name="globe" className="is-globe" />
                )}
              </span>
              {row.kind === "page" ? (
                <span className="browser-suggestion-text">
                  <span className="browser-suggestion-title">
                    <Marked text={row.title} marks={row.titleMarks} />
                  </span>
                  <span className="browser-suggestion-url">
                    {" — "}
                    <Marked text={row.display} marks={row.displayMarks} />
                  </span>
                </span>
              ) : (
                <span className="browser-suggestion-text">
                  <span className="browser-suggestion-query">
                    <Marked text={row.query} marks={row.marks} />
                  </span>
                </span>
              )}
              {row.kind === "page" && row.tabId ? (
                <span className="browser-suggestion-hint">{t("browser.address.switchToTab")}</span>
              ) : row.kind === "search" && !row.past && !fresh && field.typed.trim() ? (
                <span className="browser-suggestion-hint">{t("browser.address.searchWeb")}</span>
              ) : null}
              {(row.kind === "page" || row.past) && field.highlight === index && (
                <button
                  type="button"
                  className="browser-suggestion-remove"
                  aria-label={t("browser.address.removeFromHistory")}
                  onClick={(event) => {
                    event.stopPropagation();
                    forget(row);
                  }}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The matched parts in bold, where the ranking found them. */
function Marked({ text, marks }: { text: string; marks: Marks }) {
  if (!marks.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  marks.forEach(([start, end], i) => {
    if (start > at) out.push(text.slice(at, start));
    out.push(<b key={i}>{text.slice(start, end)}</b>);
    at = end;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}
