import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { watchAgentTint } from "../agentTintWatch";
import { Client, httpTransport } from "@cadrega/client";
import { shownStopTarget, type Conversation, type ModelSelection, type Page, type QueuedMessage } from "@cadrega/contracts";
import { useCell, Icon } from "../ui";
import { tPlural, useT } from "../i18n";
import { appearanceStore } from "../appearance";
import { styleStore } from "../styles/store";
import { modelStore } from "../models";
import { voiceSession } from "../voice/session";
import { voiceSettings } from "../voice/settings";
import { voiceEngines } from "../voice/engines";
import { VoiceOrb } from "../voice/VoiceOrb";
import { useVoiceLook } from "../voice/useVoiceLook";
import "./pill.css";
import { syncGlass } from "./glass";
import { PipDeck } from "../pip/PipDeck";
import { usePipCards, usePipDock, usePipSize, useShowing } from "../pip/PipApp";
import { deckCards } from "../pip/deck";
import { pipBridge } from "../pip/bridge";
import "../pip/pip.css";
import { ChatMark } from "../orchestraChats";
import { consentShown, consentShownNow, fullRequest, pillCards, type Kind } from "./pillModel";
import { ConsentButton } from "./ConsentButton";
import { PillWork, finishedWords } from "./PillWork";
import { startPillVoice } from "./voiceStart";

/**
 * The pill over every app (canvas 04df24da, page «Pill fuori dall'app»): new
 * chat and voice chat, and a card for each chat at work. Codex's Mini overlay
 * × 1.18 in Cadrega's colours; it runs in its own always-on-top window.
 */
const bridge = () => window.cadregaDesktop?.pill;
const DECK = [
  { y: 0, s: 1 },
  { y: 9.4, s: 0.94 },
  { y: 18.9, s: 0.86 },
];
/** Codex's open list stops at half the work area less the bar and its gap (40 + 12, × 1.18), then scrolls. */
const trayLimit = () => Math.max(66, Math.floor(window.screen.availHeight / 2) - 47 - 14);
/** The root's top padding over the bar (pill.css), and the deck's gap from the bar when docked over it. */
const PAD_TOP = 14,
  DECK_GAP = 12;
/** At most this many cards follow their chat's summaries at once (PillWork.tsx `useFollower`). */
const FOLLOWED = 4;

/** Codex: one paragraph when the title is short and the text long. */
const inline = (title: string, text: string, kind: Kind) => kind !== "waiting" && title.length <= 20 && text.length > 40;
const excerpt = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);

/** Back over the chat: out of the pill, into the window (the reverse of «Invia alla pillola»'s). */
export function BackGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.4" />
      <path d="M10.6 5.4 6.4 9.6M6.4 6.1v3.5h3.5" />
    </svg>
  );
}

