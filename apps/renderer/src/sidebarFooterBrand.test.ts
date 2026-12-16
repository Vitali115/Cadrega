import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";

/**
 * Wave 10.1, what the Windows 11 recording showed of the sidebar and the main pane:
 * - the mark «▙▚» drawn, not typed (a fallback font squashed it), in the proportions the system
 *   monospace gives it on macOS (device/scene3d/parts.ts `brandMark`);
 * - Immagini a square in the footer between Settings and Connect, as the native sidebar has it
 *   (apps/shell sidebar `footer`), and in the rail over the move arrow (rail.rs);
 * - no band of its own over another Computer's page: the bed starts at the pane's top.
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

import { BrandMark, BrandName, Sidebar, VIEW_BUTTON_MIN_WIDTH, viewHeaderFits } from "./Sidebar";
import { brandMark } from "./device/scene3d/parts";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

/** The closed outlines of an SVG path made of M, H, V, h, v and Z (what the mark is drawn with). */
function outlines(d: string): Array<Array<[number, number]>> {
  const tokens = d.match(/[MmHhVvZz]|-?\d*\.?\d+/g) ?? [];
  const loops: Array<Array<[number, number]>> = [];
  let loop: Array<[number, number]> = [],
    x = 0,
    y = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const n = () => Number(tokens[++i]);
    if (t === "M") (x = n()), (y = n()), (loop = [[x, y]]);
    else if (t === "H") (x = n()), loop.push([x, y]);
    else if (t === "V") (y = n()), loop.push([x, y]);
    else if (t === "h") (x += n()), loop.push([x, y]);
    else if (t === "v") (y += n()), loop.push([x, y]);
    else if (t === "Z" || t === "z") {
      loops.push(loop);
      [x, y] = loop[0]!;
      loop = [[x, y]];
    } else throw new Error(`unexpected «${t}» in ${d}`);
  }
  return loops;
}
const inside = (loop: ArrayLike<number>[] | Array<[number, number]>, px: number, py: number) => {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = [loop[i]![0]!, loop[i]![1]!],
      [xj, yj] = [loop[j]![0]!, loop[j]![1]!];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};
/** The mark's eight quadrants (four columns, two rows), filled or not, read at their centres. */
const quadrants = (filled: (column: number, row: number) => boolean) => [0, 1].map((row) => [0, 1, 2, 3].map((column) => (filled(column, row) ? "█" : "·")).join("")).join("/");

