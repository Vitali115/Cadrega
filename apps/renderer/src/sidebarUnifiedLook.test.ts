import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, Client } from "@cadrega/client";
import { chromeThemeSchema, flatStyle, FUME_STYLE_ID, glassSchema, windowAppearanceSchema, type Appearance, type StyleDoc } from "@cadrega/contracts";
import type { UnifiedBridge, UnifiedEmbeddedBridge, UnifiedSnapshot } from "../../../packages/contracts/src/unified-window";

/**
 * Wave 10.1, each device keeps its own look in the one window (Windows and Linux): the host says
 * its theme, palette and style to the Computers' pages it shows (`setLook`, deduplicated, once a
 * frame at most, again when a view comes ready); an embedded page paints itself with them alone
 * (`onLook` → surfaces/windowLook.ts `thisWindowLook`), and from it nothing of the look is asked of
 * or written to its own Computer's core. Its header keeps clear of the system's controls.
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});

import { AppearanceStore, DEFAULT_APPEARANCE } from "./appearance";
import { StyleStore } from "./styles/store";
import { embeddedChromeClasses, followEmbeddedLook, followHostLook, lookRound, LookSender, windowAppearanceOf, type LookEnv, type LookSource, type UnifiedLook } from "./unifiedWindow";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const desktop = (value: unknown) => ((globalThis as any).window.cadregaDesktop = value);
afterEach(() => {
  desktop(undefined);
  vi.useRealTimers();
});

/** A source as a `Cell`, counting who follows it. */
function source<T>(value: T) {
  const cell = new Cell<T>(value);
  let following = 0;
  const src: LookSource<T> & { cell: Cell<T>; following(): number } = {
    cell,
    get: cell.get,
    subscribe: (fn) => {
      following++;
      const off = cell.subscribe(fn);
      return () => {
        following--;
        off();
      };
    },
    following: () => following,
  };
  return src;
}
/** Frames run by hand. */
function frames(): LookEnv & { run(): void; pending(): number } {
  const queue = new Map<number, () => void>();
  let next = 0;
  return {
    frame: (cb) => (queue.set(++next, cb), next),
    cancelFrame: (id) => void queue.delete(id),
    run: () => {
      const now = [...queue.values()];
      queue.clear();
      for (const cb of now) cb();
    },
    pending: () => queue.size,
  };
}
const hostBridge = (setLook?: (look: UnifiedLook) => void) => ({ ...(setLook ? { setLook } : {}) }) as unknown as UnifiedBridge;

describe("what of Settings › Appearance crosses: the keys of windowAppearanceSchema alone", () => {
  it("picks glass, font, palette and icons, each object with its own keys only; the main process's strict read takes it", () => {
    const loose = {
      ...DEFAULT_APPEARANCE,
      theme: "system",
      sidebar: { enabled: true, intensity: 70, extra: 1 },
      themes: { dark: { ...DEFAULT_APPEARANCE.themes.dark, accent: "#ff0055", note: "x" }, light: DEFAULT_APPEARANCE.themes.light },
    } as unknown as Appearance;
    const said = windowAppearanceOf(loose);
    expect(Object.keys(said).sort()).toEqual(Object.keys(windowAppearanceSchema.shape).sort());
    for (const region of ["sidebar", "center", "panels", "menus"] as const) expect(Object.keys(said[region]!).sort()).toEqual(Object.keys(glassSchema.shape).sort());
    for (const mode of ["dark", "light"] as const) expect(Object.keys(said.themes![mode]!).sort()).toEqual(Object.keys(chromeThemeSchema.shape).sort());
    expect(said.sidebar).toEqual({ enabled: true, intensity: 70 });
    expect(said.themes!.dark!.accent).toBe("#ff0055");
    expect(said).not.toHaveProperty("theme");
    expect(windowAppearanceSchema.strict().safeParse(said).success).toBe(true);
  });
});

