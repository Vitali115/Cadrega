// Every setting of Settings › Orchestra, saved through the page's own handlers and the real
// store (orchestraSettingsStore) on a fake core that applies patches as the real one does
// (contracts' applyOrchestraPatch): each change sends exactly one patch, of exactly what was
// changed, and the settings it leaves keep every other field as it was. The page is drawn with stubbed hooks, each
// function component called in turn, so the handlers are the ones a click or a key reaches.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ slots: [] as { value?: unknown; current?: unknown }[], at: 0, model: null as unknown, appearance: null as unknown }));
vi.mock("react", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("react")),
  // The language of the moment (i18n.ts `useT`), read once: no store to subscribe to here.
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn: () => unknown) => fn(),
  // The modal around the panel (controls.tsx `useSettingsNav`): none here, its default.
  useContext: (context: { _currentValue: unknown }) => context._currentValue,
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
import { OrchestraSettingsPanel, orchestraSettingsStore } from "./OrchestraSettings";
import { SEARCH } from "./sections";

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
/** The providers the page shows: the app's, the diagnostic one aside. */
const KNOWN = ["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral"];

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

/** What the core holds after each write, and the patches it was sent. */
let saves: OrchestraSettings[] = [];
let patches: OrchestraSettingsPatch[] = [];
let client: { usage: Cell<unknown>; error: Cell<string>; request: (r: { method: string; settings?: OrchestraSettings; patch?: OrchestraSettingsPatch }) => Promise<unknown> };

