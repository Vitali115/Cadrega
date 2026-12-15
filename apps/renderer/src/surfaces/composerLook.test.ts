import { afterEach, expect, it, vi } from "vitest";
import { certifiedStyle, flatStyle, styleSheet, type StyleDoc } from "@cadrega/contracts";

// The composer page's look (composerLook.ts). Another Computer's page takes THIS window's theme over
// Cadrega's own appearance and reads nothing of that Computer's appearance or style (its core is the
// page's client); this Mac's pages are exactly as before (hooks.ts `useSurfaceLook`). React's effect
// runs at once here, and the page's client is a stand-in that fails the test if anything touches it.
const applied: Array<{ theme: string; themes?: unknown; font?: string }> = [];
const sheets: unknown[] = [];
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (effect: () => unknown) => void effect() }));
// The window's look goes through the one authority (appearance.ts `applyWindowLook`): what it applies.
vi.mock("../appearance", async (original) => {
  const actual = await original<typeof import("../appearance")>();
  return {
    ...actual,
    applyWindowLook: (theme: string | undefined, look?: Parameters<typeof actual.windowAppearance>[1]) => {
      const value = actual.windowAppearance(theme, look);
      applied.push(value);
      return value.theme as "light" | "dark";
    },
    appearanceStore: () => {
      throw new Error("an appearance store was read");
    },
  };
});
vi.mock("../visual/visualGate", () => ({ visualGate: { setTheme: (sheet: unknown) => void sheets.push(sheet) } }));
// This Mac's pages' hook (hooks.ts `useSurfaceLook`, which reads a core's appearance and style): a stand-in that says when it is used.
const surfaceLook: unknown[] = [];
vi.mock("./hooks", () => ({ useSurfaceLook: (...args: unknown[]) => void surfaceLook.push(args) }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  applied.length = 0;
  sheets.length = 0;
  surfaceLook.length = 0;
});
/** The page's head as the style's element lives in it (styles/store.ts): what is there, by id. */
const head: Array<{ id: string; textContent: string; remove(): void }> = [];
function element(id = "", textContent = "") {
  const made = { id, textContent, remove: () => void head.splice(head.indexOf(made), 1) };
  return made;
}
const styleElement = () => head.filter((e) => e.id === "cadrega-style");
/** The page's globals a renderer module reads as it loads. */
function pageGlobals(desktop: Record<string, unknown>, served?: string) {
  head.length = 0;
  if (served) head.push(element("cadrega-style", served));
  vi.stubGlobal("document", {
    getElementById: (id: string) => head.find((e) => e.id === id) ?? null,
    createElement: () => element(),
    head: { append: (e: ReturnType<typeof element>) => void head.push(e) },
  });
  vi.stubGlobal("window", { cadregaDesktop: desktop });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
}
/** A client every use of which is a failure: the look of another Computer's page must not read it. */
const untouchable = new Proxy({}, { get: (_target, name) => { throw new Error(`the page's client was read: ${String(name)}`); } }) as never;

it("another Computer's page: this window's theme over Cadrega's own appearance, the mini's appearance and style never read", async () => {
  pageGlobals({ inWindow: true, computer: "Studio" });
  const { useComposerLook } = await import("./composerLook");
  const { useSurfaceLook } = await import("./hooks");
  const { DEFAULT_APPEARANCE } = await import("../appearance");
  expect(useComposerLook).not.toBe(useSurfaceLook);
  useComposerLook(untouchable, true, "light");
  expect(applied).toEqual([{ ...DEFAULT_APPEARANCE, theme: "light" }]);
  expect(sheets).toHaveLength(1);
  useComposerLook(untouchable, true, "dark");
  expect(applied.at(-1)).toEqual({ ...DEFAULT_APPEARANCE, theme: "dark" });
  // No theme said yet: Cadrega's own.
  useComposerLook(untouchable, true, undefined);
  expect(applied.at(-1)?.theme).toBe(DEFAULT_APPEARANCE.theme);
  expect(surfaceLook, "the hook that reads a core's appearance and style is never used").toEqual([]);
});

it("this Mac's pages: the look is this Mac's core's, the same hook as before", async () => {
  pageGlobals({ inWindow: false });
  const { useComposerLook } = await import("./composerLook");
  const { useSurfaceLook } = await import("./hooks");
  expect(useComposerLook).toBe(useSurfaceLook);
  const client = {} as never;
  useComposerLook(client, true, "light");
  expect(surfaceLook).toEqual([[client, true, "light"]]);
  expect(applied, "nothing of the other page's look").toEqual([]);
});

const fume = certifiedStyle("fume")!;

