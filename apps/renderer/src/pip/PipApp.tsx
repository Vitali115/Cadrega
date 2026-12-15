import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { pipBridge, type PipCard, type PipChat, type PipContext, type PipDock } from "./bridge";
import { PipCards, cardLabel, deckTree, treeCards } from "./deck";
import { PIP_SIZE, PipDeck, type PipCorner } from "./PipDeck";
import "./pip.css";

/**
 * The deck over the app's window (apps/desktop/pip.ts): the pages the chat in
 * front works on, and those of the chats started under it at any depth
 * (docs/orchestra.md), while the person is not already looking at them.
 * Clicks reach only the cards and their controls, never the pages: the agent
 * keeps its page, the person opens it in the panel to take it over.
 */
export function PipApp() {
  const t = useT();
  const bridge = pipBridge()!;
  const { cards: store, version } = usePipCards();
  const [context, setContext] = useState<PipContext>({ conversationId: "", area: null, obstacles: [], presented: false });
  const [size, setSize] = usePipSize();
  const [, relayout] = useState(0);
  // Codex remembers the corner per chat for the session.
  const corners = useRef(new Map<string, PipCorner>());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    void bridge.ready().then((state) => state && setContext(state.context));
    return bridge.on("context", (v) => setContext(v as PipContext));
  }, []);
  const dock = usePipDock();
  // The window stepped aside while the app's window moves, resizes or goes full screen
  // (pip.ts `ShellFollower`): the deck rests unseen, then fades in where it belongs.
  const [aside, setAside] = useState(false);
  useEffect(() => bridge.on("window", (v) => setAside(!!(v as { aside?: boolean } | null)?.aside)), []);
  // Brought back from the pill, the deck shows again over a chat it had been hidden for.
  useEffect(() => {
    if (dock === "app") setHidden((h) => (h.size ? new Set() : h));
  }, [dock]);
  // Hidden for a chat until its turn's pages are gone: for the chat in front, its tree's too.
  useEffect(() => {
    const front = context.conversationId;
    // The person's own pages do not count: they stay over every chat, hidden or not.
    const agents = (cards: PipCard[]) => cards.filter((c) => !c.pinned).length;
    const gone = (h: string) => (h === front ? !agents(store.listOf(deckTree(front, context.chats).tree)) : !agents(store.list(h)));
    if ([...hidden].some(gone)) setHidden((h) => new Set([...h].filter((x) => !gone(x))));
  }, [version, hidden, context]);

  const id = context.conversationId;
  const { tree, chats } = useMemo(() => deckTree(id, context.chats), [id, context.chats]);
  // «Nascondi per questa chat» sends its agents' pages away; the person's own stay.
  const { cards, more } = treeCards(store, id, tree, { ...context, hidden: hidden.has(id) });
  const show = dock === "app" && !!context.area && cards.length > 0;
  // The deck leaves before the window hides.
  const [mounted, setMounted] = useState(false);
  const last = useRef<{ cards: PipCard[]; id: string; more: number; chats: Map<string, PipChat> }>({ cards: [], id: "", more: 0, chats: new Map() });
  if (show) last.current = { cards, id, more, chats };
  useShowing(show ? cards : []);
  useEffect(() => {
    if (show) {
      setMounted(true);
      void bridge.visible(true);
    }
  }, [show]);

  // Clicks pass through to the app except over a card, a control, or while dragging.
  const deckActive = useRef(false);
  const over = useRef(false);
  const interactive = useRef(false);
  const sync = () => {
    const on = mounted && (over.current || deckActive.current);
    if (on !== interactive.current) {
      interactive.current = on;
      void bridge.interactive(on);
    }
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      over.current = !!(e.target as Element | null)?.closest?.("[data-hit]");
      sync();
    };
    window.addEventListener("mousemove", move);
    return () => window.removeEventListener("mousemove", move);
  }, [mounted]);

  const shown = show ? cards : last.current.cards;
  const owner = show ? id : last.current.id;
  const labels = show ? chats : last.current.chats;
  return (
    <div className={`pip-root ${aside ? "is-aside" : ""}`}>
      {mounted && shown.length > 0 && (
        <PipDeck
          mode="floating"
          cards={shown}
          more={show ? more : last.current.more}
          label={(card) => cardLabel(card, owner, labels)}
          area={context.area}
          obstacles={context.obstacles}
          corner={corners.current.get(owner) ?? "top-right"}
          onCorner={(c) => {
            corners.current.set(owner, c);
            relayout((n) => n + 1);
          }}
          size={size}
          onSize={setSize}
          still={aside}
          leaving={!show}
          onGone={() => {
            setMounted(false);
            deckActive.current = false;
            over.current = false;
            sync();
            void bridge.visible(false);
          }}
          // A page of a started chat opens in the panel of the chat in front, which stays.
          onOpen={(card) =>
            void bridge.open({ tabId: card.id, conversationId: card.conversationId, ...(card.conversationId !== owner ? { place: owner } : {}) })
          }
          onPromote={(cardId) => {
            store.promote(cardId);
            relayout((n) => n + 1);
          }}
          onHide={() => setHidden((h) => new Set([...h, owner]))}
          hideLabel={t("pip.hideForChat")}
          onDock={() => void bridge.dock("pill")}
          onUnpin={(cardId) => void bridge.unpin?.(cardId)}
          onVideo={(cardId) => void bridge.video?.(cardId)}
          onActive={(on) => {
            deckActive.current = on;
            sync();
          }}
        />
      )}
    </div>
  );
}

