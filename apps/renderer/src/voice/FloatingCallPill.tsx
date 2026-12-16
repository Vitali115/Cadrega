import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { Client } from "@cadrega/client";
import type { Item, RealtimeEngine } from "@cadrega/contracts";
import { botActivity } from "../../../../packages/client/src/bot-timeline";
import { Icon, useCell } from "../ui";
import { modelStore } from "../models";
import { settingsOpener } from "../settings/settingsOpener";
import { callNav } from "./callNav";
import {
  CallAvatar,
  CallBubbles,
  CallIcon,
  CallWave,
  VoiceMixer,
  useCall,
  useCallClock,
  useCallIdentity,
  useMixerEngines,
  useShownEntries,
  type MixerEngine,
} from "./callParts";
import {
  PILL_EXIT_MS,
  callTimer,
  clampPill,
  dragStarted,
  offersEngineSwitch,
  pillAnchor,
  pillFromAnchor,
  popoverPlace,
  sameRects,
  takenRects,
  voiceBadge,
  type Point,
  type Rect,
  type Size,
} from "./callFormat";
import { pillShows, type CallStore, type CallUiState } from "./callStore";
import { t, useT } from "../i18n";
import "./call-pill.css";

/**
 * The call, floating over the window (Voce & Chiamate 3.5): one compact capsule the person
 * drags anywhere and that stays over every chat — the face of whoever they talk to (the
 * Bot's Cubo in its colour, or the voice's live orb), the waveform and the timer, and four
 * buttons: the voice mixer, the live transcript, the microphone, hang up. The mixer and the
 * transcript open under it; a Bot's incoming call rings in it; what went wrong is said in it
 * with a way out. It is the call's one face: it comes in with a short spring and leaves with
 * a short fade, never cut.
 *
 * The same component in the app's own window (App.tsx) and alone in the native shell's
 * `call` surface (surfaces/CallSurface.tsx), which is told what it takes of the pointer
 * (`onRects`). The page that mounts it holds the call (callStore.ts `mount`).
 */
const ANCHOR_KEY = "cadrega.callPill.anchor";

type Anchor = { fx: number; fy: number };
function savedAnchor(): Anchor | null {
  try {
    const value = JSON.parse(localStorage.getItem(ANCHOR_KEY) ?? "null") as Anchor | null;
    return value && Number.isFinite(value.fx) && Number.isFinite(value.fy) ? { fx: Math.min(1, Math.max(0, value.fx)), fy: Math.min(1, Math.max(0, value.fy)) } : null;
  } catch {
    return null;
  }
}
const viewportNow = (): Size => (typeof window === "undefined" ? { width: 1280, height: 800 } : { width: window.innerWidth, height: window.innerHeight });
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export { pillShows };
/** The engine «Cambia motore voce» goes to: another one ready here, if any. */
export function otherEngine(engines: MixerEngine[], current: RealtimeEngine | null): MixerEngine | undefined {
  return engines.find((e) => e.ready && e.engine !== current);
}
/** The words beside the waveform: the running timer, or what the call is doing instead. */
export function pillStatus(state: Pick<CallUiState, "phase" | "switching" | "closing">, elapsed: number) {
  if (state.phase === "connecting") return state.switching ? t("voice.pill.switchingEngine") : t("voice.pill.connecting");
  if (state.phase === "ending" || state.closing) return t("voice.pill.ending");
  if (state.switching) return t("voice.pill.switchingVoice");
  return callTimer(elapsed);
}
/**
 * What is drawn of the pill: it shows as soon as the call does, and stays `PILL_EXIT_MS`
 * after the call's end to leave (`leaving`), with the call as it last was. With reduced
 * motion it goes at once.
 */
export function pillDrawn(shows: boolean, drawn: boolean): { drawn: boolean; leaving: boolean } {
  return { drawn: shows || drawn, leaving: !shows && drawn };
}

