import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useT } from "../i18n";
import { basename, Icon, useCell } from "../ui";
import { relativeTime, StatusGlyph, type Status } from "../Sidebar";
import { chatsAtWork, PROVIDER_LABELS, ownStatus, rowStatus, sidebarStatus } from "../sidebarView";
import { ProviderMark } from "../ModelPicker";
import { BotMark, lookOf } from "../bots/BotMark";
import { GroupAvatar } from "../bots/GroupAvatar";
import { CHAT_TAB, NEW_CHAT, workspaceStore, type PanelState } from "../workspaceState";
import { tabTitle } from "../WorkspacePanel";
import { EDGE, Loop, PANORAMA, PANORAMA_KEY, rubber, SPACES, Spring } from "./physics";
import { scrollableInside, Tracker, WheelGesture, type Axis } from "./wheel";
import { activeChats, movesetOrder } from "./activity";
import { KEEP, exposeTabs, forgetGone, keep, keptTabs, readyTabs } from "./expose";
import { arrange, type Size } from "./windows";
import { chatStill, draftSpace, setDraftSpace } from "./spaces";
import { captureStill, getStill, pageStill, rememberStill, useStill } from "../tabStills";
import { pageCover } from "../chatOverlay";
import { appearanceStore } from "../appearance";
import { sidebarHeld } from "../sidebarState";
import "./moveset.css";

/**
 * Cadrega's moveset (docs/moveset.md). It moves the real chat and its real panel,
 * #workspace, never a picture or a copy. The sidebar stays.
 *
 *   two fingers sideways, ⌃⌘← ⌃⌘→        the chat beside: the chat follows the
 *                                          fingers, then the next one slides in
 *   ⌘ + two fingers up / down, ⌃⌘↑ ⌃⌘↓,  the Panoramica: the chat and every tab of
 *   ⌘ twice (once to shut it)              its panel, the real components, each a
 *                                          screen scaled to fit
 */
interface Props {
  client: Client;
  selected: string;
  conversations: Conversation[];
  onSelect: (id: string) => Promise<void> | void;
}
/**
 * The swipe, after WebKit's own (ViewGestureController: 15 px of hysteresis before
 * a swipe starts; on release it completes past half of a 400 px swipe, or with the
 * fingers still going 0.4 px/ms its way; it dims at most 12 %):
 *
 *   START    the chat stays put until the fingers went this far sideways
 *   COMMIT   this far and the next chat comes in at once, the fingers still down
 *   on lift  short of that, the next one comes in only if they were still moving
 *            its way at FLICK (px/s), past FLICK_MIN; otherwise the chat goes home,
 *            so half a swipe turned back undoes itself
 */
const START = 15,
  COMMIT = 120,
  FLICK = 400,
  FLICK_MIN = 40;
/** The chat follows the fingers 1:1 this far, then with growing resistance. */
const REACH = 140;
/** How much it dims at most while it follows, as WebKit's swipe does. */
const DIM = 0.12;
/** Where the chat coming in starts, from the side it comes from. */
const ENTRY = 96;
/** Up and down, in the Panoramica: the next chat's windows rise from further, and each from
 *  further still the further along the way it sits, so that the rows fan out and close up. */
const RISE = 150,
  FAN = 0.7;
/** How far the chat in front goes on, fading, before the next one mounts. */
const LEAVE = 56;
const LEAVE_MOTION = { w: 38, z: 1 } as const;
/** The picture-in-picture's own entrance (pip/PipDeck.tsx: stiffness 185, damping
 *  18): the chat coming in pops into place on it, a little lively. Leaving it
 *  shrinks and fades, as a card of the deck does. The deck's blur is left out: on
 *  the whole chat it costs a 120 Hz frame (15.7 ms measured, 9.4 without). */
const POP = { w: Math.sqrt(185), z: 18 / (2 * Math.sqrt(185)) } as const;
const SHRINK = 0.94;
/** The bar's labels opening into the spaces' pictures, as Mission Control's
 *  (2026-10-28 04.49.14: ≈ 350–450 ms), and the gap between two pictures. */
const BAR_MOTION = { w: 14, z: 1 } as const;
const THUMB_GAP = 18;
/**
 * Runs `then` once what was just mounted has been drawn: the GPU's thread that draws
 * into the layers is also the one that shows the frames, so a motion started before
 * it is done would stutter however it is played. Frames coming at the display's
 * rate again say it is (three in a row: the drawing comes in slices, with gaps). At
 * the most `most` ms from the first frame, which comes once the mount is laid out.
 */
function whenDrawn(then: () => void, most: number) {
  let from = 0,
    last = 0,
    frames = 0,
    even = 0,
    done = false,
    raf = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    then();
  };
  // A window drawing no frames does not wait for them. A timer that comes late says
  // the page was busy mounting, not that no frames come.
  const arm = () => {
    clearTimeout(timer);
    const due = performance.now() + most + 40;
    timer = setTimeout(() => (performance.now() - due > 40 ? arm() : run()), most + 40);
  };
  const tick = (now: number) => {
    if (!frames) from = now;
    const dt = now - last;
    last = now;
    frames++;
    if (frames > 1) frameTime = Math.min(frameTime, dt);
    even = frames > 1 && dt < frameTime * 1.5 ? even + 1 : 0;
    if (even >= 3 || now - from > most) return run();
    arm();
    raf = requestAnimationFrame(tick);
  };
  arm();
  raf = requestAnimationFrame(tick);
}
/** A window no more: what made it one goes, and it is what the page's styles say. */
function unwindow(el: HTMLElement) {
  el.style.transform = "";
  el.style.opacity = "";
  el.style.removeProperty("width");
  el.style.removeProperty("height");
  el.style.borderRadius = "";
}
/** The shortest frame seen so far: the display's rate. */
let frameTime = Infinity;
/** How long the Panoramica's windows may wait to be drawn: the chat stays in front meanwhile. */
const OPEN_WAIT = 300;
/** The name the workspace has while one chat crosses into the next (moveset.css). */
const CROSSING = "mv-workspace",
  OLD = `::view-transition-old(${CROSSING})`,
  NEW = `::view-transition-new(${CROSSING})`;
/** How long a page in front may take to go behind its still before the chat leaves anyway. */
const COVER_MOST = 90;
/** A chat coming in is at home once what is left of its springs is too little to see. */
const SETTLED_X = 0.75,
  SETTLED_V = 40,
  SETTLED_POP = 0.004;
/** How far a chat coming in has opened when it is fully seen. */
const SEEN_POP = 0.45;
/** Between one tab read ahead and the next: what the last one drew has time to end. */
const READ_AHEAD_STEP = 140;
/** What the chat in front's tabs drawn and not shown may take on the GPU. */
const READY_BYTES = 256 * 1024 * 1024;
/** A motion worked out ahead of time: one frame of it, and how long it may run at most. */
const REEL_STEP = 1 / 60,
  REEL_MOST = 180,
  /** How long past its end a motion is waited for, where no frames come. */
  REEL_GRACE = 500,
  /** Should a chat never arrive (a failed select), the moves are not held longer. */
  MOUNT_MOST = 2000;
type Box = Size & { x: number; y: number };
interface Crossing {
  transition: ViewTransition;
  /** Where the chat left from, the way it went, and what the next one brings. */
  from: number;
  dir: number;
  /** The next chat's slide, once it is mounted. */
  arrival: { dir: number; v: number } | null;
  /** When the last chat's own motion was last read, to go on from it to the picture's. */
  readAt: number;
  /** The picture going on alone, for as long as the next chat takes to mount. */
  alone: Animation[] | null;
  /** Both are on screen, and the compositor is playing them. */
  playing: boolean;
}
interface Reel {
  animations: Animation[];
  /** Every spring's position and speed, frame by frame: to take it over midway. */
  states: number[][];
  started: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}
/** The bar's height, the gap between windows, the windows' corner in their own
 *  pixels; the strip over the panel's body, and the panel's edge beside the chat. */
const BAR = 60,
  GAP = 22,
  RADIUS = 14,
  STRIP = 50,
  PANEL_EDGE = 1,
  CHAT_LEAST = 145;

/** The open bar: each space's picture, its centre, where the pictures start (under
 *  the island's top edge when the chrome draws one), and the band's height. */
interface BarGeom {
  tw: number;
  th: number;
  centers: number[];
  top: number;
  band: number;
}
/** The titlebar row over the island: chromeMotion's TITLEBAR. */
const TITLEBAR = 50;
interface Slot {
  key: string;
  x: number;
  y: number;
  /** The size the window is laid out at, and its scale here. */
  w: number;
  h: number;
  s: number;
}

