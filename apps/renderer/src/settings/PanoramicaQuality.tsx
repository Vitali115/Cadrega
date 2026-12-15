import { Fragment, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { PANORAMICA_PRESETS, panoramicaLoad, type PanoramicaPreset, type PanoramicaQuality } from "@cadrega/contracts";
import type { AppearanceStore } from "../appearance";
import { surfaceContext } from "../surfaces/context";
import { useCell } from "../ui";
import { formatNumber, t, tPlural, useT } from "../i18n";
import { Row, Slider } from "./controls";
import "./panoramica.css";

/**
 * How alive the Panoramica keeps the side chats that work (docs/shell.md, "The side chats
 * in the Panoramica"), set the way a game sets its graphics: a preset or one's own numbers,
 * with a measured preview that shows what they look like and reads what they cost. A chat
 * at rest is a picture and costs nothing whatever is chosen: all of this is about the chats
 * that write while the Panoramica is open.
 *
 * In Settings all of it is the «Panoramica» tab of «Gesti e Panoramica» (MovesetSettings.tsx):
 * the preview, the five presets and the sentence that says the cost, then the numbers by hand.
 */

type Numbers = Pick<PanoramicaQuality, "live" | "rate" | "budget">;

/** A preset, its name read in the language of the moment. */
const preset = (id: PanoramicaPreset, bars: number) => ({
  id,
  bars,
  get label() {
    return t(`settings.panoramica.preset.${id}`);
  },
});
export const QUALITY_PRESETS: { readonly id: PanoramicaPreset; readonly label: string; readonly bars: number }[] = [
  preset("still", 1),
  preset("light", 2),
  preset("balanced", 3),
  preset("fluid", 4),
  preset("max", 5),
];

/** The preset whose numbers these are, or "custom". */
export function presetOf(quality: Numbers): PanoramicaQuality["preset"] {
  const found = QUALITY_PRESETS.find(({ id }) => {
    const p = PANORAMICA_PRESETS[id];
    // Still follows no chat: its rate and budget are nobody's.
    return p.live === quality.live && (p.live === 0 || (p.rate === quality.rate && p.budget === quality.budget));
  });
  return found?.id ?? "custom";
}

/** A preset's line under its name: what it keeps alive, and how often. `short` where a tile is narrow. */
export function presetHint(id: PanoramicaPreset, short = false) {
  const p = PANORAMICA_PRESETS[id];
  if (p.live === 0) return t("settings.panoramica.hint.pictures");
  return t(short ? "settings.panoramica.hint.short" : "settings.panoramica.hint.long", { live: p.live, rate: p.rate });
}

/** A figure as the language writes it: «6,7» in Italian, «6.7» in English. */
const figure = (n: number) => formatNumber(n, { maximumFractionDigits: 1, useGrouping: false });
const times = (n: number) => (n >= 9.5 ? String(Math.round(n)) : n >= 1 ? figure(Math.round(n * 10) / 10) : "");
/** «10 volte al secondo», «una volta al secondo», «ogni 2,5 s». */
export function pace(perSecond: number) {
  if (perSecond <= 0) return "";
  if (perSecond >= 1.05) return t("settings.panoramica.pace.times", { times: times(perSecond) });
  if (perSecond >= 0.95) return t("settings.panoramica.pace.once");
  return t("settings.panoramica.pace.every", { seconds: figure(Math.round(10 / perSecond) / 10) });
}

/** What the quality gives with `chats` writing, in words. */
export function loadLines(quality: Numbers, chats: number) {
  const load = panoramicaLoad(quality, chats);
  const alive = load.alive ? tPlural("settings.panoramica.alive", load.alive, { pace: pace(load.each) }) : "";
  const others = load.others ? tPlural("settings.panoramica.others", load.others, { pace: pace(load.eachOther) }) : "";
  return { load, alive, others, cost: t("settings.panoramica.cost", { percent: Math.max(1, Math.round(load.core)) }) };
}

/** A sentence of the catalog with some of its places drawn: «{value} di {total}», the value in bold. */
function fill(template: string, parts: Record<string, ReactNode>) {
  return template.split(/(\{\w+\})/).map((piece, i) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return <Fragment key={i}>{name && name in parts ? parts[name] : piece}</Fragment>;
  });
}