describe("the host says its look", () => {
  const sources = () => ({ theme: source<"light" | "dark">("dark"), appearance: source<Appearance>(DEFAULT_APPEARANCE), style: source<StyleDoc>(flatStyle()) });
  it("at once, then once a frame at most, never twice the same; stopping lets every source go", () => {
    const said: UnifiedLook[] = [];
    const src = sources(),
      env = frames();
    const stop = followHostLook(hostBridge((look) => said.push(look)), src, env);
    expect(said).toEqual([{ theme: "dark", appearance: windowAppearanceOf(DEFAULT_APPEARANCE), style: flatStyle() }]);
    expect(Object.keys(said[0]!)).toEqual(["theme", "appearance", "style"]);
    // Two changes in one frame: one message.
    src.theme.cell.set("light");
    src.appearance.cell.set({ ...DEFAULT_APPEARANCE, font: "system" });
    expect(said).toHaveLength(1);
    expect(env.pending()).toBe(1);
    env.run();
    expect(said).toHaveLength(2);
    expect(said[1]).toMatchObject({ theme: "light", appearance: { font: "system" } });
    // An equal copy changes nothing said.
    src.appearance.cell.set({ ...DEFAULT_APPEARANCE, font: "system" });
    env.run();
    expect(said).toHaveLength(2);
    // The style being edited is said too.
    const edited = { ...flatStyle(), id: "mio", name: "Mio" } as StyleDoc;
    src.style.cell.set(edited);
    env.run();
    expect(said[2]!.style).toBe(edited);
    src.theme.cell.set("dark");
    expect(env.pending()).toBe(1);
    stop();
    expect(env.pending()).toBe(0);
    expect([src.theme.following(), src.appearance.following(), src.style.following()]).toEqual([0, 0, 0]);
    src.theme.cell.set("light");
    env.run();
    expect(said).toHaveLength(3);
  });
  it("nothing, and nothing followed, where the bridge has no setLook (a build before the word)", () => {
    const src = sources();
    const stop = followHostLook(hostBridge(), src, frames());
    expect([src.theme.following(), src.appearance.following(), src.style.following()]).toEqual([0, 0, 0]);
    expect(stop).not.toThrow();
  });
  it("LookSender alone: by value, not by object", () => {
    const sent: UnifiedLook[] = [];
    const sender = new LookSender((look) => sent.push(look));
    sender.say({ theme: "dark", style: null });
    sender.say({ theme: "dark", style: null });
    sender.say({ theme: "light", style: null });
    expect(sent.map((l) => l.theme)).toEqual(["dark", "light"]);
  });
  it("again from the start when the one window comes on and each time a Computer's view comes ready", () => {
    const snap = (states: Array<"closed" | "starting" | "ready" | "error">, enabled = true) =>
      ({ enabled, active: { kind: "here" }, overlayHidden: false, computers: states.map((viewState, i) => ({ pin: String(i).repeat(43), viewState })) }) as unknown as UnifiedSnapshot;
    expect(lookRound(null)).toBeNull();
    expect(lookRound(snap(["ready"], false))).toBeNull();
    expect(lookRound(snap([]))).toBe("");
    expect(lookRound(snap(["starting", "closed"]))).toBe("");
    expect(lookRound(snap(["ready", "starting"]))).toBe("0".repeat(43));
    expect(lookRound(snap(["ready", "ready"]))).toBe(`${"0".repeat(43)} ${"1".repeat(43)}`);
    const app = read("./App.tsx");
    expect(app).toMatch(/const round = lookRound\(unified\);\s+useEffect\(\(\) => \{\s+const bridge = unifiedBridge\(\);\s+if \(round === null \|\| !bridge\) return;/);
    expect(app).toMatch(/return followHostLook\(bridge, \{ theme: appearance\.theme, appearance: appearance\.state, style: style\.active \}\);\s+\}, \[client, round\]\);/);
  });
});

describe("an embedded Computer's page takes the host's look", () => {
  const embedded = () => {
    let listener: ((look: unknown) => void) | undefined;
    const stopped = vi.fn();
    const bridge = {
      onLook: (cb: (look: unknown) => void) => {
        listener = cb;
        return stopped;
      },
    } as unknown as UnifiedEmbeddedBridge;
    return { bridge, say: (look: unknown) => listener?.(look), stopped, listening: () => !!listener };
  };
  it("each look as it comes, light or dark only; stopping lets it go", () => {
    const page = embedded();
    const applied: UnifiedLook[] = [];
    const stop = followEmbeddedLook((look) => applied.push(look), page.bridge);
    expect(page.listening()).toBe(true);
    const appearance = windowAppearanceOf(DEFAULT_APPEARANCE);
    page.say({ theme: "light", appearance, style: flatStyle() });
    page.say({ theme: "system" });
    page.say(null);
    page.say({ theme: "dark" });
    expect(applied).toEqual([
      { theme: "light", appearance, style: flatStyle() },
      { theme: "dark", appearance: null, style: null },
    ]);
    stop();
    expect(page.stopped).toHaveBeenCalledOnce();
  });
  it("nothing without the bridge's word (a build before it) or without a bridge", () => {
    const apply = vi.fn();
    expect(() => followEmbeddedLook(apply, {} as UnifiedEmbeddedBridge)()).not.toThrow();
    expect(() => followEmbeddedLook(apply, undefined)()).not.toThrow();
    expect(apply).not.toHaveBeenCalled();
  });
  it("App.tsx puts it on the page with thisWindowLook, theme, style and palette, only in an embedded page", () => {
    const app = read("./App.tsx");
    expect(app).toMatch(/useEffect\(\(\) => \(embedded \? followEmbeddedLook\(\(look\) => thisWindowLook\(look\.theme, look\.style, look\.appearance\)\) : undefined\), \[embedded\]\);/);
    expect(app).toContain('import { thisWindowLook } from "./surfaces/windowLook";');
  });
});

