import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { PANORAMICA_PRESETS, appearanceSchema, panoramicaLoad, type Appearance } from "@cadrega/contracts";

vi.mock("../surfaces/context", () => ({ surfaceContext: new Cell({ visible: true }) }));

const { PREVIEW_CHATS, PanoramicaNumbers, PanoramicaPresets, PanoramicaPreview, PanoramicaSays, QUALITY_PRESETS, costBars, loadLines, nextDue, pace, presetHint, presetOf, windowLines } = await import("./PanoramicaQuality");

describe("the Panoramica's quality", () => {
  it("uses max unless the person chose otherwise, and reads an appearance saved before it", () => {
    const saved = appearanceSchema.parse({ theme: "dark" });
    expect(saved.panoramica).toEqual({ preset: "max", live: 16, rate: 30, budget: 120 });
    expect(appearanceSchema.parse({ panoramica: { preset: "balanced", ...PANORAMICA_PRESETS.balanced } }).panoramica.live).toBe(8);
    // Out of its bounds it is refused, not clamped in silence.
    expect(appearanceSchema.safeParse({ panoramica: { live: 99 } }).success).toBe(false);
  });

  it("says what a quality gives and costs for as many chats as write", () => {
    // Balanced, three chats: all alive at their own rate. The shell measured 11% of a core.
    expect(panoramicaLoad(PANORAMICA_PRESETS.balanced, 3)).toMatchObject({ alive: 3, each: 10, others: 0, drawings: 30 });
    expect(panoramicaLoad(PANORAMICA_PRESETS.balanced, 3).core).toBeCloseTo(10.9, 1);
    // Ten: eight alive share the budget of forty, two are left to the camera. Measured: 16%.
    const ten = panoramicaLoad(PANORAMICA_PRESETS.balanced, 10);
    expect(ten).toMatchObject({ alive: 8, each: 5, others: 2, eachOther: 1, drawings: 42 });
    expect(ten.core).toBeCloseTo(15.2, 1);
    // Still: nobody alive, four pictures a second in all however many write. Measured: 7%.
    expect(panoramicaLoad(PANORAMICA_PRESETS.still, 10)).toMatchObject({ alive: 0, each: 0, others: 10, eachOther: 0.4, drawings: 4 });
    expect(panoramicaLoad(PANORAMICA_PRESETS.still, 10).core).toBeCloseTo(8, 1);
    // What was measured with ten chats writing, each within two hundredths of a core.
    for (const [preset, measured] of [["still", 7], ["light", 12.7], ["balanced", 15.6], ["fluid", 22], ["max", 31.5]] as const) {
      expect(Math.abs(panoramicaLoad(PANORAMICA_PRESETS[preset], 10).core - measured)).toBeLessThan(2);
    }
    // The budget is the ceiling: max costs the same with sixteen chats as with four.
    expect(panoramicaLoad(PANORAMICA_PRESETS.max, 16).drawings).toBe(120);
    expect(panoramicaLoad(PANORAMICA_PRESETS.max, 4).drawings).toBe(120);
    // Nobody writes: nothing.
    expect(panoramicaLoad(PANORAMICA_PRESETS.max, 0)).toMatchObject({ drawings: 0, core: 0 });
  });

  it("names the preset the numbers are, and custom once one is changed", () => {
    expect(presetOf(PANORAMICA_PRESETS.fluid)).toBe("fluid");
    expect(presetOf({ ...PANORAMICA_PRESETS.fluid, rate: 21 })).toBe("custom");
    // Still follows no chat: its other numbers are nobody's.
    expect(presetOf({ live: 0, rate: 17, budget: 90 })).toBe("still");
    expect(presetHint("still")).toBe("Solo immagini");
    expect(presetHint("balanced")).toBe("8 vive · 10 al secondo");
    // Where a tile is narrow.
    expect(presetHint("balanced", true)).toBe("8 vive · 10/s");
    expect(presetHint("still", true)).toBe("Solo immagini");
  });

  it("says a pace in words", () => {
    expect(pace(10)).toBe("10 volte al secondo");
    // A figure as Italian writes it.
    expect(pace(2.5)).toBe("2,5 volte al secondo");
    expect(pace(1)).toBe("una volta al secondo");
    expect(pace(0.4)).toBe("ogni 2,5 s");
    expect(pace(0)).toBe("");
    expect(loadLines(PANORAMICA_PRESETS.balanced, 10)).toMatchObject({
      alive: "8 vive, ridisegnate 5 volte al secondo",
      others: "2 come immagini, riprese una volta al secondo",
      cost: "Circa 15% di un core",
    });
    expect(loadLines(PANORAMICA_PRESETS.still, 1)).toMatchObject({ alive: "", others: "1 come immagine, ripresa una volta al secondo" });
    // One alone, alive.
    expect(loadLines(PANORAMICA_PRESETS.balanced, 1).alive).toBe("1 viva, ridisegnata 10 volte al secondo");
  });

  it("draws a window's text as it stands at a moment: full lines above, the last one growing", () => {
    expect(windowLines(0).every((w) => w === 0)).toBe(true);
    const lines = windowLines(20);
    expect(lines).toHaveLength(6);
    expect(lines.slice(0, 5).every((w) => w > 0.5 && w <= 0.96)).toBe(true);
    // The last line grows within a line's time, then a new one starts under it.
    const [a, b] = [windowLines(20.1).at(-1)!, windowLines(20.7).at(-1)!];
    expect(b).toBeGreaterThan(a);
    expect(windowLines(20.8).at(-1)!).toBeLessThan(b / 4);
  });

  /** The preview of a quality, as it stands before anything moves. */
  const preview = (quality: { live: number; rate: number; budget: number }) => renderToStaticMarkup(createElement(PanoramicaPreview, { quality }));
  const count = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;
  /** What a read says, its tags taken out: «6 di 6», «13/s», «≈ 22%». */
  const reads = (markup: string) => [...markup.matchAll(/<span class="pq-read-v">(.*?)<\/span>/g)].map(([, inner]) => inner!.replace(/<[^>]+>/g, ""));

  it("previews six chats at work: who stays alive, how often one is redrawn, what it costs", () => {
    expect(PREVIEW_CHATS).toBe(6);
    // Fluida: the six alive, thirteen redraws a second each, a warm 22% of a core.
    const fluid = preview(PANORAMICA_PRESETS.fluid);
    expect(count(fluid, /class="pq-w is-side"/g)).toBe(6);
    expect(count(fluid, /data-alive="true"/g)).toBe(6);
    expect(reads(fluid)).toEqual(["6 di 6", "13/s", "≈ 22%"]);
    expect(fluid).toContain('data-heat="warm"');
    expect(fluid).toContain('aria-label="Anteprima con sei chat al lavoro: 6 vive, ridisegnate 13 volte al secondo. Circa 22% di un core."');
    // The chat in front and its two tabs are there whatever the quality, and are nobody's count.
    expect(count(fluid, /class="pq-w is-front/g)).toBe(3);
    // Ferma: six pictures, each taken again every second and a half; the hand stays and beats.
    const still = preview(PANORAMICA_PRESETS.still);
    expect(still).not.toContain("data-alive");
    expect(reads(still)).toEqual(["0 di 6", "ogni 1,5 s", "≈ 8%"]);
    expect(still).toContain('class="pq-comb is-pictures is-slow"');
    expect(still).toContain('data-heat="cool"');
    // Leggera: four alive, two left to the camera.
    const light = preview(PANORAMICA_PRESETS.light);
    expect(count(light, /data-alive="true"/g)).toBe(4);
    expect(reads(light)).toEqual(["4 di 6", "4/s", "≈ 10%"]);
    // Bilanciata and Max: the six share the budget.
    expect(reads(preview(PANORAMICA_PRESETS.balanced))).toEqual(["6 di 6", "6,7/s", "≈ 13%"]);
    const max = preview(PANORAMICA_PRESETS.max);
    expect(reads(max)).toEqual(["6 di 6", "20/s", "≈ 32%"]);
    expect(max).toContain('data-heat="hot"');
  });

  it("tells the five qualities apart in the still frame: the dots of a second, the bars of the cost", () => {
    /** The dots of the pace, and the bars the cost lights among the reads. */
    const frame = (quality: { live: number; rate: number; budget: number }) => {
      const markup = preview(quality);
      const comb = markup.slice(markup.indexOf('class="pq-comb'), markup.indexOf("Costo"));
      const cost = markup.slice(markup.indexOf("Costo"));
      return { dots: count(comb, /<i /g), bars: count(cost, /data-lit="true"/g) };
    };
    expect(frame(PANORAMICA_PRESETS.still)).toEqual({ dots: 1, bars: 1 });
    expect(frame(PANORAMICA_PRESETS.light)).toEqual({ dots: 4, bars: 2 });
    expect(frame(PANORAMICA_PRESETS.balanced)).toEqual({ dots: 7, bars: 3 });
    expect(frame(PANORAMICA_PRESETS.fluid)).toEqual({ dots: 13, bars: 4 });
    expect(frame(PANORAMICA_PRESETS.max)).toEqual({ dots: 20, bars: 5 });
    // The bars a cost lights are, for each preset with six chats, the preset's own.
    for (const { id, bars } of QUALITY_PRESETS) expect(costBars(panoramicaLoad(PANORAMICA_PRESETS[id], PREVIEW_CHATS).core), id).toBe(bars);
    // Never more than thirty dots, never less than one.
    expect(frame({ live: 2, rate: 30, budget: 120 }).dots).toBe(30);
    // Before anything moves every window has its text: none is empty.
    expect(preview(PANORAMICA_PRESETS.balanced)).not.toContain("scaleX(0.000)");
  });

  it("keeps a redraw's pace from its deadline, not from when the timer fired", () => {
    // One step from the deadline it had, however late the redraw came.
    expect(nextDue(1000, 50, 1000)).toBe(1050);
    expect(nextDue(1000, 50, 1034)).toBe(1050);
    // A whole step behind (the page was hidden): from now, once, and not a burst to catch up.
    expect(nextDue(1000, 50, 1051)).toBe(1101);
    expect(nextDue(1000, 50, 60_000)).toBe(60_050);
    /** Six windows at Max (20 a second each), a timer that never fires before 33 ms and fires `late` ms after it was asked: redraws a second of each window. */
    const measured = (rule: (due: number, every: number, now: number) => number, late: number) => {
      const every = 50,
        due = Array.from({ length: 6 }, (_, i) => ((i * 173) % 1000) * (every / 1000));
      let now = 0,
        drawn = 0;
      while (now < 10_000) {
        due.forEach((at, i) => {
          if (now < at) return;
          drawn++;
          due[i] = rule(at, every, now);
        });
        now += Math.max(33, Math.min(...due) - now) + late;
      }
      return drawn / 6 / 10;
    };
    expect(measured(nextDue, 4)).toBeCloseTo(20, 0);
    // What it was before: counted from now, every lateness is lost and Max is not Max.
    expect(measured((_, every, now) => now + every, 4)).toBeLessThan(16);
  });

  it("shows the presets with their figures, the sentence of the cost and the numbers by hand, the chosen one lit", () => {
    const appearance: Appearance = appearanceSchema.parse({ panoramica: { preset: "fluid", ...PANORAMICA_PRESETS.fluid } });
    const store = { state: new Cell(appearance), update: vi.fn() } as never;
    const fluid = PANORAMICA_PRESETS.fluid;
    // Five presets, fluid chosen, in a group the search finds; not custom.
    const presets = renderToStaticMarkup(createElement(PanoramicaPresets, { store }));
    expect(presets).toContain('data-setting="panoramica-quality"');
    expect(presets.match(/class="pq-preset"/g)).toHaveLength(5);
    expect(presets).toMatch(/aria-checked="true" aria-label="Fluida: 12 vive · 20 al secondo"/);
    expect(presets.match(/aria-checked="true"/g)).toHaveLength(1);
    // Each tile with its figure: of six chats at work, how many it keeps alive, and its bars.
    expect(presets.match(/class="pq-fig"/g)).toHaveLength(5);
    const tiles = presets.split('class="pq-preset"').slice(1);
    expect(tiles.map((tile) => count(tile, /data-on="true"/g))).toEqual([0, 4, 6, 6, 6]);
    expect(tiles.map((tile) => count(tile, /data-lit="true"/g))).toEqual([1, 2, 3, 4, 5]);
    expect(tiles[1]).toContain("Leggera");
    // The sentence under them: the cost first, then what the numbers give.
    const says = renderToStaticMarkup(createElement(PanoramicaSays, { quality: fluid }));
    expect(says).toContain("<b>Circa 22% di un core</b> con sei chat al lavoro · 6 vive, ridisegnate 13 volte al secondo.");
    expect(says).not.toContain("pq-custom");
    expect(renderToStaticMarkup(createElement(PanoramicaSays, { quality: PANORAMICA_PRESETS.still }))).toContain("<b>Circa 8% di un core</b> con sei chat al lavoro · 6 come immagini, riprese ogni 1,5 s.");
    // The numbers by hand: the three rows the search finds, the preset's own numbers on them.
    const numbers = renderToStaticMarkup(createElement(PanoramicaNumbers, { store }));
    for (const id of ["panoramica-live", "panoramica-rate", "panoramica-budget"]) expect(numbers).toContain(`data-setting="${id}"`);
    expect(numbers).toContain("Chat vive insieme");
    expect(numbers).not.toContain("pq-custom");
    // Changed by hand: custom, no tile lit, and the sentence and the numbers say so.
    const own = { preset: "custom" as const, live: 5, rate: 7, budget: 33 };
    const custom = { state: new Cell({ ...appearance, panoramica: own }), update: vi.fn() } as never;
    expect(renderToStaticMarkup(createElement(PanoramicaPresets, { store: custom }))).not.toContain('aria-checked="true"');
    expect(renderToStaticMarkup(createElement(PanoramicaNumbers, { store: custom }))).toContain("pq-custom");
    const ownSays = renderToStaticMarkup(createElement(PanoramicaSays, { quality: own }));
    expect(ownSays).toContain("Personalizzata");
    expect(ownSays).toContain("5 vive, ridisegnate 6,6 volte al secondo · 1 come immagine, ripresa una volta al secondo.");
    expect(count(preview(own), /data-alive="true"/g)).toBe(5);
    // Still: nobody alive, and the two rates are nobody's.
    const still = { state: new Cell({ ...appearance, panoramica: { preset: "still" as const, ...PANORAMICA_PRESETS.still } }), update: vi.fn() } as never;
    expect(renderToStaticMarkup(createElement(PanoramicaNumbers, { store: still })).match(/is-disabled/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