/** How wide each line of a window's text is, by its number: the same every time. */
const lineWidth = (line: number) => 0.52 + (((line * 37) % 41) / 41) * 0.44;
const LINES = 6;
/** Words a second a chat writes in the preview, and words to a line. */
const WORDS = 13;
const LINE_WORDS = 9;

/** A line as wide as it is written, 0 to 1. */
const scale = (width: number) => `scaleX(${width.toFixed(3)})`;

/** A window of the preview as it is drawn at `seconds` of its writing: each line's width, 0 to 1. */
export function windowLines(seconds: number) {
  const written = Math.max(0, seconds) * WORDS;
  const line = Math.floor(written / LINE_WORDS);
  const part = (written % LINE_WORDS) / LINE_WORDS;
  return Array.from({ length: LINES }, (_, row) => {
    const n = line - (LINES - 1) + row;
    return n < 0 ? 0 : row === LINES - 1 ? lineWidth(n) * part : lineWidth(n);
  });
}

/** The chats at work in the preview: six, always (what the numbers give is read for six). */
export const PREVIEW_CHATS = 6;
/** Where a window's writing stands as the preview begins, in seconds, and how far apart each window is from the one before. */
const WRITING_FROM = 4;
const WRITING_APART = 0.83;

/**
 * The next deadline of something redrawn every `every` ms, after a redraw at `now`: one step from
 * the deadline it had, not from now, so the pace is the one said however late the timer fires
 * (counted from now, «Max» drew 14.5 times a second instead of 20). Once it has fallen a whole
 * step behind (the page was hidden, the preview out of sight) it counts from now: it never bursts.
 */
export function nextDue(due: number, every: number, now: number) {
  const next = due + every;
  return next < now ? now + every : next;
}

/** How many of the five bars a cost lights: one, and one more past each of these hundredths of a core. For the five presets, their own. */
export const costBars = (core: number) => 1 + [9, 12, 18, 26].filter((mark) => core > mark).length;
/** Cool up to what "balanced" spends on ten chats, hot from what "max" spends on three and more. */
const costHeat = (core: number) => (core >= 24 ? "hot" : core >= 18 ? "warm" : "cool");

/** Six dots, one for each chat at work: as many lit as stay alive. */
function Six({ on }: { on: number }) {
  return (
    <span className="pq-six" aria-hidden>
      {Array.from({ length: PREVIEW_CHATS }, (_, i) => (
        <i key={i} data-on={i < on || undefined} />
      ))}
    </span>
  );
}

/** A window of the screen that does not depend on the quality: its head, and what is in it. */
function FrontWindow({ kind, lines }: { kind: "chat" | "code" | "term"; lines: number[] }) {
  return (
    <div className={`pq-w is-front is-${kind}`}>
      <div className="pq-w-head">
        <b />
      </div>
      <div className="pq-w-body">
        {kind === "chat" && <span className="pq-ask" />}
        {lines.map((width, row) => (
          <span key={row} className="pq-line" style={{ width: `${width}%` }} />
        ))}
        {kind === "chat" && <span className="pq-composer" />}
      </div>
    </div>
  );
}

/**
 * The measured preview, in the language of the gestures' drawings: on the left the Panoramica
 * (the chat in front with its two tabs, and beside them the six at work), on the right three
 * reads of what the numbers give with six chats writing: how many stay alive, how often one is
 * redrawn, what it costs. An alive window flows, with its mark in the accent; a picture is the
 * same window, dimmer, taken again at its own pace with a blink of its edge and of its dot.
 *
 * One timer for the six windows and the hand of the pace, never more than thirty times a second;
 * it runs only while the preview is on screen, the page showing and motion allowed. Still, the
 * frame already tells the five qualities apart: who is alive, how many dots a second, how many bars.
 */
