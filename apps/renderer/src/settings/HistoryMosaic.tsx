import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Cell } from "@cadrega/client";
import { formatNumber, useT } from "../i18n";
import { estimateText, wrapFit, type TextWidth } from "./historyTree";
import { litCells, type MosaicChat, type MosaicLayout, type MosaicTile } from "./mosaicLayout";

export function useHistoryFrame(host: RefObject<HTMLDivElement | null>) {
  const [frame, setFrame] = useState({ w: 0, h: 0, dpr: 1, font: "", light: false, loaded: false });
  useLayoutEffect(() => {
    const el = host.current!;
    let stopped = false,
      loaded = false;
    const read = () => {
      if (stopped) return;
      const w = el.clientWidth,
        h = el.clientHeight,
        dpr = devicePixelRatio || 1;
      const font = getComputedStyle(el).fontFamily,
        light = document.body.classList.contains("synara-light");
      setFrame((old) =>
        old.w === w && old.h === h && old.dpr === dpr && old.font === font && old.light === light && old.loaded === loaded
          ? old
          : { w, h, dpr, font, light, loaded },
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    const theme = new MutationObserver(read);
    theme.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
    window.addEventListener("resize", read);
    void document.fonts.ready.then(() => {
      loaded = true;
      read();
    });
    return () => {
      stopped = true;
      observer.disconnect();
      theme.disconnect();
      window.removeEventListener("resize", read);
    };
  }, [host]);
  const meter = useMemo<TextWidth>(() => {
    if (!frame.font) return estimateText;
    const ctx = document.createElement("canvas").getContext("2d")!;
    return (text, px, weight) => {
      ctx.font = `${weight} ${px}px ${frame.font}`;
      return ctx.measureText(text).width;
    };
  }, [frame.font, frame.loaded]);
  return { frame, meter };
}

const parse = (css: string) => {
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.fillStyle = css;
  const value = probe.fillStyle;
  if (value.startsWith("#")) return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)) as [number, number, number];
  const parts = value.match(/[\d.]+/g)!.map(Number);
  return [parts[0]!, parts[1]!, parts[2]!] as [number, number, number];
};
const mix = (a: [number, number, number], b: [number, number, number], t: number) => `rgb(${a.map((v, i) => Math.round(v + (b[i]! - v) * t)).join(",")})`;
function palette(canvas: HTMLCanvasElement) {
  const styles = getComputedStyle(canvas);
  const accent = parse(styles.getPropertyValue("--st-accent"));
  const ink = parse(styles.getPropertyValue("--hero-ink"));
  const light = document.body.classList.contains("synara-light");
  const highlight = light ? parse(styles.getPropertyValue("--m-sheet-solid")) : ink;
  return {
    dim: `rgba(${ink.join(",")},${light ? 0.13 : 0.135})`,
    dimHot: `rgba(${ink.join(",")},.34)`,
    tones: (light ? [0, 0.1, 0.2, 0.05] : [0, 0.14, 0.28, 0.08]).map((t) => mix(accent, ink, t)),
    hot: [0.42, 0.5, 0.58, 0.46].map((t) => mix(accent, highlight, t)),
  };
}

function drawTile(
  ctx: CanvasRenderingContext2D,
  layout: MosaicLayout,
  tile: MosaicTile,
  colors: ReturnType<typeof palette>,
  cursor: number,
  selected: boolean,
  chat?: MosaicChat,
  breathing?: MosaicChat,
  alpha = 1,
) {
  const { pitch, side, ox, oy } = layout;
  const x = ox + tile.cx * pitch,
    y = oy + tile.cy * pitch;
  ctx.clearRect(x, y, tile.cw * pitch, tile.ch * pitch);
  for (const run of tile.runs) {
    const hot = selected && (!chat || run.chat === chat);
    const end = run.from + litCells(run, cursor);
    for (let i = run.from; i < run.to; i++) {
      const col = i % tile.cw,
        row = Math.floor(i / tile.cw);
      const tone = Math.imul((tile.cy + row) * 4099 + tile.cx + col + 7, 2654435761) >>> 30;
      ctx.fillStyle = i < end ? (hot ? colors.hot : colors.tones)[tone]! : hot ? colors.dimHot : colors.dim;
      ctx.globalAlpha = i < end && run.chat === breathing ? alpha : 1;
      ctx.fillRect(x + col * pitch, y + row * pitch, side, side);
    }
  }
  ctx.globalAlpha = 1;
}

interface Props {
  layout: MosaicLayout;
  meter: TextWidth;
  hot?: MosaicTile;
  chat?: MosaicChat;
  cursor: number | null;
  model?: string;
  indexing: boolean;
  last: number;
  displayed: Cell<number>;
}

