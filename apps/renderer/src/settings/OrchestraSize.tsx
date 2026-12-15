import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { Cell } from "@cadrega/client";
import {
  ORCHESTRA_SIZES,
  finiteOrchestraLimits,
  isUnlimitedLimit,
  isUnlimitedOrchestra,
  orchestraSizeOf,
  type OrchestraSettings,
  type OrchestraSettingsPatch,
  type OrchestraSize,
} from "@cadrega/contracts";
import { OrchestraMark } from "../OrchestraMark";
import { Constellation } from "./Constellation";
import { ResonanceScene } from "./ResonanceScene";
import { Advanced, Line, ModalHero, Sheet, Slider, Switch } from "./controls";
import { formatNumber, t, tPlural, useT } from "../i18n";

/**
 * How big a tree of chats may grow (docs/orchestra.md, «Limiti e impostazioni»), set the way
 * a game sets its graphics: a size or one's own numbers. The page's scene draws it as the
 * Costellazione (Constellation.tsx): the person's chat in the centre, a ring per level, a pearl
 * per chat, lit the ones at work at once. The numbers are what the core holds; `size` only
 * says which size is chosen, and the numbers decide it. The size is chosen on the scale in the
 * banner's dock: five places, the thumb dragged between them or put on one.
 *
 * The fifth size, «Senza limiti», is no number at all: each of the four is unlocked, written 0
 * (contracts' `isUnlimitedLimit`) and said «∞». Its picture is «Risonanza» (ResonanceScene.tsx),
 * which Max's Costellazione opens into, and closes back into when a size that is numbers is
 * chosen again. A number unlocked is never shown as a zero.
 */

type Limits = Pick<OrchestraSettings, "parallel" | "depth" | "total" | "wakes">;
type NumberKey = keyof Limits;

/** What the page's pieces need of its store: the settings, and a way to change them, by patches. */
export interface SizeStore {
  readonly state: Cell<OrchestraSettings>;
  update(change: OrchestraSettingsPatch, soon?: boolean): void;
}

/** A size's name, in the language in force («custom» is «A mano»). */
export const sizeLabel = (id: OrchestraSize | "custom") => t(`settings.orchestra.size.${id}`);
const preset = (id: OrchestraSize) => ({
  id,
  get label() {
    return sizeLabel(id);
  },
});
export const SIZE_PRESETS: { id: OrchestraSize; readonly label: string }[] = [preset("light"), preset("recommended"), preset("large"), preset("max"), preset("unlimited")];

/** A number as it is written: itself, or «∞» once it is unlocked. */
export const limitFigure = (n: number) => (isUnlimitedLimit(n) ? "∞" : formatNumber(n));
/** A number with its word: «4 insieme», «1 livello», «∞ chat». */
export const figure = (key: NumberKey, n: number) =>
  isUnlimitedLimit(n) ? t(`settings.orchestra.figure.${FIGURE_OF[key]}.unlimited`) : tPlural(`settings.orchestra.figure.${FIGURE_OF[key]}`, n, { count: formatNumber(n) });
const FIGURE_OF = { parallel: "together", depth: "levels", total: "chats", wakes: "wakes" } as const satisfies Record<NumberKey, string>;
export const levels = (n: number) => figure("depth", n);

/** A size's line: «4 insieme · 2 livelli · 24 chat». */
export function sizeHint(id: OrchestraSize) {
  const s = ORCHESTRA_SIZES[id];
  return `${figure("parallel", s.parallel)} · ${figure("depth", s.depth)} · ${figure("total", s.total)}`;
}

/** The name the numbers have: a size's, or «A mano» when they are none of the five. */
export function sizeName(limits: Limits) {
  return sizeLabel(orchestraSizeOf(limits));
}

/** The numbers, all four, the real ones: «4 insieme · 2 livelli · 24 chat · 24 risvegli». */
export function sizeNumbers(limits: Limits) {
  return NUMBER_KEYS.map((key) => figure(key, limits[key])).join(" · ");
}

/** The change a place of the scale makes: the four numbers, and the size chosen. */
export function choosePreset(id: OrchestraSize): OrchestraSettingsPatch {
  return { size: id, ...ORCHESTRA_SIZES[id] };
}

