import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { ORCHESTRA_SIZES, orchestraSettingsSchema, type OrchestraSettings } from "@cadrega/contracts";

const { HERO_H, HERO_ROOM, HERO_W, OrchestraNumbers, OrchestraScene, SIZE_PRESETS, UNLIMITED_FROM, changeNumber, choosePreset, heroWidth, meterWords, sizeAt, sizeHeat, sizeHint, sizeLines, sizeName, sizeNumbers, sizePlace } =
  await import("./OrchestraSize");

const settings = (change: Partial<OrchestraSettings> = {}) => orchestraSettingsSchema.parse({ enabled: true, ...change });
const render = (value: OrchestraSettings) => {
  const store = { state: new Cell(value), update: vi.fn() };
  return {
    store,
    html: renderToStaticMarkup(createElement(OrchestraScene, { store, settings: value })),
    numbers: renderToStaticMarkup(createElement(OrchestraNumbers, { store, settings: value })),
  };
};
/** The scale's places in the markup, in order, the chosen one starred, a held one with «-». */
const places = (html: string) =>
  [...html.matchAll(/<button type="button" class="oc-tick([^"]*)" style="--i:\d" tabindex="-1"( disabled="")?[^>]*>([^<]+)<\/button>/g)].map(
    (m) => `${m[3]}${m[1]!.includes("is-on") ? "*" : ""}${m[2] ? "-" : ""}`,
  );
