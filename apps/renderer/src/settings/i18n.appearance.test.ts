import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import { appearanceSchema, flatStyle, PANORAMICA_PRESETS } from "@cadrega/contracts";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";

// Aspetto, Stile, Gesti e Panoramica in English: the same pages, the catalog's other language.
vi.mock("../surfaces/bridge", () => ({ SURFACE: { surface: "settings" } }));
vi.mock("../surfaces/context", () => ({ surfaceContext: new Cell({ visible: true }) }));
const state = new Cell(appearanceSchema.parse({}));
vi.mock("../appearance", () => ({ appearanceStore: () => ({ state, theme: new Cell("dark"), update: vi.fn() }), canShowGlass: () => false }));

const { SettingsNavContext } = await import("./controls");
const { MovesetSettings } = await import("./MovesetSettings");
const { PanoramicaPresets, PanoramicaSays, QUALITY_PRESETS, pace, presetHint } = await import("./PanoramicaQuality");
const { STYLE_PARTS, StyleWindow } = await import("./StylePreview");
const { PartBar, Preview } = await import("../AppearanceSettings");
const { modalSection } = await import("./sections");

afterEach(() => resetI18nForTests());

const nav = (tab: string) => ({
  section: "moveset",
  sectionLabel: modalSection("moveset").label,
  tabs: modalSection("moveset").tabs,
  activeTab: tab,
  setActiveTab: () => {},
  subView: null,
  setSubView: () => {},
  navigate: () => {},
  openWalletScreen: () => {},
  closeSettings: () => {},
  scroller: () => null,
  claimTabs: () => () => {},
});
const moveset = (tab: string) =>
  renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav(tab) as never }, createElement(MovesetSettings, { client: {} as Client })));

it("says the gestures and the Overview in English, and back in Italian", () => {
  setLocale("en");
  const gestures = moveset("gesti");
  expect(gestures).toContain("<h1>Gestures and Overview</h1>");
  expect(gestures).toContain("Open the Overview");
  expect(gestures).toContain("⌘ twice");
  expect(gestures).toContain("Always on");
  expect(gestures).not.toMatch(/Aprire la Panoramica|Sempre attivo/);
  expect(moveset("panoramica")).toContain("Custom numbers");
  setLocale("it");
  expect(moveset("gesti")).toContain("<h1>Gesti e Panoramica</h1>");
});

it("reads the Overview's quality in English, with English figures", () => {
  setLocale("en");
  expect(QUALITY_PRESETS.map((p) => p.label)).toEqual(["Still", "Light", "Balanced", "Smooth", "Max"]);
  expect(presetHint("balanced")).toBe("8 live · 10 a second");
  expect(presetHint("still")).toBe("Snapshots only");
  expect(pace(2.5)).toBe("2.5 times a second");
  expect(pace(1)).toBe("once a second");
  expect(pace(0.4)).toBe("every 2.5 s");
  const says = renderToStaticMarkup(createElement(PanoramicaSays, { quality: PANORAMICA_PRESETS.fluid }));
  expect(says).toContain("<b>About 22% of a core</b> with six chats at work · 6 live, redrawn 13 times a second.");
  const store = { state: new Cell(appearanceSchema.parse({})), update: vi.fn() } as never;
  expect(renderToStaticMarkup(createElement(PanoramicaPresets, { store }))).toContain('aria-label="Balanced: 8 live · 10 a second"');
});

it("names the window's parts and the preview's pieces in English", () => {
  setLocale("en");
  expect(STYLE_PARTS.turn).toBe("Final card");
  expect(Object.keys(STYLE_PARTS)).toEqual(["sidebar", "row", "message", "events", "turn", "composer", "menu", "tabs"]);
  const window = renderToStaticMarkup(createElement(StyleWindow, { bare: true, doc: flatStyle(), mode: "dark", conversations: [], botLight: false, part: "composer", onPart: () => {} }));
  expect(window).toContain('aria-label="Part of the window"');
  expect(window).toContain("How does it look in this style?");
  expect(window).toContain("Pin to top");
  const preview = renderToStaticMarkup(Preview({ appearance: state.get(), mode: "dark", part: "center", onPart: () => {} }));
  expect(preview).toContain('aria-label="Conversation"');
  expect(preview).toContain("Ask anything…");
  const bar = renderToStaticMarkup(PartBar({ appearance: state.get(), part: "panels", update: () => {} }));
  expect(bar).toContain('aria-label="Blur: Work panels"');
  expect(bar).toContain("Blur needs the macOS app.");
});