/**
 * The change a slider makes: its number, and the size those numbers now are ("custom" unless a
 * size's). Moved while a number is unlocked, it writes all four: the unlocked ones start from
 * Max's (`finiteOrchestraLimits`), so no slider is left at «none» beside one set by hand.
 */
export function changeNumber(limits: Limits, key: NumberKey, value: number): OrchestraSettingsPatch {
  const next = { ...finiteOrchestraLimits(limits), [key]: value };
  const size = orchestraSizeOf(next);
  return NUMBER_KEYS.some((each) => isUnlimitedLimit(limits[each])) ? { ...next, size } : { [key]: value, size };
}

/**
 * The numbers in words, honest and without figures nobody measured: what they allow, then
 * what they cost. Only what the core does is said: places taken in turn, a level that may
 * split its work again, a tree that stops and asks once it holds `total` chats.
 */
export function sizeLines(limits: Pick<Limits, "parallel" | "depth" | "total"> & Partial<Pick<Limits, "wakes">>) {
  const { parallel: p, depth: d, total: n, wakes } = limits;
  const [anyP, anyD, anyT] = [p, d, n].map(isUnlimitedLimit) as [boolean, boolean, boolean];
  // «Senza limiti», all four: said whole, and plainly.
  if (wakes !== undefined && isUnlimitedOrchestra({ parallel: p, depth: d, total: n, wakes }))
    return { allow: t("settings.orchestra.lines.unlimitedAllow"), cost: t("settings.orchestra.lines.unlimitedCost") };
  const allow = t("settings.orchestra.lines.allow", {
    parallel: anyP ? t("settings.orchestra.lines.parallel.unlimited") : tPlural("settings.orchestra.lines.parallel", p, { count: formatNumber(p) }),
    depth: anyD ? t("settings.orchestra.lines.depth.unlimited") : tPlural("settings.orchestra.lines.depth", d, { count: formatNumber(d) }),
    total: anyT ? t("settings.orchestra.lines.total.unlimited") : tPlural("settings.orchestra.lines.total", n, { count: formatNumber(n) }),
  });
  const atOnce = anyP ? t("settings.orchestra.lines.atOnce.unlimited") : tPlural("settings.orchestra.lines.atOnce", p, { count: formatNumber(p) });
  const deep = anyD ? t("settings.orchestra.lines.deep.unlimited") : tPlural("settings.orchestra.lines.deep", d, { count: formatNumber(d) });
  const long = t(anyT ? "settings.orchestra.lines.long.unlimited" : "settings.orchestra.lines.long.limited");
  return { allow, cost: `${atOnce} ${deep} ${long}` };
}

/** How hot the choice runs, by the chats at work at once (no limit runs hottest): as the Panoramica's meter says it. */
export const sizeHeat = (parallel: number) => (isUnlimitedLimit(parallel) || parallel > 8 ? "hot" : parallel > 4 ? "warm" : "cool");
/** The meter's word and what it reads aloud: unlocked, never a «0 chat». */
export function meterWords(parallel: number) {
  if (isUnlimitedLimit(parallel)) return { word: t("settings.orchestra.heat.unlimited"), label: t("settings.orchestra.meter.unlimited") };
  const word = t(`settings.orchestra.heat.${sizeHeat(parallel)}`);
  return { word, label: tPlural("settings.orchestra.meter.label", parallel, { count: formatNumber(parallel), word }) };
}

const NUMBER_KEYS = ["parallel", "depth", "total", "wakes"] as const satisfies readonly NumberKey[];
/** A number's slider: its title and what it does, in the language in force. */
const numberRow = (key: NumberKey, min: number, max: number) => ({
  key,
  id: `orchestra-${key}`,
  min,
  max,
  get title() {
    return t(`settings.orchestra.numbers.${key}.title`);
  },
  get description() {
    return t(`settings.orchestra.numbers.${key}.description`);
  },
});
export const NUMBERS: { key: NumberKey; id: string; readonly title: string; readonly description: string; min: number; max: number }[] = [
  numberRow("parallel", 1, 32),
  numberRow("depth", 1, 6),
  numberRow("total", 1, 500),
  numberRow("wakes", 1, 200),
];