/** Animate only up to the real index cursor. At rest only the current chat's tile breathes. */
export function HistoryMosaic({ layout, meter, hot, chat, cursor, model, indexing, last, displayed }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useRef<{ select(tile?: MosaicTile, chat?: MosaicChat): void; target(next: number, ms: number, reset: boolean, reading: boolean): void } | null>(
    null,
  );
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    // Returning from a zoom reuses the same canvas. Erase the previous project's
    // cells in the new title strips and gutters, even when the dimensions match.
    ctx.clearRect(0, 0, el.width, el.height);
    const colors = palette(el);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let selected: MosaicTile | undefined, sub: MosaicChat | undefined;
    let active: MosaicTile | undefined, breathing: MosaicChat | undefined;
    let shown = displayed.get(),
      goal = shown,
      from = shown,
      started = 0,
      duration = 0;
    let inView = true,
      raf = 0,
      lastPaint = 0;
    const visible = () => inView && !document.hidden;
    const draw = (tile: MosaicTile, now: number) => {
      const alpha = tile === active && !motion.matches ? 0.79 + 0.21 * Math.cos((now * Math.PI * 2) / 3000) : 1;
      drawTile(ctx, layout, tile, colors, shown, tile === selected, sub, breathing, alpha);
    };
    const redraw = (now: number) => {
      for (const tile of layout.tiles) draw(tile, now);
      displayed.set(shown);
    };
    const schedule = () => {
      if (!raf && !motion.matches && visible() && (duration || active)) raf = requestAnimationFrame(frame);
    };
    function frame(now: number) {
      raf = 0;
      if (!visible()) return;
      if (now - lastPaint >= 1000 / 30 - 0.5) {
        lastPaint = now;
        if (duration) {
          const p = Math.min(1, Math.max(0, (now - started) / duration));
          shown = Math.round(from + (goal - from) * (1 - (1 - p) ** 3));
          if (p === 1) duration = 0;
          redraw(now);
        } else if (active) draw(active, now);
      }
      schedule();
    }
    const visibility = () => {
      if (motion.matches || !visible()) {
        cancelAnimationFrame(raf);
        raf = 0;
        duration = 0;
        shown = goal;
        redraw(performance.now());
      } else schedule();
    };
    const seen = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      visibility();
    });
    seen.observe(el);
    document.addEventListener("visibilitychange", visibility);
    motion.addEventListener("change", visibility);
    paint.current = {
      select(tile, chat) {
        const before = selected;
        selected = tile;
        sub = chat;
        const now = performance.now();
        if (before && before !== tile) draw(before, now);
        if (tile) draw(tile, now);
      },
      target(next, ms, reset, reading) {
        goal = next;
        const now = performance.now();
        started = now;
        if (reset) shown = 0;
        from = shown;
        duration = shown !== goal && visible() && !motion.matches ? ms : 0;
        if (!duration) shown = goal;
        active = undefined;
        breathing = undefined;
        let latest = -1;
        if (reading)
          for (const tile of layout.tiles)
            for (const run of tile.runs) {
              const ords = run.chat.ords;
              if (ords[0]! <= goal && goal < ords.at(-1)! && ords[0]! > latest) {
                active = tile;
                breathing = run.chat;
                latest = ords[0]!;
              }
            }
        redraw(now);
        schedule();
      },
    };
    return () => {
      paint.current = null;
      cancelAnimationFrame(raf);
      seen.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      motion.removeEventListener("change", visibility);
    };
  }, [layout, displayed]);
  useLayoutEffect(() => {
    if (!layout.tiles.length) return;
    const reset = !!model && !!previous.current && model !== previous.current;
    // A newly selected model can spend several polls downloading at zero.
    // Keep the longer transition for its first real reading.
    if (model && (cursor === null || (reset && cursor === 0))) return paint.current?.target(0, 0, false, false);
    previous.current = model;
    paint.current?.target(Math.min(last, cursor ?? 0), reset ? 3600 : model ? 1100 : 700, reset, indexing);
  }, [layout, cursor, model, indexing, last]);
  useLayoutEffect(() => {
    paint.current?.select(hot, chat);
  }, [layout, hot, chat]);
  return (
    <>
      <canvas ref={canvas} width={layout.width} height={layout.height} aria-hidden="true" />
      <Labels layout={layout} meter={meter} project={hot?.project} />
    </>
  );
}

const Labels = memo(function Labels({ layout, meter, project }: Pick<Props, "layout" | "meter"> & { project?: string }) {
  const t = useT();
  return (
    <div className="hs-labels" aria-hidden="true">
      {layout.heads.map((head) => {
        const count = formatNumber(head.count);
        if (!head.label || meter(head.name, 12, 500) > head.w - 2 || head.h < 21) return null;
        return (
          <span key={head.name} className={`hs-rl${project === head.name ? " is-hot" : ""}`} style={{ left: head.x, top: head.y + 1 }}>
            {head.name}
            {meter(`${head.name}  ${count}`, 12, 500) <= head.w - 14 && <small>{count}</small>}
          </span>
        );
      })}
      {layout.tiles.map((tile, i) => {
        if (tile.w < 56 || tile.h < 30) return null;
        const title = tile.chat?.title ?? t("settings.history.shortChats", { count: formatNumber(tile.runs.length) });
        const lines = wrapFit(title, tile.w - 16, tile.chat ? Math.min(2, Math.floor((tile.h - 14) / 16)) : 1, (text) => meter(text, 11, 500));
        return (
          lines && (
            <span key={i} className="hs-tl" style={{ left: tile.x + 4, top: tile.y + 4 }}>
              {lines.join("\n")}
            </span>
          )
        );
      })}
    </div>
  );
});
