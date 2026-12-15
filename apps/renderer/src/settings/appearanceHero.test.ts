import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import { appearanceSchema, certifiedStyle, flatStyle, type Appearance, type Conversation, type StyleDoc } from "@cadrega/contracts";
import { modalSection } from "./sections";

// Settings' Round 2, §3: Aspetto's banner. The first preview back on the neutral desktop, the look
// in a pill of glass, the picked part's blur in the dock; on «Stile» the app's real pieces, with no
// Bots and no light of theirs. The page drawn as the modal mounts it, over stores this file holds.
const h = vi.hoisted(() => ({ glass: false, editor: null as unknown }));
const state = new Cell<Appearance>(appearanceSchema.parse({}));
const theme = new Cell<"dark" | "light">("dark");
const update = vi.fn();
vi.mock("../appearance", () => ({ appearanceStore: () => ({ state, theme, update }), canShowGlass: () => h.glass }));
vi.mock("./StyleSettings", async () => ({
  ...(await vi.importActual<object>("./StyleSettings")),
  useStyleEditor: () => h.editor,
  StylePane: () => null,
  StyleDialogs: () => null,
}));

const { SettingsNavContext, Slider, Switch } = await import("./controls");
const { AppearanceSettings, ModeSegments, PartBar, Preview } = await import("../AppearanceSettings");
const { BACKDROP, StyleWindow } = await import("./StylePreview");

const BOT = { id: "segretario", cwd: "/bots/segretario", title: "Segretario", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, bot: { name: "Segretario", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" } } as unknown as Conversation;
const editor = (doc: StyleDoc | null, more: Record<string, unknown> = {}) => ({
  doc,
  certified: doc?.kind === "certified",
  part: "composer",
  setPart: () => {},
  change: () => {},
  styles: [{ id: "flat" }, { id: "fume" }],
  conversations: [BOT],
  botLight: true,
  mode: "dark",
  ...more,
});

function page(tab: string) {
  const def = modalSection("appearance");
  const nav = {
    section: "appearance",
    sectionLabel: def.label,
    tabs: def.tabs,
    activeTab: tab,
    setActiveTab: () => {},
    subView: null,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  };
  return renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav as never }, createElement(AppearanceSettings, { client: {} as Client })));
}
/** The banner alone: from its header to its end, after the dock (the window's own pieces have headers too). */
const hero = (markup: string) => markup.slice(0, markup.indexOf("</header>", markup.indexOf('class="st-mhero-dock')));
/** The dock's bar. */
const bar = (banner: string) => banner.slice(banner.indexOf('class="st-mhero-dock'));

type El = ReactElement<Record<string, unknown> & { children?: unknown }>;
/** Every element of a tree a component returned, its function components not called. */
function all(node: unknown): El[] {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(all);
  const el = node as El;
  return [el, ...all(el.props?.children)];
}

beforeEach(() => {
  state.set(appearanceSchema.parse({}));
  theme.set("dark");
  update.mockClear();
  h.glass = false;
  h.editor = editor(flatStyle());
});