/** The legend over the hero: what the picture's parts are, in the picture's own words. */
export const constellationLegend = () => t("settings.orchestra.hero.legend");

// ── The scale: five places, and what lies between them ─────────────────────────────────────────
/** The sizes along the dock's scale, in order: place 0 is Leggero, place 4 «Senza limiti». */
const PLACES = SIZE_PRESETS.map((p) => p.id);
/** Past half of the last stretch, from Max on, the thumb is on «Senza limiti» (`sizeAt`). */
export const UNLIMITED_FROM = 3.5;
const clamp = (v: number, least: number, most: number) => Math.max(least, Math.min(most, v));

/**
 * The size the thumb is on at place `p`, while it is held: the nearest, which is the one letting
 * go there chooses (from Max, «Senza limiti» past half of the last stretch). The dock reads it
 * and the scene draws it as the thumb moves, so what is seen is what would be saved.
 */
export const sizeAt = (p: number): OrchestraSize => PLACES[clamp(Math.round(p), 0, PLACES.length - 1)]!;

/**
 * Where the thumb rests for these numbers: a size's own place; numbers set by hand, between the
 * places that hold them (each number on its ratio scale, the four averaged). Never on «Senza
 * limiti», which is no number: a hand-set mix stops short of the last stretch's half.
 */
export function sizePlace(limits: Limits) {
  const id = orchestraSizeOf(limits);
  if (id !== "custom") return PLACES.indexOf(id);
  let sum = 0;
  for (const key of NUMBER_KEYS) {
    const at = PLACES.slice(0, 4).map((size) => ORCHESTRA_SIZES[size][key]);
    const v = isUnlimitedLimit(limits[key]) ? at[3]! * 2 : limits[key];
    if (v <= at[0]!) continue;
    if (v >= at[3]!) sum += 3 + Math.min(0.42, (0.5 * Math.log(v / at[3]!)) / Math.log(at[3]! / at[2]!));
    else {
      let i = 0;
      while (v >= at[i + 1]!) i++;
      sum += i + Math.log(v / at[i]!) / Math.log(at[i + 1]! / at[i]!);
    }
  }
  return clamp(sum / NUMBER_KEYS.length, 0, 3.42);
}

// ── The banner's measures ──────────────────────────────────────────────────────────────────────
/** The hero's Costellazione at most: the size at which «Risonanza» still begins and ends as Max's (constellationLayout.ts `HERO_SCALE`). */
export const HERO_W = 448;
/** The banner's height (controls.tsx `ModalHero banner`). */
export const HERO_H = 344;
/** The foot of the banner the dock has: its 64 px and the 12 under it (orchestra-settings.css `--oc-dock`). */
export const HERO_DOCK = 76;
/** The room the scene has over the dock, inside the card's hairline. */
export const HERO_ROOM = HERO_H - 2 - HERO_DOCK;
/** The air the Costellazione keeps over it and between it and the dock. */
const HERO_AIR = 10;
/** Of the picture's width, how tall what is drawn of it is: the outermost ring and the pearls on it (its box is 0.625). */
const HERO_DRAWN = 0.574;
/** The thumb's run on the scale's track: from 24 px to 34 px short of its end, so «Leggero» and «Senza limiti» are written whole. */
const SCALE_FROM = 24,
  SCALE_SHORT = 58;

/**
 * The hero's Costellazione in a room `w` by `h` over the dock: as wide as `HERO_W`, the room's
 * width less its air, and as what is drawn of it fits the room's height with its air, whichever is
 * least. «Risonanza» lands on exactly this size (orchestra-resonance.css sizes its stage from it).
 */
export function heroWidth(w: number, h: number) {
  const tall = h > 0 ? (h - 2 * HERO_AIR) / HERO_DRAWN : HERO_W;
  return Math.max(160, Math.floor(Math.min(HERO_W, w - 48, tall)));
}

/** The width the banner's stage leaves the Costellazione, measured before the first paint. */
function useHeroWidth(): [RefObject<HTMLDivElement | null>, number] {
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => heroWidth(HERO_W + 48, HERO_ROOM));
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const fit = () => el.clientWidth > 0 && setWidth(heroWidth(el.clientWidth, el.clientHeight - HERO_DOCK));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    fit();
    return () => observer.disconnect();
  }, []);
  return [stage, width];
}

