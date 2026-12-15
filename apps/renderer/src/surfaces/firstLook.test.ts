import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appearanceSchema, CADREGA_THEMES, type Appearance } from "@cadrega/contracts";
import { firstLook, LOOK_KEY, LOOK_WITHIN_MS, LOOKED, rememberedLook, rememberLook } from "./firstLook";

// The grey flash of a new page of the shell (a panel's «Nuova scheda», a chat's Immagini): it painted
// Cadrega's default dark greys (#141414) until its core answered with the person's look. Now it opens
// in the look this Mac's pages last had, or clear over the shell's ground until it has one.

// The palette's repaint of the stylesheets needs a page: here it does nothing.
vi.mock("../chromeTheme", () => ({ applyChromeThemes: () => {} }));

const src = join(__dirname, "..");
/** The person's look: light, dark, or a custom dark palette as black as the recordings' (#050505). */
const look = (change: Partial<Appearance>): Appearance => appearanceSchema.parse(change);
const LIGHT = look({ theme: "light" });
const BLACK = look({ theme: "dark", themes: { ...CADREGA_THEMES, dark: { ...CADREGA_THEMES.dark, surface: "#050505" } } });

/** Storage as the pages share it: a map, or one that refuses everything. */
function kept(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
}
const refusing = {
  getItem: () => {
    throw new Error("refused");
  },
  setItem: () => {
    throw new Error("full");
  },
};

describe("the look remembered for the next page", () => {
  it("comes back whole, light or a custom dark palette", () => {
    for (const value of [LIGHT, BLACK, look({ language: "en" })]) {
      const storage = kept();
      rememberLook(value, storage);
      expect(rememberedLook(storage)).toEqual(value);
    }
    expect(rememberedLook(kept())).toBeNull();
  });

  it("is none when it cannot be read, and never throws", () => {
    expect(rememberedLook(kept({ [LOOK_KEY]: "{not json" }))).toBeNull();
    expect(rememberedLook(kept({ [LOOK_KEY]: JSON.stringify({ theme: "sepia" }) }))).toBeNull();
    expect(rememberedLook(refusing)).toBeNull();
    expect(() => rememberLook(LIGHT, refusing)).not.toThrow();
    expect(rememberedLook(null)).toBeNull();
  });
});

describe("a page's first look (main.tsx, before React mounts)", () => {
  const run = (gated: boolean, storage: ReturnType<typeof kept> | null) => {
    const applied: Appearance[] = [],
      later: Array<{ ms: number; run: () => void }> = [];
    let shown = 0;
    const said = firstLook(gated, (value) => applied.push(value), {
      kept: storage,
      show: () => void shown++,
      later: (fn, ms) => later.push({ run: fn, ms }),
    });
    return { said, applied, later, shown: () => shown };
  };

  it("a page that is not one the shell shows from its first frame shows at once, as before", () => {
    const r = run(false, kept({ [LOOK_KEY]: JSON.stringify(LIGHT) }));
    expect(r.said).toBe("shown");
    expect(r.shown()).toBe(1);
    expect(r.applied).toEqual([]);
  });

  it("a shell page takes the look remembered before it mounts, and shows in it: light never opens dark", () => {
    for (const value of [LIGHT, BLACK]) {
      const r = run(true, kept({ [LOOK_KEY]: JSON.stringify(value) }));
      expect(r.said).toBe("remembered");
      expect(r.applied).toEqual([value]);
      expect(r.shown()).toBe(1);
      expect(r.later).toEqual([]);
    }
  });

  it("with none remembered it stays clear for its core's look, at most a bounded moment", () => {
    const r = run(true, kept());
    expect(r.said).toBe("waiting");
    expect(r.applied).toEqual([]);
    expect(r.shown()).toBe(0);
    expect(r.later.map((l) => l.ms)).toEqual([LOOK_WITHIN_MS]);
    expect(LOOK_WITHIN_MS).toBeLessThanOrEqual(1500);
    r.later[0]!.run();
    expect(r.shown()).toBe(1);
  });
});

