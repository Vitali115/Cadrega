import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import { isAppOrWalletTool, VISUAL_WIDTH, type Item, type VisualRef } from "@cadrega/contracts";
import { useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { useAssetKey } from "../widgets/widgetData";
import { workspaceStore } from "../workspaceState";
import { visualGate, type VisualHost } from "./visualGate";
import { openVisual } from "./viewer";
import "./visual.css";

/** Few chats have one, so the rest of the timeline does not wait on it. */
const AppView = lazy(() => import("../AppView").then((module) => ({ default: module.AppView })));

/**
 * How wide the chat's text is: a block spans it, from where the reply's text
 * starts to where it ends. Measured on the blocks themselves and told to the
 * core, which lays the next pages out at it; a page drawn while the agent
 * writes it is laid out at it too, so the finished one keeps the same frame.
 */
const chatWidths = new WeakMap<Client, Cell<number>>();
function chatWidth(client: Client) {
  let cell = chatWidths.get(client);
  if (!cell) {
    // Before any block measured it: the timeline less the reply's margins.
    const list = document.querySelector<HTMLElement>(".chat-scroll .message-list");
    const width = list ? list.clientWidth - 2 * REPLY_MARGIN : 0;
    chatWidths.set(client, (cell = new Cell(width >= 100 ? width : VISUAL_WIDTH)));
  }
  return cell;
}
/** The reply's text sits this far in from the timeline (.response-block). */
const REPLY_MARGIN = 16;
let told: number | undefined, telling: ReturnType<typeof setTimeout> | undefined;
function tell(client: Client, width: number) {
  const cell = chatWidth(client);
  if (width < 100 || Math.abs(width - cell.get()) < 1) return;
  cell.set(width);
  clearTimeout(telling);
  telling = setTimeout(() => {
    if (told === width) return;
    told = width;
    void client
      .request({ method: "visual.width", width })
      .catch(() => (told = undefined));
  }, 400);
}

/** The box of a page nothing could measure, until the page tells its height. */
const UNMEASURED = 320;
/** The box a page starts from while the agent writes it: it grows with the page. */
const STREAMING = 96;
/** How long a page counts as being drawn once its call ended: the scripts of
 * its last lines, a library from a CDN, a chart's own entrance. */
const SETTLE_MS = 1500;

/**
 * A page an agent showed in the chat (show_widget, canvas_show). While the agent
 * writes it, the block's frame draws it from the core's stream, as it comes.
 * Once the call ends the reference lands, with the page's size and stills where
 * the desktop measured them, and the block keeps the same frame: nothing
 * reloads. A block that arrives finished keeps its measured box from the first
 * frame: a still per theme fills it, and the gate lays the live page over the
 * still where the reader stops. Either way, from then on the gate alone sizes
 * the box, as the page tells its height.
 */
export const VisualBlock = memo(function VisualBlock({
  client,
  visual,
  stream,
  conversationId,
  room,
  front,
}: {
  client: Client;
  /** The finished page; absent while the agent still writes it. */
  visual?: VisualRef;
  /** Shown as the person asked for it (the Widget panel's viewer): live before every other page,
   * as a press on it would make it (`visualGate.wake`), within the gate's limit. */
  front?: boolean;
  /** The activity whose input streams the page. */
  stream?: string;
  conversationId?: string;
  /** How wide the chat's text is, where the block's host knows it: an island
   * of the native timeline is alone in its page, with no chat to measure. */
  room?: number;
}) {
  const t = useT();
  const key = useAssetKey(client);
  // The person's palette, as the core puts it in every page: a page cached
  // under an older one is asked for again (useVisualTheme keeps it current).
  const themeKey = useCell(visualGate.themeKey);
  const frame = useRef<HTMLDivElement>(null);
  const transport = client.transport;
  // A finished page keeps the width it was laid out at; one being written takes the chat's now.
  const streamWidth = useCell(chatWidth(client));
  const [width] = useState(() => visual?.width ?? Math.round(room ?? streamWidth));
  const figure = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // A page shown alone (the viewer, the Widget panel's detail) is not where the chat's text is:
    // its box would tell the core a width no reply has.
    if (front) return;
    const element = figure.current?.parentElement;
    if (!element) return;
    // The figure's own margins are the reply's: its container less them is the text.
    const measure = () => {
      const style = getComputedStyle(figure.current!);
      tell(
        client,
        Math.round(
          element.clientWidth -
            parseFloat(style.marginLeft) -
            parseFloat(style.marginRight),
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [client]);
  const board =
    visual?.kind === "board" && visual.artifactId && visual.board
      ? visual
      : undefined;
  const poster = (file?: string) =>
    !file || !key
      ? undefined
      : board
        ? transport.canvasPosterURL?.(board.artifactId!, file, key, board.board)
        : transport.widgetURL?.(`posters/${file}`, key, visual?.sha256);
  const src = !key
    ? ""
    : board
      ? `${transport.canvasAssetURL?.(board.artifactId!, board.board!, key, { hash: board.sha256, bridge: true }) ?? ""}&theme=${themeKey}`
      : visual
        ? `${transport.widgetURL?.(`${visual.sha256}.html`, key, undefined, { bridge: true }) ?? ""}&theme=${themeKey}`
        : stream
          ? (transport.widgetURL?.(`stream/${stream}`, key) ?? "")
          : "";
  const title = visual?.title ?? t("widgets.visual.defaultTitle");
  const dark = poster(visual?.posters.dark),
    light = poster(visual?.posters.light);
  const still = !!(dark || light);
  // The box's first ratio only: React never sets it again, the gate does.
  const [ratio] = useState(
    () =>
      `${width} / ${visual?.height ?? (stream ? STREAMING : UNMEASURED)}`,
  );
  // Being drawn: the timeline does not follow past its top (followLimit).
  const [drawing, setDrawing] = useState(!visual);
  const finished = !!visual;
  useEffect(() => {
    if (!finished) return setDrawing(true);
    const timer = window.setTimeout(() => setDrawing(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [finished]);
  // A board opens in its canvas; a widget becomes a board of the chat's canvas
  // first (once: asking again finds the same board), then opens there.
  const widget = visual?.kind === "widget" && conversationId ? visual : undefined;
  const [opening, setOpening] = useState(false);
  const openInCanvas = async () => {
    if (board)
      return workspaceStore(client).showCanvas(
        board.artifactId!,
        undefined,
        conversationId,
      );
    if (!widget || opening) return;
    setOpening(true);
    try {
      const { artifactId } = await client.request<{ artifactId: string }>({
        method: "visual.toCanvas",
        conversationId: conversationId!,
        sha256: widget.sha256,
        ...(widget.title ? { title: widget.title } : {}),
      });
      workspaceStore(client).showCanvas(artifactId, undefined, conversationId);
    } catch (error) {
      client.error.set(t("widgets.visual.errors.toCanvasFailed", { error: String(error) }));
    } finally {
      setOpening(false);
    }
  };
  const host = useRef<VisualHost | null>(null);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || !src) return;
    if (!host.current) {
      host.current = {
        element,
        src,
        width,
        height: Number(ratio.split(" / ")[1]),
        still,
        title,
      };
      visualGate.add(host.current);
      if (front) visualGate.wake(host.current);
    } else
      visualGate.revise(host.current, {
        src,
        still,
        title,
        height: visual?.height,
      });
  }, [src, still, title, visual?.height]);
  useLayoutEffect(
    () => () => {
      if (host.current) visualGate.remove(host.current);
    },
    [],
  );
  return (
    <figure
      ref={figure}
      className="visual-block"
      aria-label={title}
      data-visual-kind={visual?.kind ?? "stream"}
      data-drawing={drawing || undefined}
      data-visual-board={visual ? (visual.board ?? visual.sha256.slice(0, 12)) : undefined}
      style={{ maxWidth: width }}
    >
      <div ref={frame} className="visual-frame" style={{ aspectRatio: ratio }}>
        {!still && <div className="visual-placeholder">{title}</div>}
        {still && (
          <picture>
            {light && dark && (
              <source media="(prefers-color-scheme: light)" srcSet={light} />
            )}
            <img
              className="visual-still"
              src={dark ?? light}
              alt={title}
              width={width}
              height={visual?.height}
              decoding="async"
              draggable={false}
            />
          </picture>
        )}
      </div>
      {(board || widget) && (
        <button
          type="button"
          className="visual-open"
          aria-label={t("common.open")}
          title={t("common.open")}
          disabled={opening}
          // The viewer of the Widget panel when there is one (viewer.ts), else the canvas.
          onClick={() => {
            if (!visual || !openVisual({ conversationId, visual })) void openInCanvas();
          }}
        >
          <Icon name="codexWriting" />
        </button>
      )}
    </figure>
  );
});

/**
 * The block of one show_widget or canvas_show activity: drawn from the stream
 * while the call runs, then the finished page in the same frame.
 */
export const VisualSlot = memo(function VisualSlot({
  client,
  cell,
  room,
}: {
  client: Client;
  cell: Cell<Item>;
  /** The chat's text width, from a host that knows it (VisualBlock's `room`). */
  room?: number;
}) {
  const item = useCell(cell);
  // A page that threw and drew nothing stays out of the chat; the agent was told.
  if (item.visual?.empty) return null;
  // An app's page for the call an agent made (docs/apps.md).
  if (isAppOrWalletTool(item.activity)) return item.visual?.kind === "app" && item.visual.callId ? <Suspense fallback={null}><AppView client={client} target={{ kind: "call", callId: item.visual.callId }} mode="inline" conversationId={item.conversationId} /></Suspense> : null;
  if (!item.visual && item.status !== "running") return null;
  return (
    <VisualBlock
      client={client}
      visual={item.visual}
      stream={item.id}
      conversationId={item.conversationId}
      room={room}
    />
  );
});