// ── The dock's parts ───────────────────────────────────────────────────────────────────────────
/** How hot the numbers run, as three strokes that fill with the chats at work at once, and (in the dock's end) the word for it. */
function SizeHeat({ parallel, mini = false }: { parallel: number; mini?: boolean }) {
  const none = isUnlimitedLimit(parallel),
    meter = meterWords(parallel);
  const fill = none ? 1 : Math.min(1, parallel / ORCHESTRA_SIZES.max.parallel);
  return (
    <>
      <span className={`oc-heat-bar${mini ? " is-mini" : ""}`} data-heat={sizeHeat(parallel)} data-unlimited={none || undefined} role="img" aria-label={meter.label}>
        {[0, 1, 2].map((i) => (
          <i key={i} style={{ "--f": `${Math.round(clamp(fill * 3 - i, 0, 1) * 100)}%` } as CSSProperties} />
        ))}
      </span>
      <small className="oc-heat-word" data-unlimited={none || undefined} aria-hidden="true">
        {meter.word}
      </small>
    </>
  );
}

/** A number's word, under its figure in the dock: «livello» for one, «livelli» else (unlocked too). */
const figureWord = (key: NumberKey, n: number) => tPlural(`settings.orchestra.word.${FIGURE_OF[key]}`, isUnlimitedLimit(n) ? 0 : n);

