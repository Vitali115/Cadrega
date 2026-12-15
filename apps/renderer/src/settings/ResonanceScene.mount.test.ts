// ResonanceScene.tsx on the page, its effects run by hand (the engine itself is
// ResonanceScene.test.ts's): the still picture stays where the scene cannot be made and gives way
// where it can, nothing is drawn over the scene but the pill, the change is played only when it
// was asked as the scene came, the way back to Max is asked once and said once (at once where
// there is no scene to see go), and leaving the page gives the engine back.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Fake = { host: unknown; stage: unknown; options: { entrance: boolean; still?: boolean; label: string; onLost?(): void }; calls: string[]; left: (() => void) | null };
const h = vi.hoisted(() => ({
  at: 0,
  slots: [] as { value?: unknown; current?: unknown; deps?: unknown[]; cleanup?: (() => void) | void }[],
  pending: [] as (() => void)[],
  engines: [] as Fake[],
  webgl: true,
  reduced: false,
}));
vi.mock("react", async () => {
  const effect = (fn: () => (() => void) | void, deps?: unknown[]) => {
    const i = h.at++,
      old = h.slots[i];
    if (!old || !deps || deps.some((d, j) => !Object.is(d, old.deps?.[j])))
      h.pending.push(() => {
        old?.cleanup?.();
        h.slots[i] = { deps, cleanup: fn() };
      });
  };
  return {
    ...(await vi.importActual<Record<string, unknown>>("react")),
    // The language of the moment (i18n.ts `useT`), read once: no store to subscribe to here.
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    useMemo: (fn: () => unknown) => fn(),
    useEffect: effect,
    useLayoutEffect: effect,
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
  };
});
vi.mock("../ui", () => ({ Icon: () => null }));
vi.mock("../CxMenu", () => ({ CxMenu: () => null }));
vi.mock("./resonanceEngine", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("./resonanceEngine")),
  createResonance: (host: unknown, stage: unknown, options: Fake["options"]) => {
    if (!h.webgl) return null;
    const engine: Fake & Record<string, unknown> = {
      host,
      stage,
      options,
      calls: [],
      left: null,
      // Back to Max: its word kept, said when the test says the engine is there.
      exit: (onDone?: () => void) => {
        engine.calls.push("exit");
        engine.left = onDone ?? null;
      },
      cancelExit: () => {
        engine.calls.push("cancel exit");
        engine.left = null;
      },
      setStill: (still: boolean) => engine.calls.push(`still ${still}`),
      setShown: (shown: boolean) => engine.calls.push(`shown ${shown}`),
      dispose: () => engine.calls.push("dispose"),
    };
    h.engines.push(engine);
    return engine;
  },
}));

import { surfaceContext } from "../surfaces/context";
import { ResonanceScene, ResonanceStill } from "./ResonanceScene";

type El = { type: unknown; props: Record<string, unknown> & { children?: unknown; ref?: { current: unknown } } };
const all = (node: unknown): El[] => {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(all);
  const el = node as El;
  // The controls' own components are drawn, to reach their buttons; the still is left whole.
  if (typeof el.type === "function" && el.type !== ResonanceStill) return all((el.type as (p: unknown) => unknown)(el.props));
  return [el, ...all(el.props?.children)];
};
/** The scene drawn, its two elements given, its effects run, and drawn again as React would after them. */
function render(props: Parameters<typeof ResonanceScene>[0] = {}) {
  const draw = () => {
    h.at = 0;
    return all(ResonanceScene(props));
  };
  for (const el of draw()) if (el.props.ref && !el.props.ref.current) el.props.ref.current = { className: el.props.className };
  while (h.pending.length) h.pending.shift()!();
  draw();
  while (h.pending.length) h.pending.shift()!();
  return draw();
}
const leave = () => {
  for (const slot of h.slots) slot?.cleanup?.();
  h.slots = [];
};
const buttons = (els: El[]) => els.filter((el) => el.type === "button" || el.props.role === "button" || el.props.role === "group").map((el) => String(el.props["aria-label"]));
const still = (els: El[]) => els.some((el) => el.type === ResonanceStill);
/** What is over the scene: every element but the stage, its host, the still and the pill. */
const over = (els: El[]) => els.filter((el) => !["rs-stage", "rs-host", "st-state-pill"].includes(String(el.props.className)) && el.type !== ResonanceStill && el.type !== "span");
const engineCalls = (engine: Fake) => engine.calls.filter((c) => !c.startsWith("shown") && !c.startsWith("still"));

