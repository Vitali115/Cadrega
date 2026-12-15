import { instanceId } from "@cadrega/contracts";
import { NATIVE_PRESETS, cardPreset, presetById, type ProviderEntry, type ProviderPreset } from "./providers";

/**
 * The Orchestra message cards of v7 (`orchestra-cards-v7.html`, configured «Luce + scritte»,
 * «Provider a colori», the time shown), as the native timeline draws them (apps/shell/src/timeline/
 * worklog/cards.rs): the numbers, the order a head gives things up in, how cards come in, the
 * provider's colour. Pure, so the page and its tests read the same rules; MessageBand.tsx draws them.
 */

/** A closed card: frame 1 + 7, the head's 22, 6, the 118 px sheet (v4's lower card), 7 + 1 (cards.rs `CLOSED`). */
export const BORDER = 1;
export const PAD = 7;
export const HEAD = 22;
export const HEAD_GAP = 6;
export const SHEET = 118;
export const CLOSED = BORDER + PAD + HEAD + HEAD_GAP + SHEET + PAD + BORDER;
/** The head's insets (`.head { padding: 0 6px 0 5px }`) and the gap between its parts. */
export const HEAD_LEFT = 5;
export const HEAD_RIGHT = 6;
export const PART_GAP = 6;
/** The provider's mark: a 17 px box, 7 px before the name; its badge 13 px. */
export const ICON = 17;
export const ICON_GAP = 7;
export const BADGE = 13;
/** The least of a chat's name a head shows before it gives anything else up (v7 `NAME_MIN`). */
export const NAME_MIN = 96;
/** A closed card's width before its band has measured itself (message-cards.css). */
export const CARD_WIDTH = 262;

/**
 * What a head gives up, in this order, while the chat's name has no room for `NAME_MIN` of
 * itself (cards.rs `Fit`, v7 `fit-count` then `fit-time`): the counter, then the time. Each step
 * keeps the ones before; from `noTime` the hover says «Apri ↗».
 */
export const FIT = { whole: 0, noCount: 1, noTime: 2 } as const;
export type Fit = (typeof FIT)[keyof typeof FIT];
/** A fit as the card's `data-fit` says it. */
export const FIT_NAME = ["whole", "no-count", "no-time"] as const;

/** What a head's fit is measured from: the chat's name whole, the word, « · 03:43», the counter's pill. */
export interface HeadWidths {
  name: number;
  word: number;
  time: number;
  count: number;
}

/** The room a head `cardWidth` wide leaves the chat's name at a fit (cards.rs `name_room`). */
export function nameRoom(w: HeadWidths, cardWidth: number, n: number, fit: Fit) {
  const inner = cardWidth - 2 * (BORDER + PAD) - HEAD_LEFT - HEAD_RIGHT;
  let kind = w.word + (fit >= FIT.noTime ? 0 : w.time);
  kind = kind > 0 ? kind + PART_GAP : 0;
  const count = n > 1 && fit < FIT.noCount ? w.count + PART_GAP : 0;
  return inner - (ICON + ICON_GAP) - kind - count;
}

/**
 * The first fit that leaves the chat's name `NAME_MIN` (or all of it, when shorter); a step
 * that gives nothing (a lone card's counter, a card with no time) is passed over.
 */
export function fitFor(w: HeadWidths, cardWidth: number, n: number): Fit {
  const need = Math.min(w.name, NAME_MIN);
  for (const fit of [FIT.whole, FIT.noCount, FIT.noTime] as const) {
    if ((fit === FIT.noCount && n <= 1) || (fit === FIT.noTime && w.time <= 0)) continue;
    if (nameRoom(w, cardWidth, n, fit) + 0.5 >= need) return fit;
  }
  return FIT.noTime;
}

/** The furthest step any closed card of a band needed: cards side by side keep the same head (v7 `fitAll`). */
export const bandFit = (fits: ReadonlyMap<string, Fit>, ids: readonly string[]): Fit =>
  ids.reduce<Fit>((most, id) => Math.max(most, fits.get(id) ?? FIT.whole) as Fit, FIT.whole);