export function PillApp() {
  const t = useT();
  const [client] = useState(() => new Client(httpTransport()));
  const conversations = useCell(client.conversations),
    approvals = useCell(client.approvals),
    catalog = useCell(modelStore(client).catalog),
    settings = useCell(voiceSettings(client).state),
    call = useCell(voiceSession(client).state);
  // Shown only after Settings → Voice is read, so a pill turned off never flashes.
  const [settingsRead, setSettingsRead] = useState(false);
  useEffect(() => {
    void client.refresh();
    void appearanceStore(client).load();
    styleStore(client).load();
    void modelStore(client).load();
    // The sub-agents' marks follow Settings › Providers › Sub-agents in this window.
    const untint = watchAgentTint(client);
    void voiceSettings(client)
      .load()
      .then(() => setSettingsRead(true));
    return () => {
      untint();
      client.dispose();
    };
  }, [client]);
  // The desktop's shortcuts follow Settings → Voice.
  useEffect(() => {
    void bridge()?.shortcuts({ pill: settings.pill ? settings.pillShortcut : "", voice: settings.voiceShortcut });
  }, [settings.pill, settings.pillShortcut, settings.voiceShortcut]);
  useEffect(() => {
    if (settingsRead) void bridge()?.setVisible(settings.pill);
  }, [settings.pill, settingsRead]);
  // The orb in the voice's look. Settings › Voice is another window that tells this
  // one nothing: read it again when the pill shows, and as a call starts (voiceStart.ts).
  const orbLook = useVoiceLook(client);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") void voiceSettings(client).load(true);
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [client]);

  /* ---------------------------------------------------------------- cards */
  const since = useRef(Date.now());
  const [dismissed, setDismissed] = useState<Record<string, number>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  // A card for each chat the person started, the chats its agent started inside it (pillModel.ts).
  const cards = useMemo(
    () =>
      pillCards({ conversations, approvals, since: since.current, dismissed }).map((card) => {
        const { c, kind, approval } = card;
        const text =
          kind === "running"
            ? c.voice
              ? t("pill.status.voiceRunning")
              : t("pill.status.processing")
            : kind === "waiting"
              ? approval?.title || (card.asks.length ? tPlural("pill.status.asksReply", card.asks.length) : t("pill.status.waitingInput"))
              : kind === "failed"
                ? t("pill.status.blocked")
                : (texts[c.runId ?? c.id + c.updatedAt] ?? texts[c.id] ?? "") || finishedWords(card);
        return { ...card, text };
      }),
    [conversations, approvals, dismissed, texts, t],
  );
  // The work's time and figure, as each card's tree says them (PillWork.tsx), beside its title.
  const [metas, setMetas] = useState<Record<string, ReactNode>>({});
  const meta = useCallback((id: string) => (node: ReactNode) => setMetas((m) => (m[id] === node ? m : { ...m, [id]: node })), []);
  const openChat = useCallback((id: string) => void bridge()?.open(id), []);
  // The first words of the answer, read once per finished turn.
  useEffect(() => {
    for (const card of cards) {
      if (card.kind !== "done" || texts[card.c.id] !== undefined) continue;
      setTexts((prev) => ({ ...prev, [card.c.id]: "" }));
      void client
        .request<Page>({ method: "timeline.page", conversationId: card.c.id, limit: 8 })
        .then((page) => {
          const last = [...page.items].reverse().find((i) => i.kind === "assistant" && i.text.trim());
          setTexts((prev) => ({ ...prev, [card.c.id]: last ? excerpt(last.text) : "" }));
        })
        .catch(() => {});
    }
  }, [cards, client, texts]);
  // A chat that moves again has news again: its text is read anew when it ends.
  const seen = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const c of conversations) {
      if (seen.current[c.id] && seen.current[c.id] !== c.updatedAt && c.state === "running")
        setTexts((prev) => {
          if (!(c.id in prev)) return prev;
          const { [c.id]: _gone, ...rest } = prev;
          return rest;
        });
      seen.current[c.id] = c.updatedAt;
    }
  }, [conversations]);

  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const [composing, setComposing] = useState<string | null>(null);
  const many = cards.length > 1;
  const deck = many && !expanded;
  // The window out of sight (the pill turned off): nothing is followed.
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  useEffect(() => {
    const look = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  // The picture-in-picture sent to the pill: the pages of every chat at work,
  // under the bar, in place of the activity cards (Codex's pet host).
  const pip = usePipCards(),
    pipDock = usePipDock(),
    [pipSize, setPipSize] = usePipSize(),
    [, repip] = useState(0);
  // Five at most, as over the chat: the front and the most recently active; the rest a "+N".
  const { shown: pipCards, more: pipMore } = deckCards(pipDock === "pill" ? pip.cards.list() : [], "");
  useShowing(pipCards);
  // The cards at work in sight follow their chat's summaries, a few at most (PillWork.tsx).
  const followed = new Set(
    visible && !hidden ? cards.filter((k) => k.kind === "running" || k.kind === "waiting").slice(0, FOLLOWED).map((k) => k.c.id) : [],
  );
  // Whose page is at the front of the deck: its chat's mark and title on the deck's bar.
  const pipOwner = pipCards[0] ? conversations.find((c) => c.id === pipCards[0]!.conversationId) : undefined;
  // Back over the chat: the app comes in front with the chat in front, or with the chat whose
  // page leads the deck when the chat in front has none of them (apps/desktop/pip-home.ts).
  const deckBack = () => void pipBridge()?.dock("app", pipCards[0]?.conversationId);
  useEffect(() => {
    if (cards.length < 2) setExpanded(false);
  }, [cards.length]);

  /* ---------------------------------------------------------------- actions */
  const selection = (c?: Conversation): ModelSelection =>
    c
      ? { provider: c.provider, providerInstanceId: c.providerInstanceId, model: c.model, effort: c.effort ?? "", fast: !!c.fast }
      : modelStore(client).defaultSelection();
  // With a voice in front of the agent (Settings › Voice), the chat starts with the
  // loadout's default, whatever its provider; with Codex's own voice, on Codex.
  const voiceEngine = settings.realtime.engine;
  const engineStates = useCell(voiceEngines(client).state);
  useEffect(() => {
    if (voiceEngine !== "codex") void voiceEngines(client).load();
  }, [client, voiceEngine]);
  const voiceReady =
    !!navigator.mediaDevices &&
    (voiceEngine === "codex" ? !!catalog.voice : !!engineStates?.find((e) => e.engine === voiceEngine)?.available);
  // The engine is read again as the call starts: Settings may have changed it in the app's window.
  // A call that does not start says why, under the bar, for a while.
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  useEffect(() => {
    if (!voiceNote) return;
    const timer = setTimeout(() => setVoiceNote(null), 8000);
    return () => clearTimeout(timer);
  }, [voiceNote]);
  const startVoice = async () => {
    try {
      setVoiceNote(await startPillVoice(client));
    } catch (error) {
      const why = String(error).replace(/^Error: /, "");
      client.error.set(why);
      setVoiceNote(why);
    }
  };
  useEffect(() => bridge()?.on("voice", () => void (voiceSession(client).busy ? null : startVoice())), [client]);
  const newChat = async (text: string) => {
    if (!text.trim()) return;
    setComposing(null);
    void bridge()?.focus(false);
    try {
      const s = selection();
      const c = await client.request<Conversation>({
        method: "conversation.create",
        projectless: true,
        nameHint: text,
        provider: s.provider,
        providerInstanceId: s.providerInstanceId,
      });
      await client.request({ method: "run.start", conversationId: c.id, text, selection: s });
      setHidden(false);
    } catch (error) {
      client.error.set(String(error).replace(/^Error: /, ""));
    }
  };
  const follow = async (c: Conversation, text: string) => {
    setReply(null);
    void bridge()?.focus(false);
    if (!text.trim()) return;
    try {
      if (c.state === "running" || c.state === "approval") {
        const queued = await client.request<QueuedMessage>({
          method: "queue.add",
          id: crypto.randomUUID(),
          conversationId: c.id,
          text,
          selection: selection(c),
        });
        await client.request({ method: "queue.send", conversationId: c.id, id: queued.id, revision: queued.revision, mode: c.canSteer ? "steer" : "next_turn" });
      } else await client.request({ method: "run.start", conversationId: c.id, text });
    } catch (error) {
      client.error.set(String(error).replace(/^Error: /, ""));
    }
  };
  const chevron = () => {
    if (hidden) {
      setHidden(false);
      setExpanded(false);
    } else if (expanded && many) setExpanded(false);
    else setHidden(true);
  };

  /* ---------------------------------------------------------------- drag */
  // Codex moves its bar from anywhere on it: past 4 px a press is a drag, and
  // the click it would have been is dropped.
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const dragged = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    press.current = { x: e.screenX, y: e.screenY, dragging: false };
    dragged.current = false;
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p) return;
    if (!p.dragging) {
      if (Math.hypot(e.screenX - p.x, e.screenY - p.y) < 4) return;
      p.dragging = true;
      dragged.current = true;
      // Captured only once it is a drag: a plain click still reaches its button.
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* a pointer that is already gone */
      }
      void bridge()?.drag({ phase: "start", x: p.x, y: p.y });
    }
    void bridge()?.drag({ phase: "move", x: e.screenX, y: e.screenY });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const p = press.current;
    press.current = null;
    if (p?.dragging) void bridge()?.drag({ phase: "end", x: e.screenX, y: e.screenY });
    // The click a drag would produce comes right after; any later one is a real click.
    setTimeout(() => (dragged.current = false), 0);
  };
  const dragHandlers = {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onClickCapture: (e: React.MouseEvent) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };

  /* ---------------------------------------------------------------- window */
  const root = useRef<HTMLDivElement>(null);
  // The room above the bar on its screen (pill.ts): the deck docks over the bar only where it fits.
  const [room, setRoom] = useState(() => window.screenY - ((screen as Screen & { availTop?: number }).availTop ?? 0));
  useEffect(() => bridge()?.on("room", (v) => typeof v === "number" && setRoom(v)), []);
  const pipBox = useRef<HTMLDivElement | null>(null);
  const [pipHeight, setPipHeight] = useState(0);
  useLayoutEffect(() => {
    const h = pipBox.current?.offsetHeight ?? 0;
    if (h && h !== pipHeight) setPipHeight(h);
  });
  const deckAbove = pipHeight + DECK_GAP <= room;
  useLayoutEffect(() => {
    const el = root.current!;
    const report = () => {
      const r = el.getBoundingClientRect();
      // What stands above the bar (the deck docked over it): the window grows upward by it.
      const bar = el.querySelector(".pl-bar")?.getBoundingClientRect();
      const above = bar ? Math.max(0, Math.round(bar.top - r.top - PAD_TOP)) : 0;
      void bridge()
        ?.size({ width: Math.ceil(r.width), height: Math.ceil(r.height), above })
        .then((answer) => answer && setRoom(answer.room));
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    report();
    return () => observer.disconnect();
  }, []);
  // Real glass under the bar and the cards where the desktop has it (macOS):
  // the page then paints only what sits on the glass.
  const [glass, setGlass] = useState(false);
  useEffect(() => {
    let alive = true,
      stop: (() => void) | undefined;
    void bridge()
      ?.glassKind?.()
      .then((kind) => {
        if (!alive || !kind || !root.current) return;
        setGlass(true);
        stop = syncGlass(root.current, (surfaces) => void bridge()?.glass?.(surfaces));
      });
    return () => {
      alive = false;
      stop?.();
    };
  }, []);
  // Clicks reach the pill only over its own shapes; elsewhere they go to the app below.
  useEffect(() => {
    let on = false;
    const move = (e: MouseEvent) => {
      const over = !!(e.target as Element | null)?.closest?.("[data-hit]");
      if (over !== on) void bridge()?.interactive((on = over));
    };
    window.addEventListener("mousemove", move);
    return () => window.removeEventListener("mousemove", move);
  }, []);

  /* ---------------------------------------------------------------- render */
  const tint = cards.some((c) => c.kind === "waiting" || c.kind === "failed") ? "attention" : cards[0]?.kind === "done" ? "success" : "";
  const voicePhase = call.phase;
  const live = voicePhase === "active" || voicePhase === "stopping";
  const heights = useRef<Record<string, number>>({});
  const [, relayout] = useState(0);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // A card's body grows by itself (its chats' rows, «Per te», PillWork.tsx): the list is laid out again.
  const cardSizes = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    // Only a height that really changed lays the list out again: each observation reports at once,
    // and a card's ref is called again (let go, then taken) on every render.
    const observer = (cardSizes.current = new ResizeObserver((entries) => {
      const ids = Object.entries(cardRefs.current);
      const moved = entries.some((entry) => {
        const id = ids.find(([, el]) => el === entry.target)?.[0];
        return id !== undefined && heights.current[id] !== (entry.target as HTMLElement).offsetHeight;
      });
      if (moved) relayout((n) => n + 1);
    }));
    for (const el of Object.values(cardRefs.current)) if (el) observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    let changed = false;
    for (const card of cards) {
      const h = cardRefs.current[card.c.id]?.offsetHeight ?? 66;
      if (heights.current[card.c.id] !== h) {
        heights.current[card.c.id] = h;
        changed = true;
      }
    }
    if (changed) relayout((n) => n + 1);
  });
  let y = 0;
  const placed = cards.map((card, i) => {
    const h = heights.current[card.c.id] ?? 66;
    if (!deck) {
      const top = y;
      y += h + 9;
      return { card, top, scale: 1, behind: false, opacity: 1 };
    }
    const d = DECK[Math.min(i, 2)];
    const top = i === 0 ? 0 : (heights.current[cards[0].c.id] ?? 66) + d.y - h * d.s;
    return { card, top, scale: d.s, behind: i > 0, opacity: i >= 3 ? 0 : 1 };
  });
  const listHeight = !cards.length ? 0 : deck ? (heights.current[cards[0].c.id] ?? 66) + DECK[Math.min(cards.length, 3) - 1].y : y - 9;
  const scrolls = !deck && listHeight > trayLimit();
  const trayHeight = scrolls ? trayLimit() : listHeight;
  // Which ends of a scrolling list hide cards: only those fade.
  const [ends, setEnds] = useState({ top: false, bottom: true });
  const scrolled = (el: HTMLDivElement) => {
    const next = { top: el.scrollTop > 1, bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1 };
    if (next.top !== ends.top || next.bottom !== ends.bottom) setEnds(next);
  };

  // The deck docked here (docs/browser.md, «Pill»): over the bar, the chats' cards staying under
  // it (the owner, 15 November 2026: «mettilo pure sopra, così che sotto ho le chat»); under the
  // cards instead when the screen has no room above the bar for it.
  const deckBlock = pipCards.length > 0 && (
    <div className={`pl-pip ${deckAbove ? "is-above" : "is-below"}`} ref={pipBox}>
            {/* The way back, always in sight (docs/browser.md, «Pill»): the pages and their chats stay. */}
            <div className="pl-pip-head" data-hit>
              <span className="pl-pip-what">
                <ChatMark provider={pipOwner?.provider} size={15} />
                <span className="pl-pip-title">{pipOwner?.title ?? t("pill.pip.agentPages")}</span>
                <span className="pl-pip-count">{tPlural("pill.pip.pageCount", pip.cards.list().length)}</span>
              </span>
              <button type="button" className="pl-pip-back" title={t("pill.pip.returnTip")} onClick={deckBack}>
                <BackGlyph />
                {t("pill.pip.returnToChat")}
              </button>
            </div>
            <PipDeck
              mode="pill"
              cards={pipCards}
              more={pipMore}
              size={pipSize}
              onSize={setPipSize}
              onOpen={(card) => void pipBridge()?.open({ tabId: card.id, conversationId: card.conversationId })}
              onPromote={(id) => {
                pip.cards.promote(id);
                repip((n) => n + 1);
              }}
              onHide={deckBack}
              hideLabel={t("pill.pip.returnToChat")}
              pullRoom={!deckAbove}
              onUnpin={(id) => void pipBridge()?.unpin?.(id)}
              onVideo={(id) => void pipBridge()?.video?.(id)}
            />
          </div>
  );
  return (
    <div className="pl-root" ref={root} data-glass={glass ? "" : undefined} data-deck={pipCards.length ? (deckAbove ? "above" : "below") : undefined}>
      {deckAbove && deckBlock}
      <div className={`pl-bar ${composing !== null ? "is-composing" : ""}`}>
        {composing !== null ? (
          <form
            className="pl-compose"
            data-hit
            onSubmit={(e) => {
              e.preventDefault();
              void newChat(composing);
            }}
          >
            <input
              autoFocus
              value={composing}
              placeholder={t("pill.startNewChat")}
              aria-label={t("pill.startNewChat")}
              onChange={(e) => setComposing(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setComposing(null);
                  void bridge()?.focus(false);
                }
              }}
            />
            <button type="submit" className="pl-send" aria-label={t("pill.send")} disabled={!composing.trim()}>
              <Icon name="send" />
            </button>
          </form>
        ) : (
          <div className="pl-pill" data-hit {...dragHandlers}>
            <button
              type="button"
              className="pl-seg"
              aria-label={t("pill.startNewChat")}
              title={t("pill.startNewChat")}
              onClick={() => {
                setComposing("");
                void bridge()?.focus(true);
              }}
            >
              <Icon name="compose" />
            </button>
            {voiceReady && (
              <>
                <i className="pl-rule" />
                <div className={`pl-vslot ${live ? "is-live" : ""}`}>
                  {voicePhase === "idle" && (
                    <button type="button" className="pl-seg" aria-label={t("pill.voice.start")} title={t("pill.voice.start")} onClick={() => void startVoice()}>
                      <Icon name="wave" />
                    </button>
                  )}
                  {voicePhase === "starting" && (
                    <button type="button" className="pl-seg" aria-label={t("pill.voice.cancel")} title={t("pill.voice.cancel")} aria-busy="true" onClick={() => void voiceSession(client).stop()}>
                      <span className="pl-startdot" />
                    </button>
                  )}
                  {live && (
                    <>
                      <button
                        type="button"
                        className={`pl-seg pl-vbtn ${call.micMuted ? "is-off" : ""}`}
                        aria-label={call.micMuted ? t("pill.voice.unmuteMic") : t("pill.voice.muteMic")}
                        title={call.micMuted ? t("pill.voice.unmuteMic") : t("pill.voice.muteMic")}
                        onClick={() => voiceSession(client).toggleMic()}
                      >
                        <Icon name={call.micMuted ? "micOff" : "mic"} />
                      </button>
                      <i className="pl-vrule" />
                      <button type="button" className="pl-seg pl-orbbtn" aria-label={t("pill.voice.stop")} title={t("pill.voice.stop")} onClick={() => void voiceSession(client).stop()}>
                        <VoiceOrb mini look={orbLook} phase={voicePhase === "stopping" ? "stopping" : "active"} levels={() => voiceSession(client).levels()} />
                        <span className="pl-stopico">
                          <Icon name="stop" />
                        </span>
                      </button>
                      <i className="pl-vrule" />
                      <button
                        type="button"
                        className={`pl-seg pl-vbtn ${call.outMuted ? "is-off" : ""}`}
                        aria-label={call.outMuted ? t("pill.voice.unmuteAudio") : t("pill.voice.muteAudio")}
                        title={call.outMuted ? t("pill.voice.unmuteAudio") : t("pill.voice.muteAudio")}
                        onClick={() => voiceSession(client).toggleOut()}
                      >
                        <Icon name={call.outMuted ? "speakerOff" : "speaker"} />
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
            <div className={`pl-cslot ${cards.length ? "is-on" : ""}`}>
              <i className="pl-rule" />
              <button
                type="button"
                className="pl-seg"
                aria-label={hidden ? t("pill.activity.showAria", { count: cards.length }) : expanded && many ? t("pill.activity.collapse") : t("pill.activity.hide")}
                title={hidden ? t("pill.activity.show") : expanded && many ? t("pill.activity.collapse") : t("pill.activity.hide")}
                onClick={chevron}
              >
                {hidden ? (
                  <span className={`pl-bell ${cards.length ? "has-badge" : ""}`}>
                    <Icon name="bell" />
                    {cards.length > 0 && (
                      <span className="pl-badge" data-tint={tint}>
                        {cards.length}
                      </span>
                    )}
                  </span>
                ) : (
                  <Icon name="down" />
                )}
              </button>
            </div>
          </div>
        )}
      </div>
      {voiceNote && (
        <div className="pl-note" role="status">
          {voiceNote}
        </div>
      )}
      <div
        className={`pl-tray ${hidden ? "is-hidden" : ""} ${deck ? "is-deck" : ""}`}
        style={{ height: hidden ? 0 : trayHeight }}
      >
        <div
          className={`pl-scroll ${scrolls ? "is-scrolling" : ""}`}
          data-fade-top={scrolls && ends.top ? "" : undefined}
          data-fade-bottom={scrolls && ends.bottom ? "" : undefined}
          onScroll={(e) => scrolled(e.currentTarget)}
          ref={(el) => {
            if (el && !scrolls && el.scrollTop) el.scrollTop = 0;
          }}
        >
        <div className="pl-list" style={{ height: listHeight }}>
        {placed.map(({ card, top, scale, behind, opacity }, i) => {
          const { c, kind, text, approval } = card;
          const running = kind === "running";
          const open = reply?.id === c.id;
          const showControls = (hover === c.id && (!many || expanded)) || open;
          const flow = !running && kind !== "waiting" && inline(c.title, text, kind);
          // At work, or waiting on its tree: the line, «Per te» and its chats (PillWork.tsx).
          const work = running || (kind === "waiting" && (card.started.length > 0 || !approval));
          // A card the deck holds behind the third (opacity 0, unseen): its element stays (so it flies
          // out as the deck opens), at its last height, with nothing inside it: built for nobody, every
          // card was laid out, styled, re-rendered at every push and measured by the glass at every
          // frame (39 such cards at rest with a long catalogue, hundreds just after a cold start).
          const unseen = deck && opacity === 0;
          return (
            <div
              key={c.id}
              ref={(el) => {
                // A card that leaves is let go: neither the observer nor the map keeps its element.
                const was = cardRefs.current[c.id];
                if (was === el) return;
                if (was) cardSizes.current?.unobserve(was);
                if (el) {
                  cardSizes.current?.observe(el);
                  cardRefs.current[c.id] = el;
                } else delete cardRefs.current[c.id];
              }}
              data-hit
              className={`pl-card ${showControls ? "is-hover" : ""} ${running ? "two" : ""} ${behind ? "is-behind" : ""}`}
              data-glass-skip={unseen ? "" : undefined}
              style={{ transform: `translateY(${top}px) scale(${scale})`, zIndex: 100 - i, opacity, ...(unseen ? { height: heights.current[c.id] ?? 66 } : {}) }}
              onPointerEnter={() => setHover(c.id)}
              onPointerLeave={() => setHover((h) => (h === c.id ? null : h))}
              onClick={(e) => {
                if (deck) {
                  setExpanded(true);
                  return;
                }
                if ((e.target as Element).closest("button, input, form")) return;
                void bridge()?.open(c.id);
              }}
            >
              {unseen ? null : (<>
              <button
                type="button"
                className="pl-x"
                aria-label={t("pill.card.closeAria", { title: c.title })}
                onClick={(e) => {
                  e.stopPropagation();
                  // The card's own time, its tree's newest: closed until its work moves again.
                  setDismissed((d) => ({ ...d, [c.id]: card.at }));
                }}
              >
                <Icon name="close" />
              </button>
              <div className="pl-fg">
                <span className="pl-body">
                  {flow ? (
                    <span className="pl-t is-inline">
                      <span className="pl-who" data-state={kind}>
                        <ChatMark provider={c.provider} size={16} />
                        <i className="pl-dot" aria-hidden="true" />
                      </span>
                      <b>{c.title}</b>
                      <span className="pl-sep">•</span>
                      {text}
                    </span>
                  ) : (
                    <>
                      <span className="pl-head">
                        <span className="pl-t">
                          <span className="pl-who" data-state={kind}>
                            <ChatMark provider={c.provider} size={16} />
                            {kind !== "running" && <i className="pl-dot" aria-hidden="true" />}
                          </span>
                          <span className="pl-title">{c.title}</span>
                          {metas[c.id]}
                        </span>
                        {!work && (
                          <span className="pl-s">
                            <span className={running ? "pl-shimmer" : ""}>{text || (running ? t("pill.status.processing") : "")}</span>
                          </span>
                        )}
                      </span>
                      {work && (
                        <PillWork client={client} card={card} follow={followed.has(c.id)} approvals={approvals} onOpen={openChat} meta={meta(c.id)} />
                      )}
                    </>
                  )}
                </span>
                <span className="pl-acts">
                  <button
                    type="button"
                    className="pl-act"
                    aria-label={t("pill.card.replyAria", { title: c.title })}
                    aria-pressed={open}
                    onClick={(e) => {
                      e.stopPropagation();
                      setReply(open ? null : { id: c.id, text: "" });
                      void bridge()?.focus(!open);
                    }}
                  >
                    <Icon name="reply" />
                  </button>
                  {running && (
                    <button
                      type="button"
                      className="pl-act is-stop"
                      aria-label={t("pill.card.stopAria", { title: c.title })}
                      // Wire 4: off while nothing nameable runs (no run, no residual work of a turn).
                      disabled={!c.voice && !shownStopTarget(c)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (c.voice) void client.request({ method: "voice.stop", conversationId: c.id }).catch(() => {});
                        else {
                          // Wire 4: the Stop names what it stops; nothing named, nothing armed.
                          const target = shownStopTarget(c);
                          if (target) void client.request({ method: "run.cancel", conversationId: c.id, target }).catch((err) => client.error.set(String(err)));
                        }
                      }}
                    >
                      <Icon name="stop" />
                    </button>
                  )}
                </span>
                {approval && kind === "waiting" && !open && (
                  // Keyed by its approval: a different permission is a different block and different buttons.
                  <div
                    key={approval.id}
                    className="pl-req"
                    // What its buttons may answer: this permission, as drawn (pillModel.ts `consentShownNow`).
                    data-permission={fullRequest(approval).fits ? consentShown(`own:${c.id}`, approval.id, fullRequest(approval).parts.map((part) => part.text).join("\n")) : undefined}
                  >
                    {/* Allowed or refused here only when what it asks is shown whole (pillModel.ts `fullRequest`). */}
                    {!approval.questions?.length && fullRequest(approval).whole
                      ? fullRequest(approval).parts.map((part, i) => (
                          <div key={i} className={part.code ? "pl-ask-code" : "pl-what pl-what-whole"}>
                            {part.text}
                          </div>
                        ))
                      : approval.detail && <div className="pl-what">{approval.detail}</div>}
                    {approval.questions?.length || !fullRequest(approval).fits ? (
                      // A question needs its answers, a long request its whole text: both in the chat.
                      <div className="pl-opts">
                        <button
                          type="button"
                          className="pl-opt is-main"
                          onClick={(e) => {
                            e.stopPropagation();
                            void bridge()?.open(c.id);
                          }}
                        >
                          {approval.questions?.length ? t("pill.approval.answerInCadrega") : t("common.open")}
                        </button>
                      </div>
                    ) : (
                    <div className="pl-opts">
                      <button
                        type="button"
                        className="pl-opt"
                        onClick={(e) => {
                          e.stopPropagation();
                          // Only the permission this button was drawn for, while it is still the one drawn.
                          const drawn = approval.id;
                          if (!consentShownNow(`own:${c.id}`, drawn, fullRequest(approval).parts.map((part) => part.text).join("\n"))) return;
                          void client.request({ method: "approval.resolve", conversationId: approval.conversationId, runId: approval.runId, id: drawn, allow: false }).catch((err) => client.error.set(String(err)));
                        }}
                      >
                        {t("pill.approval.deny")}
                      </button>
                      {/* Armed on its own time on screen (ConsentButton.tsx); only this permission, while still the one drawn. */}
                      <ConsentButton
                        key={`${approval.id}\u0000${fullRequest(approval).parts.map((part) => part.text).join("\n")}`}
                        id={approval.id}
                        text={fullRequest(approval).parts.map((part) => part.text).join("\n")}
                        className="pl-opt is-main"
                        label={(approval.options?.find((o) => o.allow && o.scope === "once") ?? approval.options?.find((o) => o.allow))?.label ?? t("pill.approval.allow")}
                        onConsent={() => {
                          const drawn = approval.id;
                          if (!consentShownNow(`own:${c.id}`, drawn, fullRequest(approval).parts.map((part) => part.text).join("\n"))) return;
                          const option = approval.options?.find((o) => o.allow && o.scope === "once") ?? approval.options?.find((o) => o.allow);
                          void client
                            .request({ method: "approval.resolve", conversationId: approval.conversationId, runId: approval.runId, id: drawn, allow: true, ...(option ? { optionId: option.id } : {}) })
                            .catch((err) => client.error.set(String(err)));
                        }}
                      />
                    </div>
                    )}
                  </div>
                )}
                {open && (
                  <form
                    className="pl-follow"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void follow(c, reply!.text);
                    }}
                  >
                    <input
                      autoFocus
                      value={reply!.text}
                      placeholder={t("pill.follow.placeholder")}
                      aria-label={t("pill.follow.aria", { title: c.title })}
                      onChange={(e) => setReply({ id: c.id, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setReply(null);
                          void bridge()?.focus(false);
                        }
                      }}
                    />
                  </form>
                )}
              </div>
              </>)}
            </div>
          );
        })}
        </div>
        </div>
      </div>
      {!deckAbove && deckBlock}
    </div>
  );
}