/** What the numbers are, read in the dock: the size's name, then the four, each over its word. In a narrow banner the heat is under the name. */
function SizeReadout({ limits, name, sub }: { limits: Limits; name: string; sub: string }) {
  return (
    <div className="oc-read">
      <div className="oc-cell oc-name-cell">
        <b className="oc-name">{name}</b>
        <small className="oc-name-sub">{sub}</small>
        <span className="oc-name-heat">
          <SizeHeat parallel={limits.parallel} mini />
        </span>
      </div>
      <div className="oc-figs">
        {NUMBER_KEYS.map((key) => (
          <span key={key} className="oc-cell oc-fig" data-number={key} role="group" aria-label={figure(key, limits[key])}>
            <b className="oc-num" aria-hidden="true">
              {limitFigure(limits[key])}
            </b>
            <small aria-hidden="true">{figureWord(key, limits[key])}</small>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The section's hero, a banner (controls.tsx `ModalHero banner`): the scene has the whole card.
 * Over it, Orchestra's name and the picture's legend at the top left; its switch in glass at the
 * top right; along the bottom the dock, which reads the numbers in force and chooses the size on
 * a scale of five places. The scene is the one the page always had: the Costellazione of the
 * numbers shown, live, in the middle of the room over the dock, or «Risonanza» for «Senza
 * limiti», the real WebGL 2 scene, its night over the whole card (orchestra-resonance.css).
 *
 * The thumb is dragged between the places or put on one (a name pressed, the arrow keys). Held,
 * it is under the pointer, and the size it is nearest to (`sizeAt`) is read in the dock and drawn
 * by the scene, each change of size played as the page always played it; nothing is saved. Let
 * go, it goes to that place and the size is written. Numbers set by hand rest it between the
 * places (`sizePlace`), ringed, read «A mano».
 *
 * Carried past half of the last stretch, or «Senza limiti» chosen, Max's Costellazione opens
 * into «Risonanza» (`entrance`). Left for numbers (the thumb carried back, another place, a
 * slider, whoever wrote them), they are in force at once (the dock, the meter, what is saved)
 * while «Risonanza» stays on the stage and closes back into Max (`exiting`); once it is there
 * the Costellazione, already drawn under it at rest, takes its place: one change, not two. Both
 * pictures are sized from one width (`heroWidth`), so the scene's last frame is the
 * Costellazione's first. Chosen again on the way, the scene opens again from where it is.
 * Orchestra turned off on the way: the Costellazione at once.
 */
export function OrchestraHero({ store, settings }: { store: SizeStore; settings: OrchestraSettings }) {
  const t = useT();
  const off = !settings.enabled;
  // The thumb held: its place under the pointer. The size shown follows it; none is saved.
  const [drag, setDrag] = useState<number | null>(null);
  const held = useRef(false);
  const track = useRef<HTMLDivElement>(null),
    thumb = useRef<HTMLSpanElement>(null);
  const size = orchestraSizeOf(settings);
  const hand = drag === null && size === "custom";
  const place = drag ?? sizePlace(settings);
  const shown: Limits = drag === null ? settings : ORCHESTRA_SIZES[sizeAt(drag)];
  const unlimited = isUnlimitedOrchestra(shown);
  // Whether «Senza limiti» was chosen here, from numbers, since the scene last came: the change
  // is then played. Numbers that arrive already unlimited (the page opened on them, a first read
  // answered late, another window) are not: the scene opens already open.
  const entering = useRef(false);
  // «Risonanza» on its way back to Max, seen as the numbers leave «Senza limiti» (adjusted as
  // they are drawn, so the scene is never taken off the stage first).
  const [exiting, setExiting] = useState(false);
  const [wasUnlimited, setWasUnlimited] = useState(unlimited);
  let leaving = exiting;
  if (wasUnlimited !== unlimited) {
    setWasUnlimited(unlimited);
    leaving = !unlimited && !off;
    setExiting(leaving);
  } else if (leaving && off) {
    leaving = false;
    setExiting(false);
  }
  const resonant = unlimited || leaving;
  // The scene is on Max: the stage changes hands a frame later, once the Costellazione under it
  // has been seen hidden (so it is drawn at rest, never entered from nothing).
  const handOver = () => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => setExiting(false)) : setExiting(false));
  const [stage, hero] = useHeroWidth();
  const say = t(settings.enabled ? "settings.orchestra.hero.onSay" : "settings.orchestra.hero.offSay");

  /** The place's size, written: the one thing the scale saves. */
  const choose = (index: number) => {
    const id = PLACES[clamp(index, 0, PLACES.length - 1)]!;
    entering.current = id === "unlimited" && !unlimited;
    store.update(choosePreset(id));
  };
  const placeAt = (x: number) => {
    const box = track.current?.getBoundingClientRect();
    return box ? clamp(((x - box.left - SCALE_FROM) / Math.max(1, box.width - SCALE_SHORT)) * 4, 0, 4) : place;
  };
  const carry = (to: number) => {
    // Carried over half of the last stretch, the change from Max is played; carried back, none is.
    if (to >= UNLIMITED_FROM !== place >= UNLIMITED_FROM) entering.current = to >= UNLIMITED_FROM;
    setDrag(to);
  };
  const hold = (e: PointerEvent<HTMLDivElement>) => {
    if (off || e.button > 0 || (e.target as Element).closest?.(".oc-tick")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    held.current = true;
    thumb.current?.focus({ preventScroll: true });
    carry(placeAt(e.clientX));
  };
  const letGo = (e: PointerEvent<HTMLDivElement>, chosen: boolean) => {
    if (!held.current) return;
    held.current = false;
    if (chosen) choose(PLACES.indexOf(sizeAt(placeAt(e.clientX))));
    else entering.current = false;
    setDrag(null);
  };
  const key = (e: KeyboardEvent) => {
    if (off) return;
    // From between two places, a step goes to the next one on that side.
    const up = hand ? Math.floor(place + 1e-6) + 1 : Math.round(place) + 1,
      down = hand ? Math.ceil(place - 1e-6) - 1 : Math.round(place) - 1;
    const to = ({ ArrowRight: up, ArrowUp: up, PageUp: up, ArrowLeft: down, ArrowDown: down, PageDown: down, Home: 0, End: PLACES.length - 1 } as Record<string, number | undefined>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    choose(to);
  };

  // What the dock reads: the size the thumb would choose while it is held, else the one in force.
  const near = PLACES.indexOf(sizeAt(place));
  const name = drag !== null ? SIZE_PRESETS[near]!.label : sizeName(settings);
  const sub = t(drag !== null ? "settings.orchestra.hero.subRelease" : hand ? "settings.orchestra.hero.subHand" : unlimited ? "settings.orchestra.hero.subUnlimited" : "settings.orchestra.hero.subSize");
  const chosen = drag !== null ? near : hand ? -1 : PLACES.indexOf(size as OrchestraSize);
  return (
    <ModalHero
      banner
      className={`oc-hero${resonant ? " is-resonant" : ""}`}
      height={HERO_H}
      title={
        <>
          <OrchestraMark size={22} />
          Orchestra
        </>
      }
      description={
        // The picture's legend, of the size shown: «Senza limiti» left, Max's at once, the scene still closing.
        unlimited ? (
          <span className="oc-legend" aria-hidden="true">
            <span>
              <i className="is-core" />
              {t("settings.orchestra.hero.legendUnlimited")}
            </span>
          </span>
        ) : (
          <span className="oc-legend is-rings" aria-hidden="true" title={constellationLegend()}>
            <span>
              <i className="is-lit" />
              {t("settings.orchestra.hero.legendWorking")}
            </span>
            <span>
              <i />
              {t("settings.orchestra.hero.legendQueued")}
            </span>
          </span>
        )
      }
      tools={
        <label className="st-glass oc-power" data-setting="orchestra-on" title={say}>
          <span className="oc-power-word">{t(settings.enabled ? "settings.orchestra.hero.on" : "settings.orchestra.hero.off")}</span>
          <Switch label={t("settings.orchestra.hero.switch")} checked={settings.enabled} onChange={(enabled) => store.update({ enabled })} />
        </label>
      }
      dock={
        <>
          <SizeReadout limits={shown} name={name} sub={sub} />
          <i className="st-dock-rule" />
          <div
            className="oc-scale"
            data-setting="orchestra-size"
            data-held={drag !== null || undefined}
            onPointerDown={hold}
            onPointerMove={(e) => held.current && carry(placeAt(e.clientX))}
            onPointerUp={(e) => letGo(e, true)}
            onPointerCancel={(e) => letGo(e, false)}
            onLostPointerCapture={(e) => letGo(e, false)}
          >
            <div ref={track} className="oc-track" style={{ "--p": place.toFixed(4) } as CSSProperties}>
              <i className="oc-rail oc-rail-base" />
              <i className="oc-rail oc-rail-far" />
              <i className="oc-rail oc-rail-fill" />
              <i className="oc-rail oc-rail-hot" />
              {PLACES.map((id, i) => (
                <i key={id} className={`oc-notch${i === PLACES.length - 1 ? " is-last" : ""}${i <= place + 0.02 ? " is-on" : ""}`} style={{ "--i": i } as CSSProperties} />
              ))}
              <span
                ref={thumb}
                className={`oc-thumb${hand ? " is-hand" : ""}${place > UNLIMITED_FROM ? " is-hot" : ""}`}
                role="slider"
                tabIndex={off ? -1 : 0}
                aria-label={t("settings.orchestra.treeSize")}
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={PLACES.length - 1}
                aria-valuenow={Math.round(place * 100) / 100}
                aria-valuetext={t("settings.orchestra.hero.scaleValue", { name, numbers: sizeNumbers(shown) })}
                aria-disabled={off || undefined}
                onKeyDown={key}
              />
            </div>
            <div className="oc-ticks">
              {SIZE_PRESETS.map((p, i) => (
                <button
                  key={p.id}
                  type="button"
                  className={`oc-tick${i === PLACES.length - 1 ? " is-last" : ""}${i === chosen ? " is-on" : ""}`}
                  style={{ "--i": i } as CSSProperties}
                  tabIndex={-1}
                  disabled={off}
                  title={p.id === "recommended" ? t("settings.orchestra.hero.tickRecommended") : p.id === "unlimited" ? t("settings.orchestra.hero.tickUnlimited") : undefined}
                  onClick={() => choose(i)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <i className="st-dock-rule oc-heat-rule" />
          <div className="oc-cell oc-heat">
            <SizeHeat parallel={shown.parallel} />
          </div>
        </>
      }
      stage={
        // One stage, its two pictures always in the same places, so neither is made again as
        // the other comes or goes: the scene first, then the Costellazione's body.
        <div
          ref={stage}
          className={resonant ? "oc-stage is-resonance" : "oc-stage"}
          data-off={off || undefined}
          data-exiting={leaving || undefined}
          style={{ "--oc-hero": `${hero}px` } as CSSProperties}
        >
          {resonant && (
            <ResonanceScene entrance={entering.current} off={off} exiting={leaving} onExitDone={handOver} tint={() => stage.current?.closest<HTMLElement>(".st-mhero") ?? null} />
          )}
          {!unlimited && (
            <div className="oc-stage-body" hidden={leaving || undefined}>
              <Constellation kind="hero" width={hero} limits={shown} replay={0} />
            </div>
          )}
        </div>
      }
    />
  );
}

/**
 * The «Grandezza» tab under the banner, where the size is chosen: what the numbers in force
 * allow, in words, and what they cost. (The numbers by hand are folded under it.)
 */
export function OrchestraSizes({ settings }: { settings: OrchestraSettings }) {
  const t = useT();
  const { allow, cost } = sizeLines(settings);
  const heat = sizeHeat(settings.parallel);
  const meter = meterWords(settings.parallel);
  // The meter's whole length is Max's sixteen at once; past it, and with no limit, the bar stays full.
  const fill = isUnlimitedLimit(settings.parallel) ? 100 : Math.min(100, (settings.parallel / ORCHESTRA_SIZES.max.parallel) * 100);
  return (
    <section className="st-group oc-size">
      <div className="st-group-head">
        <div className="st-group-copy">
          <h2>{t("settings.orchestra.treeSize")}</h2>
          <p>{allow}</p>
        </div>
      </div>
      <Sheet className="oc-cost">
        <Line label={t("settings.orchestra.cost")} say={cost} wide>
          <div className="oc-meter" data-heat={heat} data-unlimited={isUnlimitedLimit(settings.parallel) || undefined}>
            <div className="oc-meter-bar" role="img" aria-label={meter.label}>
              <i style={{ width: `${fill}%` }} />
            </div>
            <span className="oc-meter-word" aria-hidden="true">
              {meter.word}
            </span>
          </div>
        </Line>
      </Sheet>
    </section>
  );
}

/** The banner and what the size in force allows and costs: the page's top when drawn alone. */
export function OrchestraScene({ store, settings }: { store: SizeStore; settings: OrchestraSettings }) {
  return (
    <>
      <OrchestraHero store={store} settings={settings} />
      <OrchestraSizes settings={settings} />
    </>
  );
}

/**
 * The four numbers by hand, folded: what most people never open. A search for one opens it.
 * Its hint is the numbers in force, and says when they are a size of one's own. On «Senza
 * limiti» each reads «∞» with its thumb at the slider's end; moving one sets all four by hand
 * (`changeNumber`).
 */
export function OrchestraNumbers({ store, settings }: { store: SizeStore; settings: OrchestraSettings }) {
  const t = useT();
  const off = !settings.enabled;
  const custom = orchestraSizeOf(settings) === "custom";
  return (
    <Advanced
      title={t("settings.orchestra.numbers.title")}
      hint={
        <>
          {limitFigure(settings.parallel)} · {limitFigure(settings.depth)} · {limitFigure(settings.total)} · {limitFigure(settings.wakes)}
          {custom && <span className="oc-custom">{t("settings.orchestra.numbers.custom")}</span>}
        </>
      }
    >
      <Sheet className="oc-numbers">
        {NUMBERS.map((n) => {
          // Unlocked, a number is past its slider's end: the thumb rests there and reads «∞».
          const unlocked = isUnlimitedLimit(settings[n.key]);
          return (
            <Line key={n.key} id={n.id} label={n.title} say={n.description} wide>
              <div className="st-orchestra-slider oc-number" data-unlimited={unlocked || undefined}>
                <Slider
                  label={n.title}
                  value={unlocked ? n.max : settings[n.key]}
                  min={n.min}
                  max={n.max}
                  unit=""
                  format={unlocked ? () => "∞" : undefined}
                  disabled={off}
                  onChange={(value) => store.update(changeNumber(store.state.get(), n.key, value), true)}
                />
              </div>
            </Line>
          );
        })}
      </Sheet>
    </Advanced>
  );
}