/** The thumb: where it is on the scale, what it says, and its classes. */
const thumb = (html: string) => {
  const m = /<span class="oc-thumb([^"]*)" role="slider" tabindex="(-?\d)"[^>]*aria-valuemin="0" aria-valuemax="4" aria-valuenow="([\d.]+)" aria-valuetext="([^"]+)"( aria-disabled="true")?>/.exec(html)!;
  return { classes: m[1]!.trim(), tab: Number(m[2]), now: Number(m[3]), text: m[4]!, held: !!m[5] };
};
/** What the dock reads: the size's name, the line under it, and the four figures with their words. */
const read = (html: string) => {
  const name = /<b class="oc-name">([^<]+)<\/b><small class="oc-name-sub">([^<]+)<\/small>/.exec(html)!;
  const figures = [...html.matchAll(/<span class="oc-cell oc-fig" data-number="\w+" role="group" aria-label="([^"]+)">/g)].map((m) => m[1]);
  return `${name[1]} (${name[2]}): ${figures.join(" · ")}`;
};

describe("the tree's size", () => {
  it("says what each size means and costs", () => {
    expect(sizeLines(ORCHESTRA_SIZES.light)).toEqual({
      allow: "Fino a 2 chat al lavoro insieme, su un livello solo. L'albero arriva a 8 chat, poi ti chiede se andare avanti.",
      cost: "2 chat insieme finiscono prima, ma tengono aperti 2 processi di agenti e consumano i limiti dei tuoi abbonamenti fino a 2 volte più in fretta. Con un livello le chat avviate non ne avviano altre. Un albero più grande lavora più a lungo senza di te.",
    });
    expect(sizeLines(ORCHESTRA_SIZES.recommended)).toEqual({
      allow: "Fino a 4 chat al lavoro insieme, su 2 livelli. L'albero arriva a 24 chat, poi ti chiede se andare avanti.",
      cost: "4 chat insieme finiscono prima, ma tengono aperti 4 processi di agenti e consumano i limiti dei tuoi abbonamenti fino a 4 volte più in fretta. Con 2 livelli una chat avviata può dividere di nuovo il suo lavoro. Un albero più grande lavora più a lungo senza di te.",
    });
    expect(sizeLines(ORCHESTRA_SIZES.large).allow).toBe("Fino a 8 chat al lavoro insieme, su 3 livelli. L'albero arriva a 64 chat, poi ti chiede se andare avanti.");
    expect(sizeLines(ORCHESTRA_SIZES.max).allow).toBe("Fino a 16 chat al lavoro insieme, su 4 livelli. L'albero arriva a 200 chat, poi ti chiede se andare avanti.");
    expect(sizeLines({ parallel: 1, depth: 1, total: 5 }).cost).toBe(
      "Una chat alla volta finisce più tardi, ma tiene aperto un solo processo di agente. Con un livello le chat avviate non ne avviano altre. Un albero più grande lavora più a lungo senza di te.",
    );
    expect(sizeLines({ parallel: 1, depth: 2, total: 5 }).allow).toBe("Una chat al lavoro alla volta, su 2 livelli. L'albero arriva a 5 chat, poi ti chiede se andare avanti.");
    expect(["light", "recommended", "large", "max"].map((id) => sizeHint(id as "light"))).toEqual([
      "2 insieme · 1 livello · 8 chat",
      "4 insieme · 2 livelli · 24 chat",
      "8 insieme · 3 livelli · 64 chat",
      "16 insieme · 4 livelli · 200 chat",
    ]);
  });

  it("runs cool up to four at once, warm up to eight, hot past them", () => {
    expect([1, 4, 5, 8, 9, 16, 32].map(sizeHeat)).toEqual(["cool", "cool", "warm", "warm", "hot", "hot", "hot"]);
  });

  it("writes a card's four numbers and its size; a number by hand makes it custom", () => {
    expect(choosePreset("large")).toEqual({ size: "large", parallel: 8, depth: 3, total: 64, wakes: 48 });
    const recommended = settings();
    expect(changeNumber(recommended, "parallel", 5)).toEqual({ parallel: 5, size: "custom" });
    // Back to a card's numbers, that card again.
    expect(changeNumber({ ...recommended, parallel: 5 }, "parallel", 4)).toEqual({ parallel: 4, size: "recommended" });
    expect(changeNumber({ ...ORCHESTRA_SIZES.max, parallel: 15 }, "parallel", 16)).toEqual({ parallel: 16, size: "max" });
  });

  it("names the numbers: a size's name, or «A mano», and all four real numbers", () => {
    expect(sizeName(ORCHESTRA_SIZES.large)).toBe("Grande");
    expect(sizeName({ parallel: 6, depth: 3, total: 40, wakes: 30 })).toBe("A mano");
    expect(sizeNumbers(ORCHESTRA_SIZES.recommended)).toBe("4 insieme · 2 livelli · 24 chat · 24 risvegli");
    expect(sizeNumbers({ parallel: 1, depth: 1, total: 7, wakes: 3 })).toBe("1 insieme · 1 livello · 7 chat · 3 risvegli");
  });

  it("reads a setting saved before sizes as Recommended, and rests the thumb on its place", () => {
    const saved = orchestraSettingsSchema.parse({ parallel: 4, depth: 2, total: 24, wakes: 24 });
    expect(saved.size).toBe("recommended");
    const { html, numbers } = render({ ...saved, enabled: true });
    expect(places(html)).toEqual(["Leggero", "Consigliato*", "Grande", "Max", "Senza limiti"]);
    expect(thumb(html)).toEqual({ classes: "", tab: 0, now: 1, text: "Consigliato: 4 insieme · 2 livelli · 24 chat · 24 risvegli", held: false });
    expect(html).toContain('<div class="oc-track" style="--p:1.0000">');
    expect(html).toContain('data-heat="cool"');
    expect(html).toContain(">fresco<");
    expect(html).toContain("Fino a 4 chat al lavoro insieme, su 2 livelli.");
    // The dock reads the size and its four numbers; the picture says itself in words.
    expect(read(html)).toBe("Consigliato (grandezza): 4 insieme · 2 livelli · 24 chat · 24 risvegli");
    expect(html).toContain('role="img" aria-label="La tua chat al centro; 2 livelli: 4 chat nel 1° livello, 20 chat nel 2° livello. 4 lavorano insieme, le altre aspettano un posto."');
    // One picture, the banner's: no tiles under it, no pills beside it.
    expect(html.match(/class="cst-host"/g)).toHaveLength(1);
    expect(html).not.toContain("st-tile");
    expect(html).not.toContain("rs-tile");
    expect(html).not.toContain("st-mhero-pill");
    // A size that is numbers has no scene of «Senza limiti», nor its red on the scale.
    expect(html).not.toContain("rs-stage");
    expect(html).not.toContain("is-resonant");
    expect(html).not.toContain("is-hot");
    expect(html).not.toContain("data-unlimited");
    // The banner: the scene first and whole, then the name with the picture's legend, the switch in glass, the dock.
    expect(html).toMatch(/^<header class="st-mhero is-banner oc-hero" data-st-title="" style="--st-hero-h:344px"><div class="st-mhero-stage"><div class="oc-stage" style="--oc-hero:428px"><div class="oc-stage-body"><div class="cst-host" role="img"/);
    expect(html).toContain('<span class="oc-legend is-rings" aria-hidden="true" title="al centro la tua chat');
    expect(html).toMatch(/<div class="st-mhero-tools"><label class="st-glass oc-power" data-setting="orchestra-on" title="Accesa: ogni sessione riceve gli strumenti di Orchestra."><span class="oc-power-word">Accesa<\/span><button type="button" role="switch" class="st-switch" aria-checked="true" aria-label="Gli agenti possono avviare chat">/);
    expect(html).toContain('<div class="st-mhero-dock"><div class="oc-read">');
    expect(html).toContain('<div class="oc-scale" data-setting="orchestra-size">');
    expect(html.match(/data-setting="orchestra-size"/g)).toHaveLength(1);
    expect(html).not.toMatch(/<button[^>]*>[^<]*(Orizzonte|Profilo|Zenit|Pausa)/);
    expect(html).not.toContain("Rivedi");
    expect(html).not.toContain("oc-replay");
    expect(html).not.toContain("data-exiting");
    expect(html).not.toContain("data-held");
    expect(html).not.toMatch(/class="oc-stage-body" hidden/);
    // The numbers by hand, folded, at their wider bounds, each findable.
    expect(numbers).toContain("I numeri a mano");
    expect(numbers).toContain("4 · 2 · 24 · 24");
    expect(numbers).not.toContain("Personalizzato");
    for (const max of [32, 6, 500, 200]) expect(numbers).toContain(`max="${max}"`);
    for (const id of ["parallel", "depth", "total", "wakes"]) expect(numbers).toContain(`data-setting="orchestra-${id}"`);
  });

  it("shows a hand-set size truthfully: no place chosen, the thumb between two and ringed, «A mano» and its real numbers, drawn as they are", () => {
    const { html, numbers } = render(settings({ size: "custom", parallel: 6, depth: 3, total: 40, wakes: 30 }));
    expect(places(html)).toEqual(["Leggero", "Consigliato", "Grande", "Max", "Senza limiti"]);
    expect(read(html)).toBe("A mano (i tuoi numeri): 6 insieme · 3 livelli · 40 chat · 30 risvegli");
    expect(thumb(html)).toMatchObject({ classes: "is-hand", text: "A mano: 6 insieme · 3 livelli · 40 chat · 30 risvegli" });
    expect(thumb(html).now).toBeGreaterThan(1);
    expect(thumb(html).now).toBeLessThan(2);
    expect(html).toContain("Fino a 6 chat al lavoro insieme, su 3 livelli. L&#x27;albero arriva a 40 chat");
    expect(html).toContain("3 chat nel 1° livello, 9 chat nel 2° livello, 28 chat nel 3° livello. 6 lavorano insieme");
    expect(html).toContain('data-heat="warm"');
    expect(numbers).toContain("6 · 3 · 40 · 30");
    expect(numbers).toContain('class="oc-custom">Personalizzato');
    // Max's numbers saved under another name still choose Max: the numbers decide.
    const max = render(settings({ size: "custom", ...ORCHESTRA_SIZES.max })).html;
    expect(places(max)).toEqual(["Leggero", "Consigliato", "Grande", "Max*", "Senza limiti"]);
    expect(thumb(max)).toMatchObject({ classes: "", now: 3 });
    expect(render(settings({ ...ORCHESTRA_SIZES.max })).html).toContain('data-heat="hot"');
  });

  it("holds the scale while Orchestra is off, and says so in the glass, the switch still pressable", () => {
    const { html, numbers } = render(settings({ enabled: false }));
    expect(html).toContain('<div class="oc-stage" data-off="true"');
    expect(places(html)).toEqual(["Leggero-", "Consigliato*-", "Grande-", "Max-", "Senza limiti-"]);
    expect(thumb(html)).toMatchObject({ tab: -1, held: true, now: 1 });
    expect(html).toContain('title="Spenta: nessuna sessione riceve gli strumenti di Orchestra."><span class="oc-power-word">Spenta</span>');
    expect(html).toMatch(/role="switch" class="st-switch" aria-checked="false" aria-label="Gli agenti possono avviare chat">/);
    expect(numbers.match(/type="range"[^>]*disabled=""/g)).toHaveLength(4);
  });

  it("puts each size on its own place of the scale, and numbers by hand between the places that hold them", () => {
    expect(SIZE_PRESETS.map((p) => sizePlace(ORCHESTRA_SIZES[p.id]))).toEqual([0, 1, 2, 3, 4]);
    // By hand: between two places, in order with the numbers, never on a place it is not, never on «Senza limiti».
    const between = sizePlace({ parallel: 6, depth: 3, total: 40, wakes: 30 });
    expect(between).toBeGreaterThan(1);
    expect(between).toBeLessThan(2);
    expect(sizePlace({ parallel: 12, depth: 3, total: 100, wakes: 60 })).toBeGreaterThan(between);
    expect(sizePlace({ parallel: 1, depth: 1, total: 1, wakes: 1 })).toBe(0);
    for (const limits of [{ parallel: 32, depth: 6, total: 500, wakes: 200 }, { parallel: 0, depth: 6, total: 0, wakes: 200 }, { parallel: 0, depth: 0, total: 0, wakes: 1 }]) {
      expect(sizePlace(limits)).toBeGreaterThan(2);
      expect(sizePlace(limits)).toBeLessThan(UNLIMITED_FROM);
    }
  });

  it("reads under a held thumb the size letting go there would choose: the nearest, «Senza limiti» past half of the last stretch", () => {
    expect([0, 0.49, 0.5, 1.2, 1.5, 2.49, 3, 3.49, 3.5, 3.9, 4].map(sizeAt)).toEqual(["light", "light", "recommended", "recommended", "large", "large", "max", "max", "unlimited", "unlimited", "unlimited"]);
    expect([-3, 9].map(sizeAt)).toEqual(["light", "unlimited"]);
    expect(Math.round(UNLIMITED_FROM)).toBe(4);
  });

  it("gives the Costellazione the room over the dock: as wide as the scene still lands on Max, less in a narrow or a low room", () => {
    expect([HERO_H, HERO_ROOM, HERO_W]).toEqual([344, 266, 448]);
    // The banner in the modal's column, wide and narrow: what is drawn of the picture, with its air, is as tall as the room.
    expect([816, 780, 688, 644].map((w) => heroWidth(w, HERO_ROOM))).toEqual([428, 428, 428, 428]);
    // A room with height to spare is held at the widest that «Risonanza» begins and ends on; a narrow one keeps its air at the sides.
    expect(heroWidth(816, 400)).toBe(HERO_W);
    expect(heroWidth(400, HERO_ROOM)).toBe(352);
    expect(heroWidth(120, 40)).toBe(160);
    // Before it is measured (and where it cannot be), the banner's own room.
    expect(heroWidth(HERO_W + 48, HERO_ROOM)).toBe(428);
  });
});

describe("«Senza limiti», the fifth size", () => {
  const UNLIMITED = ORCHESTRA_SIZES.unlimited;
  /** Nothing unlocked is ever written as a number, nor as a sum gone wrong. */
  const honest = (text: string) => {
    expect(text).not.toMatch(/NaN|Infinity|undefined/);
    expect(text).not.toMatch(/(^|[^\d.])0 (insieme|livelli|livello|chat|risvegli|processi|volte)/);
  };

  it("is the last of five, and its numbers are four «none»", () => {
    expect(SIZE_PRESETS.map((p) => p.id)).toEqual(["light", "recommended", "large", "max", "unlimited"]);
    expect(SIZE_PRESETS.at(-1)).toEqual({ id: "unlimited", label: "Senza limiti" });
    expect(choosePreset("unlimited")).toEqual({ size: "unlimited", parallel: 0, depth: 0, total: 0, wakes: 0 });
    // The schema takes the patch as it is.
    expect(orchestraSettingsSchema.parse({ ...settings(), ...choosePreset("unlimited") })).toMatchObject({ size: "unlimited", ...UNLIMITED });
  });

  it("writes each unlocked number «∞», in every line that says the numbers", () => {
    expect(sizeName(UNLIMITED)).toBe("Senza limiti");
    expect(sizeHint("unlimited")).toBe("∞ insieme · ∞ livelli · ∞ chat");
    expect(sizeNumbers(UNLIMITED)).toBe("∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli");
    // A mix set by hand: only what is unlocked is «∞», and it is «A mano».
    const mix = { parallel: 6, depth: 0, total: 40, wakes: 0 };
    expect(sizeName(mix)).toBe("A mano");
    expect(sizeNumbers(mix)).toBe("6 insieme · ∞ livelli · 40 chat · ∞ risvegli");
    expect(sizeNumbers({ parallel: 0, depth: 1, total: 0, wakes: 12 })).toBe("∞ insieme · 1 livello · ∞ chat · 12 risvegli");
    // The four sizes that are numbers read as they always did.
    expect(sizeNumbers(ORCHESTRA_SIZES.max)).toBe("16 insieme · 4 livelli · 200 chat · 100 risvegli");
  });

  it("says plainly that nothing holds, and what that costs", () => {
    const { allow, cost } = sizeLines(UNLIMITED);
    expect(allow).toBe(
      "Nessun tetto: le chat al lavoro insieme, i livelli dell'albero, le chat in tutto e i risvegli automatici sono tutti sbloccati. L'albero non si ferma mai a chiederti se andare avanti.",
    );
    expect(cost).toBe(
      "Gli agenti possono avviare chat e risvegliarsi a vicenda senza limite, finché non li fermi tu o non si arriva a un budget. Ogni chat è un processo di agente che consuma i limiti dei tuoi abbonamenti: tante insieme li esauriscono in fretta.",
    );
    honest(allow + cost);
  });

  it("reads a hand-set mix part by part: what is unlocked in words, the rest in its numbers", () => {
    expect(sizeLines({ parallel: 0, depth: 2, total: 24 })).toEqual({
      allow: "Nessun limite alle chat al lavoro insieme, su 2 livelli. L'albero arriva a 24 chat, poi ti chiede se andare avanti.",
      cost: "Senza un limite di chat insieme, ogni chat che parte tiene aperto un processo di agente e consuma i limiti dei tuoi abbonamenti: tante insieme li esauriscono in fretta. Con 2 livelli una chat avviata può dividere di nuovo il suo lavoro. Un albero più grande lavora più a lungo senza di te.",
    });
    expect(sizeLines({ parallel: 4, depth: 0, total: 0 })).toEqual({
      allow: "Fino a 4 chat al lavoro insieme, senza limite di livelli. L'albero non ha un tetto di chat: non ti chiede mai se andare avanti.",
      cost: "4 chat insieme finiscono prima, ma tengono aperti 4 processi di agenti e consumano i limiti dei tuoi abbonamenti fino a 4 volte più in fretta. Senza un limite di livelli ogni chat avviata può dividere di nuovo il suo lavoro, quante volte vuole. Un albero senza tetto lavora finché non lo fermi tu o non si arriva a un budget.",
    });
    // Three unlocked and the wakes still counted is a mix too: not the fifth size's words.
    expect(sizeLines({ parallel: 0, depth: 0, total: 0, wakes: 12 }).allow).toBe(
      "Nessun limite alle chat al lavoro insieme, senza limite di livelli. L'albero non ha un tetto di chat: non ti chiede mai se andare avanti.",
    );
    for (const parallel of [0, 1, 7])
      for (const depth of [0, 1, 3])
        for (const total of [0, 5]) {
          const lines = sizeLines({ parallel, depth, total });
          honest(lines.allow + " " + lines.cost);
        }
  });

  it("runs hottest with no limit at once, and its meter never reads a zero", () => {
    expect(sizeHeat(0)).toBe("hot");
    expect(meterWords(0)).toEqual({ word: "senza limiti", label: "Nessun limite alle chat al lavoro insieme: senza limiti" });
    expect(meterWords(4)).toEqual({ word: "fresco", label: "4 chat al lavoro insieme: fresco" });
    expect(meterWords(16)).toEqual({ word: "caldo", label: "16 chat al lavoro insieme: caldo" });
  });

  it("a slider moved from it sets all four by hand, the others from Max's, none left at zero", () => {
    const seed = settings({ size: "unlimited", ...UNLIMITED });
    expect(changeNumber(seed, "parallel", 31)).toEqual({ parallel: 31, depth: 4, total: 200, wakes: 100, size: "custom" });
    expect(changeNumber(seed, "wakes", 7)).toEqual({ parallel: 16, depth: 4, total: 200, wakes: 7, size: "custom" });
    // Its own slider set to Max's number is Max again: the numbers decide.
    expect(changeNumber(seed, "depth", 4)).toEqual({ ...ORCHESTRA_SIZES.max, size: "max" });
    // A mix: the unlocked ones take Max's, the ones set keep theirs.
    expect(changeNumber({ parallel: 6, depth: 0, total: 40, wakes: 0 }, "total", 41)).toEqual({ parallel: 6, depth: 4, total: 41, wakes: 100, size: "custom" });
    for (const key of ["parallel", "depth", "total", "wakes"] as const) {
      const patch = changeNumber(seed, key, 2);
      for (const each of ["parallel", "depth", "total", "wakes"] as const) expect(patch[each]).toBeGreaterThan(0);
      // And the core takes it as it is.
      expect(orchestraSettingsSchema.parse({ ...seed, ...patch })).toMatchObject(patch);
    }
  });

  it("draws the page: the last place chosen, the scene's still in the markup, the dock's four «∞» and its red, the meter full", () => {
    const { html, numbers } = render(settings({ size: "unlimited", ...UNLIMITED }));
    expect(places(html)).toEqual(["Leggero", "Consigliato", "Grande", "Max", "Senza limiti*"]);
    expect(thumb(html)).toEqual({ classes: "is-hot", tab: 0, now: 4, text: "Senza limiti: ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli", held: false });
    expect(read(html)).toBe("Senza limiti (nessun tetto): ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli");
    // The stage is the scene's: its still picture is there before, and without, any effect.
    expect(html).toContain('class="oc-stage is-resonance"');
    expect(html).toContain('class="rs-stage"');
    expect(html).toContain('<svg class="rs-still" viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Le perle della costellazione si scambiano luce passando dal centro."');
    expect(html).not.toContain("<canvas");
    // No Costellazione on the stage, nor its legend. Nothing drawn inside the scene, and nothing on its way.
    expect(html).toContain('class="st-mhero is-banner oc-hero is-resonant"');
    expect(html).not.toContain('<i class="is-lit"></i>al lavoro insieme');
    expect(html).toContain('<span class="oc-legend" aria-hidden="true"><span><i class="is-core"></i>nessun tetto · trascina per girare la scena');
    expect(html).not.toContain("oc-stage-body");
    expect(html).not.toContain("cst-host");
    expect(html).not.toContain("Rivedi");
    expect(html).not.toContain("data-exiting");
    expect(html).not.toMatch(/rs-(top|title|camera|controls|button)/);
    expect(html).not.toContain("st-state-pill");
    expect(html).not.toContain("st-mhero-pill");
    // The dock's heat, and the meter: hot, unlocked, full, and said without a number.
    expect(html).toContain('<span class="oc-heat-bar" data-heat="hot" data-unlimited="true" role="img" aria-label="Nessun limite alle chat al lavoro insieme: senza limiti"><i style="--f:100%"></i><i style="--f:100%"></i><i style="--f:100%"></i></span>');
    expect(html).toContain('class="oc-meter" data-heat="hot" data-unlimited="true"');
    expect(html).toContain('role="img" aria-label="Nessun limite alle chat al lavoro insieme: senza limiti"');
    expect(html).toContain('<i style="width:100%"></i>');
    expect(html).toContain(">senza limiti<");
    expect(html).toContain("Nessun tetto: le chat al lavoro insieme");
    expect(html).toContain("finché non li fermi tu o non si arriva a un budget");
    honest(html.replace(/<svg[\s\S]*?<\/svg>/g, ""));
    // The numbers by hand: four «∞», each thumb at its slider's end, never a zero under a minimum of one.
    expect(numbers).toContain("∞ · ∞ · ∞ · ∞");
    expect(numbers).not.toContain("Personalizzato");
    expect(numbers.match(/<output>∞<\/output>/g)).toHaveLength(4);
    expect(numbers.match(/data-unlimited="true"/g)).toHaveLength(4);
    for (const max of [32, 6, 500, 200]) expect(numbers).toContain(`min="1" max="${max}" step="1"`);
    expect(numbers).not.toMatch(/value="0"/);
    for (const max of [32, 6, 500, 200]) expect(numbers).toMatch(new RegExp(`max="${max}"[^>]*value="${max}"`));
  });

  it("shows a hand-set mix as «A mano» on the Costellazione, its unlocked numbers «∞»", () => {
    const { html, numbers } = render(settings({ size: "custom", parallel: 0, depth: 2, total: 24, wakes: 24 }));
    expect(places(html)).toEqual(["Leggero", "Consigliato", "Grande", "Max", "Senza limiti"]);
    expect(read(html)).toBe("A mano (i tuoi numeri): ∞ insieme · 2 livelli · 24 chat · 24 risvegli");
    expect(thumb(html)).toMatchObject({ classes: "is-hand", text: "A mano: ∞ insieme · 2 livelli · 24 chat · 24 risvegli" });
    expect(thumb(html).now).toBeLessThan(UNLIMITED_FROM);
    expect(html).not.toContain("rs-stage");
    expect(html).toContain("Lavorano tutte insieme, senza limite.");
    expect(html).toContain('data-heat="hot" data-unlimited="true"');
    expect(numbers).toContain("∞ · 2 · 24 · 24");
    expect(numbers).toContain('class="oc-custom">Personalizzato');
    expect(numbers.match(/<output>∞<\/output>/g)).toHaveLength(1);
    honest(html.replace(/<svg[\s\S]*?<\/svg>/g, ""));
  });

  it("is dimmed and held while Orchestra is off, and still says what it is", () => {
    const { html, numbers } = render(settings({ enabled: false, size: "unlimited", ...UNLIMITED }));
    expect(places(html)).toEqual(["Leggero-", "Consigliato-", "Grande-", "Max-", "Senza limiti*-"]);
    expect(html).toContain('class="oc-stage is-resonance" data-off="true"');
    expect(html).toContain('class="rs-stage" data-off="true"');
    expect(html).toContain('<span class="oc-power-word">Spenta</span>');
    expect(read(html)).toBe("Senza limiti (nessun tetto): ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli");
    expect(thumb(html)).toMatchObject({ tab: -1, held: true, now: 4 });
    expect(numbers.match(/type="range"[^>]*disabled=""/g)).toHaveLength(4);
  });
});
