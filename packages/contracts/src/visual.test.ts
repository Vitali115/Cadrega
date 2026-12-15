import { expect, it } from "vitest";
import { visualStyleSheet, visualThemeKey } from "./visual";

/** The style variables of MCP Apps, as Claude's own visuals receive them. */
const MCP_APPS = [
  ...["background", "text", "border"].flatMap((kind) =>
    ["primary", "secondary", "tertiary", "inverse", "ghost", "info", "danger", "success", "warning", "disabled"].map(
      (tone) => `--color-${kind}-${tone}`,
    ),
  ),
  ...["primary", "secondary", "inverse", "info", "danger", "success", "warning"].map((tone) => `--color-ring-${tone}`),
  "--font-sans",
  "--font-mono",
  ...["normal", "medium", "semibold", "bold"].map((w) => `--font-weight-${w}`),
  ...["text-xs", "text-sm", "text-md", "text-lg", "heading-xs", "heading-sm", "heading-md", "heading-lg", "heading-xl", "heading-2xl", "heading-3xl"].flatMap(
    (n) => [`--font-${n}-size`, `--font-${n}-line-height`],
  ),
  ...["xs", "sm", "md", "lg", "xl", "full"].map((r) => `--border-radius-${r}`),
  "--border-width-regular",
  ...["hairline", "sm", "md", "lg"].map((s) => `--shadow-${s}`),
];
const value = (sheet: string, name: string) => new RegExp(`${name}:([^;}]+)`).exec(sheet.slice(sheet.indexOf(":root{")))?.[1];

it("gives every page the MCP Apps style variables and eight series colours, light and dark", () => {
  const sheet = visualStyleSheet();
  expect(MCP_APPS).toHaveLength(76);
  for (const name of MCP_APPS) expect(value(sheet, name), name).toBeTruthy();
  for (let i = 1; i <= 8; i++) expect(value(sheet, `--color-chart-${i}`)).toMatch(/^light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
  // Cadrega's own colours until the person picks others.
  expect(value(sheet, "--color-text-primary")).toBe("light-dark(#212121, #dedede)");
  expect(value(sheet, "--color-background-tertiary")).toBe("light-dark(#f9f9f9, #141414)");
  // Colours are registered, so a script reads them resolved.
  expect(sheet).toContain('@property --color-chart-1{syntax:"<color>";inherits:true;initial-value:transparent}');
  expect(sheet.match(/@property/g)).toHaveLength(45);
});

it("follows the person's palette, contrast and font, and keeps Cadrega's where a value is not a colour", () => {
  const plain = visualStyleSheet();
  const nord = visualStyleSheet({
    font: "inter",
    themes: { dark: { surface: "#2E3440", ink: "#eceff4", accent: "#88c0d0", contrast: 45 }, light: { surface: "red", ink: "#000000" } },
  });
  expect(value(nord, "--color-text-primary")).toBe("light-dark(#000000, #eceff4)");
  expect(value(nord, "--color-background-tertiary")).toBe("light-dark(#f9f9f9, #2e3440)");
  expect(value(nord, "--color-ring-primary")).toBe("light-dark(#339cff, #88c0d0)");
  expect(value(nord, "--font-sans")).toMatch(/^"Inter", /);
  expect(visualThemeKey(nord)).not.toBe(visualThemeKey(plain));
  // More contrast puts the greys further from the surface.
  const flat = visualStyleSheet({ themes: { dark: { contrast: 0 } } }),
    sharp = visualStyleSheet({ themes: { dark: { contrast: 100 } } });
  expect(value(flat, "--color-border-tertiary")).not.toBe(value(sharp, "--color-border-tertiary"));
  // A saved appearance from before palettes gets Cadrega's.
  expect(visualStyleSheet({ theme: "dark", sidebar: {} })).toBe(plain);
});