describe("the page before its look (index.html)", () => {
  const html = readFileSync(join(src, "..", "index.html"), "utf8");
  it("is clear, its ground and content left to the shell's, until the look's class is on it", () => {
    const rule = html.match(/<style id="cadrega-first-look">([^<]*)<\/style>/)?.[1] ?? "";
    expect(rule).toContain(`html:not(.${LOOKED}),html:not(.${LOOKED}) body{background:transparent!important}`);
    expect(rule).toContain(`html:not(.${LOOKED}) #root{opacity:0}`);
    // In the head, before the page's code: its very first frame is clear.
    expect(html.indexOf("cadrega-first-look")).toBeLessThan(html.indexOf("</head>"));
    expect(html.indexOf("cadrega-first-look")).toBeLessThan(html.indexOf("/src/main.tsx"));
  });

  it("main.tsx gives the look before it mounts, and every page that is not the shell's own shows at once", () => {
    const main = readFileSync(join(src, "main.tsx"), "utf8");
    const call = main.indexOf("firstLook(!!SURFACE && !clear.length && !pip && !pill && !chatOverlay, applyAppearance);");
    expect(call).toBeGreaterThan(0);
    expect(call).toBeLessThan(main.indexOf("createRoot("));
  });
});

describe("the appearance store and the first look", () => {
  /** The page's globals appearance.ts reads: a body whose classes are kept, and the shared storage. */
  function page(storage: ReturnType<typeof kept>) {
    const classes = (set = new Set<string>()) => ({
      add: (c: string) => void set.add(c),
      contains: (c: string) => set.has(c),
      toggle: (c: string, on?: boolean) => void ((on ?? !set.has(c)) ? set.add(c) : set.delete(c)),
      set,
    });
    const body = { classList: classes(), style: { setProperty() {} }, dataset: {} as Record<string, string> },
      root = { classList: classes(), style: {} as Record<string, string> };
    vi.stubGlobal("document", { body, documentElement: root });
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {} }));
    return { body, root };
  }
  /** A core that answers `appearance.get` when told. */
  function core() {
    let answer!: (value: Appearance | null) => void, fail!: (error: Error) => void;
    const asked = new Promise<Appearance | null>((resolve, reject) => ((answer = resolve), (fail = reject)));
    const client = { pushes: { add() {} }, transport: {}, error: { set() {} }, request: () => asked };
    return { client: client as never, answer, fail };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("starts from the look remembered, shows at once, and keeps the core's when it answers", async () => {
    const storage = kept({ [LOOK_KEY]: JSON.stringify(LIGHT) }),
      { body, root } = page(storage);
    const { AppearanceStore } = await import("../appearance");
    const { client, answer } = core();
    const store = new AppearanceStore(client);
    expect(store.state.get().theme).toBe("light");
    const loading = store.load();
    // Its first apply is the remembered light, not Cadrega's default dark.
    expect(body.classList.contains("synara-light")).toBe(true);
    expect(root.classList.contains(LOOKED)).toBe(true);
    answer(BLACK);
    await loading;
    expect(body.classList.contains("synara-light")).toBe(false);
    expect(rememberedLook(storage)).toEqual(BLACK);
  });

  it("with none remembered, stays clear through the default and shows with the core's look", async () => {
    const storage = kept(),
      { body, root } = page(storage);
    const { AppearanceStore } = await import("../appearance");
    const { client, answer } = core();
    const loading = new AppearanceStore(client).load();
    expect(root.classList.contains(LOOKED)).toBe(false);
    expect(storage.map.has(LOOK_KEY)).toBe(false);
    answer(LIGHT);
    await loading;
    expect(body.classList.contains("synara-light")).toBe(true);
    expect(root.classList.contains(LOOKED)).toBe(true);
    expect(rememberedLook(storage)).toEqual(LIGHT);
  });

  it("keeps the preload language and never undoes a change with a late appearance.get", async () => {
    page(kept());
    const { applyLanguagePreference, getLocale } = await import("@cadrega/i18n");
    const { AppearanceStore } = await import("../appearance");
    applyLanguagePreference("en");
    const { client, answer } = core();
    const store = new AppearanceStore(client);
    const loading = store.load();
    expect(getLocale()).toBe("en");
    store.update({ language: "it" });
    answer(look({ language: "en" }));
    await loading;
    expect(getLocale()).toBe("it");
    expect(store.state.get().language).toBe("it");
  });

  it("a core that does not answer leaves the page shown, not unseen", async () => {
    const { root } = page(kept());
    const { AppearanceStore } = await import("../appearance");
    const { client, fail } = core();
    const loading = new AppearanceStore(client).load();
    fail(new Error("gone"));
    await loading;
    expect(root.classList.contains(LOOKED)).toBe(true);
  });

  it("a page of another Computer remembers this window's look the shell gives it", async () => {
    const storage = kept(),
      { root } = page(storage);
    const { applyWindowLook } = await import("../appearance");
    applyWindowLook("light", { language: "en", themes: CADREGA_THEMES });
    expect(rememberedLook(storage)?.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(root.classList.contains(LOOKED)).toBe(true);
    expect(rememberedLook(storage)?.theme).toBe("light");
  });
});