it("another Computer's page: this window's style (Fumé) on the page's style element, Flat taking it away; no store read", async () => {
  pageGlobals({ inWindow: true, computer: "Studio" });
  const { useComposerLook } = await import("./composerLook");
  useComposerLook(untouchable, true, "dark", fume);
  expect(styleElement().map((e) => e.textContent)).toEqual([styleSheet(fume)]);
  // The Riepilogo's card reads the sheet's material (activity-panel.css `--act-bg-base`), the composer its panel's.
  expect(styleSheet(fume)).toContain("--act-bg-base");
  expect(styleSheet(fume)).toContain("--s-panel-bg");
  // A custom style of this Mac's, changed in Settings › Stili: the new sheet replaces the old.
  const custom: StyleDoc = { ...fume, id: "custom-notte", name: "Notte", kind: "custom", basedOn: "fume", revision: 2, materials: { ...fume.materials, page: { ...fume.materials.page, fill: { top: "#050505" } } } };
  useComposerLook(untouchable, true, "dark", custom);
  expect(styleElement().map((e) => e.textContent)).toEqual([styleSheet(custom)]);
  // Its chat's ground, which the composer page's footers and the timeline's band read (`--bg`, `--s-page-solid`).
  expect(styleElement()[0]!.textContent).toContain("--bg:#050505");
  expect(styleElement()[0]!.textContent).toContain("--s-page-solid:#050505");
  // Back to Flat (null): no element, the stylesheets' own values.
  useComposerLook(untouchable, true, "dark", null);
  expect(styleElement()).toEqual([]);
  expect(styleSheet(flatStyle())).toBe("");
  expect(surfaceLook).toEqual([]);
});

it("another Computer's page served with that Computer's own style: taken away even when this shell says none", async () => {
  // The page's HTML comes from the other Computer's core, which writes ITS style in it (server.ts).
  const theirs = ":root{--s-page-solid:#ff0000}";
  pageGlobals({ inWindow: true, computer: "Studio" }, theirs);
  const { useComposerLook } = await import("./composerLook");
  // A shell older than the word says no style: Flat, not theirs.
  useComposerLook(untouchable, true, "dark", undefined);
  expect(styleElement()).toEqual([]);
  useComposerLook(untouchable, true, "light", fume);
  expect(styleElement().map((e) => e.textContent)).toEqual([styleSheet(fume)]);
  expect(applied.at(-1)?.theme).toBe("light");
});

it("the tabs' and the Riepilogo's look (useWindowLook) is the composer's: theme, style and visual palette, no client", async () => {
  pageGlobals({ inWindow: true, computer: "Studio" });
  const { useWindowLook } = await import("./computerPage");
  const { thisWindowLook } = await import("./composerLook");
  const windowLook = await import("./windowLook");
  expect(thisWindowLook).toBe(windowLook.thisWindowLook);
  useWindowLook("light", fume);
  expect(applied.at(-1)?.theme).toBe("light");
  expect(styleElement().map((e) => e.textContent)).toEqual([styleSheet(fume)]);
  expect(sheets).toHaveLength(1);
  useWindowLook("dark", null);
  expect(applied.at(-1)?.theme).toBe("dark");
  expect(styleElement()).toEqual([]);
  expect(sheets).toHaveLength(2);
});

it("this Mac's composer page ignores the context's style: its core's, through its store, as before", async () => {
  pageGlobals({ inWindow: false });
  const { useComposerLook } = await import("./composerLook");
  const client = {} as never;
  useComposerLook(client, true, "dark", fume);
  // The same hook as before (hooks.ts `useSurfaceLook`, which takes no style): the context's is not put.
  expect(useComposerLook).toBe((await import("./hooks")).useSurfaceLook);
  expect(surfaceLook).toHaveLength(1);
  expect(styleElement()).toEqual([]);
});

it("another Computer's page: this window's palette and font on the page and on its visual blocks, the mini's never read", async () => {
  pageGlobals({ inWindow: true, computer: "Studio" });
  const { useComposerLook } = await import("./composerLook");
  const { useWindowLook } = await import("./computerPage");
  const { DEFAULT_APPEARANCE } = await import("../appearance");
  // This Mac's dark palette, set by hand in Settings › Appearance › Theme: a custom ground.
  const notte = { preset: "custom", accent: "#339cff", surface: "#0d0d0d", ink: "#dedede", contrast: 50 };
  useComposerLook(untouchable, true, "dark", fume, { themes: { dark: notte }, font: "system" });
  expect(applied.at(-1)?.themes).toEqual({ ...DEFAULT_APPEARANCE.themes, dark: notte });
  expect(applied.at(-1)?.font).toBe("system");
  // The visual blocks' palette (widgets, canvases) from the same appearance: its ground is this Mac's.
  expect(String(sheets.at(-1))).toContain("#0d0d0d");
  expect(String(sheets.at(-1))).not.toContain("#0a0a0a");
  // The tabs, the Riepilogo, the Bot's pages: the same look.
  useWindowLook("dark", fume, { themes: { dark: notte } });
  expect(applied.at(-1)?.themes).toEqual({ ...DEFAULT_APPEARANCE.themes, dark: notte });
  // No palette supplied: use Cadrega Dark Pro.
  useWindowLook("dark", fume, undefined);
  expect(applied.at(-1)?.themes).toEqual(DEFAULT_APPEARANCE.themes);
  expect(String(sheets.at(-1))).toContain("#0a0a0a");
  expect(surfaceLook).toEqual([]);
});