export function FloatingCallPill({
  client,
  onRects,
  onChat,
  top = 58,
}: {
  client: Client;
  /** What the pill and its open pieces take of the pointer, in the page's CSS pixels; none: nothing. */
  onRects?: (rects: Rect[]) => void;
  /** A chat the call made comes in front. */
  onChat?: (conversationId: string) => void;
  /** Where the pill first rests, from the window's top: under whatever the page keeps at its top centre. */
  top?: number;
}) {
  const [state, store] = useCall(client);
  // The page that draws the pill holds the call.
  const chat = useRef(onChat);
  chat.current = onChat;
  useEffect(() => store.mount({ select: (id) => chat.current?.(id) }), [store]);
  const shows = pillShows(state);
  // The call as it last showed: what the pill wears while it leaves.
  const last = useRef(state);
  if (shows) last.current = state;
  const [kept, setKept] = useState(shows);
  if (shows && !kept) setKept(true);
  const { drawn, leaving } = pillDrawn(shows, kept);
  useEffect(() => {
    if (!leaving) return;
    if (reducedMotion()) return setKept(false);
    const timer = setTimeout(() => setKept(false), PILL_EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const told = useRef<Rect[]>([]);
  useEffect(() => {
    if (drawn || !told.current.length) return;
    told.current = [];
    onRects?.([]);
  }, [drawn, onRects]);
  if (!drawn) return null;
  return <Pill client={client} state={shows ? state : last.current} leaving={leaving} store={store} onRects={onRects} told={told} top={top} />;
}

function Pill({
  client,
  state,
  leaving,
  store,
  onRects,
  told,
  top,
}: {
  client: Client;
  state: CallUiState;
  leaving: boolean;
  store: CallStore;
  onRects?: (rects: Rect[]) => void;
  told: { current: Rect[] };
  top: number;
}) {
  const t = useT();
  const identity = useCallIdentity(client, state);
  const catalog = useCell(modelStore(client).catalog);
  useEffect(() => void modelStore(client).load(), [client]);
  const engines = useMixerEngines(client, identity.conversation, !!catalog?.voice);
  const entries = useShownEntries(state);
  const live = state.phase === "live";
  const elapsed = useCallClock(state.call?.startedAt, live && !leaving);
  const [open, setOpen] = useState<"transcript" | "mixer" | null>(null);
  useEffect(() => {
    if (!live) setOpen(null);
  }, [live]);

  // -------------------------------------------------------------- placing
  const pill = useRef<HTMLDivElement>(null),
    pop = useRef<HTMLDivElement>(null),
    tag = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Size>(viewportNow);
  const [size, setSize] = useState<Size>({ width: 286, height: 48 });
  const [popSize, setPopSize] = useState<Size>({ width: 348, height: 320 });
  const [anchor, setAnchor] = useState<Anchor | null>(savedAnchor);
  const [drag, setDrag] = useState<Point | null>(null);
  const at = drag ?? (anchor ? pillFromAnchor(anchor, size, viewport) : clampPill({ x: (viewport.width - size.width) / 2, y: top }, size, viewport));
  useEffect(() => {
    const resize = () => setViewport(viewportNow());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => {
    const measure = () => {
      // The layout box, not the drawn one: the entry's scale must not move the pill's place.
      const p = pill.current;
      if (p && (Math.abs(p.offsetWidth - size.width) > 0.5 || Math.abs(p.offsetHeight - size.height) > 0.5)) setSize({ width: p.offsetWidth, height: p.offsetHeight });
      const o = pop.current;
      if (o && (Math.abs(o.offsetWidth - popSize.width) > 0.5 || Math.abs(o.offsetHeight - popSize.height) > 0.5)) setPopSize({ width: o.offsetWidth, height: o.offsetHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const el of [pill.current, pop.current]) if (el) observer.observe(el);
    return () => observer.disconnect();
  });
  const hasBotAvatar = !!identity.conversation?.bot;
  // What the page takes of the pointer, said whenever it moves or changes size: the places
  // where the pieces rest, so nothing is cut while they come in.
  const tagAt = { x: at.x + (hasBotAvatar ? 46 : 16), y: at.y + size.height - 6 };
  const place = popoverPlace({ ...at, ...size }, popSize, viewport);
  const report = useCallback(() => {
    if (!onRects) return;
    const box = (el: HTMLElement | null, x: number, y: number) => (el ? { left: x, top: y, width: el.offsetWidth, height: el.offsetHeight } : null);
    const rects = takenRects([box(pill.current, at.x, at.y), box(tag.current, tagAt.x, tagAt.y), box(pop.current, place.x, place.y)]);
    if (sameRects(rects, told.current)) return;
    told.current = rects;
    onRects(rects);
  }, [onRects, told, at.x, at.y, tagAt.x, tagAt.y, place.x, place.y]);
  useLayoutEffect(report);
  useEffect(
    () => () => {
      if (!told.current.length) return;
      told.current = [];
      onRects?.([]);
    },
    [onRects, told],
  );

  // ------------------------------------------------------------- dragging
  const press = useRef<{ from: Point; origin: Point; id: number; moved: boolean } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || leaving) return;
    // A slider or a field inside keeps its own drag.
    if ((e.target as HTMLElement).closest("input, select, textarea")) return;
    press.current = { from: { x: e.clientX, y: e.clientY }, origin: at, id: e.pointerId, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const to = { x: e.clientX, y: e.clientY };
    if (!p.moved) {
      if (!dragStarted(p.from, to)) return;
      p.moved = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    setDrag(clampPill({ x: p.origin.x + to.x - p.from.x, y: p.origin.y + to.y - p.from.y }, size, viewport));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (!p.moved) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const landed = drag ?? at;
    const next = pillAnchor(landed, size, viewport);
    setAnchor(next);
    setDrag(null);
    try {
      localStorage.setItem(ANCHOR_KEY, JSON.stringify(next));
    } catch {
      // A page without storage keeps the place for this call only.
    }
    // The click that ends a drag is not a press on the button under it.
    const swallow = (click: MouseEvent) => {
      click.stopPropagation();
      click.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  };

  // Escape, or a press elsewhere in the page, closes what is open under the pill.
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!pill.current?.contains(target) && !pop.current?.contains(target)) setOpen(null);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", down, true);
    };
  }, [open]);

  const run = (action: Promise<unknown>) => void action.catch(() => {});
  const conversationId = state.conversationId ?? state.call?.conversationId ?? null;
  const tint = { "--vc-tint": identity.tint, ...(identity.bubble ? { "--vc-bubble": identity.bubble, "--vc-bubble-ink": identity.bubbleInk } : {}) } as CSSProperties;
  const other = otherEngine(engines, state.engine);
  const status = pillStatus(state, elapsed);
  const clock = live && !state.switching && !state.closing;

  return (
    <div className="vc-layer" data-phase={state.phase} data-leaving={leaving ? "" : undefined} style={tint} inert={leaving || undefined}>
      <div
        ref={pill}
        className="vc-pill"
        data-phase={state.phase}
        data-dragging={drag ? "" : undefined}
        data-no-avatar={!hasBotAvatar && state.phase !== "ringing" && state.phase !== "failed" ? "" : undefined}
        data-call-pill=""
        style={{ transform: `translate3d(${at.x}px, ${at.y}px, 0)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="group"
        aria-label={state.phase === "ringing" ? t("voice.pill.ringingAria", { title: identity.title }) : t("voice.pill.callWithAria", { title: identity.title })}
      >
        {state.phase === "ringing" && state.ringing ? (
          <div className="vc-ring">
            <span className="vc-ring-face">
              <span className="vc-ring-halo" aria-hidden="true" />
              <span className="vc-ring-halo is-late" aria-hidden="true" />
              <CallAvatar identity={identity} state={state} size={40} />
            </span>
            <div className="vc-ring-words">
              <strong className="vc-ring-title">{identity.title}</strong>
              <span className="vc-ring-reason">{state.ringing.reason || t("voice.pill.ringingDefault")}</span>
            </div>
            <div className="vc-ring-actions">
              <button type="button" className="vc-btn is-end" aria-label={t("voice.pill.decline")} title={t("voice.pill.decline")} onClick={() => run(store.decline())}>
                <CallIcon name="hangup" />
              </button>
              <button type="button" className="vc-btn is-answer" aria-label={t("voice.pill.answer")} title={t("voice.pill.answer")} onClick={() => run(store.answer())}>
                <CallIcon name="phone" />
              </button>
            </div>
          </div>
        ) : state.phase === "failed" ? (
          <div className="vc-failed" role="alert">
            <span className="vc-failed-mark">
              <CallIcon name="warn" />
            </span>
            <div className="vc-failed-words">
              <strong className="vc-failed-title">{t("voice.pill.failedTitle")}</strong>
              <span className="vc-failed-say">{state.error?.message ?? t("voice.pill.failedFallback")}</span>
            </div>
            <button type="button" className="vc-btn is-close" aria-label={t("common.close")} title={t("common.close")} onClick={() => run(store.dismiss())}>
              <Icon name="close" />
            </button>
            <div className="vc-failed-actions">
              <button type="button" className="vc-chip is-strong" onClick={() => run(store.retry())}>
                <CallIcon name="retry" />
                {t("common.retry")}
              </button>
              {offersEngineSwitch(state.error?.kind ?? "other") && (
                <button
                  type="button"
                  className="vc-chip"
                  onClick={() => {
                    if (other) return run(store.retry(other.engine));
                    run(store.dismiss());
                    settingsOpener()?.("voice");
                  }}
                >
                  <CallIcon name="sliders" />
                  {other ? t("voice.pill.useOtherEngine", { engine: other.label }) : t("voice.pill.changeEngine")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {hasBotAvatar && (
              <button
                type="button"
                className="vc-who"
                aria-label={conversationId ? t("voice.pill.openChatAria", { title: identity.title }) : identity.title}
                title={conversationId ? t("voice.pill.openChatTip", { title: identity.title }) : identity.title}
                disabled={!conversationId}
                onClick={() => conversationId && callNav.openChat(conversationId)}
              >
                <CallAvatar identity={identity} state={state} size={32} levels={() => store.levels()} />
              </button>
            )}
            {hasBotAvatar ? (
              <span className="vc-mid">
                {live ? (
                  <CallWave active={!state.switching} levels={() => store.levels()} bars={13} />
                ) : (
                  <span className="vc-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
                <span className="vc-time" data-clock={clock ? "" : undefined} role={clock ? "timer" : "status"}>
                  {status}
                </span>
              </span>
            ) : (
              <button
                type="button"
                className="vc-mid is-link"
                aria-label={conversationId ? t("voice.pill.openChatAria", { title: identity.title }) : identity.title}
                title={conversationId ? t("voice.pill.openChatTip", { title: identity.title }) : identity.title}
                disabled={!conversationId}
                onClick={() => conversationId && callNav.openChat(conversationId)}
              >
                {live ? (
                  <CallWave active={!state.switching} levels={() => store.levels()} bars={13} />
                ) : (
                  <span className="vc-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
                <span className="vc-time" data-clock={clock ? "" : undefined} role={clock ? "timer" : "status"}>
                  {status}
                </span>
              </button>
            )}
            <span className="vc-actions">
              <button
                type="button"
                className="vc-btn"
                aria-label={t("voice.pill.voiceAndEngine")}
                title={state.engine ? t("voice.pill.voiceAndEngineTip", { badge: voiceBadge(state.engine, state.voice) }) : t("voice.pill.voiceAndEngine")}
                aria-expanded={open === "mixer"}
                disabled={!live || state.closing}
                onClick={() => setOpen(open === "mixer" ? null : "mixer")}
              >
                <CallIcon name="sliders" />
              </button>
              <button
                type="button"
                className="vc-btn"
                aria-label={t("voice.pill.liveTranscript")}
                title={t("voice.pill.liveTranscript")}
                aria-expanded={open === "transcript"}
                disabled={!live}
                onClick={() => setOpen(open === "transcript" ? null : "transcript")}
              >
                <CallIcon name="caption" />
              </button>
              <button
                type="button"
                className="vc-btn"
                aria-label={state.muted ? t("voice.pill.unmuteMic") : t("voice.pill.muteMic")}
                title={state.muted ? t("voice.pill.unmuteMic") : t("voice.pill.muteMic")}
                aria-pressed={state.muted}
                data-muted={state.muted ? "" : undefined}
                disabled={!live}
                onClick={() => run(store.toggleMute())}
              >
                <Icon name={state.muted ? "micOff" : "mic"} />
              </button>
              <button
                type="button"
                className="vc-btn is-end"
                aria-label={state.phase === "connecting" ? t("voice.pill.cancelCall") : t("voice.call.hangup")}
                title={state.phase === "connecting" ? t("voice.pill.cancelCall") : t("voice.call.hangup")}
                disabled={state.phase === "ending"}
                onClick={() => run(store.hangup())}
              >
                <CallIcon name="hangup" />
              </button>
            </span>
          </>
        )}
      </div>
      {(state.working || state.notice) && state.phase !== "ringing" && state.phase !== "failed" && (
        <div ref={tag} className="vc-tag" data-kind={state.notice ? "notice" : "working"} role="status" style={{ transform: `translate3d(${tagAt.x}px, ${tagAt.y}px, 0)` }}>
          {state.notice ? (
            state.notice
          ) : (
            <>
              <span className="vc-tag-dot" aria-hidden="true" />
              <WorkingWords client={client} conversationId={conversationId} />
            </>
          )}
        </div>
      )}
      {open && live && (
        <div
          ref={pop}
          className="vc-pop"
          data-kind={open}
          data-up={place.up ? "" : undefined}
          style={{ transform: `translate3d(${place.x}px, ${place.y}px, 0)`, maxHeight: Math.max(140, place.room) }}
          role="dialog"
          aria-label={open === "transcript" ? t("voice.pill.liveTranscript") : t("voice.pill.voiceAndEngine")}
        >
          {open === "transcript" ? (
            <>
              <header className="vc-pop-head">
                <span className="vc-pop-title">{t("voice.pill.transcriptTitle")}</span>
                <span className="vc-live-mark">
                  <i aria-hidden="true" />
                  {state.talker === "assistant" ? t("voice.pill.talkerAssistant") : state.talker === "user" ? t("voice.pill.talkerUser") : t("voice.pill.talkerLive")}
                </span>
              </header>
              <CallBubbles entries={entries} live fade empty={t("voice.pill.transcriptEmpty")} />
            </>
          ) : (
            <VoiceMixer
              engines={engines}
              value={{ engine: state.engine ?? "grok", voice: state.voice, speed: state.speed, language: state.language }}
              busy={state.switching}
              live
              onChange={(patch) => run(store.update(patch))}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Describe the current chat step in the same first person used on the call. */
export function workingWords(items: readonly Item[], conversationId: string | null, runId: string | null | undefined) {
  const mine = conversationId ? items.filter((item) => item.conversationId === conversationId) : [];
  const words = mine.length && runId ? botActivity(mine as Item[], runId) : "";
  if (!words || words === "Sta pensando…" || words === "Aspetta i sottoagenti…" || words === "Thinking…" || words === "Waiting for subagents…") return t("voice.call.working");
  return words.replace(/^Sta /, "Sto ");
}
function WorkingWords({ client, conversationId }: { client: Client; conversationId: string | null }) {
  const t = useT();
  const ids = useCell(client.ids),
    layout = useCell(client.layout),
    conversations = useCell(client.conversations);
  const runId = conversations.find((c) => c.id === conversationId)?.runId;
  const words = useMemo(() => {
    const items = ids.flatMap((id) => {
      const item = client.items.get(id)?.get();
      return item ? [item] : [];
    });
    return workingWords(items, conversationId, runId);
  }, [client, ids, layout, conversationId, runId, t]);
  return <>{words}</>;
}