describe("the mark, drawn", () => {
  const svg = renderToStaticMarkup(createElement(BrandMark));
  it("is an inline SVG in the ink of its row, hidden from readers, with no typed quadrants", () => {
    expect(svg.startsWith('<svg class="cc-brand-mark"')).toBe(true);
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('shape-rendering="crispEdges"');
    const name = renderToStaticMarkup(createElement(BrandName));
    expect(name).toContain('<svg class="cc-brand-mark"');
    expect(name).toContain("<span>Cadrega</span>");
    for (const glyph of ["▙", "▚"]) expect(name).not.toContain(glyph);
    // Nowhere typed in the component any more.
    const source = read("./BrandName.tsx");
    expect(source.slice(source.indexOf("export function BrandName"), source.indexOf("export function BrandName") + 300)).not.toMatch(/[▙▚]/);
  });
  it("on whole pixels, 1.2 : 1, within 2 % of the system monospace's cells (two of 0.6 × 1.02 em)", () => {
    const box = svg.match(/viewBox="0 0 (\d+) (\d+)" width="(\d+)" height="(\d+)"/);
    expect(box).not.toBeNull();
    const [, vw, vh, w, h] = box!.map(Number);
    expect([w, h]).toEqual([vw, vh]);
    expect(Number.isInteger(w! / 4) && Number.isInteger(h! / 2)).toBe(true);
    expect(w! / h!).toBeCloseTo(1.2, 5);
    expect(Math.abs(w! / h! - 1.2 / 1.02) / (1.2 / 1.02)).toBeLessThan(0.02);
    // The CSS draws it at that size (chrome.css).
    expect(read("./chrome.css")).toMatch(/\.cc-brand-mark \{\s+display: block;\s+flex: none;\s+width: 24px;\s+height: 20px;/);
  });
  it("fills the quadrants of ▙▚ exactly as the 3D mark does (parts.ts `brandMark`)", () => {
    const loops = [...svg.matchAll(/ d="([^"]+)"/g)].flatMap((m) => outlines(m[1]!));
    const drawn = quadrants((c, r) => loops.some((l) => inside(l, 3 + 6 * c, 5 + 10 * r)));
    // parts.ts: x to the right, y up, the mark 1.02 tall centred on (0.6, 0.51).
    const solid = brandMark(0.6, 0.51, 1.02, false).map((f) => Array.from({ length: f.length / 2 }, (_, i) => [f[2 * i]!, f[2 * i + 1]!] as [number, number]));
    const reference = quadrants((c, r) => solid.some((l) => inside(l, 0.15 + 0.3 * c, 1.02 - (0.255 + 0.51 * r))));
    // Top row: ▙'s column, ▚'s first quadrant; bottom row: ▙'s foot, ▚'s second quadrant.
    expect(drawn).toBe("█·█·/██·█");
    expect(drawn).toBe(reference);
  });
});

describe("Immagini in the footer, between Settings and Connect", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const noop = () => {};
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(Sidebar, {
        client,
        conversations: [],
        selected: "",
        open: true,
        directory: "",
        connected: true,
        onSelect: noop,
        onNewChat: noop,
        onNewRecent: noop,
        onNewBot: noop,
        onBotSettings: noop,
        creatingBot: false,
        onToggle: noop,
        onAddProject: noop,
        onSettings: noop,
        onConnect: noop,
        onSearch: noop,
        imagine: false,
        onImagine: noop,
        ...extra,
      } as any),
    );
  const part = (html: string, from: string, to?: string) => {
    const start = html.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    return to ? html.slice(start, html.indexOf(to, start)) : html.slice(start);
  };
  it("is no longer beside New Chat", () => {
    const nav = part(render(), '<nav class="sb-nav">', "</nav>");
    expect(nav).toContain("New Chat");
    expect(nav).not.toContain("sb-new-images");
    expect(nav).not.toContain("Immagini");
  });
  it("sits in the footer after Settings and before Connect, with its name, its tip and its key", () => {
    const footer = part(render(), '<div class="sb-footer">');
    const settings = footer.indexOf('<span class="sb-label">Settings</span>'),
      images = footer.indexOf('class="sb-new-images '),
      connect = footer.indexOf('class="sb-connect"');
    expect(settings).toBeGreaterThan(0);
    expect(images).toBeGreaterThan(settings);
    expect(connect).toBeGreaterThan(images);
    const button = footer.slice(footer.lastIndexOf("<button", images), footer.indexOf("</button>", images));
    for (const attribute of ['aria-label="Immagini"', 'data-tip="Immagini"', 'data-tip-keys="⌘I"', 'type="button"']) expect(button).toContain(attribute);
    expect(button).not.toContain("aria-current");
  });
  it("says it is the page in front while Immagini is; is not there while Media is off", () => {
    const on = part(render({ imagine: true }), '<div class="sb-footer">');
    expect(on).toMatch(/class="sb-new-images is-on" aria-label="Immagini" aria-current="page"/);
    const off = render({ onImagine: undefined });
    expect(off).not.toContain("sb-new-images");
    expect(part(off, '<div class="sb-footer">')).toContain("sb-connect");
  });
  it("a square of 30 that never stretches, 28 with Connect's glyph gone under 244 (the native footer)", () => {
    const css = read("./sidebar.css");
    const rule = css.slice(css.indexOf(".sb-new-images {"), css.indexOf("}", css.indexOf(".sb-new-images {")));
    expect(rule).toMatch(/flex: none;/);
    expect(rule).toMatch(/width: 30px;\s+height: 30px;/);
    expect(rule).not.toMatch(/position: absolute|transform/);
    expect(css).not.toMatch(/\.sb-new-chat \.sb-primary \{\s+padding-right: 40px/);
    expect(css).toMatch(/\.sb-footer \{\s+container: sb-footer \/ inline-size;\s+\}/);
    expect(css).toMatch(/@container sb-footer \(max-width: 224px\) \{\s+\.sb-new-images \{\s+width: 28px;\s+\}\s+\.sb-connect \{\s+padding-right: 8px;\s+\}\s+\.sb-connect > svg \{\s+display: none;/);
  });
  it("shows the empty Bot in both rails until the first Bot, and centers both native empty-state lines", () => {
    const rail = read("./BotRail.tsx");
    expect(rail).toContain('bots.length ? CC.plus : <EmptyGlyph kind="bot" size={34} />');
    expect(rail).toContain('bots.length ? t("bots.newBot") : t("bots.sidebar.createFirst")');
    const native = read("../../shell/src/rail.rs");
    expect(native).toMatch(/if bots\.is_empty\(\) \{\s+\(rail_square\("rail-add", "inline\/bot-empty", Some\(34\.\)/);
    expect(native).toContain('button("rail-add", "inline/cc/plus")');
    expect(native).toContain('add.on_click(event(cx, Event::Overlay(serde_json::json!({ "kind": "bot.create" }))');
    const empty = part(read("../../shell/src/sidebar/mod.rs"), "fn sidebar_empty_view", "pub(crate) fn lead");
    expect(empty).toContain(".flex_col().items_center()");
    expect(empty).not.toContain(".w_full().max_w(");
  });
  it("in the rail layout, a square over the move arrow, the Bots' room one step shorter (rail.rs)", () => {
    const rail = read("./BotRail.tsx");
    expect(rail).toMatch(/const bottomTop = h - 90 - 21\.5 - \(onImagine \? PITCH : 0\);/);
    expect(rail).toMatch(/\{h > 0 && onImagine && \(\s+<button\s+type="button"\s+className=\{`cc-ri cc-images \$\{imagine \? "is-active" : ""\}`\}\s+style=\{\{ top: h - 143 - 21\.5 \}\}\s+aria-label=\{t\("bots\.rail\.images"\)\}/);
    const itBotsVoice = JSON.parse(read("../../../packages/i18n/locales/it/bots_voice.json"));
    expect(itBotsVoice["bots.rail.images"]).toBe("Immagini");
    const app = read("./App.tsx");
    const botRail = app.slice(app.indexOf("<BotRail"), app.indexOf("/>}", app.indexOf("<BotRail")));
    expect(botRail).toContain("imagine={imagine}");
    expect(botRail).toContain('{...(off.has("media") ? {} : { onImagine: openImagine })}');
  });
  it("the Stili preview's sidebar has no square left in its New Chat row", () => {
    const preview = read("./settings/StylePreview.tsx");
    const row = preview.slice(preview.indexOf('<div className="sb-new-chat">'), preview.indexOf("{bots.length > 0"));
    expect(row).not.toContain("sb-new-images");
  });
});

describe("«Organizza chat» in the view header, as the native shell's `fit_header`", () => {
  it("is offered only from 380 px, with «Per dopo» in full, and goes before the tabs tighten", () => {
    expect(VIEW_BUTTON_MIN_WIDTH).toBe(380);
    expect(viewHeaderFits(380)).toEqual(["wide", "full", "compact", "narrow", "tight", "minimum"]);
    // Everyday widths (the default 320 included) start from «full»: no «Organizza chat».
    for (const width of [244, 320, 379]) expect(viewHeaderFits(width)).toEqual(["full", "compact", "narrow", "tight", "minimum"]);
  });
  it("hides the button on every fit but «wide», and keeps «Per dopo» in full on «wide» and «full»", () => {
    const css = read("./sidebar.css");
    expect(css).toMatch(/\.sb-view-header:not\(\[data-fit="wide"\]\) \.sb-view-button \{\s*display: none;/);
    expect(css).toContain('.sb-view-header[data-fit]:not([data-fit="wide"], [data-fit="full"]) .sb-view-later-label {');
    expect(css).toContain('.sb-view-header[data-fit]:not([data-fit="wide"], [data-fit="full"]) .sb-view-later-compact {');
  });
});