describe("from an embedded page, nothing of the look is asked of or written to its Computer's core", () => {
  const client = () => {
    const request = vi.fn(async () => null);
    return { client: new Client({ request, subscribe: () => () => {} } as any), request };
  };
  it("its appearance store neither applies nor saves a change (a save would put this Mac's remembered look there)", () => {
    vi.useFakeTimers();
    desktop({ inWindow: true, embeddedComputer: {} });
    const { client: c, request } = client();
    const store = new AppearanceStore(c);
    const before = store.state.get();
    store.update({ font: "system", planPlacement: "panel" } as Partial<Appearance>);
    vi.advanceTimersByTime(1000);
    expect(store.state.get()).toBe(before);
    expect(request).not.toHaveBeenCalled();
    expect(c.pushes.size).toBe(0);
  });
  it("its style store asks nothing, puts nothing and writes nothing, and hears no push; this Mac's pages as before", async () => {
    desktop({ inWindow: true, embeddedComputer: {} });
    const hosted = client();
    const store = new StyleStore(hosted.client);
    store.load();
    await store.refresh();
    store.hold({ ...flatStyle(), id: "mio" } as StyleDoc);
    store.release();
    await store.activate("fume");
    await store.setBotLight(true);
    expect(hosted.request).not.toHaveBeenCalled();
    expect(hosted.client.pushes.size).toBe(0);
    expect(store.activeId.get()).toBe(FUME_STYLE_ID);
    expect(store.botLight.get()).toBe(false);
    desktop(undefined);
    const own = client();
    const mine = new StyleStore(own.client);
    expect(own.client.pushes.size).toBe(1);
    await mine.activate("fume");
    expect(own.request).toHaveBeenCalledWith({ method: "style.activate", id: "fume" });
  });
});

describe("its header keeps clear of the system's controls over the window's top right", () => {
  it("on Windows and Linux with the overlay; not on macOS, nor with the system's own frame", () => {
    const overlay = ["window-controls-overlay", "embedded-under-controls"];
    expect(embeddedChromeClasses(undefined)).toEqual([]);
    expect(embeddedChromeClasses({})).toEqual([]);
    expect(embeddedChromeClasses({ platform: "darwin" })).toEqual([]);
    expect(embeddedChromeClasses({ platform: "win32" })).toEqual(overlay);
    expect(embeddedChromeClasses({ platform: "linux" })).toEqual(overlay);
    expect(embeddedChromeClasses({ platform: "linux", windowControls: "native" })).toEqual([]);
    expect(embeddedChromeClasses({ platform: "win32", windowControls: "overlay" })).toEqual(overlay);
  });
  it("three caption buttons of room, through the rules every header of the overlay already follows", () => {
    const css = read("./runtime.css");
    expect(css).toMatch(/html\.window-controls-overlay\.embedded-under-controls \{\s+\/\*[^]*?\*\/\s+--window-controls-right: 138px;\s+\}/);
    expect(css).toMatch(/html\.window-controls-overlay #shell:not\(:has\(#tools-panel\.is-open\)\) \.pane-header \{\s+padding-right: calc\(12px \+ var\(--window-controls-right\)\);/);
    expect(css).toMatch(/html\.window-controls-overlay #tools-panel\.is-open \.tools-header \{\s+padding-right: calc\(9px \+ var\(--window-controls-right\)\);/);
    const app = read("./App.tsx");
    expect(app).toMatch(/const chrome = embeddedChromeClasses\(window\.cadregaDesktop\);\s+if \(chrome\.length\) document\.documentElement\.classList\.add\(\.\.\.chrome\);/);
  });
});