beforeEach(() => {
  h.at = 0;
  h.slots = [];
  h.pending = [];
  h.engines = [];
  h.webgl = true;
  h.reduced = false;
  surfaceContext.set({});
  vi.stubGlobal("matchMedia", () => ({ matches: h.reduced }));
});
afterEach(() => {
  leave();
  vi.unstubAllGlobals();
});

it("keeps the still picture and offers nothing where the scene cannot be made, and throws nothing", () => {
  h.webgl = false;
  const els = render({ entrance: true });
  expect(h.engines).toHaveLength(0);
  expect(still(els)).toBe(true);
  expect(buttons(els)).toEqual([]);
  expect(els[0]!.props).toMatchObject({ className: "rs-stage", "data-live": undefined });
  expect(() => leave()).not.toThrow();
});

it("gives the stage to the scene where it can be made, frameless: no still under it, nothing over it but the pill", () => {
  const pill = { type: "div", props: { className: "st-state-pill", children: { type: "span", props: { children: "Senza limiti" } } } };
  const els = render({ pill: pill as never });
  expect(h.engines).toHaveLength(1);
  const engine = h.engines[0]!;
  // On the page's own elements, opened already open, with the canvas's words.
  expect([(engine.host as { className: string }).className, (engine.stage as { className: string }).className]).toEqual(["rs-host", "rs-stage"]);
  expect(engine.options).toMatchObject({ entrance: false, still: false, label: "Le perle della costellazione si scambiano luce passando dal centro. Trascina per ruotare la scena." });
  expect(still(els)).toBe(false);
  expect(els[0]!.props["data-live"]).toBe(true);
  // No name, no looks, no «Rivedi», no pause: the stage holds the canvas's host and the pill, nothing else.
  expect(buttons(els)).toEqual([]);
  expect(over(els)).toEqual([]);
  expect(els.map((el) => el.props.className).filter(Boolean)).toEqual(["rs-stage", "rs-host", "st-state-pill"]);
  for (const el of els) expect(String(el.props.className ?? "")).not.toMatch(/rs-(top|title|camera|controls|button|glyph)|oc-replay/);
  // Nothing is asked of the engine but to show itself and hold or not.
  expect(engineCalls(engine)).toEqual([]);
  expect(h.engines).toHaveLength(1);
});

it("plays the change only when it was asked as the scene came, never because a later render says so", () => {
  render({ entrance: true });
  expect(h.engines[0]!.options.entrance).toBe(true);
  render({ entrance: false });
  render({ entrance: true });
  expect(h.engines).toHaveLength(1);
  leave();
  h.engines = [];
  render({ entrance: false });
  render({ entrance: true });
  expect(h.engines.map((e) => e.options.entrance)).toEqual([false]);
});

it("offers nothing over the scene with reduced motion either", () => {
  h.reduced = true;
  const els = render();
  expect(buttons(els)).toEqual([]);
  expect(over(els)).toEqual([]);
});

it("is held and dimmed while Orchestra is off, and let go when it is on again", () => {
  const els = render({ off: true });
  const engine = h.engines[0]!;
  expect(engine.options.still).toBe(true);
  expect(els[0]!.props["data-off"]).toBe(true);
  expect(buttons(els)).toEqual([]);
  expect(engine.calls.filter((c) => c.startsWith("still"))).toEqual(["still true"]);
  expect(render({ off: false })[0]!.props["data-off"]).toBeUndefined();
  expect(engine.calls.filter((c) => c.startsWith("still"))).toEqual(["still true", "still false"]);
});