async function open(seed: Partial<OrchestraSettings> = {}) {
  let disk = orchestraSettingsSchema.parse({ ...SEED, ...seed });
  let revision = 1;
  const settings = disk;
  saves = [];
  patches = [];
  h.slots = [];
  client = {
    usage: new Cell({ accounts: [] }),
    error: new Cell(""),
    request: async (r) => {
      if (r.method === "orchestra.settings.read") return { settings: structuredClone(disk), revision };
      if (r.method === "orchestra.settings.patch") {
        patches.push(structuredClone(r.patch!));
        disk = applyOrchestraPatch(disk, r.patch!);
        saves.push(structuredClone(disk));
        return { settings: structuredClone(disk), revision: ++revision };
      }
      if (r.method === "orchestra.settings.save") throw new Error("a whole save: the page must send patches");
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
/** A place of the size's scale, by its name (the names under the track are buttons), and the scale's thumb. */
const PLACE = /^oc-tick( |$)/;
const byPlace = (label: string) => (el: El) => el.type === "button" && PLACE.test(String(el.props.className)) && text(el) === label;
const chosenPlaces = (els: El[]) => els.filter((el) => /^oc-tick\b.* is-on$/.test(String(el.props.className))).map(text);
const thumbOf = (els: El[]) => els.find((el) => el.props.role === "slider")!;
const slide = (els: El[], value: number) => (els.find((el) => el.props.type === "range")!.props.onChange as (e: unknown) => void)({ target: { value: String(value) } });
const type = (els: El[], value: string) => (els.find((el) => el.type === "input" && el.props.inputMode === "decimal")!.props.onChange as (e: unknown) => void)({ target: { value } });

/** What was saved, once the store's wait for a resting slider is over. */
async function saved() {
  await vi.advanceTimersByTimeAsync(400);
  return saves;
}
/**
 * One patch, of exactly what was changed (`sent`, the change itself unless said), and the
 * settings it leaves: every setting as it was but `change`.
 */
async function expectSaved(seed: OrchestraSettings, change: Partial<OrchestraSettings>, sent: OrchestraSettingsPatch = change as OrchestraSettingsPatch) {
  const list = await saved();
  expect(patches).toEqual([sent]);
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

describe("every setting of Settings › Orchestra saves, and keeps the others", () => {
  it("1 · enabled: the scene's switch turns Orchestra off", async () => {
    const seed = await open();
    press(setting("orchestra-on"), byRole("switch", "Gli agenti possono avviare chat"));
    await expectSaved(seed, { enabled: false });
  });

  it("2 · enabled: and on again from off", async () => {
    const seed = await open({ enabled: false });
    press(setting("orchestra-on"), byRole("switch", "Gli agenti possono avviare chat"));
    await expectSaved(seed, { enabled: true });
  });

  it("3 · size: a place of the scale writes its name and its four numbers at once", async () => {
    const seed = await open();
    expect(chosenPlaces(setting("orchestra-size"))).toEqual(["Consigliato"]);
    press(setting("orchestra-size"), byPlace("Grande"));
    await expectSaved(seed, { size: "large", ...ORCHESTRA_SIZES.large });
  });

  it("4 · size: the arrows move the thumb a place, as a slider's do", async () => {
    const seed = await open();
    (thumbOf(setting("orchestra-size")).props.onKeyDown as (e: unknown) => void)({ key: "ArrowLeft", preventDefault() {}, stopPropagation() {} });
    await expectSaved(seed, { size: "light", ...ORCHESTRA_SIZES.light });
  });

  it("5 · size: from a hand-set size, Max; and an arrow from between two places goes to the next one on its side", async () => {
    const seed = await open({ size: "custom", parallel: 6, depth: 3, total: 40, wakes: 30 });
    expect(chosenPlaces(setting("orchestra-size"))).toEqual([]);
    press(setting("orchestra-size"), byPlace("Max"));
    await expectSaved(seed, { size: "max", ...ORCHESTRA_SIZES.max });
    // The same numbers rest the thumb between Consigliato and Grande: → is Grande, ← Consigliato.
    for (const [key, id] of [["ArrowRight", "large"], ["ArrowLeft", "recommended"]] as const) {
      const again = await open({ size: "custom", parallel: 6, depth: 3, total: 40, wakes: 30 });
      (thumbOf(setting("orchestra-size")).props.onKeyDown as (e: unknown) => void)({ key, preventDefault() {}, stopPropagation() {} });
      await expectSaved(again, { size: id, ...ORCHESTRA_SIZES[id] });
    }
  });

  it("6 · parallel: by hand, the size becomes custom once the slider rests", async () => {
    const seed = await open();
    slide(setting("orchestra-parallel"), 7);
    await expectSaved(seed, { parallel: 7, size: "custom" });
  });

  it("7 · depth: by hand", async () => {
    const seed = await open();
    slide(setting("orchestra-depth"), 5);
    await expectSaved(seed, { depth: 5, size: "custom" });
  });

  it("8 · total: by hand, up to the setting's 500", async () => {
    const seed = await open();
    slide(setting("orchestra-total"), 500);
    await expectSaved(seed, { total: 500, size: "custom" });
  });

  it("9 · wakes: by hand", async () => {
    const seed = await open();
    slide(setting("orchestra-wakes"), 90);
    await expectSaved(seed, { wakes: 90, size: "custom" });
  });

  it("10 · a slider moved and moved back saves once, and the size is the tile's again", async () => {
    const seed = await open();
    slide(setting("orchestra-parallel"), 5);
    slide(setting("orchestra-parallel"), 4);
    await expectSaved(seed, { parallel: 4, size: "recommended" });
  });

  it("11 · budget: typed as a person writes it, «12,50»", async () => {
    const seed = await open();
    type(setting("orchestra-budget"), "12,50");
    await expectSaved(seed, { budget: 12.5 });
  });

  it("12 · budget: what is not an amount saves nothing", async () => {
    await open();
    type(setting("orchestra-budget"), "abc");
    type(setting("orchestra-budget"), "15.123");
    expect(await saved()).toEqual([]);
  });

  it("13 · budget: a chip, at once", async () => {
    const seed = await open();
    press(setting("orchestra-budget"), byRole("radio", "$50"));
    await expectSaved(seed, { budget: 50 });
  });

  it("14 · budget: «Nessuno» is none", async () => {
    const seed = await open();
    press(setting("orchestra-budget"), byRole("radio", "Nessuno"));
    await expectSaved(seed, { budget: 0 });
  });

  it("15 · stallMinutes: the slider, once it rests", async () => {
    const seed = await open();
    slide(setting("orchestra-stall"), 0);
    await expectSaved(seed, { stallMinutes: 0 });
  });

  it("16 · stallMinutes: four hours saved elsewhere stay four hours when another setting changes", async () => {
    const seed = await open({ stallMinutes: 240 });
    expect(text(setting("orchestra-stall").find((el) => el.type === "output"))).toBe("240 min");
    press(setting("orchestra-shown"), byRole("switch"));
    await expectSaved(seed, { shown: false });
  });

  it("17 · answers: the agent that started them may answer, or the person", async () => {
    const seed = await open();
    press(setting("orchestra-answers"), byRole("switch"));
    await expectSaved(seed, { answers: "person" });
  });

  it("18 · answersPerTurn: the slider while the agent answers", async () => {
    const seed = await open();
    slide(setting("orchestra-answers-per-turn"), 12);
    await expectSaved(seed, { answersPerTurn: 12 });
  });

  it("19 · answersPerTurn: kept, and not pressable, while the person answers", async () => {
    await open({ answers: "person" });
    expect(setting("orchestra-answers-per-turn").find((el) => el.props.type === "range")!.props.disabled).toBe(true);
  });

  it("20 · forkChats: the choice, even with Orchestra off", async () => {
    const seed = await open({ enabled: false });
    const choice = setting("orchestra-fork-chats");
    expect(choice.filter((el) => el.props.role === "radio").every((el) => !el.props.disabled)).toBe(true);
    press(choice, byRole("radio", "Porta una copia"));
    await expectSaved(seed, { forkChats: "copy" });
  });

  it("21 · shown: the sidebar's switch", async () => {
    const seed = await open();
    press(setting("orchestra-shown"), byRole("switch"));
    await expectSaved(seed, { shown: false });
  });

  it("22 · resume: after a restart", async () => {
    const seed = await open();
    press(setting("orchestra-resume"), byRole("switch"));
    await expectSaved(seed, { resume: true });
  });

  it("23 · providers: one turned off narrows the list to the others", async () => {
    const seed = await open();
    press(setting("orchestra-provider-grok"), byRole("switch", "Chat su Grok"));
    await expectSaved(seed, { providers: ["claude", "codex", "meta", "antigravity", "opencode", "mistral"] }, { providers: { set: { grok: false }, known: KNOWN } });
  });

  it("24 · providers: the last one back on is every provider again, the empty list", async () => {
    const seed = await open({ providers: ["claude", "codex", "meta", "antigravity", "opencode", "mistral"] });
    press(setting("orchestra-provider-grok"), byRole("switch", "Chat su Grok"));
    await expectSaved(seed, { providers: [] }, { providers: { set: { grok: true }, known: KNOWN } });
  });

  it("25 · providers: the last one allowed cannot be turned off", async () => {
    await open({ providers: ["codex"] });
    expect(setting("orchestra-provider-codex").find(byRole("switch", "Chat su Codex"))!.props.disabled).toBe(true);
    expect(setting("orchestra-provider-claude").find(byRole("switch", "Chat su Claude"))!.props.disabled).toBe(false);
  });

  it("26 · accountsAllowed: an API key turned on, the others kept", async () => {
    const seed = await open();
    press(setting("orchestra-account-claude:key"), byRole("switch"));
    // Only the account pressed travels; the core keeps the one already saved.
    await expectSaved(seed, { accountsAllowed: { "codex:work": false, "claude:key": true } }, { accountsAllowed: { "claude:key": true } });
  });

  it("27 · accountsAllowed: a subscription turned back on", async () => {
    const seed = await open();
    press(setting("orchestra-account-codex:work"), byRole("switch"));
    await expectSaved(seed, { accountsAllowed: { "codex:work": true } });
  });

  it("28 · accounts: which account a started chat runs on", async () => {
    const seed = await open();
    press(setting("orchestra-accounts"), byRole("radio", "A rotazione"));
    await expectSaved(seed, { accounts: "spread" });
  });

  it("29 · with Orchestra off, everything but the switch and the fork is dimmed and pressable no more", async () => {
    await open({ enabled: false });
    const tree = all(page());
    const controls = tree.filter(
      (el) => (el.props.role === "switch" || el.props.role === "radio" || el.type === "input" || PLACE.test(String(el.props.className))) && el.props["aria-label"] !== "Gli agenti possono avviare chat",
    );
    expect(controls.filter((el) => PLACE.test(String(el.props.className)))).toHaveLength(5);
    const live = controls.filter((el) => !el.props.disabled).map((el) => text(el) || el.props["aria-label"]);
    expect(live).toEqual(["Porta una copia", "Lasciale all'originale"]);
    // The scale's thumb is held too: out of the tab order, said disabled, and its keys save nothing.
    const thumb = thumbOf(tree);
    expect(thumb.props).toMatchObject({ tabIndex: -1, "aria-disabled": true });
    (thumb.props.onKeyDown as (e: unknown) => void)({ key: "End", preventDefault() {}, stopPropagation() {} });
    expect(await saved()).toEqual([]);
  });

  it("30 · a failed save puts back what was saved", async () => {
    const seed = await open();
    client.request = async (r) => {
      if (r.method === "orchestra.settings.patch") throw new Error("synthetic failure");
      return {};
    };
    press(setting("orchestra-on"), byRole("switch", "Gli agenti possono avviare chat"));
    await vi.advanceTimersByTimeAsync(10);
    expect(orchestraSettingsStore(client as never).state.get()).toEqual(seed);
    expect(client.error.get()).toContain("synthetic failure");
  });
});

describe("the search finds every setting of the page", () => {
  it("every Orchestra result has its row, and every row of the page a result", async () => {
    await open();
    const ids = new Set(all(page()).map((el) => el.props["data-setting"] as string | undefined).filter(Boolean));
    const results = SEARCH.filter((e) => e.section === "orchestra").map((e) => e.id);
    for (const id of results) expect(ids, id).toContain(id);
    const own = [...ids].filter((id) => !/^orchestra-(provider|account)-/.test(id!));
    expect(own.sort()).toEqual([...results].sort());
    // Each provider and each account is there too, to be lit by a search for its name.
    for (const p of ["claude", "codex", "grok", "meta", "antigravity", "opencode"]) expect(ids).toContain(`orchestra-provider-${p}`);
    for (const a of ACCOUNTS) expect(ids).toContain(`orchestra-account-${a.id}`);
  });
});