export function Moveset({ client, selected, conversations, onSelect }: Props) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const store = workspaceStore(client);
  const panel = useCell(store.state);
  const approvals = useCell(client.approvals);
  const [overview, setOverview] = useState(false);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [geom, setGeom] = useState<BarGeom | null>(null);
  const draft = useCell(draftSpace);
  const live = useRef({ selected, conversations, onSelect, overview, panel, draft });
  live.current = { selected, conversations, onSelect, overview, panel, draft };

  const motion = useRef<Motion>(null!);
  if (!motion.current) motion.current = new Motion();
  const m = motion.current;
  m.bind({ root: () => root.current, live: () => live.current, setOverview, setSlots, setGeom, store, client });
  useEffect(() => m.attach(), [m]);
  // The chat that came in: placed at its side before its first paint, then home.
  useLayoutEffect(() => m.arrived(), [selected, m]);
  // The Panoramica's windows: laid out again when they change (another chat, a tab).
  const tabsKey = panel.tabs.map((t) => t.id).join();
  const bar = overview ? m.overviewOrder() : [],
    barKey = bar.join();
  useLayoutEffect(() => m.layout(), [overview, selected, tabsKey, panel.view, panel.open, barKey, m]);
  // The new chat of the "+" is a space until a conversation starts in it: a chat
  // that did not exist while the draft was in front came from it.
  const known = useRef<Set<string> | null>(null),
    previous = useRef(selected);
  useEffect(() => {
    if (!selected) known.current = new Set(live.current.conversations.map((c) => c.id));
  }, [selected]);
  useEffect(() => {
    if (previous.current === "" && selected && known.current && !known.current.has(selected)) setDraftSpace(false);
    previous.current = selected;
  }, [selected]);
  // The chat's other tabs are read ahead while it rests (mounted out of sight), so
  // the Panoramica opens with nothing to mount.
  useEffect(() => m.parkSoon(), [selected, tabsKey, panel.view, panel.open, panel.active, panel.width, overview, m]);
  useEffect(() => forgetGone(new Set(store.tabs.get().map((t) => t.id))), [store, tabsKey]);
  // The chats a move can bring in front next are read ahead, the nearest first: they show at
  // once. Another move does not put this off, or in a run of swipes nothing would ever be read.
  const warming = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (warming.current) return;
    warming.current = setTimeout(() => {
      warming.current = undefined;
      const now = live.current.selected,
        order = movesetOrder(client, live.current.conversations, now),
        i = order.indexOf(now);
      void client.warm(order.filter((id) => id && id !== now).sort((x, y) => Math.abs(order.indexOf(x) - i) - Math.abs(order.indexOf(y) - i)));
    }, 600);
  }, [selected, client]);
  useEffect(() => () => clearTimeout(warming.current), []);

  const chatOf = (id: string) => conversations.find((c) => c.id === id);
  const attention = new Set(approvals.map((a) => a.conversationId));
  const atWork = chatsAtWork(conversations);
  // The chats the sidebar holds among Completate, as its rows say them.
  const held = sidebarHeld(client);
  const conversation = chatOf(selected);
  const stateOf = (id: string) => {
    const c = chatOf(id);
    return !c ? "" : sidebarStatus(c, attention, held, atWork);
  };
  // A space's name, as Activity's rows give it: its state first (running, failed,
  // stopped, waiting for input), the title, then project | agent | how long ago.
  // On one line where there is room, the second half under the title where not.
  const label = (id: string) => {
    const c = chatOf(id),
      status: Status | null = c ? rowStatus(c, ownStatus(c, attention, held, atWork)) : null;
    const provider = c ? (c.runningProvider ?? c.provider) : null;
    // A Bot as its own pill: its face and its name, nothing else.
    if (c?.bot)
      return (
        <span className="mv-label is-bot-label">
          <span className="mv-label-lead is-face">
            {c.group ? <GroupAvatar conversations={conversations} members={c.group.members} size={22} /> : <BotMark look={lookOf(c.bot)} size={22} />}
          </span>
          <span className="mv-label-title">{c.bot.name || c.title}</span>
        </span>
      );
    return (
      <span className="mv-label">
        <span className="mv-label-lead" title={status?.label}>
          {status ? <StatusGlyph status={status} /> : <Icon name="chatBubble" />}
        </span>
        <span className="mv-label-text">
          <span className="mv-label-title">{c?.title ?? t("moveset.newChat")}</span>
          {c && provider && (
            <span className="mv-label-meta">
              <span className="mv-label-project">{c.bot ? c.bot.name : c.projectless ? t("moveset.chatFallback") : basename(c.cwd)}</span>
              <span className="sb-meta-sep" aria-hidden="true" />
              <span className="sb-harness" role="img" aria-label={PROVIDER_LABELS[provider]} title={PROVIDER_LABELS[provider]}>
                <ProviderMark provider={provider} />
              </span>
              <span className="sb-meta-sep" aria-hidden="true" />
              <span className="mv-label-age">{relativeTime(c.updatedAt)}</span>
            </span>
          )}
        </span>
      </span>
    );
  };
  return (
    <div className="mv-root" ref={root}>
      {overview && (
        <>
          {/* The band of spaces, as Mission Control's: the chats' names, and under the
              pointer each space's picture, as it looks at full size. */}
          <div
            className="mv-band"
            data-occludes=""
            onPointerEnter={() => m.hoverBar(true)}
            onPointerLeave={() => {
              m.hoverBar(false);
              m.hoverSpace(null);
            }}
            onPointerOver={(event) => m.hoverSpace((event.target as Element).closest<HTMLElement>("[data-chat]")?.dataset.chat || null)}
          >
            <div className="mv-band-ground" style={geom ? { top: geom.top - 12 } : undefined} />
            <div className="mv-bar">
              {bar.map((id) => (
                <button type="button" key={id || "new"} className={`mv-chip ${id === selected ? "is-current" : ""} ${chatOf(id)?.bot ? "is-bot" : ""}`} data-chat={id} data-state={stateOf(id)} aria-label={chatOf(id)?.bot?.name}>
                  {label(id)}
                </button>
              ))}
            </div>
            {geom && (
              <div className="mv-spaces" style={{ top: geom.top }}>
                {bar.map((id, i) => (
                  <div key={id || "new"} className="mv-space" style={{ left: (geom.centers[i] ?? 0) - geom.tw / 2, width: geom.tw }}>
                    <button type="button" className={`mv-thumb ${id === selected ? "is-current" : ""}`} data-chat={id} style={{ height: geom.th }}>
                      <SpaceStill id={id} />
                    </button>
                    {/* As a desktop's × in Spaces: the new chat's space goes. */}
                    {!id && (
                      <button type="button" className="icon-button mv-space-close" aria-label={t("moveset.closeNewChat")} data-tip={t("moveset.closeNewChat")}>
                        <Icon name="close" />
                      </button>
                    )}
                    <button type="button" className={`mv-chip ${id === selected ? "is-current" : ""} ${chatOf(id)?.bot ? "is-bot" : ""}`} data-chat={id} data-state={stateOf(id)} aria-label={chatOf(id)?.bot?.name}>
                      {label(id)}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {/* As Spaces' "+", at the top right: a new chat, a new space at the end. */}
            <button type="button" className="icon-button mv-new" aria-label={t("moveset.newChat")} data-tip={t("moveset.newChat")}>
              <Icon name="plus" />
            </button>
          </div>
          {/* Above each real window: where the pointer and the click land. */}
          {slots.map((slot) => {
            const tab = panel.tabs.find((t) => t.id === slot.key);
            return (
              <button
                type="button"
                key={slot.key}
                className="mv-window"
                data-window={slot.key}
                aria-label={tab ? tabTitle(tab) : (conversation?.title ?? t("moveset.newChat"))}
                style={{ left: slot.x, top: slot.y, width: slot.w * slot.s, height: slot.h * slot.s, borderRadius: m.radius * slot.s }}
              >
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}

/** A space's picture: the chat as it last looked at rest, at full size. */
function SpaceStill({ id }: { id: string }) {
  const still = useStill(chatStill(id));
  return still ? (
    <img src={still.image} alt="" draggable={false} />
  ) : (
    <span className="mv-thumb-empty">
      <Icon name="chatBubble" />
    </span>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

interface Bindings {
  root: () => HTMLDivElement | null;
  live: () => { selected: string; conversations: Conversation[]; onSelect: (id: string) => Promise<void> | void; overview: boolean; panel: PanelState; draft: boolean };
  setOverview: (open: boolean) => void;
  setSlots: (slots: Slot[]) => void;
  setGeom: (geom: BarGeom | null) => void;
  store: ReturnType<typeof workspaceStore>;
  client: Client;
}
interface Win {
  key: string;
  el: HTMLElement;
  rest: { x: number; y: number; s: number; hidden: boolean };
  slot: Slot;
  /** Laid out again while open: where it was drawn, or new (it grows in). */
  from: { x: number; y: number; s: number } | null;
  fresh: boolean;
  /** Where the last frame drew it, without the slide. */
  at: { x: number; y: number; s: number } | null;
}

class Motion {
  private b!: Bindings;
  private loop = new Loop((dt) => this.frame(dt));
  /** The chats' slide (px): the fingers, then the chat that came in settling. */
  x = new Spring(0, 0.25);
  /** The Panoramica: 0 the chat as it is, 1 its windows laid out. */
  p = new Spring(0, 0.001);
  /** Windows laid out again while it is open (a tab more, another chat): 0 → 1. */
  private lay = new Spring(1, 0.001);
  /** The bar: 0 the chats' names, 1 the spaces' pictures (the pointer on it). */
  private bar = new Spring(0, 0.002);
  private barOpen = false;
  private barTimer: ReturnType<typeof setTimeout> | undefined;
  private geom: BarGeom | null = null;
  /** The windows' corner, in their own (unscaled) pixels. */
  radius = RADIUS;
  private raw = 0;
  private switched = false;
  private axis: Axis | null = null;
  private tracker = new Tracker();
  /** The chat in front leaving: on the way the fingers went, fading (0 → 1). */
  private leaving: { id: string; dir: 1 | -1; v: number; from: number; origin: string } | null = null;
  private out = new Spring(0, 0.002);
  /** The next chat mounted at its side, waiting for its first frames. */
  private entering: { id: string; dir: number; v: number } | null = null;
  /** One chat crossing into the next, from when the last is pictured to when it is gone. */
  private crossing: Crossing | null = null;
  /** From the switch until it lands: it fades in as it comes home. */
  private arriving = false;
  /** The chat coming in: 0 small and blurred, 1 in place (it overshoots a little). */
  private pop = new Spring(1, 0.002);
  /** How small the chat gets leaving and coming in (the probe compares with 1). */
  shrink: number = SHRINK;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where the chat was when these fingers took it (it may be coming in still), and
   *  how far they had gone then (a swipe begun while a chat was changing). */
  private base = 0;
  private raw0 = 0;
  private grabbed = false;
  /** When the fingers last moved it: a flick is a release while still moving. */
  private lastMove = 0;
  /** Moves asked for while a chat was still changing, in order: they go once it lands. */
  private queued: { dir: 1 | -1; id?: string; slide: Axis }[] = [];
  /** The way chats go from one to the next: sideways; up and down too in the Panoramica. */
  private slide: Axis = "x";
  /** The way these fingers want to go. */
  private swipe: Axis = "x";
  private parkIdle = 0;
  /** The Panoramica's spaces read ahead: the timers, the space under the pointer,
   *  and the spaces whose chat and pages were read this time it opened. */
  private aheadTimer: ReturnType<typeof setTimeout> | undefined;
  private aheadIdle = 0;
  private hovered: string | null = null;
  private aheadRead = new Set<string>();
  /** A chat with a panel of its own beside it (a Bot's): where it lives, and which chat. */
  private ownChat: Box | null = null;
  private ownChatOf: string | null = null;
  private wins: Win[] = [];
  /** The tabs mount at rest first; the motion starts two frames later. */
  private mounting = false;
  private pending: (() => void) | null = null;
  private wheel = new WheelGesture({
    begin: (axis, event) => this.begin(axis, event),
    move: (d, t) => this.move(d, t),
    end: (t, cancelled) => this.end(t, cancelled),
  });
  /** The motion playing on the compositor, ahead of the main thread (see `play`). */
  private reel: Reel | null = null;
  /** While a motion is worked out ahead of time, what a frame would write goes here. */
  private take: Map<HTMLElement, { transform: string[]; opacity: string[] }> | null = null;
  private planned = false;
  /** Something moves on its own, on the compositor (the probes read it). */
  get playing() {
    return !!this.reel;
  }

  bind(b: Bindings) {
    this.b = b;
  }
  private host() {
    return this.b.root()?.parentElement ?? null;
  }
  private ws() {
    return document.getElementById("workspace");
  }
  attach() {
    const host = this.host();
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      if (this.wheel.feed(event)) event.preventDefault();
    };
    // As a view transition starts, a wheel event may be hit on the root, and the browser sends
    // all the rest of that gesture there: over here, it would go round `host` unread.
    const onRootWheel = (event: WheelEvent) => {
      if (event.target !== document.documentElement) return;
      const box = host.getBoundingClientRect();
      if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) this.wheel.feed(event);
    };
    const onKey = (event: KeyboardEvent) => this.onKey(event);
    const onKeyUp = (event: KeyboardEvent) => this.onKeyUp(event);
    // ⌘ twice counts only alone: a click or a scroll with it held is something else.
    const spoil = () => (this.tap.clean = false);
    const onClick = (event: MouseEvent) => this.onClick(event);
    const onResize = () => {
      this.ownChatOf = null;
      this.layout();
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("wheel", onRootWheel, { passive: true });
    // Capture: the Panoramica reads its keys before any field does.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", spoil, true);
    window.addEventListener("wheel", spoil, { capture: true, passive: true });
    host.addEventListener("click", onClick, true);
    window.addEventListener("resize", onResize);
    const off = window.cadregaDesktop?.moveset?.onSwipe((direction) => {
      if (direction === "left") this.step(1);
      else if (direction === "right") this.step(-1);
      else if (direction === "up") this.setOverview(true, PANORAMA_KEY);
      else if (direction === "down") this.setOverview(false, PANORAMA_KEY);
    });
    const offFingers = window.cadregaDesktop?.moveset?.onFingers?.((phase, momentum, dx, dy, t) => this.wheel.fingers(phase, momentum, dx, dy, t));
    // Whether macOS will speak, and how its clock stands: asked when nothing delays the answer.
    const hellos = [0, 1000, 4000].map((wait) => setTimeout(() => requestIdleCallback(() => window.cadregaDesktop?.moveset?.fingersHello?.(), { timeout: 2000 }), wait));
    // The probe reads the motion's numbers (.test-data/moveset/probe.mjs).
    (window as unknown as { __moveset?: unknown }).__moveset = this;
    return () => {
      host.removeEventListener("wheel", onWheel);
      window.removeEventListener("wheel", onRootWheel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", spoil, true);
      window.removeEventListener("wheel", spoil, true);
      host.removeEventListener("click", onClick, true);
      window.removeEventListener("resize", onResize);
      off?.();
      offFingers?.();
      hellos.forEach(clearTimeout);
      exposeTabs.set(null);
      this.wheel.dispose();
      this.loop.stop();
      this.catchUp();
      this.endCrossing();
      this.x.set(0);
      this.p.set(0);
      this.closed();
      this.rest();
      clearTimeout(this.parkTimer);
      cancelIdleCallback(this.parkIdle);
      clearTimeout(this.aheadTimer);
      cancelIdleCallback(this.aheadIdle);
    };
  }

  /* ── input ── */
  private begin(axis: Axis, event: WheelEvent) {
    // A chat still coming in: nobody can mean what it has under the pointer, not yet at rest.
    // Sideways, these fingers are one more swipe.
    const passing = axis === "x" && !!(this.leaving || this.entering || this.arriving),
      // In the Panoramica nothing else scrolls: up and down go from chat to chat as well.
      upDown = axis === "y" && !event.metaKey && this.b.live().overview && !scrollableInside(event.target, this.host(), "y");
    if (event.defaultPrevented && !passing) return false;
    // Sideways, two fingers are enough, unless what is under them scrolls sideways
    // itself (a code block, a table, the strip): then only with ⌘. Down and up,
    // two fingers keep scrolling; the Panoramica needs ⌘.
    if (axis === "x" ? !event.metaKey && !passing && scrollableInside(event.target, this.host(), "x") : !event.metaKey && !upDown) return false;
    // ⌘ and two fingers up open the windows, down only put them back: a wheel that is
    // not ours leaves whatever is playing alone.
    if (axis === "y" && !this.b.live().overview && event.deltaY < 0) return false;
    this.catchUp();
    this.tracker.reset();
    if (axis === "x" || upDown) {
      // A new gesture is always a new move: the tail of the last one never gets
      // here (wheel.ts swallows it, late events included). If the last chat is
      // still leaving or mounting, this one counts and moves once that one lands.
      this.raw = 0;
      this.switched = false;
      this.grabbed = false;
      this.swipe = axis;
      if (!this.leaving && !this.entering) this.aim(axis);
    } else {
      this.raw = this.p.x;
      this.p.hold(this.p.x);
      if (!this.b.live().overview) this.open();
    }
    this.axis = upDown ? "x" : axis;
    this.ws()?.setAttribute("data-moveset", "");
    return true;
  }
  private move(d: number, t: number) {
    if (this.axis === "x") {
      if (this.switched) return; // one chat per gesture; the rest of it is the settle
      this.raw += d;
      // The last move is still under way: these fingers count, and show once it lands.
      if (this.leaving || this.entering) return;
      this.catchUp();
      // The real chat follows the fingers from where they took it (a chat still
      // coming in is taken where it is): 1:1, then with resistance; with nothing
      // beside it, a rubber band. Nothing is decided until they lift.
      this.lastMove = t;
      if (!this.grabbed) {
        // Hysteresis: a few pixels sideways are not a swipe yet.
        if (Math.abs(this.raw) < START) return;
        this.grabbed = true;
        this.base = this.x.x;
        this.raw0 = this.raw;
      }
      const moved = this.raw - this.raw0,
        dir = Math.sign(this.raw),
        next = this.neighbour(dir),
        far = Math.abs(moved);
      // Far enough: the next chat comes in now, as the fingers go on.
      if (next && far >= COMMIT && Math.sign(moved) === dir) {
        this.switched = true;
        this.go(next, dir as 1 | -1, this.tracker.speed, this.swipe);
        return;
      }
      const follow = next ? Math.sign(moved) * (far <= REACH ? far : REACH + rubber(far - REACH, 420)) : rubber(moved, 260);
      const x = this.base - follow;
      this.x.hold(x);
      this.tracker.add(t, x);
    } else if (this.axis === "y") {
      this.catchUp();
      this.raw += d / 300;
      const v = this.raw < 0 ? rubber(this.raw, 1) * 0.3 : this.raw > 1 ? 1 + rubber(this.raw - 1, 1) * 0.2 : this.raw;
      this.p.hold(v);
      this.tracker.add(t, v);
    }
    this.loop.wake();
  }
  private end(t = performance.now(), cancelled = false) {
    if (this.axis === "x" && !this.switched) {
      // Lifted: far enough, or a flick the same way, brings the next chat in; less,
      // or turned back, and the chat goes home. macOS taking it back is a chat going home.
      const dir = Math.sign(this.raw) as 1 | -1 | 0,
        changing = this.leaving || this.entering,
        // Beside the chat coming in, which only its landing says.
        next = dir && !cancelled ? changing || this.neighbour(dir) : null,
        // A flick is a release while the fingers still move (momentum starting); after
        // a pause they rested, and only how far they went counts.
        moving = t - this.lastMove < 40,
        v = moving ? this.tracker.speed : 0,
        flick = moving && -Math.sign(v) === dir && Math.abs(v) > FLICK && Math.abs(this.raw) > FLICK_MIN;
      // A swipe made while the last chat was changing could not come in on the way:
      // as far as COMMIT, it counts on lift too.
      if (next && dir && (flick || Math.abs(this.raw) >= COMMIT)) {
        this.switched = true;
        // Still mid-change: it waits for that one to land, as a key does.
        if (changing) this.queued.push({ dir, slide: this.swipe });
        else this.go(next as string, dir, v, this.swipe);
      } else if (this.grabbed) void this.x.to(0, EDGE, v);
    }
    const wasY = this.axis === "y";
    this.axis = null;
    if (wasY) this.setOverview(cancelled ? this.b.live().overview && this.raw > 0.5 : this.p.x + this.tracker.speed * 0.1 > 0.5, PANORAMA, this.tracker.speed);
    this.wake();
  }
  /** ⌘ pressed and let go alone, twice within 400 ms, opens the Panoramica; once
   * shuts it, as if it were twice. */
  private tap = { down: 0, clean: false, last: 0 };
  private onKey(event: KeyboardEvent) {
    if (event.key === "Meta") {
      if (!event.repeat) this.tap = { ...this.tap, down: event.timeStamp, clean: true };
    } else {
      this.tap = { down: 0, clean: false, last: 0 };
    }
    if (event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        // A key held down goes on as it lands, and does not pile up meanwhile.
        if (event.repeat && (this.leaving || this.entering)) return;
        return this.step(event.key === "ArrowRight" ? 1 : -1);
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        return this.setOverview(event.key === "ArrowUp", PANORAMA_KEY);
      }
    }
    if (event.key === "Escape" && this.b.live().overview) {
      event.preventDefault();
      event.stopPropagation();
      this.setOverview(false, PANORAMA_KEY);
    }
  }
  private onKeyUp(event: KeyboardEvent) {
    // Settings › Moveset: it is the only thing ⌘ alone does.
    if (event.key !== "Meta" || !appearanceStore(this.b.client).state.get().doubleCommand) return;
    const t = event.timeStamp,
      tap = this.tap;
    if (!tap.clean || t - tap.down > 300) {
      this.tap = { down: 0, clean: false, last: 0 };
      return;
    }
    const open = this.b.live().overview;
    if (open || (tap.last && t - tap.last < 400)) {
      this.tap = { down: 0, clean: false, last: 0 };
      this.setOverview(!open, PANORAMA_KEY);
    } else {
      this.tap = { down: 0, clean: false, last: t };
      this.readNow();
    }
  }
  private onClick(event: MouseEvent) {
    const live = this.b.live(),
      target = event.target as Element;
    if (!live.overview) return;
    event.stopPropagation();
    // As Spaces' "+": a new chat comes in from the right, as the last space.
    // The new chat's ×: its space goes; if it was in front, the space before it comes.
    if (target.closest(".mv-space-close")) {
      setDraftSpace(false);
      if (!live.selected) {
        const order = this.overviewOrder().filter(Boolean);
        const back = order[order.length - 1];
        if (back) this.go(back, -1, 0);
      }
      return;
    }
    if (target.closest(".mv-new")) {
      setDraftSpace(true);
      if (live.selected) this.go("", 1, 0);
      return;
    }
    const chip = target.closest<HTMLElement>(".mv-chip, .mv-thumb");
    if (chip) {
      const id = chip.dataset.chat!,
        order = this.overviewOrder(),
        dir = order.indexOf(id) >= order.indexOf(live.selected) ? 1 : -1;
      if (id !== live.selected) this.go(id, dir, 0);
      return;
    }
    // The band's ground, between the pictures: nothing.
    if (target.closest(".mv-band")) return;
    // A window: that tab (or the chat) comes in front as the windows go back. It is
    // the one that flies home, not the one that was in front before.
    const win = target.closest<HTMLElement>(".mv-window");
    if (win) {
      const key = win.dataset.window!,
        panel = live.panel;
      this.promote(key, panel);
      if (key === "chat") {
        if (panel.open && panel.view === "full") this.b.store.select(CHAT_TAB);
      } else if (panel.view === "full" && panel.open) this.b.store.select(key);
      else this.b.store.show(key, "side");
    }
    this.setOverview(false, PANORAMA_KEY);
  }

  /* ── the chat beside ── */
  /** The Panoramica's row: the active chats of Activity, and the one in front. */
  overviewOrder() {
    const live = this.b.live(),
      active = activeChats(this.b.client, live.conversations),
      ids = live.selected && !active.includes(live.selected) ? [live.selected, ...active] : [...active];
    // The new chat of the "+": the last space, until a conversation starts in it.
    if ((!live.selected || live.draft) && !ids.includes("")) ids.push("");
    return ids;
  }
  private neighbour(dir: number) {
    if (!dir) return null;
    const live = this.b.live(),
      // The new chat's space is reached from the bar, not by swiping into it.
      order = live.overview ? this.overviewOrder().filter((id) => id || id === live.selected) : movesetOrder(this.b.client, live.conversations, live.selected),
      i = order.indexOf(live.selected);
    return i < 0 ? null : (order[i + dir] ?? null);
  }
  /** ⌃⌘← ⌃⌘→ and three fingers: the same move, from rest. */
  private step(dir: 1 | -1) {
    this.catchUp();
    // A chat still changing: this key waits for it to land, it is not lost.
    if (this.leaving || this.entering) {
      this.queued.push({ dir, slide: "x" });
      return;
    }
    const next = this.neighbour(dir);
    if (next) return this.go(next, dir, 0);
    // Nothing beside: a little resistance, nothing else.
    this.ws()?.setAttribute("data-moveset", "");
    this.x.set(0);
    void this.x.to(0, EDGE, -dir * 700);
    this.wake();
  }
  /**
   * The real workspace becomes `id`. The chat in front goes on the way the fingers
   * went, with their speed, fading out; once it is gone the next one mounts, out of
   * sight, and comes in from the other side. One move at a time.
   */
  private go(id: string, dir: 1 | -1, v: number, slide: Axis = "x") {
    this.catchUp();
    if (this.leaving || this.entering) {
      this.queued.push({ dir, id, slide });
      return;
    }
    this.aim(slide);
    const leaving = (this.leaving = { id, dir, v, from: this.x.x, origin: this.b.live().selected });
    this.ws()?.setAttribute("data-moveset", "");
    clearTimeout(this.parkTimer);
    this.out.set(0);
    // A page in front is a native view: it goes behind its still first, or the picture
    // of this chat would have a hole where it was. Nothing moves on the way, or it would tear.
    const cover = pageCover.now?.();
    if (!cover) return this.leave(leaving);
    void Promise.race([cover, new Promise((waited) => setTimeout(waited, COVER_MOST))]).then(() => this.leave(leaving));
  }
  private leave(leaving: NonNullable<Motion["leaving"]>) {
    if (this.leaving !== leaving) return;
    this.out.v = Math.min(24, Math.abs(leaving.v) / LEAVE);
    // Under fingers it goes on with them. The Panoramica's windows hold still: a chat's
    // many windows take the GPU's thread a while to draw, and nothing moves meanwhile.
    if (!this.b.live().overview) void this.out.to(1, LEAVE_MOTION);
    this.wake();
    const ws = this.ws();
    if (ws && !document.hidden) this.cross(ws, leaving.dir);
    // No frames to picture it in: the chat still changes.
    else this.swap();
  }
  /**
   * The chat in front stays in sight until the next is drawn, and they cross: no moment
   * with neither. There is only one workspace to show them in, so a view transition keeps
   * a picture of the last one, on the compositor, while the real one becomes the next
   * chat, unseen. As long as a view transition's callback runs, the page draws nothing and
   * reads no wheel, so that is over at once and the next chat mounts after it, with the app
   * alive around it. Until that is drawn the last one goes on moving, on its own reel; from
   * then its picture goes on from where it was, fading exactly as the next chat appears.
   */
  private cross(ws: HTMLElement, dir: number) {
    const root = document.documentElement;
    ws.style.viewTransitionName = CROSSING;
    root.style.viewTransitionName = "none";
    root.classList.add("mv-crossing");
    const transition = document.startViewTransition(() => void setTimeout(() => this.swap())),
      crossing: Crossing = (this.crossing = { transition, from: this.leaving!.from, dir, arrival: null, readAt: 0, alone: null, playing: false });
    void transition.ready.then(
      () => this.pictured(crossing),
      () => this.uncrossed(crossing),
    );
    // Over before its time (another view transition, in the viewer): what names it goes at once.
    void transition.finished.then(() => {
      if (this.crossing !== crossing) return;
      if (crossing.playing) this.catchUp();
      if (this.crossing === crossing) this.uncrossed(crossing);
    });
  }
  /** The pictures are there. With the next chat mounted they cross; if not, the last goes on alone. */
  private pictured(crossing: Crossing) {
    if (this.crossing !== crossing) return;
    if (crossing.arrival) return this.crossed(crossing);
    this.sync();
    const ws = this.ws(),
      root = document.documentElement,
      out = this.out.ghost(),
      frames = [{ transform: this.goneTo(crossing, out.x), opacity: "1" }];
    if (ws) {
      ws.style.transform = "";
      ws.style.opacity = "";
    }
    crossing.readAt = performance.now();
    do {
      out.step(REEL_STEP);
      frames.push({ transform: this.goneTo(crossing, out.x), opacity: "1" });
    } while (out.live && frames.length < REEL_MOST);
    crossing.alone = [
      root.animate(frames, { duration: (frames.length - 1) * REEL_STEP * 1000, fill: "both", easing: "linear", pseudoElement: OLD }),
      // Nothing of the next yet. And the transition lasts as long as something plays in it.
      root.animate({ opacity: [0, 0] }, { duration: 2 * MOUNT_MOST, fill: "both", pseudoElement: NEW }),
    ];
  }
  /** Both chats are on screen: the compositor takes them from here. */
  private crossed(crossing: Crossing) {
    if (this.crossing !== crossing || !crossing.arrival) return this.uncrossed(crossing);
    // Fingers took the next chat while it mounted: the real one follows them.
    if (this.held) return this.uncrossed(crossing);
    const e = crossing.arrival;
    // The last chat's own motion went on for as long as the next took to appear.
    this.out.step((performance.now() - crossing.readAt) / 1000);
    if (!this.out.live && !this.out.x) void this.out.to(1, LEAVE_MOTION);
    crossing.playing = true;
    for (const animation of crossing.alone ?? []) animation.cancel();
    crossing.alone = null;
    this.startArrival(e);
  }
  /** So far along the way chats go. */
  private along(v: number) {
    return this.slide === "y" ? `translate3d(0px,${v}px,0)` : `translate3d(${v}px,0,0)`;
  }
  /** Where the last chat's picture is, at this much of its leaving. */
  private goneTo(crossing: Crossing, out: number) {
    const gone = crossing.from - crossing.dir * LEAVE * out;
    // In the Panoramica its windows were pictured where they were, and it does not shrink.
    return this.b.live().overview ? `${this.along(gone - crossing.from)} scale(1)` : `${this.along(gone)} scale(${1 - (1 - this.shrink) * out})`;
  }
  /** No picture, or no more use for one: the real workspace is all there is. */
  private uncrossed(crossing: Crossing) {
    if (this.crossing !== crossing) return;
    const e = crossing.arrival;
    this.endCrossing();
    if (e) this.startArrival(e, SEEN_POP);
    this.wake();
  }
  /** The picture goes, whatever it was doing, and the real workspace is as the springs say. */
  private endCrossing() {
    const crossing = this.crossing;
    if (!crossing) return;
    this.crossing = null;
    for (const animation of crossing.alone ?? []) animation.cancel();
    crossing.transition.skipTransition();
    this.out.set(0);
    const ws = this.ws(),
      root = document.documentElement;
    if (ws) ws.style.viewTransitionName = "";
    root.style.viewTransitionName = "";
    root.classList.remove("mv-crossing");
  }
  /** The chat that came in, drawn: home on the Spaces spring, popping into place. */
  private startArrival(e: { dir: number; v: number }, pop = 0) {
    this.x.set(e.dir * this.entry);
    this.pop.set(pop);
    // Fingers may have taken it meanwhile: it still has to show. Fingers on the
    // Panoramica, or not past their first pixels, have not taken it.
    if (this.axis === "x" && this.grabbed && !this.switched) this.base = this.x.x;
    else {
      this.x.v = -e.dir * Math.min(4000, Math.abs(e.v));
      void this.x.to(0, SPACES);
    }
    void this.pop.to(1, POP);
    this.wake();
  }
  /** The way chats go next. A chat on its way keeps the way it came, or it would jump. */
  private aim(slide: Axis) {
    if (!this.x.live && !this.x.x) this.slide = slide;
  }
  /** How far from home a chat comes in. */
  private get entry() {
    return this.slide === "y" ? RISE : ENTRY;
  }
  /** The next of the moves asked for meanwhile that still is one: past the end of the row,
   *  or to a chat gone or already in front, there is nothing to do. */
  private nextMove() {
    const live = this.b.live();
    while (this.queued.length) {
      const { dir, id, slide } = this.queued.shift()!,
        next = id ?? this.neighbour(dir);
      if (next !== null && next !== live.selected && (!next || live.conversations.some((c) => c.id === next))) return { id: next, dir, slide };
    }
    return null;
  }
  /** Out of sight: the next chat mounts (its tabs too, as windows, in the Panoramica). */
  private swap() {
    this.catchUp();
    const l = this.leaving;
    if (!l) return;
    this.leaving = null;
    const live = this.b.live(),
      // Something else chose a chat meanwhile: that one is in front, and these moves are over.
      chosen = live.selected !== l.origin;
    if (chosen) this.queued = [];
    if (chosen || l.id === live.selected || (l.id && !live.conversations.some((c) => c.id === l.id))) {
      // Nothing to bring in after all: the chat comes back.
      this.sync();
      this.endCrossing();
      this.x.set(l.from - l.dir * LEAVE * 0.9);
      void this.x.to(0, SPACES);
      void this.pop.to(1, POP);
      this.arriving = true;
      this.wake();
      const next = this.nextMove();
      if (next) this.go(next.id, next.dir, 0, next.slide);
      return;
    }
    this.entering = { id: l.id, dir: l.dir, v: l.v };
    setTimeout(() => {
      if (this.entering !== e) return;
      this.sync();
      this.endCrossing();
      this.entering = null;
      this.queued = [];
      void this.x.to(0, SPACES);
      this.wake();
    }, MOUNT_MOST);
    const e = this.entering;
    this.arriving = true;
    if (!this.crossing) {
      this.out.set(0);
      this.x.set(l.dir * this.entry);
      this.render();
    }
    exposeTabs.set(live.overview ? l.id || NEW_CHAT : null);
    void live.onSelect(l.id);
  }
  /** Layout effect of the new chat: at the side before its first paint, then home. */
  arrived() {
    const e = this.entering;
    if (!e) return;
    const crossing = this.crossing,
      selected = this.b.live().selected;
    // Something else chose a chat meanwhile: these moves are over.
    if (selected !== e.id) this.queued = [];
    // More was asked for meanwhile: this chat was only on the way, and the next one mounts
    // behind the same picture.
    const next = this.nextMove();
    if (next) {
      this.entering = null;
      this.leaving = { id: next.id, dir: next.dir, v: 0, from: crossing?.from ?? this.x.x, origin: selected };
      return this.swap();
    }
    if (crossing) {
      // Mounted, unseen: the compositor still shows the last chat. Its motion is read here,
      // to go on from it, unless it is a picture already.
      this.sync();
      this.entering = null;
      crossing.arrival = e;
      const ws = this.ws();
      if (ws) {
        ws.style.transform = "";
        ws.style.opacity = "";
      }
      if (crossing.alone) this.crossed(crossing);
      else crossing.readAt = performance.now();
      return;
    }
    // No picture to come in behind (a hidden window, a transition cut short): at once, whole.
    this.catchUp();
    this.entering = null;
    this.startArrival(e, SEEN_POP);
  }

  /* ── Panoramica: the real windows ── */
  /** Measures where things are, then lets the panel mount every tab. */
  private open() {
    this.catchUp();
    const ws = this.ws();
    if (!ws || this.b.live().overview) return;
    // Its space's picture, if it has none yet or an old one: the page as it is
    // now, before the windows come apart.
    const still = getStill(chatStill(this.b.live().selected));
    if (!this.arriving && (!still || Date.now() - still.at > 5000)) captureStill(chatStill(this.b.live().selected), ws);
    ws.setAttribute("data-moveset", "");
    clearTimeout(this.parkTimer);
    // Every tab mounts where nothing moves yet (the ones not in front unseen; read
    // ahead, they are mounted already), so the mount's cost (a canvas, a terminal)
    // never lands inside the motion.
    this.mounting = true;
    this.aheadRead.clear();
    exposeTabs.set(this.owner());
    this.b.setOverview(true);
    whenDrawn(() => {
      this.mounting = false;
      const run = this.pending;
      this.pending = null;
      run?.();
      this.wake();
    }, OPEN_WAIT);
  }
  private setOverview(open: boolean, motion: { w: number; z: number }, v = 0) {
    this.catchUp();
    const live = this.b.live();
    if (!open && !live.overview) return;
    if (open && !live.overview) this.open();
    const run = () => {
      this.catchUp();
      void this.p.to(open ? 1 : 0, motion, v).then(() => {
        if (!open) this.closed();
        else this.readAheadSoon();
      });
      this.wake();
    };
    if (this.mounting) this.pending = run;
    else run();
  }
  private closed() {
    this.catchUp();
    for (const w of this.wins) unwindow(w.el);
    this.wins = [];
    this.ownChat = null;
    this.ownChatOf = null;
    clearTimeout(this.barTimer);
    this.barOpen = false;
    this.bar.set(0);
    this.host()?.classList.remove("mv-expose");
    // The tabs not in front stay mounted and drawn out of sight: opening it again
    // mounts, lays out and draws nothing.
    const owner = this.owner(),
      panel = this.b.live().panel,
      tabs = panel.tabs.map((t) => t.id);
    if (this.ws()?.querySelector("#tools-panel")) {
      keep(owner, tabs, owner);
      readyTabs.set(new Set(tabs.slice(0, this.readyMost(panel))));
    }
    exposeTabs.set(null);
    this.b.setSlots([]);
    this.b.setOverview(false);
    // Another chat on its way keeps what protects it until it lands (`rest`).
    const ws = this.ws();
    if (ws && !this.x.live && !this.arriving && !this.leaving && !this.entering) {
      ws.style.transform = "";
      ws.style.opacity = "";
      ws.removeAttribute("data-moveset");
    }
  }
  /** The store's scope of the chat in front. */
  private owner() {
    return this.b.live().selected || NEW_CHAT;
  }
  /**
   * Where each thing lives and the size it has there, which is the only one it ever
   * has: in front, parked or as a window, it never lays out again, on the way in or
   * out. Worked out from the chat's panel, not measured: another chat coming in front
   * in the Panoramica has never been laid out at home here. A Bot's chat has a panel
   * of its own beside it, measured as the Panoramica opens.
   */
  private homes(panel: PanelState, ws: HTMLElement) {
    // Its size in the layout: a rectangle would have the motion's scale in it.
    const width = ws.offsetWidth,
      all = ws.offsetHeight,
      height = all - STRIP,
      // As workspaceMotion.ts clamps it: the chat keeps its least width beside it.
      column = Math.min(panel.width, width - CHAT_LEAST),
      full: Size = { w: width - PANEL_EDGE, h: height },
      side: Size = { w: column - PANEL_EDGE, h: height },
      isFull = panel.open && panel.view === "full",
      isSide = panel.open && panel.view === "side";
    const tab: Box = isFull ? { x: PANEL_EDGE, y: STRIP, ...full } : { x: panel.swapped ? 0 : width - side.w, y: STRIP, ...side },
      chat: Box =
        this.ownChat ?? (isSide
          ? { x: panel.swapped ? column + PANEL_EDGE : 0, y: 0, w: width - column - PANEL_EDGE, h: all }
          : isFull
            ? { x: 0, y: STRIP, w: width, h: height }
            : { x: 0, y: 0, w: width, h: all });
    return { full, side, tab, chat };
  }
  /**
   * A Bot's chat has a panel of its own beside it, which `homes` cannot work out: its
   * place is measured, once for each chat that comes in, as it is out of the Panoramica
   * for a moment before anything is drawn.
   */
  private measureOwnChat(ws: HTMLElement, host: HTMLElement) {
    const selected = this.b.live().selected,
      agents = document.getElementById("agents");
    if (ws.querySelector("#tools-panel") || !agents) {
      this.ownChat = null;
      this.ownChatOf = null;
      return;
    }
    if (this.ownChatOf === selected) return;
    this.ownChatOf = selected;
    host.classList.remove("mv-expose");
    unwindow(agents);
    const r = ws.getBoundingClientRect(),
      k = r.width / ws.offsetWidth || 1,
      chat = agents.getBoundingClientRect();
    this.ownChat = { x: Math.round((chat.left - r.left) / k), y: Math.round((chat.top - r.top) / k), w: Math.round(chat.width / k), h: Math.round(chat.height / k) };
  }
  /** The parked tabs' sizes, on the panel's body: written only when they change. */
  private writeHomes(full: Size, side: Size) {
    const body = this.ws()?.querySelector<HTMLElement>("#tools-panel .tools-body"),
      key = `${full.w},${full.h},${side.w},${side.h}`;
    if (!body || body.dataset.homes === key) return;
    body.dataset.homes = key;
    body.style.setProperty("--tab-full-w", `${full.w}px`);
    body.style.setProperty("--tab-full-h", `${full.h}px`);
    body.style.setProperty("--tab-side-w", `${side.w}px`);
    body.style.setProperty("--tab-side-h", `${side.h}px`);
  }
  /** Soon after the chat comes to rest, its other tabs mount out of sight. */
  parkSoon() {
    clearTimeout(this.parkTimer);
    cancelIdleCallback(this.parkIdle);
    this.parkTimer = setTimeout(() => {
      this.parkIdle = requestIdleCallback(() => this.park(), { timeout: 1500 });
    }, 900);
  }
  private park() {
    const live = this.b.live(),
      ws = this.ws();
    if (!ws || live.overview) return;
    if (this.leaving || this.entering || this.arriving || this.x.live || this.wheel.touching || ws.hasAttribute("data-moveset")) return this.parkSoon();
    // Its space's picture for the Panoramica's bar, at rest and in full.
    const still = getStill(chatStill(live.selected));
    if (!still || Date.now() - still.at > 3000) captureStill(chatStill(live.selected), ws);
    const panel = live.panel;
    this.previewPages(panel, true);
    const homes = this.homes(panel, ws);
    this.writeHomes(homes.full, homes.side);
    this.readAheadSoon();
  }
  /**
   * The pictures of a panel's pages, wherever each page is drawn (the panel, the
   * agents' stage, the picture-in-picture): small, taken in the page's own
   * process, and only when the last is older than 10 s. The page in front of the
   * chat in front is live, and left out (`front`).
   */
  private previewPages(panel: PanelState, front: boolean) {
    const browser = window.cadregaDesktop?.browser;
    for (const t of panel.tabs) {
      const page = t.browser?.tabId;
      if (!page || !browser?.preview || (front && panel.open && t.id === panel.active)) continue;
      const last = getStill(pageStill(page));
      if (last && Date.now() - last.at < 10_000) continue;
      void browser
        .preview(page)
        .then((image) => image && rememberStill(pageStill(page), image))
        .catch(() => {});
    }
  }
  /** How many of a chat's tabs stay drawn: their layers are memory on the GPU, which
   *  the compositor may take back anyway when it runs short. */
  private readyMost(panel: PanelState) {
    const ws = this.ws();
    if (!ws) return 0;
    const { tab } = this.homes(panel, ws),
      bytes = tab.w * tab.h * devicePixelRatio ** 2 * 4;
    return Math.floor(READY_BYTES / Math.max(1, bytes));
  }
  /**
   * ⌘ once may be the first of two. What the Panoramica needs and reading ahead has
   * not got to yet starts now: nothing is moving for it to disturb, and with no second
   * ⌘ it was to be read ahead anyway.
   */
  private readNow() {
    const live = this.b.live(),
      ws = this.ws();
    if (!ws?.querySelector("#tools-panel") || live.overview || this.axis || this.leaving || this.entering || this.arriving) return;
    const panel = live.panel,
      homes = this.homes(panel, ws),
      still = getStill(chatStill(live.selected)),
      tabs = panel.tabs.filter((t) => !(panel.open && t.id === panel.active)).map((t) => t.id);
    if (!still || Date.now() - still.at > 5000) captureStill(chatStill(live.selected), ws);
    this.writeHomes(homes.full, homes.side);
    keep(this.owner(), tabs, this.owner());
    readyTabs.set(new Set(tabs.slice(0, this.readyMost(panel))));
  }
  /** The space under the pointer on the band is read ahead first. */
  hoverSpace(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    if (id) this.readAheadSoon();
  }
  /**
   * The Panoramica at rest reads its spaces ahead, so the one chosen comes in
   * with nothing to mount: their chats' pages (Client.warm) and their pages'
   * pictures at once, then their tabs, mounted out of sight one per idle moment
   * (keptTabs), the space under the pointer first, then the nearest. Never while
   * anything moves: a mount waits for the next still moment.
   */
  private readAheadSoon(delay = 120) {
    clearTimeout(this.aheadTimer);
    cancelIdleCallback(this.aheadIdle);
    this.aheadTimer = setTimeout(() => {
      this.aheadIdle = requestIdleCallback(() => this.readAhead(), { timeout: 800 });
    }, delay);
  }
  private readAhead() {
    const live = this.b.live();
    if (this.mounting || this.leaving || this.entering || this.arriving || this.x.live || this.p.live || this.lay.live || this.bar.live || this.wheel.touching)
      return this.readAheadSoon();
    // The chat in front first: its tabs mounted, then drawn, one at a time, so what
    // they cost never lands all at once on a gesture coming.
    // A Bot's chat has a panel of its own: nothing here to read ahead.
    if (!this.ws()?.querySelector("#tools-panel")) return;
    const front = this.owner(),
      own = live.panel.tabs.filter((t) => !(live.panel.open && t.id === live.panel.active)),
      kept = keptTabs.get().get(front) ?? [],
      drawn = readyTabs.get();
    if (!live.overview) {
      const mount = own.find((t) => !kept.includes(t.id));
      if (mount) {
        keep(front, [mount.id], front);
        return this.readAheadSoon(READ_AHEAD_STEP);
      }
      const draw = own.find((t) => !drawn.has(t.id));
      if (draw && drawn.size < this.readyMost(live.panel)) {
        readyTabs.set(new Set([...drawn, draw.id]));
        return this.readAheadSoon(READ_AHEAD_STEP);
      }
      return;
    }
    const order = this.overviewOrder(),
      at = order.indexOf(live.selected),
      near = order
        .filter((id) => id && id !== live.selected)
        .sort((a, b) => Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at)),
      spaces = (this.hovered && near.includes(this.hovered) ? [this.hovered, ...near.filter((id) => id !== this.hovered)] : near).slice(0, KEEP);
    if (spaces.some((id) => !this.aheadRead.has(id))) {
      void this.b.client.warm(near.slice(0, 6));
      for (const id of spaces)
        if (!this.aheadRead.has(id)) {
          this.aheadRead.add(id);
          this.previewPages(this.b.store.panel(id), false);
        }
    }
    // A hidden page draws nothing, and another chat's agents wait for their chat:
    // the rest is worth mounting.
    const others = keptTabs.get();
    for (const id of spaces) {
      const next = this.b.store
        .panel(id)
        .tabs.find((t) => !t.pinned && t.owner === id && t.type !== "browser" && t.type !== "agents" && !others.get(id)?.includes(t.id));
      if (!next) continue;
      keep(id, [next.id], front);
      return this.readAheadSoon(READ_AHEAD_STEP);
    }
  }
  /**
   * The window chosen goes home in place of the one in front: the chat to its
   * column; a tab to the panel. Beside the panel the chat stays where it is and
   * only the tab in front changes; in the full view the chosen one alone is in
   * front. Whatever leaves the front fades in its own place.
   */
  private promote(key: string, panel: PanelState) {
    const ws = this.ws();
    if (!ws) return;
    const side = panel.open && panel.view === "side",
      homes = this.homes(panel, ws),
      target = key === "chat" ? homes.chat : homes.tab;
    for (const w of this.wins) {
      if (w.key === key) w.rest = { x: target.x, y: target.y, s: 1, hidden: false };
      else if (side && w.key === "chat" && key !== "chat") continue;
      else if (!w.rest.hidden && !(side && key === "chat")) w.rest = { ...w.rest, hidden: true };
    }
  }
  /** The pointer on the band opens the spaces' pictures; off it, they close. */
  hoverBar(on: boolean) {
    if (!this.b.live().overview) return;
    clearTimeout(this.barTimer);
    const apply = (open: boolean) => {
      if (open === this.barOpen) return;
      this.catchUp();
      this.barOpen = open;
      void this.bar.to(open ? 1 : 0, BAR_MOTION);
      // The windows make room for the pictures, and take it back.
      this.layout();
      this.wake();
    };
    if (on) return apply(true);
    // As chats cross, what is under the pointer is for a moment the transition, not the band:
    // only a pointer still off it once they have crossed is gone.
    let crossed = !this.crossing;
    const off = () => {
      if (crossed) return apply(false);
      crossed = !this.crossing;
      this.barTimer = setTimeout(off, 140);
    };
    this.barTimer = setTimeout(off, 140);
  }
  /** The chat and every tab, each a window of one size, scaled to fill the area. */
  layout() {
    const live = this.b.live(),
      ws = this.ws(),
      host = this.host();
    if (!live.overview || !ws || !host) return;
    this.catchUp();
    this.measureOwnChat(ws, host);
    host.classList.add("mv-expose");
    const panel = live.panel,
      r = { width: ws.offsetWidth, height: ws.offsetHeight },
      elements: { key: string; el: HTMLElement }[] = [];
    const agents = document.getElementById("agents");
    if (agents) elements.push({ key: "chat", el: agents });
    for (const tab of panel.tabs) {
      const el = ws.querySelector<HTMLElement>(`[data-tab-body="${CSS.escape(tab.id)}"]`);
      if (el) elements.push({ key: tab.id, el });
    }
    // Where each window comes from: the chat from its column, the tab in front from
    // the panel; the others appear in their place, one after the other.
    const homes = this.homes(panel, ws),
      side = panel.open && panel.view === "side";
    this.writeHomes(homes.full, homes.side);
    // The band of spaces: one picture per chat, the workspace's shape, centred.
    // With the Bots in the rail the chrome draws an island whose top edge runs under
    // the titlebar: the pictures open below it, inside the island. Without it (the
    // Bots in the sidebar) they open from the top. The names stay in the titlebar.
    const island = !!document.getElementById("shell")?.classList.contains("mode-rail"),
      picturesTop = island ? TITLEBAR + 12 : 14;
    const spaces = this.overviewOrder().length,
      // Wide pictures, 16:9: most of the time they are small, and the top of a chat
      // (its header, its latest turn) says more than its full height.
      tw = Math.max(110, Math.min(240, (r.width - 160 - (spaces - 1) * THUMB_GAP) / Math.max(1, spaces))),
      th = Math.round((tw * 9) / 16),
      rowW = spaces * tw + (spaces - 1) * THUMB_GAP,
      geom: BarGeom = {
        tw,
        th,
        centers: Array.from({ length: spaces }, (_, i) => (r.width - rowW) / 2 + i * (tw + THUMB_GAP) + tw / 2),
        top: picturesTop,
        band: picturesTop + th + 6 + 28 + 12,
      };
    this.geom = geom;
    this.b.setGeom(geom);
    const barH = this.barOpen ? geom.band : BAR;
    const sizes = elements.map(({ key }) => (key === "chat" ? homes.chat : homes.tab) as Size),
      { placed, s } = arrange(sizes, r.width - 48, r.height - barH - 24, GAP);
    // Rounder windows: about 11 px on screen once laid out, whatever the scale.
    this.radius = Math.max(14, Math.min(40, 11 / s));
    const slots: Slot[] = elements.map(({ key, el }, i) => {
      const size = sizes[i]!;
      // Written on each element, not as variables on the workspace: a variable would
      // make the style of everything under it be computed again.
      el.style.setProperty("width", `${size.w}px`, "important");
      el.style.setProperty("height", `${size.h}px`, "important");
      el.style.borderRadius = `${this.radius}px`;
      return { key, x: 24 + placed[i]!.x, y: barH + placed[i]!.y, w: size.w, h: size.h, s };
    });
    // Already open (a tab more, another chat): each window springs from where it is
    // drawn to its new place; a new one grows in there.
    const before = new Map(this.wins.map((w) => [w.key, w.at])),
      windowsBefore = this.wins.map((w) => w.el),
      relayout = before.size > 0 && !this.mounting && !this.arriving && this.p.x > 0.5;
    this.wins = elements.map(({ key, el }, i) => {
      const isChat = key === "chat",
        inFront = isChat ? !panel.open || side || panel.active === CHAT_TAB : panel.open && panel.active === key,
        from = isChat ? homes.chat : homes.tab;
      return {
        key,
        el,
        slot: slots[i]!,
        rest: { x: from.x, y: from.y, s: 1, hidden: !inFront },
        from: relayout ? (before.get(key) ?? null) : null,
        fresh: relayout && !before.has(key),
        at: null,
      };
    });
    // Another chat's tabs stay mounted, parked: nothing of being a window goes with them.
    for (const el of windowsBefore) if (!elements.some((e) => e.el === el)) unwindow(el);
    if (relayout) {
      this.lay.set(0);
      void this.lay.to(1, PANORAMA_KEY);
    }
    this.b.setSlots(slots);
    this.render();
    this.wake();
  }

  /* ── the frame ── */
  /** Fingers are on the motion. Once a swipe has changed chat, the rest of it is only
   *  its settling: one chat per gesture. */
  private get held() {
    return this.axis === "y" || (this.axis === "x" && !this.switched);
  }
  /** Something is on its way: on the compositor, unless fingers are holding it. */
  private wake() {
    if (this.held) {
      this.loop.wake();
      return;
    }
    // What changes the motion catches up with it first: a reel still here is still right.
    // While the next chat mounts there is nothing to play it on yet (`crossed`).
    if (this.planned || this.reel || (this.crossing && !this.crossing.playing && (!this.leaving || this.crossing.alone))) return;
    this.planned = true;
    queueMicrotask(() => {
      this.planned = false;
      this.play();
    });
  }
  private get springs() {
    return [this.x, this.p, this.lay, this.out, this.bar, this.pop];
  }
  private get moving() {
    return this.springs.some((s) => s.live) || !!this.leaving;
  }
  /** One step of the motion: springs, then what they decide. */
  private advance(dt: number) {
    for (const s of this.springs) s.step(dt);
    if (this.arriving && !this.entering && !this.x.live && !this.pop.live && this.x.x === 0) this.arriving = false;
  }
  /** Under the fingers: the main thread follows them, frame by frame. */
  private frame(dt: number) {
    if (!this.held) {
      this.wake();
      return false;
    }
    this.advance(dt);
    this.render();
    return true;
  }
  /**
   * A motion nobody's fingers are on is worked out ahead of time and handed to the
   * compositor: the same springs and the same frames, run here in advance, then
   * played by the compositor thread at the display's rate, with nothing asked of
   * the main thread. Whatever it is doing meanwhile (a chat mounting, a list
   * measuring, a page arriving), the motion does not stop for it, and no style is
   * computed again along the way. Hyprland moves windows the same way: the surfaces
   * stay what they are, and only the compositor knows they are moving.
   */
  private play() {
    this.sync();
    if (this.held) return this.loop.wake();
    if (!this.moving) return this.rest();
    const real = { x: this.x, p: this.p, lay: this.lay, out: this.out, bar: this.bar, pop: this.pop },
      arriving = this.arriving;
    this.x = real.x.ghost();
    this.p = real.p.ghost();
    this.lay = real.lay.ghost();
    this.out = real.out.ghost();
    this.bar = real.bar.ghost();
    this.pop = real.pop.ghost();
    const take = (this.take = new Map()),
      states: number[][] = [];
    let n = 0,
      seenAt = -1;
    const note = () => states.push(this.springs.flatMap((s) => [s.x, s.v]));
    this.render();
    note();
    while (n < REEL_MOST && this.moving) {
      this.advance(REEL_STEP);
      // Too little left to see: this chat has arrived.
      if (this.arriving && !this.leaving && this.x.live && Math.abs(this.x.x) < SETTLED_X && Math.abs(this.x.v) < SETTLED_V && Math.abs(1 - this.pop.x) < SETTLED_POP && Math.abs(this.pop.v) < SETTLED_V / 100) {
        this.x.set(this.x.target);
        this.pop.set(this.pop.target);
      }
      this.render();
      note();
      n++;
      if (seenAt < 0 && this.pop.x >= SEEN_POP) seenAt = n;
      if (!this.leaving && !this.springs.some((s) => s.live)) break;
      // A chat leaving waits on the compositor for the next to be ready: what plays it
      // ends when its own spring does.
      if (this.leaving && !this.out.live) break;
    }
    const ends = { x: this.x, p: this.p, lay: this.lay, out: this.out, bar: this.bar, pop: this.pop };
    this.take = null;
    Object.assign(this, real);
    this.arriving = arriving;
    this.render();
    const duration = n * REEL_STEP * 1000,
      animations: Animation[] = [],
      crossingNow = !!this.crossing?.playing,
      workspace = this.ws(),
      root = document.documentElement;
    for (const [el, frames] of take) {
      const pictured = crossingNow && (el === root || el === workspace),
        moves = pictured || frames.transform.some((v: string) => v !== frames.transform[0]),
        fades = pictured || frames.opacity.some((v: string) => v !== frames.opacity[0]);
      if (!moves && !fades) continue;
      // While they cross, the two chats are the transition's two pictures, each moving on its own.
      animations.push(
        (pictured ? root : el).animate(
          frames.transform.map((_: string, i: number) => ({
            ...(moves ? { transform: frames.transform[i] } : {}),
            ...(fades ? { opacity: frames.opacity[i] } : {}),
          })),
          { duration: Math.max(1, duration), fill: "both", easing: "linear", ...(pictured ? { pseudoElement: el === root ? OLD : NEW } : {}) },
        ),
      );
    }
    const reel: Reel = { animations, states, started: performance.now(), timer: undefined };
    this.reel = reel;
    // Once the last chat's picture is gone the real workspace takes over: as long as the
    // transition lasts, what it pictures takes no pointer, and is under nothing that opens.
    if (crossingNow) {
      const until = (Math.max(seenAt, 0) + 2) * REEL_STEP * 1000,
        real = () => {
          if (this.reel !== reel) return;
          const played = Number(animations[0]?.currentTime ?? 0);
          if (played < until) setTimeout(real, Math.max(4, until - played));
          else this.catchUp();
        };
      setTimeout(real, until);
    }
    const done = () => {
      if (this.reel === reel) this.finish(ends);
    };
    // It starts when the compositor has it, which may be late, and ends when it says
    // so; a window drawing no frames still gets on with its life.
    animations[0]?.finished.then(done, () => {});
    reel.timer = setTimeout(done, animations.length ? duration + REEL_GRACE : duration);
  }
  /** The motion played to its end: the springs are where the compositor left things. */
  private finish(ends: Record<"x" | "p" | "lay" | "out" | "bar" | "pop", Spring>) {
    const reel = this.reel;
    if (!reel) return;
    this.reel = null;
    clearTimeout(reel.timer);
    for (const key of ["x", "p", "lay", "out", "bar", "pop"] as const) {
      const real = this[key],
        end = ends[key];
      // A target changed meanwhile stays: the spring goes on towards it from here.
      if (real.live && !end.live && real.target === end.target) real.set(end.target);
      else real.place(end.x, end.v);
    }
    if (this.arriving && !this.entering && !this.x.live && !this.pop.live && this.x.x === 0) this.arriving = false;
    if (this.crossing?.playing) this.endCrossing();
    this.render();
    for (const a of reel.animations) a.cancel();
    if (this.moving && !this.reel) this.wake();
    else if (!this.moving) this.rest();
  }
  /** Before anything reads or changes the motion: where the compositor has got to.
   *  It then goes on from there, whatever the caller does or does not change. */
  private catchUp() {
    // The next chat mounting: nothing is there to catch up with yet (`arrived`, `crossed`).
    if (this.crossing && !this.crossing.playing) return;
    if (this.sync()) this.wake();
  }
  /** The springs and the styles where the compositor has got to, and no reel. */
  private sync() {
    const reel = this.reel;
    if (!reel) return false;
    this.reel = null;
    clearTimeout(reel.timer);
    // Handing the crossing over, one step on: what the compositor plays until this gets to it.
    const at = Math.max(0, (Number(reel.animations[0]?.currentTime ?? performance.now() - reel.started)) / (REEL_STEP * 1000)) + (this.crossing?.playing ? 1 : 0),
      i = Math.min(reel.states.length - 1, Math.floor(at)),
      j = Math.min(reel.states.length - 1, i + 1),
      f = Math.min(1, at - i);
    this.springs.forEach((s, k) => {
      const a = reel.states[i]!,
        b = reel.states[j]!;
      s.place(a[k * 2]! + (b[k * 2]! - a[k * 2]!) * f, a[k * 2 + 1]! + (b[k * 2 + 1]! - a[k * 2 + 1]!) * f);
    });
    // Taken over as they crossed: the last chat's picture goes, and the next one is real.
    // All of it, with nothing behind it now: better a cut than a dip.
    if (this.crossing?.playing) {
      if (this.pop.x < SEEN_POP) this.pop.place(SEEN_POP, this.pop.v);
      this.endCrossing();
    }
    this.render();
    for (const a of reel.animations) a.cancel();
    return true;
  }
  /** What a frame writes: on the element, or, worked out ahead of time, in its frames. */
  private put(el: HTMLElement, transform: string, opacity: string) {
    if (this.take) {
      let frames = this.take.get(el);
      if (!frames) this.take.set(el, (frames = { transform: [], opacity: [] }));
      // One list of functions from end to end, or the compositor would not interpolate them as numbers.
      frames.transform.push(!transform ? "translate3d(0px, 0px, 0px) scale(1)" : transform.includes("scale(") ? transform : `${transform} scale(1)`);
      frames.opacity.push(opacity || "1");
      return;
    }
    // The next chat is mounting, or is a picture: what it is at is for the compositor.
    if (this.crossing && (!this.leaving || this.crossing.alone) && el === this.ws()) return;
    el.style.transform = transform;
    el.style.opacity = opacity;
  }
  /** Transforms only: the workspace when it slides, its windows in the Panoramica. */
  render() {
    const ws = this.ws();
    if (!ws) return;
    const live = this.b.live(),
      p = this.mounting ? 0 : Math.max(0, this.p.x),
      l = this.leaving;
    // The chats' slide: following the fingers (a little dimmer the further it goes),
    // leaving on the way they went and fading out, coming in from the other side
    // and fading in as it lands.
    // While it follows: at most 12 % dimmer (WebKit's own). Coming in: opaque within
    // about 70 ms of its spring, not over the whole slide.
    const follow = (v: number) => 1 - Math.min(DIM, (Math.abs(v) / REACH) * DIM);
    const x = l ? l.from - l.dir * LEAVE * this.out.x : this.x.x,
      coming = this.arriving ? (this.entering ? 0 : Math.min(1, this.pop.x / SEEN_POP)) : 1,
      // A chat leaving goes on in sight: it fades only as the next appears (`cross`).
      shown = l ? follow(l.from) * coming : this.arriving ? coming : follow(x);
    // The last chat's picture, as the next one comes: their opacities add up to one.
    if (this.take && this.crossing?.playing) this.put(document.documentElement, this.goneTo(this.crossing, this.out.x), String(1 - coming));
    if (live.overview && this.wins.length) {
      this.put(ws, "", shown < 1 ? String(shown) : "");
      // Each window's hit target (its ring under the pointer) travels with it.
      const overlays = new Map<string, HTMLElement>();
      for (const el of this.b.root()?.querySelectorAll<HTMLElement>(".mv-window") ?? []) overlays.set(el.dataset.window!, el);
      const fade = Math.min(1, Math.max(0, (p - 0.25) / 0.6));
      let rank = 0;
      const lay = Math.min(1, this.lay.x),
        // Up and down: how far along the way each window sits, 0 to 1, in the direction it goes.
        rising = this.slide === "y" && x !== 0,
        top = rising ? Math.min(...this.wins.map((w) => w.slot.y)) : 0,
        bottom = rising ? Math.max(...this.wins.map((w) => w.slot.y + w.slot.h * w.slot.s)) : 1;
      for (const w of this.wins) {
        const middle = (w.slot.y + (w.slot.h * w.slot.s) / 2 - top) / Math.max(1, bottom - top),
          dx = this.slide === "y" ? 0 : x,
          dy = rising ? x * (1 + FAN * (x > 0 ? middle : 1 - middle)) : 0;
        // Its place: the slot, or on its way there from the last layout.
        const at = w.from
          ? { x: w.from.x + (w.slot.x - w.from.x) * lay, y: w.from.y + (w.slot.y - w.from.y) * lay, s: w.from.s + (w.slot.s - w.from.s) * lay }
          : { x: w.slot.x, y: w.slot.y, s: w.slot.s };
        let tx: number, ty: number, s: number, q: number, fading: string;
        if (w.rest.hidden || w.fresh) {
          // Not on screen before: it grows into its own place, after the others,
          // and on the way back it is gone well before the chat lands.
          const delay = w.fresh ? 0 : Math.min(0.3, ++rank * 0.06);
          q = Math.max(0, Math.min(1, (p - delay) / (1 - delay)));
          if (w.fresh) q = Math.min(q, lay);
          const k = 0.9 + 0.1 * q;
          s = at.s * k;
          tx = at.x + (w.slot.w * at.s * (1 - k)) / 2 + dx;
          ty = at.y + (w.slot.h * at.s * (1 - k)) / 2 + dy;
          fading = String(Math.min(1, Math.max(0, (q - 0.1) / 0.5)));
        } else {
          q = p;
          tx = w.rest.x + (at.x - w.rest.x) * q + dx;
          ty = w.rest.y + (at.y - w.rest.y) * q + dy;
          s = w.rest.s + (at.s - w.rest.s) * q;
          fading = "";
        }
        w.at = { x: tx - dx, y: ty - dy, s };
        this.put(w.el, `translate3d(${tx}px,${ty}px,0) scale(${s})`, fading);
        const o = overlays.get(w.key);
        if (o) {
          const k = s / w.slot.s;
          this.put(o, `translate3d(${tx - w.slot.x}px,${ty - w.slot.y}px,0) scale(${k})`, String(Math.min(1, Math.max(0, (q - 0.5) / 0.45)) * shown));
        }
      }
      // The band: the names give way to the spaces' pictures under the pointer.
      const root = this.b.root(),
        b = Math.max(0, Math.min(1, this.bar.x)),
        drop = -12 * (1 - Math.min(1, p)),
        th = this.geom?.th ?? 0,
        band = root?.querySelector<HTMLElement>(".mv-band");
      if (band && !this.take) band.style.height = `${this.barOpen && this.geom ? this.geom.band : BAR}px`;
      const names = root?.querySelector<HTMLElement>(".mv-bar"),
        spaces = root?.querySelector<HTMLElement>(".mv-spaces"),
        ground = root?.querySelector<HTMLElement>(".mv-band-ground"),
        plus = root?.querySelector<HTMLElement>(".mv-new");
      if (names) {
        this.put(names, `translateY(${drop + b * ((this.geom?.top ?? 14) - 8 + th + 6)}px)`, String(fade * (1 - b)));
        // What takes the pointer follows where the band is going, not where it is.
        if (!this.take) names.style.pointerEvents = this.barOpen ? "none" : "";
      }
      if (spaces) {
        this.put(spaces, `translateY(${drop - (1 - b) * 28}px) scale(${0.86 + 0.14 * b})`, String(fade * b));
        if (!this.take) spaces.style.pointerEvents = this.barOpen ? "auto" : "none";
      }
      if (ground) this.put(ground, "", String(fade * b));
      if (plus) this.put(plus, `translateY(${drop}px)`, String(fade));
      return;
    }
    // As the picture-in-picture's cards: leaving, a little smaller; coming in,
    // from small into place on its spring.
    const shrink = this.shrink,
      k = l ? 1 - (1 - shrink) * this.out.x : this.arriving ? shrink + (1 - shrink) * this.pop.x : 1;
    this.put(ws, x || k !== 1 ? `${this.along(x)}${k !== 1 ? ` scale(${k})` : ""}` : "", shown < 1 ? String(shown) : "");
  }
  /** At rest: nothing left on the workspace, nothing frozen. */
  private rest() {
    const ws = this.ws();
    if (!ws || this.reel || this.crossing || this.x.live || this.p.live || this.leaving || this.entering || this.arriving || this.wheel.busy || this.b.live().overview) return;
    ws.style.transform = "";
    ws.style.opacity = "";
    ws.removeAttribute("data-moveset");
  }
}