describe("Aspetto's banner", () => {
  it("is a banner 320 px tall: the neutral desktop of the mode on screen, the name alone, nothing of the old desk", () => {
    const dark = hero(page("tema"));
    expect(dark).toMatch(/^<header class="st-mhero is-banner st-ap-hero" data-st-title="" style="--st-hero-h:320px"><div class="st-mhero-stage"><div class="st-ap-stage" data-mode="dark" style="[^"]*background:linear-gradient\(to top, #75757b 0%, #45454a 52%, #2b2b2f 100%\)"/);
    expect(dark).toContain(`background:${BACKDROP.dark}`);
    // The words: the name, and no line under it.
    expect(dark).toContain('<div class="st-mhero-copy"><h1>Aspetto</h1></div>');
    expect(dark).not.toMatch(/st-ap-desk|st-ap-mode"|st-themes|sb-bot/);
    theme.set("light");
    const light = hero(page("tema"));
    expect(light).toContain('<div class="st-ap-stage" data-mode="light"');
    expect(light).toContain(`background:${BACKDROP.light}`);
    // The window begins 48 px down, clear of the pill of the look, and is never wider than 580.
    const css = readFileSync(new URL("./appearance.css", import.meta.url), "utf8");
    const rule = css.slice(css.indexOf("\n.st-pv-window {"), css.indexOf("}", css.indexOf("\n.st-pv-window {")));
    expect(rule).toContain("top: 48px;");
    expect(rule).toContain("width: min(580px, calc(100% - 200px));");
    expect(css).not.toMatch(/st-ap-desk|\.st-ap-mode\b/);
  });

  it("has the look in a pill of glass at the top right, the search's anchor on it", () => {
    state.set(appearanceSchema.parse({ theme: "system" }));
    const markup = hero(page("tema"));
    const tools = markup.slice(markup.indexOf('class="st-mhero-tools"'), markup.indexOf('class="st-mhero-dock'));
    expect(tools).toContain('<span class="st-glass st-ap-modes st-found-target" data-setting="theme"><div class="st-segmented" role="radiogroup" aria-label="Aspetto">');
    expect([...tools.matchAll(/role="radio" aria-checked="(true|false)"[^>]*>.*?<\/span>([^<]+)<\/button>/g)].map(([, on, name]) => `${name}${on === "true" ? "*" : ""}`)).toEqual(["Chiaro", "Scuro", "Sistema*"]);
    // A small window before each word: one mode's, or half each for the Mac's own.
    expect(tools.match(/<span class="st-ap-win" aria-hidden="true">/g)).toHaveLength(3);
    expect(tools.match(/<i style="--p-bg:/g)).toHaveLength(4);
    // And it sets the look.
    const set = vi.fn();
    const segmented = ModeSegments({ appearance: state.get(), update: set }) as El;
    (segmented.props.onChange as (v: string) => void)("light");
    expect(set).toHaveBeenCalledWith({ theme: "light" });
  });

  it("shows the preview on «Tema» and «Interfaccia», the app's own pieces only on «Stile»", () => {
    for (const tab of ["tema", "interfaccia"]) {
      const markup = hero(page(tab));
      expect(markup, tab).toContain('<div class="st-pv-window" data-layer="tema">');
      expect(bar(markup), tab).toContain('class="st-mhero-dock is-fit"><div class="st-ap-bar" role="group" aria-label="Sfocatura: Sidebar">');
    }
    const stile = hero(page("stile"));
    expect(stile).toContain('<div class="st-pv-window" data-layer="stile">');
    // The bar says the piece picked and what it is made of; no blur there.
    expect(bar(stile)).toContain('<div class="st-ap-bar" role="group" aria-label="Composer"><span class="st-partbar-name">Composer</span><span class="st-partbar-rule"></span><span class="st-partbar-note">');
    expect(bar(stile)).not.toContain("Sfocatura");
    // Both windows are there on every tab, so one dissolves into the other: the preview first.
    expect(stile.indexOf('class="st-ap-layer is-tema"')).toBeGreaterThan(0);
    expect(stile.indexOf('class="st-ap-layer is-tema"')).toBeLessThan(stile.indexOf('class="st-ap-layer is-stile'));
    // A style of the person's own: its controls in the bar.
    h.editor = editor({ ...flatStyle(), id: "mine", kind: "custom", name: "Notte" } as StyleDoc);
    expect(bar(hero(page("stile")))).toMatch(/aria-label="Materiale di Composer"/);
    // No style read yet: the name alone, and the window under Flat.
    h.editor = editor(null);
    expect(bar(hero(page("stile")))).toContain('<span class="st-partbar-name">Composer</span></div>');
  });

  it("draws the window of «Stile» with no Bots and no light of theirs, whatever the person has", () => {
    h.editor = editor(certifiedStyle("fume") ?? flatStyle());
    const stile = hero(page("stile"));
    const layer = stile.slice(stile.indexOf('class="st-ap-layer is-stile'), stile.indexOf('class="st-mhero-copy"'));
    expect(layer).toContain('<div class="st-sw-window" role="radiogroup" aria-label="Parte della finestra"');
    expect(layer).not.toMatch(/sb-bots|sb-bot-tile|sb-bot-light|Segretario/);
    // On the same neutral desktop: no backdrop and no bar of its own inside the layer.
    expect(layer).not.toMatch(/st-preview st-style-hero|#75757b|st-partbar"/);
    // The page of Stili keeps the window as it was, on its own backdrop, with the person's Bots.
    const own = renderToStaticMarkup(createElement(StyleWindow, { doc: flatStyle(), mode: "dark", conversations: [BOT], botLight: false, part: "composer", onPart: () => {} }));
    expect(own).toMatch(/^<div class="st-preview st-style-hero" style="background:linear-gradient\(to top, #75757b/);
    expect(own).toContain("sb-bot-tile");
    const bare = renderToStaticMarkup(createElement(StyleWindow, { bare: true, doc: flatStyle(), mode: "dark", conversations: [], botLight: false, part: "composer", onPart: () => {} }));
    expect(bare).toMatch(/^<div class="st-sw-window" role="radiogroup"/);
  });
});

describe("the preview and its bar", () => {
  it("has four parts to pick, in Italian, the picked one said and ringed", () => {
    const pick = vi.fn();
    const parts = all(Preview({ appearance: state.get(), mode: "dark", part: "center", onPart: pick })).filter((el) => el.props?.role === "radio");
    expect(parts.map((el) => `${el.props["aria-label"]}${el.props["aria-checked"] ? "*" : ""}`)).toEqual(["Sidebar", "Conversazione*", "Pannelli di lavoro", "Menu e finestre"]);
    expect(parts.map((el) => el.props.tabIndex)).toEqual([-1, 0, -1, -1]);
    expect(parts[1]!.props.className).toBe("st-pv-chat st-pv-part is-picked");
    (parts[3]!.props.onClick as () => void)();
    expect(pick).toHaveBeenLastCalledWith("menus");
    // ← → walk the window: sidebar, conversation, the menu over it, the panels; and round.
    const key = (el: El, k: string) => (el.props.onKeyDown as (e: unknown) => void)({ key: k, preventDefault() {}, stopPropagation() {}, currentTarget: { closest: () => null } });
    key(parts[1]!, "ArrowRight");
    expect(pick).toHaveBeenLastCalledWith("menus");
    key(parts[0]!, "ArrowLeft");
    expect(pick).toHaveBeenLastCalledWith("panels");
    key(parts[2]!, "Enter");
    expect(pick).toHaveBeenLastCalledWith("panels");
  });

  it("paints a part as the window would: its colour, or that colour thinner over a blur", () => {
    h.glass = true;
    state.set(appearanceSchema.parse({ sidebar: { enabled: true, intensity: 100 }, center: { enabled: false, intensity: 80 } }));
    const parts = all(Preview({ appearance: state.get(), mode: "dark", part: "sidebar", onPart: () => {} })).filter((el) => el.props?.role === "radio");
    const style = (i: number) => parts[i]!.props.style as Record<string, string>;
    expect(style(0).background).toMatch(/^color-mix\(in srgb, #[0-9a-f]{6} 35%, transparent\)$/);
    expect(style(0).backdropFilter).toBe("blur(16px) saturate(130%)");
    expect(style(1).backdropFilter).toBeUndefined();
    expect(style(1).background).toMatch(/^#[0-9a-f]{6}$/);
    // Without a translucent window only the menus blur.
    h.glass = false;
    const web = all(Preview({ appearance: state.get(), mode: "dark", part: "sidebar", onPart: () => {} })).filter((el) => el.props?.role === "radio");
    expect((web[0]!.props.style as Record<string, string>).backdropFilter).toBeUndefined();
  });

  it("sets the blur of the part picked, and of nothing else", () => {
    h.glass = true;
    const appearance = appearanceSchema.parse({ panels: { enabled: false, intensity: 30 } });
    const set = vi.fn();
    const els = all(PartBar({ appearance, part: "panels", update: set }));
    expect((els[0]!.props as { "aria-label": string })["aria-label"]).toBe("Sfocatura: Pannelli di lavoro");
    const toggle = els.find((el) => el.type === Switch)!,
      slider = els.find((el) => el.type === Slider)!;
    expect(toggle.props).toMatchObject({ label: "Sfondo sfocato: Pannelli di lavoro", checked: false });
    expect(slider.props).toMatchObject({ label: "Intensità della sfocatura: Pannelli di lavoro", value: 30, disabled: true });
    (toggle.props.onChange as (on: boolean) => void)(true);
    expect(set).toHaveBeenLastCalledWith({ panels: { enabled: true, intensity: 30 } });
    (slider.props.onChange as (n: number) => void)(55);
    expect(set).toHaveBeenLastCalledWith({ panels: { enabled: false, intensity: 55 } });
    expect(set).toHaveBeenCalledTimes(2);
    // Where the window is not translucent a surface has no blur to set; the menus always have.
    h.glass = false;
    expect(all(PartBar({ appearance, part: "panels", update: set })).some((el) => el.type === Switch)).toBe(false);
    expect(renderToStaticMarkup(createElement(PartBar, { appearance, part: "panels", update: set }))).toContain("La sfocatura vuole l’app per macOS.");
    expect(all(PartBar({ appearance, part: "menus", update: set })).some((el) => el.type === Switch)).toBe(true);
  });
});