/**
 * Tells the desktop which cards this deck shows, when that changes: the front's pictures
 * come four times a second, the others' once, the cards out of view get none
 * (apps/desktop/pip-budget.ts). Nothing shown, or gone: nothing.
 */
export function useShowing(cards: PipCard[]) {
  const bridge = pipBridge();
  const key = cards.map((c) => c.id).join(",");
  useEffect(() => {
    if (!bridge?.showing) return;
    const ids = key ? key.split(",") : [];
    void bridge.showing({ front: ids[0] ?? null, ids });
  }, [key]);
  useEffect(() => () => void pipBridge()?.showing?.({ front: null, ids: [] }), []);
}

/** The pictures from the desktop, kept in deck order (shared by the pill). */
export function usePipCards() {
  const bridge = pipBridge();
  const store = useRef(new PipCards());
  const [version, bump] = useState(0);
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void bridge.ready().then((state) => {
      if (!alive || !state) return;
      for (const card of state.cards) store.current.set(card);
      bump((n) => n + 1);
    });
    const offs = [
      bridge.on("card", (v) => {
        store.current.set(v as PipCard);
        bump((n) => n + 1);
      }),
      bridge.on("drop", (v) => {
        store.current.drop(String(v));
        bump((n) => n + 1);
      }),
    ];
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, []);
  return { cards: store.current, version };
}

/** Where the deck lives: over the app, or under the pill. */
export function usePipDock() {
  const bridge = pipBridge();
  const [dock, setDock] = useState<PipDock>("app");
  useEffect(() => {
    if (!bridge) return;
    void bridge.ready().then((state) => state && setDock(state.dock));
    return bridge.on("dock", (v) => setDock(v === "pill" ? "pill" : "app"));
  }, []);
  return dock;
}

/** The deck's size, kept by the desktop and the same in every window that draws it. */
export function usePipSize() {
  const bridge = pipBridge();
  const [size, setSize] = useState(PIP_SIZE.initial);
  useEffect(() => {
    if (!bridge) return;
    void bridge.ready().then((state) => state && setSize(state.size));
    return bridge.on("size", (v) => typeof v === "number" && setSize(v));
  }, []);
  return [
    size,
    (next: number) => {
      setSize(next);
      void bridge?.size(next);
    },
  ] as const;
}