it("stops when the native shell parks its surface, and goes on when it is shown again", () => {
  surfaceContext.set({ visible: false });
  render();
  const engine = h.engines[0]!;
  expect(engine.calls.filter((c) => c.startsWith("shown"))).toEqual(["shown false"]);
  surfaceContext.set({ visible: true });
  surfaceContext.set({});
  surfaceContext.set({ visible: false });
  expect(engine.calls.filter((c) => c.startsWith("shown"))).toEqual(["shown false", "shown true", "shown true", "shown false"]);
  // Gone from the page: it no longer listens to the shell.
  leave();
  surfaceContext.set({ visible: true });
  expect(engine.calls.filter((c) => c.startsWith("shown"))).toHaveLength(4);
});

it("gives the still back when the graphics context is lost, and the engine is let go once", () => {
  render();
  const engine = h.engines[0]!;
  engine.options.onLost!();
  const els = render();
  expect(still(els)).toBe(true);
  expect(buttons(els)).toEqual([]);
  expect(els[0]!.props["data-live"]).toBeUndefined();
  expect(engine.calls.filter((c) => c === "dispose")).toHaveLength(1);
  // A control pressed in the frame between does nothing and throws nothing.
  expect(h.engines).toHaveLength(1);
});

it("leaving the page gives the engine back", () => {
  render({ entrance: true });
  const engine = h.engines[0]!;
  expect(engine.calls).not.toContain("dispose");
  leave();
  expect(engine.calls.at(-1)).toBe("dispose");
  expect(engine.calls.filter((c) => c === "dispose")).toHaveLength(1);
});

it("sends the scene back to Max once, says the page's latest word when it is there, and asks nothing while it is not leaving", () => {
  render();
  const engine = h.engines[0]!;
  // Not leaving: nothing is asked, not even to stay.
  expect(engineCalls(engine)).toEqual([]);
  const first = vi.fn(),
    latest = vi.fn();
  const els = render({ exiting: true, onExitDone: first });
  expect(els[0]!.props["data-exiting"]).toBe(true);
  expect(engineCalls(engine)).toEqual(["exit"]);
  // Drawn again on the way, with a new word: still one way back.
  render({ exiting: true, onExitDone: latest });
  expect(engineCalls(engine)).toEqual(["exit"]);
  expect(first).not.toHaveBeenCalled();
  // On Max: the page's latest word, once.
  engine.left!();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  expect(h.engines).toHaveLength(1);
});

it("called back before it is on Max: the scene opens again where it is, nothing is said, and it can be sent back again", () => {
  render();
  const engine = h.engines[0]!;
  const done = vi.fn();
  render({ exiting: true, onExitDone: done });
  const els = render({ exiting: false, onExitDone: done });
  expect(els[0]!.props["data-exiting"]).toBeUndefined();
  expect(engineCalls(engine)).toEqual(["exit", "cancel exit"]);
  expect(engine.left).toBeNull();
  // Not leaving any more: called back again, nothing is asked twice.
  render({ exiting: false, onExitDone: done });
  expect(engineCalls(engine)).toEqual(["exit", "cancel exit"]);
  render({ exiting: true, onExitDone: done });
  expect(engineCalls(engine)).toEqual(["exit", "cancel exit", "exit"]);
  engine.left!();
  expect(done).toHaveBeenCalledTimes(1);
  // The same scene all along: it was never made again.
  expect(h.engines).toHaveLength(1);
});

it("with no scene to see go, says it is on Max at once: no WebGL 2, or the context lost on the way", () => {
  h.webgl = false;
  const done = vi.fn();
  const els = render({ exiting: true, onExitDone: done });
  expect(still(els)).toBe(true);
  expect(done).toHaveBeenCalledTimes(1);
  // Drawn again on the way: not said twice.
  render({ exiting: true, onExitDone: done });
  expect(done).toHaveBeenCalledTimes(1);
  leave();
  // A context lost on the way: the still again, and the word said once, by the page, not by the engine let go.
  h.webgl = true;
  const lost = vi.fn();
  render({ exiting: true, onExitDone: lost });
  const engine = h.engines.at(-1)!;
  expect(engineCalls(engine)).toEqual(["exit"]);
  expect(lost).not.toHaveBeenCalled();
  engine.options.onLost!();
  expect(still(render({ exiting: true, onExitDone: lost }))).toBe(true);
  expect(lost).toHaveBeenCalledTimes(1);
  expect(engine.calls.filter((c) => c === "dispose")).toHaveLength(1);
});

