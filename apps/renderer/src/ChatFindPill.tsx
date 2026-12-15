import { useT } from "./i18n";
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SearchingChat, searchTimeline } from "./chatFind";
import { Icon } from "./ui";

// The app owns the shortcuts. A SideChatView in a GPUI tab has no such owner.
type FindPane = { slot: HTMLElement; find(direction: 0 | 1 | -1): boolean };
export const FindPanes = createContext<Map<HTMLElement, FindPane> | null>(null);

// TabBody stays mounted while a background SideChatView can be released. Keep only
// the query and position for its return, never the DOM ranges or the chat client.
type TabSearch = { conversationId: string; query: string; index: number };
const tabSearches = new WeakMap<Element, TabSearch>();

/** Keep the search state beside its transcript, never on a conversation shared by several panes. */
export function ChatFindPill({ conversationId, children }: { conversationId?: string; children: ReactNode }) {
  const t = useT();
  const panes = useContext(FindPanes);
  const slot = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const live = useRef<ReturnType<typeof searchTimeline> | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [result, setResult] = useState({ index: 0, count: 0 });
  const open = query !== null;
  const snapshot = useRef<TabSearch | null>(null);
  const resume = useRef(0);
  const focusRequested = useRef(false);

  useLayoutEffect(() => {
    const host = slot.current, pane = host?.parentElement;
    if (!panes || !host || !pane) return;
    const tab = pane.closest(".tool-tab-body");
    const saved = tab && tabSearches.get(tab);
    const restore = saved?.conversationId === conversationId ? saved : null;
    setQuery(restore?.query ?? null);
    resume.current = restore?.index ?? 0;
    previous.current = null;
    panes.set(pane, {
      slot: host,
      find(direction) {
        if (!conversationId) return false;
        if (direction) {
          if (!input.current) return false;
          live.current?.move(direction);
        } else if (input.current) {
          input.current.focus({ preventScroll: true });
          input.current.select();
        } else {
          previous.current = document.activeElement instanceof HTMLElement && pane.contains(document.activeElement)
            ? document.activeElement : null;
          focusRequested.current = true;
          setQuery("");
        }
        return true;
      },
    });
    return () => {
      panes.delete(pane);
      if (tab) {
        if (snapshot.current) tabSearches.set(tab, snapshot.current);
        else tabSearches.delete(tab);
      }
    };
  }, [panes, conversationId]);

  useLayoutEffect(() => {
    if (open && focusRequested.current) input.current?.focus({ preventScroll: true });
    focusRequested.current = false;
  }, [open]);

  useLayoutEffect(() => {
    snapshot.current = conversationId && query !== null ? { conversationId, query, index: result.index } : null;
  }, [conversationId, query, result.index]);

  useLayoutEffect(() => {
    const scroller = slot.current?.parentElement?.querySelector<HTMLElement>(".chat-scroll");
    if (!query || !scroller) {
      setResult(old => old.count || old.index ? { index: 0, count: 0 } : old);
      return;
    }
    const search = searchTimeline(scroller, query, (index, count) =>
      setResult(old => old.index === index && old.count === count ? old : { index, count }), resume.current);
    resume.current = 0;
    live.current = search;
    return () => {
      live.current = null;
      search.stop();
    };
  }, [query, conversationId]);

  const close = () => {
    setQuery(null);
    const restore = previous.current?.isConnected ? previous.current : slot.current?.parentElement?.querySelector<HTMLElement>(".chat-scroll");
    restore?.focus({ preventScroll: true });
    previous.current = null;
  };
  const { count, index } = result;
  return (
    <SearchingChat.Provider value={!!query}>
      {children}
      {panes && <div className="chat-hud" ref={slot}>
        {open && (
          <div className="activity-pill chat-find-pill" data-expanded={!!query} data-pip-obstacle role="search"
            aria-label={t("chat.chatFindPill.findInChat")}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") close();
              else if (event.target === input.current && ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) {
                live.current?.move(event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1);
              } else return;
              event.preventDefault();
              event.stopPropagation();
            }}>
            <Icon name="search" />
            <input ref={input} value={query} onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={t("chat.chatFindPill.findInChatPending")} aria-label={t("chat.chatFindPill.findInChat")} autoComplete="off" spellCheck={false} />
            {query && (
              <div className="chat-find-results">
                <span role="status" data-empty={!count}>{count ? (index + 1) + "/" + count : t("chat.chatFindPill.0Results")}</span>
                <button type="button" aria-label={t("chat.chatFindPill.previousResult")} disabled={!count}
                  onMouseDown={e => e.preventDefault()} onClick={() => live.current?.move(-1)}>
                  <Icon name="moveUp" />
                </button>
                <button type="button" aria-label={t("chat.chatFindPill.nextResult")} disabled={!count}
                  onMouseDown={e => e.preventDefault()} onClick={() => live.current?.move(1)}>
                  <Icon name="moveDown" />
                </button>
              </div>
            )}
            <button type="button" aria-label={t("chat.shared.closeSearch")} onClick={close}><Icon name="close" /></button>
          </div>
        )}
      </div>}
    </SearchingChat.Provider>
  );
}