/** A card with Orchestra's agents: no Bot or group among its peers (else a Bot's card, kept as it was). */
export function isOrchestraCard(peers: readonly string[], chats: ReadonlyArray<{ id: string; bot?: unknown; group?: unknown }>) {
  return peers.length > 0 && !peers.some((id) => {
    const chat = chats.find((c) => c.id === id);
    return !!chat?.bot || !!chat?.group;
  });
}

/**
 * The chat's name: the part before « · » brighter and at 500 (v7 `.nm .area`, `--mc-name`), the
 * rest in the head's ink; a name without « · » brighter whole.
 */
export function splitName(name: string): { area: string; rest: string } {
  const at = name.indexOf(" · ");
  return at > 0 ? { area: name.slice(0, at), rest: name.slice(at) } : { area: name, rest: "" };
}

/** The time as the head says it after the word: « · 03:43», or the time alone. */
export const timeText = (word: string, time: string) => (!time ? "" : word ? ` · ${time}` : time);

/**
 * The colour the chat's provider mark wears (v7 «Provider a colori»: the mark alone): its
 * account's (Settings › Provider, by the chat's instance), else its provider's own (OpenCode's
 * Graphite until the person chooses one), as the composer's model button resolves it
 * (ModelTrigger.tsx `triggerHue`).
 */
export function accountPreset(
  entries: readonly ProviderEntry[],
  chat: { provider?: string; providerInstanceId?: string } | undefined,
): ProviderPreset | undefined {
  if (!chat?.provider) return undefined;
  const entry = entries.find((e) => e.id === instanceId({ provider: chat.provider!, providerInstanceId: chat.providerInstanceId }));
  return entry ? cardPreset(entry) : presetById(NATIVE_PRESETS[chat.provider]);
}

// ── Coming in (v7 `animateIn`, cards.rs `arrivals`) ─────────────────────────
/** Shown where it enters in 240 ms, then 720 ms to its place; one after another, 560 ms apart. */
export const APPEAR_MS = 240;
export const SLIDE_MS = 720;
export const STAGGER_MS = 560;
/** Reduced motion: a fade where it is. */
export const REDUCED_MS = 200;
const LINE_GAP = 10;

/** A CSS cubic Bézier timing function at `t`. */
function bezier(x1: number, y1: number, x2: number, y2: number, t: number) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const at = (a: number, b: number, u: number) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < t) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}
/** v7's slide, `cubic-bezier(0.55, 0, 0.2, 1)`. */
const slide = (t: number) => bezier(0.55, 0, 0.2, 1, t);

/** When, as a share of the slide, a card has covered `share` of its way (v7 `clearAt`). */
export function clearAt(share: number) {
  for (let k = 0; k <= 100; k++) if (slide(k / 100) >= share) return k / 100;
  return 1;
}

/** A card of a band as its arrival reads it: its x from the band's inside left, its width, sent or not, its line. */
export interface ArrivalBox {
  x: number;
  w: number;
  sent: boolean;
  line: number;
}
/** A card coming in: when it starts (ms), how far from its place it shows first (px along x), where that is, on which line. */
export interface Arrival {
  at: number;
  dx: number;
  start: number;
  line: number;
}

/**
 * Where the cards that have just come enter and when (cards.rs `arrivals`). `fresh`: those coming
 * in, in the band's order; `inner`: the band's inside width; `before`: the last card still coming
 * in this band, after which the first of these waits its turn.
 *
 * A sent card enters at the band's left and slides right, a received one at its right and slides
 * left; never across a card already shown (one that was there, or came in before it): it enters
 * just past it. v7's sent band is reversed (its first card at the right end), so its cards never
 * cross; the app keeps a band in its order, so a sent card after another enters by it, where it
 * stays. A card appears 560 ms after the one before, or once that one has left the spot it enters at.
 * With reduced motion they all fade in at once, where they are.
 */
