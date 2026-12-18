/**
 * Antigravity's mark in its two readings: monochrome (its «A» in the colour round it) in the
 * sidebar, the closed composer button and wherever marks read neutral; its brand colours where
 * providers are chosen — the open model picker, Settings › Provider and the provider menus.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PROVIDER_BRAND_PATHS, ProviderMark } from "./ModelPicker";
import { ProviderRelief } from "./ProviderRelief";
import { NATIVE_PRESETS, presetById } from "./providers";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const BRAND_COLOURS = ["#FFE432", "#FC413D", "#00B95C", "#3186FF", "#FBBC04"];

describe("ProviderMark", () => {
  it("draws Antigravity monochrome by default: one «A» in currentColor, no colours of its own", () => {
    const html = renderToStaticMarkup(<ProviderMark provider="antigravity" />);
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toContain("is-brand");
    for (const c of BRAND_COLOURS) expect(html).not.toContain(c);
    expect(html).not.toMatch(/<mask|<filter/);
  });

  it("draws Antigravity in its brand colours where providers are chosen", () => {
    const html = renderToStaticMarkup(<ProviderMark provider="antigravity" brand />);
    expect(html).toContain("provider-mark antigravity is-brand");
    for (const c of BRAND_COLOURS) expect(html).toContain(c);
    expect(html).toMatch(/<mask[^>]*id="ag-mask-\d+"/);
    expect(html).not.toContain("__UID__");
  });

  it("numbers every branded copy's mask and blurs apart", () => {
    const html = renderToStaticMarkup(
      <>
        <ProviderMark provider="antigravity" brand />
        <ProviderMark provider="antigravity" brand />
      </>,
    );
    const ids = [...html.matchAll(/id="(ag-mask-\d+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("leaves a provider without brand colours as it is, brand or not", () => {
    for (const p of ["claude", "codex", "grok"]) {
      expect(PROVIDER_BRAND_PATHS[p]).toBeUndefined();
      expect(renderToStaticMarkup(<ProviderMark provider={p} brand />)).toBe(renderToStaticMarkup(<ProviderMark provider={p} />));
    }
  });

  it("is branded in the open picker and the provider choosers, neutral in the sidebar and the closed button", () => {
    // The heading and the list share the same branded (or explicitly tinted) account badge.
    const picker = source("./ModelPicker.tsx");
    expect(picker).toMatch(/<ProviderMark provider=\{adapterOf\(id\)\} tint=\{tint\} brand=\{!tint\}/);
    expect(picker).toContain("<AccountMark id={current} catalog={cat} />");
    expect(picker).toContain("<AccountMark id={id} catalog={cat} />");
    // Settings › Provider e modelli draws no flat mark any more: every account, provider and model there wears its
    // badge in relief (ProviderRelief.tsx: the six satin PNGs), in the cards, the rows, the menus and the account's
    // own view. Antigravity's card keeps its branded mark.
    for (const file of ["./ProviderSettings.tsx", "./settings/DefaultModels.tsx", "./settings/ProviderRows.tsx"]) {
      expect(source(file), file).not.toContain("<ProviderMark");
      expect(source(file), file).toContain("<ProviderRelief");
    }
    expect(source("./AntigravitySetup.tsx")).toContain('<ProviderMark provider="antigravity" brand />');
    // Neutral: the composer's closed button (ModelTrigger.tsx), the sidebar, the Orchestra rows.
    for (const file of ["./ModelTrigger.tsx", "./SidebarActivity.tsx", "./orchestraChats.tsx"]) {
      const marks = source(file).match(/<ProviderMark[\s\S]*?\/>/g) ?? [];
      expect(marks.length, file).toBeGreaterThan(0);
      for (const m of marks) expect(m, file).not.toMatch(/\bbrand\b/);
    }
  });
});

// OpenCode's monolith (Wave 9): T3 Code's two-tone mark on the 24 grid, in one colour.
describe("OpenCode's mark", () => {
  const BLOCK = "M8 10h8v8H8Z",
    FRAME = "M20 22H4V2h16v20ZM16 6H8v12h8V6Z";
  it("is its frame, the window a hole, and the recessed block at .38 of the same colour", () => {
    const html = renderToStaticMarkup(<ProviderMark provider="opencode" />);
    expect(html).toContain("provider-mark opencode");
    expect(html).toContain(`<path fill="currentColor" fill-opacity=".38" d="${BLOCK}"/>`);
    expect(html).toContain(`<path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="${FRAME}"/>`);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|url\(/i);
    // Monochrome where providers are chosen too: the frame's ink is its brand.
    expect(PROVIDER_BRAND_PATHS.opencode).toBeUndefined();
    expect(renderToStaticMarkup(<ProviderMark provider="opencode" brand />)).toBe(html);
  });

  it("wears its frame's ink in each theme, as Grok wears the text's", () => {
    const css = source("./model-picker.css");
    expect(css).toContain(":where(.model-picker,.orchestra-mark) .provider-mark.opencode { color:#f1ecec }");
    expect(css).toContain("body.synara-light :where(.model-picker,.orchestra-mark) .provider-mark.opencode { color:#211e1e }");
    // The light rule comes after the one that greys the started chats' other marks, so it wins.
    expect(css.indexOf("body.synara-light :where(.model-picker,.orchestra-mark) .provider-mark.opencode")).toBeGreaterThan(
      css.indexOf("body.synara-light :where(.orchestra-mark) .provider-mark:not(.claude,.codex,.meta)"),
    );
    // The effort trail shares OpenCode's graphite palette in both themes.
    expect(source("./ModelPicker.tsx")).toContain('opencode: ["#727378", "#94949b", "#aeaeb7", "#dad9de"]');
  });
});

// Mistral Vibe: its pixel «M», one path of the current colour on the native shell's lattice wherever
// marks read neutral, its logo's five stripes where providers are chosen.
describe("Mistral's mark", () => {
  const MONO = "M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z";
  const STRIPES = ["#FFD800", "#FFAF00", "#FF8205", "#FA500F", "#E10500"];
  /** The official logo's seven columns and five rows (mistral-ai-icon-logo.svg): "#" a cell, "." none. */
  const GRID = [".#...#.", ".##.##.", ".#####.", ".#.#.#.", "###.###"];
  /** A path's outlines: M, m, H, h, V, v and Z, as these marks write them. */
  const outlines = (d: string) => {
    const shapes: [number, number][][] = [];
    let x = 0,
      y = 0,
      start: [number, number] = [0, 0],
      shape: [number, number][] = [];
    const tokens = d.match(/[MmHhVvZz]|-?\d*\.?\d+/g)!;
    for (let i = 0; i < tokens.length; ) {
      const op = tokens[i++]!;
      const n = () => Number(tokens[i++]);
      if (op === "M" || op === "m") {
        [x, y] = op === "M" ? [n(), n()] : [x + n(), y + n()];
        start = [x, y];
        shape = [[x, y]];
        shapes.push(shape);
      } else if (op === "H") shape.push([(x = n()), y]);
      else if (op === "h") shape.push([(x += n()), y]);
      else if (op === "V") shape.push([x, (y = n())]);
      else if (op === "v") shape.push([x, (y += n())]);
      else [x, y] = start;
    }
    return shapes;
  };
  /** Whether a point is inside a path, by the nonzero rule (the marks set no other). */
  const inside = (d: string, [px, py]: [number, number]) => {
    let winding = 0;
    for (const shape of outlines(d))
      shape.forEach(([x1, y1], k) => {
        const [x2, y2] = shape[(k + 1) % shape.length]!;
        const side = (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1);
        if (y1 <= py && y2 > py && side > 0) winding++;
        else if (y1 > py && y2 <= py && side < 0) winding--;
      });
    return winding !== 0;
  };
  const brand = () => [...PROVIDER_BRAND_PATHS.mistral!.matchAll(/<path fill="(#[0-9A-F]{6})" d="([^"]+)"\/>/g)].map((m) => ({ fill: m[1]!, d: m[2]! }));
  /** The colour a point shows: the last stripe painted over it. */
  const shown = (point: [number, number]) => brand().filter((p) => inside(p.d, point)).at(-1)?.fill;
  const centre = (row: number, column: number): [number, number] => [3 + 3 * column, 6 + 3 * row];

  it("is one path in the current colour, the string the native shell draws (apps/shell/src/sidebar/marks.rs)", () => {
    const html = renderToStaticMarkup(<ProviderMark provider="mistral" />);
    expect(html).toContain("provider-mark mistral");
    expect(html).toContain(`<path fill="currentColor" d="${MONO}"/>`);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|url\(|fill-rule/i);
    expect(source("./ModelPicker.tsx")).toContain(`'<path fill="currentColor" d="${MONO}"/>'`);
  });

  it("draws the logo's cells, its two windows and the gap between its feet left empty", () => {
    GRID.forEach((cells, row) => [...cells].forEach((cell, column) => expect(inside(MONO, centre(row, column)), `${row}:${column}`).toBe(cell === "#")));
    // Nothing outside the logo's 21 × 15 box, centred on the 24 grid.
    for (const point of [[1, 12], [23, 12], [12, 4], [12, 20], [12, 18]] as [number, number][]) expect(inside(MONO, point), String(point)).toBe(false);
  });

  it("wears its five stripes where providers are chosen, top to bottom, on the same cells", () => {
    const html = renderToStaticMarkup(<ProviderMark provider="mistral" brand />);
    expect(html).toContain("provider-mark mistral is-brand");
    expect(brand().map((p) => p.fill)).toEqual(STRIPES);
    expect(html).not.toContain("currentColor");
    GRID.forEach((cells, row) => [...cells].forEach((cell, column) => expect(shown(centre(row, column)), `${row}:${column}`).toBe(cell === "#" ? STRIPES[row] : undefined)));
  });

  it("lets no seam through where two stripes meet: the upper one runs on under the lower, never past the logo", () => {
    for (let row = 0; row < 4; row++)
      for (let column = 0; column < 7; column++) {
        const [x] = centre(row, column),
          below: [number, number] = [x, 7.5 + 3 * row + 0.75];
        const meets = GRID[row]![column] === "#" && GRID[row + 1]![column] === "#";
        // Where a cell lies under a cell, the upper stripe is there too, painted over by the lower.
        expect(inside(brand()[row]!.d, below), `${row}:${column}`).toBe(meets);
        if (meets) expect(shown(below)).toBe(STRIPES[row + 1]);
      }
  });

  it("is drawn in its own orange, its preset's mark, in each theme, and its effort trail in its stripes", () => {
    const css = source("./model-picker.css");
    const own = presetById(NATIVE_PRESETS.mistral)!;
    expect([own.id, own.mark, own.light.mark]).toEqual(["mistral", "#ff8205", "#c94f00"]);
    expect(css).toContain(`:where(.model-picker,.orchestra-mark) .provider-mark.mistral { color:${own.mark} }`);
    expect(css).toContain(`body.synara-light :where(.model-picker,.orchestra-mark) .provider-mark.mistral { color:${own.light.mark} }`);
    // The light rule comes after the one that greys the started chats' other marks, so it wins.
    expect(css.indexOf("body.synara-light :where(.model-picker,.orchestra-mark) .provider-mark.mistral")).toBeGreaterThan(
      css.indexOf("body.synara-light :where(.orchestra-mark) .provider-mark:not(.claude,.codex,.meta)"),
    );
    expect(source("./usage.css")).toMatch(/\.usage-menu \.provider-mark\.mistral \{\s*color: #ff8205;/);
    expect(source("./usage.css")).toMatch(/body\.synara-light \.usage-menu \.provider-mark\.mistral \{\s*color: #c94f00;/);
    expect(source("./settings/history.css")).toContain("--hs-mistral: #ff8205;");
    expect(source("./settings/history.css")).toContain("--hs-mistral: #c94f00;");
    expect(source("./UsageActivity.tsx")).toContain('mistral: ["#ff8205", "#c94f00"]');
    expect(source("./ModelPicker.tsx")).toContain('mistral: ["#e10500", "#fa500f", "#ff8205", "#ffd800"]');
  });
});

describe("Mistral's relief", () => {
  it("is the satin «M» shipped with the app, never its flat mark", () => {
    const html = renderToStaticMarkup(<ProviderRelief provider="mistral" size={32} />);
    expect(html).toMatch(/<img class="provider-relief" data-relief="mistral" src="[^"]*mistral[^"]*\.png"/);
    expect(html).not.toContain("is-flat");
    expect(source("./ProviderRelief.tsx")).toContain('import mistral from "./assets/providers/mistral.png";');
  });
});
