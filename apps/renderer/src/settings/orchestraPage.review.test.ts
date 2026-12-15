// Every setting of Settings › Orchestra, saved through the page's own handlers and the real
// store (orchestraSettingsStore) on a fake client: what each control writes, that it writes once,
// and that it keeps every other setting as it was. The page is drawn with stubbed hooks, each
// function component called in turn, so the handlers are the ones a click or a key reaches.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ slots: [] as { value?: unknown; current?: unknown }[], at: 0, model: null as unknown, appearance: null as unknown, nav: null as unknown }));
vi.mock("react", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("react")),
  // The language of the moment (i18n.ts `useT`), read once: no store to subscribe to here.
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn: () => unknown) => fn(),
  // The modal around the panel (controls.tsx `useSettingsNav`): `h.nav` when a test puts the panel in one, else none.
  useContext: (context: { _currentValue: unknown }) => h.nav ?? context._currentValue,
  useState: (init: unknown) => {
    const i = h.at++;
    if (!h.slots[i]) h.slots[i] = { value: typeof init === "function" ? (init as () => unknown)() : init };
    const slot = h.slots[i]!;
    return [slot.value, (v: unknown) => (slot.value = typeof v === "function" ? (v as (x: unknown) => unknown)(slot.value) : v)];
  },
  useRef: (init: unknown) => {
    const i = h.at++;
    return h.slots[i] ?? (h.slots[i] = { current: init });
  },
}));
vi.mock("../ui", () => ({ Icon: () => null, useCell: (c: { get(): unknown }) => c.get() }));
vi.mock("../models", () => ({ modelStore: () => h.model }));
vi.mock("../appearance", () => ({ appearanceStore: () => h.appearance }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../CxMenu", () => ({ CxMenu: () => null }));
vi.mock("../orchestraChats", () => ({ ChatMark: () => null }));
vi.mock("../OrchestraMark", () => ({ OrchestraMark: () => null }));

import { Cell } from "@cadrega/client";
import { ORCHESTRA_SIZES, applyOrchestraPatch, orchestraSettingsSchema, type OrchestraSettings, type OrchestraSettingsPatch, type ProviderAccount } from "@cadrega/contracts";
import { Constellation } from "./Constellation";
import { OrchestraSettingsPanel, orchestraSettingsStore } from "./OrchestraSettings";
import { OrchestraScene, changeNumber, choosePreset } from "./OrchestraSize";
import { ResonanceScene } from "./ResonanceScene";

/** A person's settings far from the defaults, so a field written back by mistake shows. */
const SEED: OrchestraSettings = orchestraSettingsSchema.parse({
  enabled: true,
  size: "recommended",
  ...ORCHESTRA_SIZES.recommended,
  providers: [],
  shown: true,
  resume: false,
  answers: "starter",
  answersPerTurn: 7,
  accounts: "starter",
  accountsAllowed: { "codex:work": false },
  stallMinutes: 25,
  budget: 15,
  forkChats: "leave",
});
const FIELDS = Object.keys(SEED).sort();

/** Synthetic accounts: a subscription and an API key on Claude, a subscription on Codex. */
const ACCOUNTS = [
  { provider: "claude", kind: "account", id: "claude:personal", name: "Personale", plan: "max", managed: true, enabled: true, state: "connected" },
  { provider: "claude", kind: "apiKey", id: "claude:key", name: "Chiave prova", managed: true, enabled: true, state: "connected" },
  { provider: "codex", kind: "account", id: "codex:work", name: "Lavoro", plan: "pro", managed: true, enabled: true, state: "connected" },
] as ProviderAccount[];

type El = { type: unknown; props: Record<string, unknown> & { children?: unknown } };
/** The page with every function component called: only host elements are left. */
function expand(node: unknown): unknown {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(expand);
  const el = node as El;
  if (typeof el.type === "function") return expand((el.type as (p: unknown) => unknown)(el.props));
  return { ...el, props: { ...el.props, children: expand(el.props?.children) } };
}
function all(node: unknown): El[] {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(all);
  const el = node as El;
  return [el, ...all(el.props?.children)];
}
const text = (node: unknown): string =>
  node == null || typeof node === "boolean" ? "" : typeof node === "object" ? (Array.isArray(node) ? node.map(text).join("") : text((node as El).props?.children)) : String(node);

let saves: OrchestraSettings[] = [];
let client: { usage: Cell<unknown>; error: Cell<string>; request: (r: { method: string; settings?: OrchestraSettings; patch?: any }) => Promise<unknown> };

async function open(seed: Partial<OrchestraSettings> = {}) {
  const settings = orchestraSettingsSchema.parse({ ...SEED, ...seed });
  let disk = settings, revision = 1;
  saves = [];
  h.slots = [];
  client = {
    usage: new Cell({ accounts: [] }),
    error: new Cell(""),
    request: async (r) => {
      if (r.method === "orchestra.settings.get") return structuredClone(settings);
      if (r.method === "orchestra.settings.save") saves.push(structuredClone(r.settings!));
      if (r.method === "orchestra.settings.read") return { settings: structuredClone(disk), revision };
      if (r.method === "orchestra.settings.patch") { disk = applyOrchestraPatch(disk, r.patch); saves.push(structuredClone(disk)); return { settings: structuredClone(disk), revision: ++revision }; }
      return {};
    },
  };
  h.model = { catalog: new Cell({ models: [{ provider: "claude" }, { provider: "codex" }], errors: {}, accounts: ACCOUNTS }), load: vi.fn(async () => {}) };
  h.appearance = { state: new Cell({ providers: { order: ACCOUNTS.map((a) => a.id) } }) };
  // The page loads in an effect; here the store is read first, the page drawn on what it holds.
  await orchestraSettingsStore(client as never).load();
  return settings;
}
function page() {
  h.at = 0;
  return expand(OrchestraSettingsPanel({ client: client as never }));
}
/** The element that carries a setting's search anchor, and the controls inside it. */
function setting(id: string) {
  const el = all(page()).find((n) => n.props["data-setting"] === id);
  if (!el) throw new Error(`no ${id}`);
  return all(el);
}
const press = (els: El[], pick: (el: El) => boolean) => {
  const el = els.find(pick);
  if (!el) throw new Error("no control");
  (el.props.onClick as () => void)();
};
const byRole = (role: string, label?: string) => (el: El) =>
  el.props.role === role && (label === undefined || el.props["aria-label"] === label || text(el) === label || text(el).startsWith(label));
/** A place of the size's scale, by its name: the names under the track are buttons. */
const byPlace = (label: string) => (el: El) => el.type === "button" && /^oc-tick( |$)/.test(String(el.props.className)) && text(el) === label;
const thumbOf = (els: El[]) => els.find((el) => el.props.role === "slider")!;
const legendOf = (els: El[]) => text(els.find((el) => String(el.props.className).startsWith("oc-legend")));
/** The place chosen on the scale, by its name: none for numbers set by hand. */
const chosenPlace = (els: El[]) => text(els.find((el) => /^oc-tick\b.* is-on$/.test(String(el.props.className))));

/** What was saved, once the store's wait for a resting slider is over. */
async function saved() {
  await vi.advanceTimersByTimeAsync(400);
  return saves;
}
/** One save, of every setting as it was but `change`. */
async function expectSaved(seed: OrchestraSettings, change: Partial<OrchestraSettings>) {
  const list = await saved();
  expect(list).toHaveLength(1);
  expect(list[0]).toEqual({ ...seed, ...change });
  expect(Object.keys(list[0]!).sort()).toEqual(FIELDS);
  // And the core would take it as it is.
  expect(orchestraSettingsSchema.parse(list[0])).toEqual(list[0]);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([["Home","light"],["End","unlimited"],["ArrowRight","large"],["ArrowUp","large"],["ArrowLeft","light"],["PageDown","light"]] as const)("the scale's thumb, %s: the size of the place it goes to is saved, once",async(key,id)=>{
 await open();const stopped:string[]=[];
 (thumbOf(setting("orchestra-size")).props.onKeyDown as any)({key,preventDefault(){stopped.push("default")},stopPropagation(){stopped.push("page")}});
 const values=await saved();expect(values).toHaveLength(1);expect(values[0]!.size).toBe(id);
 // The key is the scale's: neither the page scrolls nor the modal changes tab.
 expect(stopped).toEqual(["default","page"]);
});
it("a key that is not the scale's is left to the page, and saves nothing",async()=>{
 await open();const stopped:string[]=[];
 (thumbOf(setting("orchestra-size")).props.onKeyDown as any)({key:"Tab",preventDefault(){stopped.push("default")},stopPropagation(){stopped.push("page")}});
 expect(stopped).toEqual([]);expect(await saved()).toEqual([]);
});
it("opening the page without touching controls saves nothing",async()=>{await open();page();expect(await saved()).toEqual([]);});
it("unknown account allowances survive an unrelated setting change",async()=>{const seed=await open({accountsAllowed:{"codex:gone":false,"claude:future":true}});press(setting("orchestra-shown"),byRole("switch"));await expectSaved(seed,{shown:false});});
it("the scale's last place saves the four numbers unlocked, the size «Senza limiti» and nothing else",async()=>{const seed=await open();press(setting("orchestra-size"),byPlace("Senza limiti"));await expectSaved(seed,{size:"unlimited",...ORCHESTRA_SIZES.unlimited});});
it("the page on «Senza limiti» is the scene's still, no Costellazione on the stage, the dock reading it, and saves nothing by being drawn",async()=>{
 await open({size:"unlimited",...ORCHESTRA_SIZES.unlimited});const els=all(page());
 expect(els.some(el=>el.props.className==="rs-stage")).toBe(true);expect(els.some(el=>el.props.className==="rs-still"&&el.props.role==="img")).toBe(true);
 expect(legendOf(els)).toBe("nessun tetto · trascina per girare la scena");expect(els.some(el=>el.type==="canvas")).toBe(false);
 // No pill anywhere, in the scene or beside it: the dock reads the size, its thumb on the last place.
 expect(els.some(el=>typeof el.props.className==="string"&&/st-(mhero|state)-pill/.test(el.props.className))).toBe(false);
 expect(text(els.find(el=>el.props.className==="oc-name"))).toBe("Senza limiti");
 expect(chosenPlace(setting("orchestra-size"))).toBe("Senza limiti");
 expect(thumbOf(els).props).toMatchObject({"aria-valuenow":4,"aria-valuetext":"Senza limiti: ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli"});
 expect(await saved()).toEqual([]);
});
it.each([["orchestra-parallel",32,31,{parallel:31,depth:4,total:200,wakes:100}],["orchestra-depth",6,3,{parallel:16,depth:3,total:200,wakes:100}],["orchestra-wakes",200,9,{parallel:16,depth:4,total:200,wakes:9}]] as const)("a slider moved from «Senza limiti» (%s) saves a size by hand: every number positive, the others from Max's",async(id,end,value,numbers)=>{
 const seed=await open({size:"unlimited",...ORCHESTRA_SIZES.unlimited});const slider=setting(id).find(el=>el.type==="input"&&el.props.type==="range")!;
 // Unlocked, the thumb rests at the slider's end: never a 0 under a minimum of 1.
 expect(slider.props.value).toBe(end);expect(slider.props.min).toBe(1);
 (slider.props.onChange as (e:unknown)=>void)({target:{value:String(value)}});
 await expectSaved(seed,{size:"custom",...numbers});
});
it("back from «Senza limiti» to a size that is numbers saves that size's four",async()=>{const seed=await open({size:"unlimited",...ORCHESTRA_SIZES.unlimited});press(setting("orchestra-size"),byPlace("Max"));await expectSaved(seed,{size:"max",...ORCHESTRA_SIZES.max});});

// ── «Senza limiti» left, and chosen again on the way: the scene's way back to Max on the page ──
// OrchestraScene alone on a store of its own, drawn again after each change as React would; its
// two pictures (ResonanceScene, the hero Constellation) are left as the page asks for them.
const PICTURES = new Set<unknown>([ResonanceScene, Constellation]);
function shallow(node: unknown): unknown {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(shallow);
  const el = node as El;
  if (PICTURES.has(el.type)) return el;
  if (typeof el.type === "function") return shallow((el.type as (p: unknown) => unknown)(el.props));
  return { ...el, props: { ...el.props, children: shallow(el.props?.children) } };
}
function sizePage(seed: Partial<OrchestraSettings>) {
  const state = new Cell(orchestraSettingsSchema.parse({ ...SEED, ...seed }));
  const store = { state, update: vi.fn((patch: OrchestraSettingsPatch) => state.set(applyOrchestraPatch(state.get(), patch))) };
  h.slots = [];
  const draw = () => {
    h.at = 0;
    return all(shallow(OrchestraScene({ store, settings: state.get() })));
  };
  return { store, state, draw };
}
const UNLIMITED = { size: "unlimited", ...ORCHESTRA_SIZES.unlimited } as const;
const stageOf = (els: El[]) => els.find((el) => el.props.className === "oc-stage" || el.props.className === "oc-stage is-resonance")!;
const slots = (els: El[]) => stageOf(els).props.children as unknown[];
const sceneOf = (els: El[]) => els.find((el) => el.type === ResonanceScene);
const heroOf = (els: El[]) => els.find((el) => el.type === Constellation && el.props.kind === "hero");
const bodyOf = (els: El[]) => els.find((el) => el.props.className === "oc-stage-body");
/** What the dock reads, as its thumb says it: the size in force, whichever picture is on the stage. */
const dockReads = (els: El[]) => thumbOf(els).props["aria-valuetext"];
const done = (els: El[]) => (sceneOf(els)!.props.onExitDone as () => void)();
const MAX_READ = "Max: 16 insieme · 4 livelli · 200 chat · 100 risvegli";
const HERO = { "--oc-hero": "428px" };

it("leaving «Senza limiti» for Max: Max in force at once, the scene closing into it on the stage over the Costellazione at rest, which then takes its place",()=>{
 const { store, draw } = sizePage(UNLIMITED);
 let els = draw();
 expect(sceneOf(els)!.props).toMatchObject({ entrance: false, off: false, exiting: false });
 expect(heroOf(els)).toBeUndefined();
 press(els, byPlace("Max"));
 expect(store.update).toHaveBeenCalledWith(choosePreset("max"));
 els = draw();
 // In force at once: the place on the scale, the meter, the words, what the dock reads.
 expect(chosenPlace(els)).toBe("Max");
 expect(els.find((el) => el.props.className === "oc-meter")!.props).toMatchObject({ "data-heat": "hot", "data-unlimited": undefined });
 expect(text(els)).toContain("Fino a 16 chat al lavoro insieme, su 4 livelli.");
 expect(dockReads(els)).toBe(MAX_READ);
 // Nothing over the scene: no pill, no title, no views, no «Rivedi», no pause.
 expect(sceneOf(els)!.props.pill).toBeUndefined();
 // The scene stays where it was, on its way back, sized to land on the Costellazione's width (--oc-hero).
 expect(stageOf(els).props).toMatchObject({ className: "oc-stage is-resonance", "data-exiting": true, style: HERO });
 expect((slots(els)[0] as El).type).toBe(ResonanceScene);
 expect(sceneOf(els)!.props).toMatchObject({ exiting: true, off: false });
 // Under it, hidden, the Costellazione already at Max's numbers, with nothing to replay.
 expect(slots(els)[1]).toBe(bodyOf(els));
 expect(bodyOf(els)!.props.hidden).toBe(true);
 expect(heroOf(els)!.props).toMatchObject({ kind: "hero", width: 428, replay: 0, limits: expect.objectContaining(ORCHESTRA_SIZES.max) });
 // Drawn again on the way: still on its way.
 els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(true);
 // On Max, the scene says so: the Costellazione has the stage, and its legend.
 done(els);
 els = draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(stageOf(els).props).toMatchObject({ className: "oc-stage", "data-exiting": undefined, style: HERO });
 expect(slots(els)[0]).toBe(false);
 expect(slots(els)[1]).toBe(bodyOf(els));
 expect(bodyOf(els)!.props.hidden).toBeUndefined();
 expect(heroOf(els)!.props).toMatchObject({ kind: "hero", replay: 0, limits: expect.objectContaining(ORCHESTRA_SIZES.max) });
 expect(legendOf(els)).toBe("al lavoro insiemein coda");
 expect(dockReads(els)).toBe(MAX_READ);
 // No «Rivedi» anywhere on the stage, before or after.
 expect(all(stageOf(els)).some((el) => el.type === "button" || /Rivedi/.test(text(el)) || /Rivedi/.test(String(el.props["aria-label"] ?? "")))).toBe(false);
 expect(store.update).toHaveBeenCalledTimes(1);
});
it("hands the stage over a frame after the scene is on Max, once the Costellazione under it has been seen hidden",()=>{
 const queued: (() => void)[] = [];
 vi.stubGlobal("requestAnimationFrame", (fn: () => void) => queued.push(fn));
 try {
  const { draw } = sizePage(UNLIMITED);
  press(draw(), byPlace("Grande"));
  let els = draw();
  expect(sceneOf(els)!.props.exiting).toBe(true);
  done(els);
  els = draw();
  expect(sceneOf(els)!.props.exiting).toBe(true);
  expect(bodyOf(els)!.props.hidden).toBe(true);
  expect(queued).toHaveLength(1);
  queued[0]!();
  els = draw();
  expect(sceneOf(els)).toBeUndefined();
  expect(heroOf(els)!.props.limits).toMatchObject(ORCHESTRA_SIZES.large);
 } finally {
  vi.unstubAllGlobals();
 }
});
it("chosen again on the way, the scene opens again where it is: the same scene in the same place, no Costellazione, a late word changing nothing",()=>{
 const { store, draw } = sizePage(UNLIMITED);
 press(draw(), byPlace("Max"));
 let els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(true);
 press(els, byPlace("Senza limiti"));
 expect(store.update).toHaveBeenLastCalledWith(choosePreset("unlimited"));
 els = draw();
 expect(chosenPlace(els)).toBe("Senza limiti");
 expect((slots(els)[0] as El).type).toBe(ResonanceScene);
 expect(sceneOf(els)!.props.exiting).toBe(false);
 expect(slots(els)[1]).toBe(false);
 expect(heroOf(els)).toBeUndefined();
 expect(stageOf(els).props).toMatchObject({ className: "oc-stage is-resonance", "data-exiting": undefined, style: HERO });
 expect(dockReads(els)).toBe("Senza limiti: ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli");
 expect(legendOf(els)).toContain("nessun tetto");
 done(els);
 els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(false);
 expect(heroOf(els)).toBeUndefined();
 // And left again: on its way again.
 press(els, byPlace("Leggero"));
 els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(true);
 expect(heroOf(els)!.props.limits).toMatchObject(ORCHESTRA_SIZES.light);
});
it("a slider moved from «Senza limiti» closes the scene the same way, into the numbers set by hand",()=>{
 const { store, state, draw } = sizePage(UNLIMITED);
 draw();
 store.update(changeNumber(state.get(), "parallel", 9));
 let els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(true);
 expect(dockReads(els)).toBe("A mano: 9 insieme · 4 livelli · 200 chat · 100 risvegli");
 expect(heroOf(els)!.props.limits).toMatchObject({ parallel: 9, depth: 4, total: 200, wakes: 100 });
 expect(bodyOf(els)!.props.hidden).toBe(true);
 done(els);
 els = draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(dockReads(els)).toBe("A mano: 9 insieme · 4 livelli · 200 chat · 100 risvegli");
});
it("Orchestra turned off on the way: the Costellazione at once; off already when the numbers change: no way back is played",()=>{
 const on = sizePage(UNLIMITED);
 press(on.draw(), byPlace("Max"));
 expect(sceneOf(on.draw())!.props.exiting).toBe(true);
 on.store.update({ enabled: false });
 let els = on.draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(stageOf(els).props).toMatchObject({ className: "oc-stage", "data-off": true, "data-exiting": undefined });
 expect(bodyOf(els)!.props.hidden).toBeUndefined();
 expect(heroOf(els)).toBeDefined();
 // Turned on again: nothing is played back.
 on.store.update({ enabled: true });
 expect(sceneOf(on.draw())).toBeUndefined();
 const off = sizePage({ ...UNLIMITED, enabled: false });
 expect(sceneOf(off.draw())!.props).toMatchObject({ off: true, exiting: false });
 off.store.update(choosePreset("max"));
 els = off.draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(bodyOf(els)!.props.hidden).toBeUndefined();
});
it("chosen from another size, «Senza limiti» plays the change from Max; numbers that become unlimited elsewhere open it already open",()=>{
 const { draw } = sizePage({});
 let els = draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(heroOf(els)).toBeDefined();
 press(els, byPlace("Senza limiti"));
 els = draw();
 expect(sceneOf(els)!.props).toMatchObject({ entrance: true, exiting: false });
 expect(slots(els)[1]).toBe(false);
 const elsewhere = sizePage({});
 elsewhere.draw();
 elsewhere.store.update(choosePreset("unlimited"));
 expect(sceneOf(elsewhere.draw())!.props).toMatchObject({ entrance: false, exiting: false });
});

// ── The thumb held: the scale under a pointer ──
// The track is 458 px wide here: its places run from 24 px to 34 px short of its end, 100 px apart.
const at = (place: number) => 24 + 100 * place;
function scale(els: El[]) {
  const el = els.find((n) => n.props.className === "oc-scale")!;
  const track = els.find((n) => n.props.className === "oc-track")!;
  (track.props.ref as { current: unknown }).current = { getBoundingClientRect: () => ({ left: 0, width: 458 }) };
  const event = (x: number, more: Record<string, unknown> = {}) => ({ button: 0, clientX: x, pointerId: 1, target: { closest: () => null }, currentTarget: { setPointerCapture() {} }, preventDefault() {}, ...more });
  const call = (name: string, x: number, more?: Record<string, unknown>) => (el.props[name] as (e: unknown) => void)(event(x, more));
  return { el, down: (x: number, more?: Record<string, unknown>) => call("onPointerDown", x, more), move: (x: number) => call("onPointerMove", x), up: (x: number) => call("onPointerUp", x), cancel: (x: number) => call("onPointerCancel", x), lost: (x: number) => call("onLostPointerCapture", x) };
}
it("the thumb held: under the pointer, the size it is nearest to read and drawn, nothing saved until it is let go, then that size once",()=>{
 const { store, draw } = sizePage({});
 scale(draw()).down(at(1));
 let els = draw();
 expect(scale(els).el.props["data-held"]).toBe(true);
 expect(thumbOf(els).props).toMatchObject({ "aria-valuenow": 1, "aria-valuetext": "Consigliato: 4 insieme · 2 livelli · 24 chat · 24 risvegli" });
 // Carried on: between two places it is where the pointer is, and reads the nearer.
 scale(els).move(at(2.6));
 els = draw();
 expect(thumbOf(els).props).toMatchObject({ "aria-valuenow": 2.6, "aria-valuetext": MAX_READ });
 expect(text(els.find((el) => el.props.className === "oc-name"))).toBe("Max");
 expect(text(els.find((el) => el.props.className === "oc-name-sub"))).toBe("al rilascio");
 expect(chosenPlace(els)).toBe("Max");
 expect((els.find((el) => el.props.className === "oc-track")!.props.style as Record<string, string>)["--p"]).toBe("2.6000");
 expect(heroOf(els)!.props.limits).toMatchObject(ORCHESTRA_SIZES.max);
 expect(sceneOf(els)).toBeUndefined();
 expect(store.update).not.toHaveBeenCalled();
 // Past the track's ends it stays on the first and the last place.
 scale(els).move(-400);
 expect(thumbOf(draw()).props).toMatchObject({ "aria-valuenow": 0, "aria-valuetext": "Leggero: 2 insieme · 1 livello · 8 chat · 12 risvegli" });
 // Let go: the nearest place's size, written once; the thumb is the numbers' again.
 els = draw();
 scale(els).up(at(1.8));
 scale(els).lost(at(1.8));
 expect(store.update).toHaveBeenCalledTimes(1);
 expect(store.update).toHaveBeenCalledWith(choosePreset("large"));
 els = draw();
 expect(scale(els).el.props["data-held"]).toBeUndefined();
 expect(thumbOf(els).props).toMatchObject({ "aria-valuenow": 2, "aria-valuetext": "Grande: 8 insieme · 3 livelli · 64 chat · 48 risvegli" });
 expect(text(els.find((el) => el.props.className === "oc-name-sub"))).toBe("grandezza");
 // A pointer that only passes over the scale, or its second button, holds nothing.
 scale(els).move(at(3.9));
 scale(els).down(at(3.9), { button: 2 });
 expect(scale(draw()).el.props["data-held"]).toBeUndefined();
 expect(store.update).toHaveBeenCalledTimes(1);
});
it("the thumb carried past half of the last stretch opens «Risonanza» from Max, carried back closes it into Max, and only letting go saves",()=>{
 const { store, draw } = sizePage({ size: "max", ...ORCHESTRA_SIZES.max });
 scale(draw()).down(at(3));
 let els = draw();
 scale(els).move(at(3.49));
 els = draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(heroOf(els)!.props.limits).toMatchObject(ORCHESTRA_SIZES.max);
 // Over the half: the scene, playing the change from Max; the Costellazione leaves the stage as it always did.
 scale(els).move(at(3.5));
 els = draw();
 expect(sceneOf(els)!.props).toMatchObject({ entrance: true, exiting: false, off: false });
 expect(heroOf(els)).toBeUndefined();
 expect(stageOf(els).props).toMatchObject({ className: "oc-stage is-resonance", style: HERO });
 expect(dockReads(els)).toBe("Senza limiti: ∞ insieme · ∞ livelli · ∞ chat · ∞ risvegli");
 expect(legendOf(els)).toContain("nessun tetto");
 expect(thumbOf(els).props.className).toBe("oc-thumb");
 scale(els).move(at(3.8));
 expect(thumbOf(draw()).props.className).toBe("oc-thumb is-hot");
 expect(store.update).not.toHaveBeenCalled();
 // Carried back under the half, still held: the scene closes into Max over the Costellazione at rest, which then takes its place.
 els = draw();
 scale(els).move(at(3.2));
 els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(true);
 expect(bodyOf(els)!.props.hidden).toBe(true);
 expect(dockReads(els)).toBe(MAX_READ);
 done(els);
 els = draw();
 expect(sceneOf(els)).toBeUndefined();
 expect(heroOf(els)!.props.limits).toMatchObject(ORCHESTRA_SIZES.max);
 expect(store.update).not.toHaveBeenCalled();
 // Over again and let go there: «Senza limiti» is saved, once, and the scene stays as it is.
 scale(els).move(at(3.9));
 els = draw();
 expect(sceneOf(els)!.props.entrance).toBe(true);
 scale(els).up(at(3.9));
 expect(store.update).toHaveBeenCalledTimes(1);
 expect(store.update).toHaveBeenCalledWith(choosePreset("unlimited"));
 els = draw();
 expect(sceneOf(els)!.props.exiting).toBe(false);
 expect(heroOf(els)).toBeUndefined();
 expect(thumbOf(els).props["aria-valuenow"]).toBe(4);
});
it("a hold that is taken away (cancelled, its capture lost) saves nothing, and the thumb is the numbers' again; held off, the scale answers nothing",()=>{
 const { store, draw } = sizePage({});
 for (const end of ["cancel", "lost"] as const) {
  scale(draw()).down(at(1));
  scale(draw()).move(at(3.8));
  expect(sceneOf(draw())).toBeDefined();
  scale(draw())[end](at(3.8));
  const els = draw();
  expect(scale(els).el.props["data-held"]).toBeUndefined();
  expect(thumbOf(els).props["aria-valuenow"]).toBe(1);
  // The scene that had come closes back, as for any numbers that leave «Senza limiti».
  expect(sceneOf(els)!.props.exiting).toBe(true);
  done(els);
  expect(sceneOf(draw())).toBeUndefined();
 }
 expect(store.update).not.toHaveBeenCalled();
 const off = sizePage({ enabled: false });
 scale(off.draw()).down(at(3));
 const els = off.draw();
 expect(scale(els).el.props["data-held"]).toBeUndefined();
 (thumbOf(els).props.onKeyDown as any)({ key: "End", preventDefault() {}, stopPropagation() {} });
 expect(off.store.update).not.toHaveBeenCalled();
 expect(thumbOf(els).props).toMatchObject({ tabIndex: -1, "aria-disabled": true });
});

// ── In the modal: the banner, then the three tabs, the one in front drawn ──
it("in the modal the banner stays over the three tabs, only the tab in front is drawn, and «Account» carries the accounts' count", async () => {
  await open();
  const nav = (activeTab: string) => ({
    section: "orchestra",
    sectionLabel: "Orchestra",
    tabs: [
      { id: "grandezza", label: "Grandezza" },
      { id: "lavoro", label: "Mentre lavorano" },
      { id: "account", label: "Account" },
    ],
    activeTab,
    setActiveTab: () => {},
    subView: null,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  });
  const ids = (els: El[]) => new Set(els.map((el) => el.props["data-setting"] as string | undefined).filter(Boolean));
  try {
    for (const [tab, has, not] of [
      ["grandezza", ["orchestra-parallel", "orchestra-depth", "orchestra-total", "orchestra-wakes"], ["orchestra-budget", "orchestra-accounts"]],
      ["lavoro", ["orchestra-budget", "orchestra-deliver", "orchestra-stall", "orchestra-answers", "orchestra-answers-per-turn", "orchestra-fork-chats", "orchestra-shown", "orchestra-resume"], ["orchestra-parallel", "orchestra-accounts"]],
      ["account", ["orchestra-accounts", "orchestra-provider-claude", "orchestra-account-claude:personal"], ["orchestra-parallel", "orchestra-budget"]],
    ] as const) {
      // Another tab is other components: their hooks start afresh, as React's would on a remount.
      h.slots = [];
      h.nav = nav(tab);
      const els = all(page());
      // The banner on every tab, with its switch and the size's scale, once; the tab's own rows, and none of the others'.
      expect(els.some((el) => typeof el.props.className === "string" && el.props.className.startsWith("st-mhero is-banner oc-hero")), tab).toBe(true);
      const found = ids(els);
      expect(found, tab).toContain("orchestra-on");
      expect(els.filter((el) => el.props["data-setting"] === "orchestra-size").map((el) => el.props.className), tab).toEqual(["oc-scale"]);
      for (const id of has) expect(found, `${tab} ${id}`).toContain(id);
      for (const id of not) expect(found, `${tab} ${id}`).not.toContain(id);
      const panes = els.filter((el) => el.props.className === "oc-pane").map((el) => el.props["data-tab"]);
      expect(panes).toEqual([tab]);
      // The tabs, the one in front chosen, «Account» with the three accounts the page lists.
      const tabs = els.filter((el) => el.props.role === "tab");
      expect(tabs.map(text)).toEqual(["Grandezza", "Mentre lavorano", "Account3"]);
      expect(tabs.find((el) => el.props["aria-selected"] === true)!.props["data-tab"]).toBe(tab);
    }
  } finally {
    h.nav = null;
    h.slots = [];
  }
  // Out of the modal: all three, one under the other, and no tabs.
  const els = all(page());
  expect(els.filter((el) => el.props.className === "oc-pane").map((el) => el.props["data-tab"])).toEqual(["grandezza", "lavoro", "account"]);
  expect(els.some((el) => el.props.role === "tab")).toBe(false);
});