it("held still on the way (Orchestra turned off): the engine is told, and is then on Max at once by itself", () => {
  render();
  const engine = h.engines[0]!;
  render({ exiting: true, onExitDone: () => {} });
  render({ exiting: true, off: true, onExitDone: () => {} });
  expect(engine.calls.filter((c) => c === "exit" || c.startsWith("still"))).toEqual(["still false", "exit", "still true"]);
});

// ── The scene's colours, worn outside its stage (the banner's words, switch and dock) ──
it("hands the scene's colours to the element that wears them outside the stage, as the engine says them, and takes them back on leaving", () => {
  type Style = { getPropertyValue(n: string): string; setProperty(n: string, v: string): void; removeProperty(n: string): void; all(): Record<string, string> };
  const style = (init: Record<string, string> = {}): Style => {
    const map = new Map(Object.entries(init));
    return { getPropertyValue: (n) => map.get(n) ?? "", setProperty: (n, v) => void map.set(n, v), removeProperty: (n) => void map.delete(n), all: () => Object.fromEntries(map) };
  };
  const watchers: { fn: () => void; target?: unknown; options?: unknown; off?: boolean }[] = [];
  vi.stubGlobal(
    "MutationObserver",
    class {
      target?: unknown;
      options?: unknown;
      off?: boolean;
      constructor(public fn: () => void) {
        watchers.push(this);
      }
      observe(target: unknown, options: unknown) {
        this.target = target;
        this.options = options;
      }
      disconnect() {
        this.off = true;
      }
    },
  );
  const worn = { style: style({ "--st-hero-h": "344px" }) };
  const props = { tint: () => worn as unknown as HTMLElement };
  // The stage as the engine left it after its first frame: two colours said.
  h.at = 0;
  const stage = all(ResonanceScene(props)).find((el) => el.props.className === "rs-stage")!;
  const box = { className: "rs-stage", style: style({ "--rs-ink": "rgba(20,20,20,1)", "--rs-pill": "rgba(250,250,250,0.79)", width: "10px" }) };
  stage.props.ref!.current = box;
  // That first drawing only gave the stage its element: its effects are run by `render`.
  h.pending = [];
  render(props);
  // Worn at once, and only the scene's colours; what the element had is left.
  expect(worn.style.all()).toEqual({ "--st-hero-h": "344px", "--rs-ink": "rgba(20,20,20,1)", "--rs-pill": "rgba(250,250,250,0.79)" });
  expect(watchers).toHaveLength(1);
  expect(watchers[0]).toMatchObject({ target: box, options: { attributes: true, attributeFilter: ["style"] } });
  // The scene darkens: each colour the engine says is worn, one it takes back is taken off.
  box.style.setProperty("--rs-ink", "rgba(252,252,255,1)");
  box.style.setProperty("--rs-line", "rgba(252,252,255,0.14)");
  box.style.removeProperty("--rs-pill");
  watchers[0]!.fn();
  expect(worn.style.all()).toEqual({ "--st-hero-h": "344px", "--rs-ink": "rgba(252,252,255,1)", "--rs-line": "rgba(252,252,255,0.14)" });
  // Drawn again: the same watcher, not another.
  render(props);
  expect(watchers).toHaveLength(1);
  // Leaving the page: nothing is watched and nothing of the scene is left on the element.
  leave();
  expect(watchers[0]!.off).toBe(true);
  expect(worn.style.all()).toEqual({ "--st-hero-h": "344px" });
  expect(engineCalls(h.engines[0]!)).toEqual(["dispose"]);
});
it("with nothing named to wear them, the colours stay on the stage and nothing is watched", () => {
  const watchers: unknown[] = [];
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor() {
        watchers.push(this);
      }
      observe() {}
      disconnect() {}
    },
  );
  render();
  render({ tint: () => null });
  expect(watchers).toEqual([]);
  leave();
});