export function PanoramicaPreview({ quality }: { quality: Numbers }) {
  const t = useT();
  const shot = useRef<HTMLDivElement>(null);
  const shown = useCell(surfaceContext).visible ?? true;
  const { load, alive, others, cost } = loadLines(quality, PREVIEW_CHATS);
  // The pace that is read: an alive chat's, or a picture's when none is alive.
  const cadence = load.alive ? load.each : load.eachOther;
  // A second of dots, one for each redraw; under one a second the hand stays and beats.
  const ticks = Math.max(1, Math.min(30, Math.round(cadence)));
  const slow = cadence < 1;
  const says = [alive, others].filter(Boolean).join(" · ");
  useEffect(() => {
    const root = shot.current;
    if (!root) return;
    const windows = [...root.querySelectorAll<HTMLElement>(".pq-w.is-side")];
    const lines = windows.map((win) => [...win.querySelectorAll<HTMLElement>(".pq-line")]);
    const dots = [...root.querySelectorAll<HTMLElement>(".pq-reads .pq-six i")];
    const hand = root.querySelector<HTMLElement>(".pq-comb b");
    const draw = (i: number, seconds: number) => {
      const widths = windowLines(seconds);
      lines[i]!.forEach((line, row) => (line.style.transform = scale(widths[row]!)));
      // Where the last line ends: the accent's dash follows it.
      windows[i]!.style.setProperty("--w", widths[LINES - 1]!.toFixed(3));
    };
    const began = performance.now();
    // Each window started a little apart, so they are not all at the same word.
    const at = (i: number, now: number) => (now - began) / 1000 + WRITING_FROM + i * WRITING_APART;
    let step = 0;
    const place = () => hand?.style.setProperty("--x", (ticks > 1 ? step / (ticks - 1) : 0).toFixed(4));
    // The still frame: every window where it began, the hand on the first dot.
    windows.forEach((_, i) => draw(i, at(i, began)));
    place();
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!shown || reduced?.matches) return;
    const every = windows.map((_, i) => 1000 / Math.max(0.2, i < load.alive ? load.each : load.eachOther));
    const due = windows.map((_, i) => began + ((i * 173) % 1000) * Math.min(1, every[i]! / 1000));
    const beat = 1000 / Math.max(0.2, cadence);
    let beatDue = began + beat;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const blinks = new Map<ReturnType<typeof setTimeout>, () => void>();
    /** A mark for a moment: the shutter of a picture taken again, the hand's beat. */
    const blink = (el: HTMLElement | null | undefined, mark: "taken" | "beat", ms: number) => {
      if (!el) return;
      el.dataset[mark] = "";
      const off = () => delete el.dataset[mark];
      const id = setTimeout(() => {
        blinks.delete(id);
        off();
      }, ms);
      blinks.set(id, off);
    };
    let inView = true;
    const running = () => inView && !document.hidden;
    const tick = () => {
      timer = undefined;
      if (!running()) return;
      const now = performance.now();
      windows.forEach((win, i) => {
        if (now < due[i]!) return;
        draw(i, at(i, now));
        if (i >= load.alive) {
          // A picture taken again: its edge blinks, as a shutter, and its dot with it.
          blink(win, "taken", 90);
          blink(dots[i], "taken", 140);
        }
        due[i] = nextDue(due[i]!, every[i]!, now);
      });
      if (now >= beatDue) {
        step = (step + 1) % ticks;
        place();
        if (slow) blink(hand, "beat", 60);
        beatDue = nextDue(beatDue, beat, now);
      }
      // Never more than thirty frames a second.
      timer = setTimeout(tick, Math.max(33, Math.min(beatDue, ...due) - performance.now()));
    };
    const start = () => {
      if (timer === undefined && running()) tick();
    };
    const observer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            inView = entries.at(-1)?.isIntersecting ?? true;
            start();
          })
        : undefined;
    observer?.observe(root);
    document.addEventListener("visibilitychange", start);
    start();
    return () => {
      clearTimeout(timer);
      for (const [id, off] of blinks) {
        clearTimeout(id);
        off();
      }
      observer?.disconnect();
      document.removeEventListener("visibilitychange", start);
    };
  }, [shown, load.alive, load.each, load.eachOther, cadence, ticks, slow]);
  return (
    <div className="pq-shot" ref={shot} role="img" aria-label={t("settings.panoramica.preview.label", { says, cost })}>
      <div className="pq-screen" aria-hidden>
        {/* The Panoramica's bar: the active chats as tokens, one's own darker, then «+». */}
        <div className="pq-bar">
          <i className="is-front" />
          {Array.from({ length: PREVIEW_CHATS }, (_, i) => (
            <i key={i} />
          ))}
          <i className="is-new" />
        </div>
        <div className="pq-desk">
          <div className="pq-front">
            <FrontWindow kind="chat" lines={[92, 78, 88, 54]} />
            <div className="pq-front-tabs">
              <FrontWindow kind="code" lines={[58, 64, 40, 30]} />
              <FrontWindow kind="term" lines={[70, 46, 12]} />
            </div>
          </div>
          <div className="pq-side">
            {Array.from({ length: PREVIEW_CHATS }, (_, i) => {
              // As it stands before anything moves: the frame a still preview keeps.
              const widths = windowLines(WRITING_FROM + i * WRITING_APART);
              return (
                <div key={i} className="pq-w is-side" data-alive={i < load.alive || undefined} style={{ "--w": widths[LINES - 1]!.toFixed(3) } as CSSProperties}>
                  <div className="pq-w-head">
                    <i />
                    <b />
                  </div>
                  <div className="pq-w-body">
                    {widths.map((width, row) => (
                      <span key={row} className="pq-line" style={{ transform: scale(width) }} />
                    ))}
                    <b className="pq-cur" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="pq-split" aria-hidden />
      <div className="pq-reads" data-heat={costHeat(load.core)} aria-hidden>
        <div className="pq-read">
          <span className="pq-read-k">{t("settings.panoramica.read.alive")}</span>
          <Six on={load.alive} />
          <span className="pq-read-v">
            {fill(t("settings.panoramica.read.of"), { value: <b>{load.alive}</b>, total: PREVIEW_CHATS })}
          </span>
        </div>
        <div className="pq-read">
          <span className="pq-read-k">{t("settings.panoramica.read.pace")}</span>
          <span className={`pq-comb${load.alive ? "" : " is-pictures"}${slow ? " is-slow" : ""}`}>
            {Array.from({ length: ticks }, (_, i) => (
              <i key={i} style={{ "--x": ticks > 1 ? (i / (ticks - 1)).toFixed(4) : 0 } as CSSProperties} />
            ))}
            <b />
          </span>
          <span className="pq-read-v">
            {slow ? (
              fill(t("settings.panoramica.read.every"), { value: <b>{figure(Math.round(10 / cadence) / 10)}</b> })
            ) : (
              <>
                <b>{times(cadence)}</b>/s
              </>
            )}
          </span>
        </div>
        <div className="pq-read">
          <span className="pq-read-k">{t("settings.panoramica.read.cost")}</span>
          <Bars lit={costBars(load.core)} />
          <span className="pq-read-v">
            ≈ <b>{Math.max(1, Math.round(load.core))}%</b>
          </span>
        </div>
      </div>
    </div>
  );
}

/** Under the presets, in one sentence: what the numbers cost with six chats at work, and what they give. */
export function PanoramicaSays({ quality }: { quality: Numbers }) {
  const t = useT();
  const { alive, others, cost } = loadLines(quality, PREVIEW_CHATS);
  return (
    <p className="pq-says">
      {/* No tile is lit: the numbers are the person's own. */}
      {presetOf(quality) === "custom" && <span className="pq-custom">{t("settings.panoramica.custom")}</span>}
      {fill(t("settings.panoramica.says"), { cost: <b>{cost}</b>, lines: [alive, others].filter(Boolean).join(" · ") })}
    </p>
  );
}

/** A preset's mark: bars, as a signal's, as many lit as it is strong. */
function Bars({ lit }: { lit: number }) {
  return (
    <span className="pq-bars" aria-hidden>
      {[1, 2, 3, 4, 5].map((n) => (
        <i key={n} data-lit={n <= lit || undefined} style={{ height: `${4 + n * 2}px` }} />
      ))}
    </span>
  );
}

const numbersOf = (quality: PanoramicaQuality): Numbers => ({ live: quality.live, rate: quality.rate, budget: quality.budget });

/**
 * The five qualities, as tiles: the chosen one lit, none when the numbers are the person's own.
 * Each with its small figure: how many of six chats at work it keeps alive, and how strong it is.
 */
export function PanoramicaPresets({ store }: { store: AppearanceStore }) {
  const t = useT();
  const { panoramica } = useCell(store.state);
  const chosen = presetOf(panoramica);
  const choose = (id: PanoramicaPreset) => store.update({ panoramica: { preset: id, ...PANORAMICA_PRESETS[id] } });
  return (
    // The search's anchor is the group of tiles itself: a result lights a ring round it.
    <div className="pq-presets st-found-target" role="radiogroup" aria-label={t("settings.panoramica.quality")} data-setting="panoramica-quality">
      {QUALITY_PRESETS.map((p, i) => (
        <button
          key={p.id}
          type="button"
          role="radio"
          aria-checked={chosen === p.id}
          aria-label={`${p.label}: ${presetHint(p.id)}`}
          // One stop for the group, as a radio group's: the chosen one, or the first when none is.
          tabIndex={(chosen === "custom" ? i === 0 : chosen === p.id) ? 0 : -1}
          className="pq-preset"
          onClick={() => choose(p.id)}
          onKeyDown={(e) => {
            const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const next = QUALITY_PRESETS[(i + step + QUALITY_PRESETS.length) % QUALITY_PRESETS.length]!;
            choose(next.id);
            (e.currentTarget.parentElement?.children[QUALITY_PRESETS.indexOf(next)] as HTMLElement | undefined)?.focus();
          }}
        >
          <span className="pq-fig" aria-hidden>
            <Six on={panoramicaLoad(PANORAMICA_PRESETS[p.id], PREVIEW_CHATS).alive} />
            <Bars lit={p.bars} />
          </span>
          <span className="pq-preset-label">{p.label}</span>
          <span className="pq-preset-hint">
            <span className="pq-hint-long">{presetHint(p.id)}</span>
            <span className="pq-hint-short">{presetHint(p.id, true)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The numbers by hand: how many chats stay alive, how often each is redrawn, and the ceiling for all. */
export function PanoramicaNumbers({ store }: { store: AppearanceStore }) {
  const t = useT();
  const { panoramica } = useCell(store.state);
  const set = (change: Partial<Numbers>) => {
    const next = { ...numbersOf(panoramica), ...change };
    store.update({ panoramica: { ...next, preset: presetOf(next) } });
  };
  const still = panoramica.live === 0;
  return (
    <>
      <Row
        id="panoramica-live"
        title={
          <>
            {t("settings.panoramica.live.title")}
            {presetOf(panoramica) === "custom" && <span className="pq-custom">{t("settings.panoramica.custom")}</span>}
          </>
        }
        description={t("settings.panoramica.live.description")}
        control={
          <div className="pq-slider">
            <Slider label={t("settings.panoramica.live.title")} value={panoramica.live} min={0} max={16} unit="" onChange={(live) => set({ live })} />
          </div>
        }
      />
      <Row
        id="panoramica-rate"
        title={t("settings.panoramica.rate.title")}
        description={t("settings.panoramica.rate.description")}
        disabled={still}
        control={
          <div className="pq-slider">
            <Slider label={t("settings.panoramica.rate.title")} value={panoramica.rate} min={1} max={30} unit="" disabled={still} onChange={(rate) => set({ rate })} />
          </div>
        }
      />
      <Row
        id="panoramica-budget"
        title={t("settings.panoramica.budget.title")}
        description={t("settings.panoramica.budget.description")}
        disabled={still}
        control={
          <div className="pq-slider">
            <Slider label={t("settings.panoramica.budget.title")} value={panoramica.budget} min={4} max={120} unit="" disabled={still} onChange={(budget) => set({ budget })} />
          </div>
        }
      />
    </>
  );
}
