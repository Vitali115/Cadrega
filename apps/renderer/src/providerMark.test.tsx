/**
 * Antigravity's mark in its two readings: monochrome (its «A» in the colour round it) in the
 * sidebar, the closed composer button and wherever marks read neutral; its brand colours where
 * providers are chosen — the open model picker, Settings › Provider and the provider menus.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PROVIDER_BRAND_PATHS, ProviderMark } from "./ModelPicker";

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
