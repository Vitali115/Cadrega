import { useT } from "./i18n";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { Approvals } from "./Approvals";
import { Composer } from "./Composer";
import { Transcript } from "./Transcript";
import { CxMenu, type CxItem } from "./CxMenu";
import { ContextBar } from "./ContextBar";
import { Icon, useCell } from "./ui";
import {
  FLOATING,
  Spring,
  anchoredBottom,
  anchoredRight,
  dragOffset,
  ease,
  fitGeometry,
  resizeHeight,
  resizeWidth,
  settleRelease,
  type FloatingGeometry,
  type Offset,
  type Room,
} from "./floatingGeometry";
import "./floating-chat.css";

/** What the view stacked over a native page needs each frame: the chat's size and
 * how far it is from its anchor. That view moves with the chat; the chat does not. */
export interface FloatingFrame {
  width: number;
  height: number;
  dx: number;
  dy: number;
  /** Dragged, resized or landing: the view keeps its room whatever the pointer does. */
  busy: boolean;
}
export type FloatingViewAction = "full" | "left" | "right";
export interface FloatingChatProps {
  client: Client;
  conversation?: Conversation;
  directory: string;
  projects: string[];
  onDirectory: (cwd: string) => void;
  onNewProject: () => void;
  onCreated: (id: string) => Promise<void>;
  geometry?: Partial<FloatingGeometry>;
  onGeometry: (geometry: FloatingGeometry) => void;
  /** What "Cambia chat" lists: this chat and its side chats. */
  chats: { id: string; title: string }[];
  onSelectChat: (id: string) => void;
  onSideChat: () => void;
  onView: (action: FloatingViewAction) => void;
  /** Drawn by the view over a native page: the room it floats in comes from the
   * main window, and each frame goes back to it so the view can follow. */
  overlay?: {
    room: Room;
    onFrame: (
      frame: FloatingFrame,
      geometry: Pick<FloatingGeometry, "anchor" | "width">,
    ) => void;
  };
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Anything that is the chat's own even though it is portalled out of it. */
const OWN_LAYERS =
  '[data-cx-menu], [data-popover-keep], .menu, [role="dialog"], [role="menu"], [role="listbox"], dialog[open], .runtime-catalog, .tooltip-layer';
const LANDING_MS = 250;
const UNBOUNDED: Room = { width: 1e6, height: 1e6 };

/** The room under the strip of the tools panel, in this document. */
function useRoom(root: React.RefObject<HTMLDivElement | null>, given?: Room) {
  const [room, setRoom] = useState<Room>(given ?? { width: 0, height: 0 });
  useLayoutEffect(() => {
    if (given) {
      setRoom((r) =>
        r.width === given.width && r.height === given.height ? r : given,
      );
      return;
    }
    const frame = root.current?.parentElement;
    if (!frame) return;
    const measure = () => {
      const header = frame.querySelector<HTMLElement>(":scope > .tools-header");
      const next = {
        width: Math.round(frame.clientWidth),
        height: Math.round(frame.clientHeight - (header?.offsetHeight ?? 0)),
      };
      setRoom((r) =>
        r.width === next.width && r.height === next.height ? r : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [root, given?.width, given?.height]);
  return room;
}

/**
 * The chat while a tool of the full view is in front, as Codex floats it
 * (docs/workspace.md). A card on the bottom edge, on the right or
 * in the middle: the composer alone, the chat's title over it under the pointer,
 * the whole chat once the composer is clicked, a round button when reduced. It is
 * dragged by its title and lands on the nearer place, widened from either side,
 * made taller from the top while it shows the chat. A new chat has the project,
 * the machine and the branch on a bar over it, with no ground of its own.
 */
export function FloatingChat(props: FloatingChatProps) {
  const t = useT();
  const {
    client,
    conversation,
    directory,
    projects,
    onDirectory,
    onNewProject,
    onCreated,
    chats,
    onSelectChat,
    onSideChat,
    onView,
    overlay,
  } = props;
  const root = useRef<HTMLDivElement>(null),
    card = useRef<HTMLDivElement>(null),
    foot = useRef<HTMLDivElement>(null),
    titleButton = useRef<HTMLButtonElement>(null),
    moreButton = useRef<HTMLButtonElement>(null);
  const room = useRoom(root, overlay?.room);
  // In the full view the chat column, and its error banner, is hidden; over a
  // native page this view has its own client. The chat shows the app's errors
  // (a refused branch switch from the tray, a failed send) itself.
  const error = useCell(client.error);
  const ready = room.width > 0 && room.height > 0;
  /** Dragged or resized: the saved geometry does not override the pointer. */
  const busy = useRef(false);
  // What the person asked for, kept whole: a room that is narrower for a moment
  // (the panel opening to full width) shows a narrower card, not a smaller wish.
  const [desired, setDesired] = useState<FloatingGeometry>(() =>
    fitGeometry(props.geometry, UNBOUNDED),
  );
  const g = ready ? fitGeometry(desired, room) : desired;
  // The saved geometry changes elsewhere (the other view, a restart): follow it.
  const saved = JSON.stringify(props.geometry ?? null);
  const live = useRef(g);
  live.current = g;
  useEffect(() => {
    if (busy.current) return;
    const next = fitGeometry(props.geometry, UNBOUNDED);
    setDesired((d) => (JSON.stringify(d) === JSON.stringify(next) ? d : next));
  }, [saved]);
  const commit = (next: FloatingGeometry) => {
    live.current = next;
    setDesired(next);
    props.onGeometry(next);
  };
  /** A resize in progress: shown at once, saved when the pointer lets go. */
  const preview = (next: FloatingGeometry) => {
    live.current = next;
    setDesired(next);
  };

  const active = !!conversation;
  const [expanded, setExpanded] = useState(false),
    [menu, setMenu] = useState<"chat" | "more" | null>(null),
    [edge, setEdge] = useState<"left" | "right" | "top" | null>(null),
    [interacting, setInteracting] = useState<
      "drag" | "left" | "right" | "top" | null
    >(null),
    [bodyShown, setBodyShown] = useState(false);
  busy.current = !!interacting;
  // The chat changes: it opens closed, as a new card.
  useEffect(() => {
    setExpanded(false);
    setMenu(null);
  }, [conversation?.id]);

  const headOpen = active && !g.minimized;
  const bodyOpen = active && expanded && !g.minimized;

  // Motion: three springs and optional bottom docking, written to the element every frame.
  const motion = useRef({
    head: new Spring(active && !g.minimized ? 1 : 0),
    body: new Spring(0),
    mini: new Spring(g.minimized ? 1 : 0),
    offset: { dx: 0, dy: 0 } as Offset,
    landing: null as null | { from: Offset; to: Offset; t0: number },
    frame: 0,
    footHeight: 50,
    /** The card's height when it started to reduce. */
    fullHeight: 50,
    lastReport: "",
  });
  const geometryRef = useRef({ g, room, overlay });
  geometryRef.current = { g, room, overlay };

  const apply = (now: number) => {
    const m = motion.current,
      { g, room, overlay } = geometryRef.current,
      el = root.current,
      cardEl = card.current;
    if (!el || !cardEl) return false;
    let moving = false;
    if (!m.head.settled) moving = !m.head.step(now) || moving;
    if (!m.body.settled) moving = !m.body.step(now) || moving;
    if (!m.mini.settled) moving = !m.mini.step(now) || moving;
    if (m.landing) {
      const p = ease((now - m.landing.t0) / LANDING_MS);
      m.offset = {
        dx: m.landing.from.dx + (m.landing.to.dx - m.landing.from.dx) * p,
        dy: m.landing.from.dy + (m.landing.to.dy - m.landing.from.dy) * p,
      };
      if (p >= 1) {
        const target = m.landing.to;
        m.landing = null;
        m.offset = { ...target };
      } else moving = true;
    }
    const head = Math.max(0, m.head.value),
      mini = Math.min(1, Math.max(0, m.mini.value)),
      bodyTarget = Math.max(
        80,
        g.height - FLOATING.header - m.footHeight,
      ),
      body = Math.max(0, m.body.value) * bodyTarget,
      natural = head * FLOATING.header + body + m.footHeight;
    if (mini === 0) m.fullHeight = natural;
    const width = g.width + (FLOATING.bubble - g.width) * mini,
      height = m.fullHeight + (FLOATING.bubble - m.fullHeight) * mini;
    el.style.setProperty("--fc-w", `${g.width}px`);
    el.style.setProperty("--fc-head", head.toFixed(4));
    el.style.setProperty("--fc-body", `${body.toFixed(2)}px`);
    el.style.setProperty("--fc-body-full", `${bodyTarget}px`);
    el.style.setProperty("--fc-mini", mini.toFixed(4));
    el.style.setProperty(
      "--fc-sep",
      Math.min(1, Math.max(body > 1 ? 1 : 0, (head - 0.55) / 0.35)).toFixed(3),
    );
    if (mini > 0) {
      cardEl.style.width = `${width}px`;
      cardEl.style.height = `${height}px`;
      cardEl.style.setProperty("--fc-full-h", `${m.fullHeight}px`);
      cardEl.dataset.morph = "";
    } else {
      cardEl.style.width = "";
      cardEl.style.height = "";
      delete cardEl.dataset.morph;
    }
    if (!overlay && room.width) {
      const right = anchoredRight(g.anchor, g.width, room) + m.offset.dx,
        bottom = anchoredBottom(room) + m.offset.dy;
      el.style.left = `${right - g.width}px`;
      el.style.bottom = `${room.height - bottom}px`;
    }
    if (overlay) {
      const box = el.getBoundingClientRect(),
        frame = {
          width: Math.ceil(mini > 0 ? width : g.width),
          height: Math.ceil(box.height),
          dx: Math.round(m.offset.dx),
          dy: Math.round(m.offset.dy),
          busy: busy.current || !!m.landing,
        },
        key = JSON.stringify([frame, g.anchor, g.width]);
      if (key !== m.lastReport) {
        m.lastReport = key;
        overlay.onFrame(frame, { anchor: g.anchor, width: g.width });
      }
    }
    if (bodyShownRef.current && m.body.target === 0 && m.body.settled)
      setBodyShown(false);
    return moving;
  };
  const bodyShownRef = useRef(bodyShown);
  bodyShownRef.current = bodyShown;
  const schedule = () => {
    const m = motion.current;
    if (m.frame) return;
    m.frame = requestAnimationFrame(function tick(now) {
      m.frame = 0;
      if (apply(now)) m.frame = requestAnimationFrame(tick);
    });
  };
  useEffect(() => () => cancelAnimationFrame(motion.current.frame), []);

  // Targets follow the state; reduced motion jumps.
  useLayoutEffect(() => {
    const m = motion.current,
      now = performance.now(),
      instant = reduced();
    const set = (spring: Spring, target: number, omega = 32) =>
      instant ? spring.jump(target) : spring.set(target, now, omega);
    // Reducing drops the title and the chat at once, as in Codex; the card shrinks.
    if (g.minimized && !m.mini.target) {
      m.head.jump(0);
      m.body.jump(0);
    }
    set(m.mini, g.minimized ? 1 : 0);
    if (!g.minimized && m.mini.value > 0.5 && headOpen) m.head.jump(1);
    else set(m.head, headOpen ? 1 : 0);
    set(m.body, bodyOpen ? 1 : 0, bodyOpen ? 43 : 32);
    if (bodyOpen) setBodyShown(true);
    apply(now);
    schedule();
  });

  // The composer's height, measured: the chat above it takes what is left.
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el) return;
    const measure = () => {
      motion.current.footHeight = el.offsetHeight;
      schedule();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open, the chat closes on a click anywhere else, on Escape, or when the view
  // over a page loses the keyboard to the page.
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (root.current?.contains(target) || target?.closest?.(OWN_LAYERS))
        return;
      setExpanded(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[data-cx-menu], .menu, [role=dialog]")) return;
      setExpanded(false);
    };
    const blur = () => overlay && setExpanded(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, [expanded, overlay]);

  const landTo = (target: Offset) => {
    const m = motion.current;
    const moved =
      Math.abs(m.offset.dx - target.dx) > 0.5 ||
      Math.abs(m.offset.dy - target.dy) > 0.5;
    if (reduced() || !moved) {
      m.offset = { ...target };
      m.landing = null;
    } else m.landing = { from: { ...m.offset }, to: { ...target }, t0: performance.now() };
    schedule();
  };

  /** Dragged by the title, or by the bar of a new chat. */
  const startDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !ready) return;
    if (
      (event.target as Element).closest(
        "button, input, textarea, a, [role=menuitem], .fc-edge",
      )
    )
      return;
    event.preventDefault();
    const handle = event.currentTarget,
      m = motion.current,
      x0 = event.screenX,
      y0 = event.screenY;
    m.landing = null;
    const start = { ...m.offset },
      height = root.current?.getBoundingClientRect().height ?? 0;
    handle.setPointerCapture(event.pointerId);
    setInteracting("drag");
    busy.current = true;
    const move = (e: PointerEvent) => {
      const { g, room } = geometryRef.current;
      m.offset = dragOffset(
        start,
        { x: e.screenX - x0, y: e.screenY - y0 },
        { anchor: g.anchor, width: g.width, height },
        room,
      );
      schedule();
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      const { g, room } = geometryRef.current;
      const settled = settleRelease(
        m.offset,
        { anchor: g.anchor, width: g.width, height },
        room,
      );
      m.offset = settled.from;
      if (settled.anchor !== g.anchor) commit({ ...g, anchor: settled.anchor });
      busy.current = false;
      setInteracting(null);
      landTo(settled.to);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  /** Widened from a side, or made taller from the top while the chat shows. */
  const startResize = (
    side: "left" | "right" | "top",
    event: React.PointerEvent<HTMLElement>,
  ) => {
    if (event.button !== 0 || !ready) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget,
      m = motion.current,
      x0 = event.screenX,
      y0 = event.screenY,
      start = { ...live.current },
      startOffset = { ...m.offset };
    m.landing = null;
    handle.setPointerCapture(event.pointerId);
    setInteracting(side);
    busy.current = true;
    let next = start;
    const move = (e: PointerEvent) => {
      const { room } = geometryRef.current;
      if (side === "top") {
        next = { ...start, height: resizeHeight(start.height, e.screenY - y0, room) };
      } else {
        const sized = resizeWidth(
          side,
          { width: start.width, offset: startOffset },
          e.screenX - x0,
          start.anchor,
          room,
        );
        next = { ...start, width: sized.width };
        m.offset = sized.offset;
      }
      preview(next);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      busy.current = false;
      setInteracting(null);
      commit(next);
      schedule();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const minimize = () => {
    setMenu(null);
    setExpanded(false);
    commit({ ...live.current, minimized: true });
  };
  const restore = () => commit({ ...live.current, minimized: false });

  const title = conversation?.title ?? t("chat.shared.newChat");
  const chatItems: CxItem[] = [
    ...chats.map(
      (chat): CxItem => ({
        key: chat.id,
        label: chat.title,
        icon: "chatBubble",
        active: chat.id === conversation?.id,
        onSelect: () => chat.id !== conversation?.id && onSelectChat(chat.id),
      }),
    ),
    { kind: "separator" },
    { label: t("chat.shared.newSideChat"), icon: "plus", onSelect: onSideChat },
  ];
  const moreItems: CxItem[] = [
    {
      label: t("chat.floatingChat.openInFullView"),
      icon: "expand",
      onSelect: () => onView("full"),
    },
    {
      label: t("chat.floatingChat.moveToLeftPane"),
      icon: "back",
      onSelect: () => onView("left"),
    },
    {
      label: t("chat.floatingChat.moveToRightPane"),
      icon: "forward",
      onSelect: () => onView("right"),
    },
  ];

  const style = { "--fc-w": `${g.width}px` } as CSSProperties;
  return (
    <div
      ref={root}
      className={[
        "floating-chat",
        overlay ? "is-overlay" : "",
        active ? "is-active" : "is-new",
        headOpen ? "has-head" : "",
        expanded && active ? "is-expanded" : "",
        g.minimized ? "is-minimized" : "",
        interacting ? `is-${interacting === "drag" ? "dragging" : "resizing"}` : "",
        ready ? "" : "is-unmeasured",
      ].join(" ")}
      style={style}
    >
      {!g.minimized && error && (
        <div className="error-banner fc-error" role="alert">
          {/* Errors arrive as String(error): the person reads the message, not «Error: » before it. */}
          <span>{error.replace(/^Error: /, "")}</span>
          <button type="button" onClick={() => client.error.set(null)}>
            {t("chat.shared.close")}
          </button>
        </div>
      )}
      {!g.minimized && active && (
        <Approvals client={client} conversationId={conversation.id} deferred={conversation.deferredQuestions} />
      )}
      {!g.minimized && !active && (
        <ContextBar
          client={client}
          variant="floating"
          directory={directory}
          projects={projects}
          onDirectory={onDirectory}
          onNewProject={onNewProject}
          onDrag={startDrag}
        />
      )}
      <div className="fc-card-wrap">
        <div
          ref={card}
          className="fc-card"
          onPointerDownCapture={(event) => {
            // A click on the composer opens the chat above it, as in Codex.
            if (!active || g.minimized) return;
            const target = event.target as Element;
            if (
              !target.closest(".fc-foot") ||
              target.closest("button, [role=menuitem]")
            )
              return;
            setExpanded(true);
          }}
          onFocusCapture={(event) => {
            if (
              active &&
              !g.minimized &&
              (event.target as Element).matches("textarea")
            )
              setExpanded(true);
          }}
        >
          <div className="fc-card-content" inert={g.minimized || undefined}>
            {active && (
              <div className="fc-head">
                <div className="fc-head-row" onPointerDown={startDrag}>
                  <button
                    type="button"
                    className="fc-head-button fc-minimize"
                    aria-label={t("chat.floatingChat.minimize")}
                    onClick={minimize}
                  >
                    <Icon name="minus" />
                  </button>
                  <button
                    ref={titleButton}
                    type="button"
                    className="fc-title"
                    aria-haspopup="menu"
                    aria-expanded={menu === "chat"}
                    data-tip={t("chat.floatingChat.switchChat")}
                    data-tip-place="above"
                    onClick={() =>
                      setMenu((m) => (m === "chat" ? null : "chat"))
                    }
                  >
                    <span className="fc-title-text">{title}</span>
                    <Icon name="down" />
                  </button>
                  <span className="fc-head-space" />
                  <button
                    ref={moreButton}
                    type="button"
                    className="fc-head-button fc-more"
                    aria-label={t("chat.shared.moreActions")}
                    aria-haspopup="menu"
                    aria-expanded={menu === "more"}
                    onClick={() =>
                      setMenu((m) => (m === "more" ? null : "more"))
                    }
                  >
                    <Icon name="dots" />
                  </button>
                </div>
              </div>
            )}
            {active && bodyShown && (
              <div className="fc-body">
                <div className="fc-body-inner">
                  <div className="chat-body">
                    <Transcript
                      client={client}
                      conversation={conversation}
                      onFork={onSelectChat}
                    />
                  </div>
                </div>
              </div>
            )}
            <div ref={foot} className="fc-foot">
              <Composer
                key={conversation?.id ?? "new"}
                client={client}
                conversation={conversation}
                cwd={conversation?.cwd ?? directory}
                onCreated={onCreated}
                floating
              />
            </div>
          </div>
          {/* The round button of a reduced chat; it fades in as the card shrinks. */}
          <button
            type="button"
            className="fc-bubble"
            aria-label={t("chat.floatingChat.showChat")}
            tabIndex={g.minimized ? 0 : -1}
            aria-hidden={!g.minimized || undefined}
            onClick={restore}
          >
            <Icon name="chatBubble" />
          </button>
        </div>
        {!g.minimized && (
          <>
            {(["left", "right"] as const).map((side) => (
              <div
                key={side}
                className={`fc-edge is-${side} ${edge === side || interacting === side ? "is-lit" : ""}`}
                aria-hidden="true"
                onPointerEnter={() => setEdge(side)}
                onPointerLeave={() => setEdge((e) => (e === side ? null : e))}
                onPointerDown={(event) => startResize(side, event)}
              />
            ))}
            {active && expanded && (
              <div
                className={`fc-edge is-top ${edge === "top" || interacting === "top" ? "is-lit" : ""}`}
                aria-hidden="true"
                onPointerEnter={() => setEdge("top")}
                onPointerLeave={() => setEdge((e) => (e === "top" ? null : e))}
                onPointerDown={(event) => startResize("top", event)}
              />
            )}
          </>
        )}
      </div>
      {menu === "chat" && titleButton.current && (
        <CxMenu
          anchor={titleButton.current}
          items={chatItems}
          onClose={() => setMenu(null)}
          label={t("chat.floatingChat.switchChat")}
          className="fc-chat-menu"
        />
      )}
      {menu === "more" && moreButton.current && (
        <CxMenu
          anchor={moreButton.current}
          align="end"
          items={moreItems}
          onClose={() => setMenu(null)}
          label={t("chat.shared.moreActions")}
          width={276}
        />
      )}
    </div>
  );
}