export function arrivals(boxes: readonly ArrivalBox[], fresh: readonly number[], inner: number, now: number, before?: Arrival, reduced = false): [number, Arrival][] {
  if (reduced) return fresh.map((i) => [i, { at: now, dx: 0, start: boxes[i]!.x, line: boxes[i]!.line }]);
  const out: [number, Arrival][] = [];
  let prev = before;
  fresh.forEach((i, k) => {
    const { x, w, sent, line } = boxes[i]!;
    const shown = (j: number) => {
      if (j === i || boxes[j]!.line !== line) return false;
      const at = fresh.indexOf(j);
      return at < 0 || at < k;
    };
    let start: number;
    if (sent) {
      let wall = 0;
      boxes.forEach((b, j) => {
        if (shown(j) && b.x < x) wall = Math.max(wall, b.x + b.w + LINE_GAP);
      });
      start = Math.min(x, wall);
    } else {
      let wall = inner;
      boxes.forEach((b, j) => {
        if (shown(j) && b.x > x) wall = Math.min(wall, b.x - LINE_GAP);
      });
      start = Math.max(x, wall - w);
    }
    const dx = Math.round(start - x);
    let at = now;
    if (prev) {
      at = Math.max(prev.at + STAGGER_MS, now);
      // A card appears only once the one before has left the spot it enters at.
      if (prev.dx !== 0 && prev.line === line && Math.abs(start - prev.start) < w) {
        const need = Math.min(1, (0.94 * w + LINE_GAP) / Math.abs(prev.dx));
        at = Math.max(at, prev.at + APPEAR_MS + SLIDE_MS * clearAt(need));
      }
    }
    const a: Arrival = { at, dx: dx === 0 ? 0 : dx, start, line };
    out.push([i, a]);
    prev = a;
  });
  return out;
}

/** A card's arrival as Web Animations draw it (v7's keyframes): shown and grown from 94 % where it enters, then slid in. */
export function arrivalKeyframes(dx: number, reduced: boolean): { keyframes: Keyframe[]; duration: number } {
  if (reduced) return { keyframes: [{ opacity: 0 }, { opacity: 1 }], duration: REDUCED_MS };
  if (!dx) {
    return {
      keyframes: [
        { transform: "scale(0.94)", opacity: 0, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        { transform: "scale(1)", opacity: 1 },
      ],
      duration: APPEAR_MS,
    };
  }
  const total = APPEAR_MS + SLIDE_MS;
  return {
    keyframes: [
      { transform: `translateX(${dx}px) scale(0.94)`, opacity: 0, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      { transform: `translateX(${dx}px) scale(1)`, opacity: 1, offset: APPEAR_MS / total, easing: "cubic-bezier(0.55, 0, 0.2, 1)" },
      { transform: "translateX(0) scale(1)", opacity: 1 },
    ],
    duration: total,
  };
}

// ── Measuring the head's words ──────────────────────────────────────────────
// A canvas where the page has one; in Node (the tests) an estimate, so the rules stay testable.
let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
let family = "";
const widths = new Map<string, number>();

function measurer() {
  if (context !== undefined) return context;
  context = null;
  try {
    if (typeof OffscreenCanvas !== "undefined") context = new OffscreenCanvas(1, 1).getContext("2d");
    else if (typeof document !== "undefined") context = document.createElement("canvas").getContext("2d");
  } catch {
    context = null;
  }
  if (typeof document !== "undefined" && document.body) family = getComputedStyle(document.body).fontFamily;
  return context;
}

/** A line's width in the page's sans at `size` px and `weight`: measured once, kept. */
export function textWidth(text: string, size: number, weight = 400, tabular = false) {
  if (!text) return 0;
  const key = `${weight}|${size}|${tabular ? 1 : 0}|${text}`;
  const kept = widths.get(key);
  if (kept !== undefined) return kept;
  const ctx = measurer();
  let w: number;
  if (ctx) {
    ctx.font = `${weight} ${size}px ${family || "system-ui, sans-serif"}`;
    w = ctx.measureText(text).width;
  } else {
    w = Array.from(text).length * size * (weight >= 600 ? 0.58 : 0.55);
  }
  if (widths.size > 600) widths.clear();
  widths.set(key, w);
  return w;
}

/** An Orchestra head's widths, as cards.rs `widths_of` measures them. */
export function headWidths(name: string, word: string, time: string, index: number, n: number): HeadWidths {
  const { area, rest } = splitName(name);
  return {
    name: textWidth(area, 12, 500) + textWidth(rest, 12, 400),
    word: textWidth(word, 12),
    time: textWidth(timeText(word, time), 12),
    count: n > 1 ? textWidth(`${index + 1}/${n}`, 11, 400, true) + 12 : 0,
  };
}
