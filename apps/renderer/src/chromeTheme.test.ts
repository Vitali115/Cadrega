import { describe, expect, it } from "vitest";
import { CADREGA_THEMES, appearanceSchema } from "@cadrega/contracts";
import { PRESETS, hexRgb, themeColor } from "./chromeTheme";

const linear = { preset: "linear", ...PRESETS.find((p) => p.id === "linear")!.dark! };
const near = (a: string, b: string, by = 2) =>
  hexRgb(a).every((c, i) => Math.abs(c - hexRgb(b)[i]!) <= by);

describe("chrome themes", () => {
  it("maps the original surface to Dark Pro on first run", () => {
    const { themes, sidebar } = appearanceSchema.parse({});
    expect(PRESETS.slice(0, 2).map((preset) => preset.id)).toEqual(["cadrega-dark-pro", "cadrega"]);
    expect(themes.dark.preset).toBe("cadrega-dark-pro");
    expect(themeColor("#141414", "dark", themes.dark)).toBe("#0a0a0a");
    expect(themes.light).toEqual(CADREGA_THEMES.light);
    expect(sidebar).toEqual({ enabled: false, intensity: 40 });
  });
  it("leaves Cadrega's own colours alone", () => {
    expect(themeColor("#303030", "dark", CADREGA_THEMES.dark)).toBe("#303030");
    expect(themeColor("#e9e9e9", "light", CADREGA_THEMES.light)).toBe("#e9e9e9");
  });
  it("puts the surface and the ink where Cadrega's were", () => {
    expect(near(themeColor("#141414", "dark", linear), "#0f0f11")).toBe(true);
    expect(near(themeColor("#dedede", "dark", linear), "#e3e4e6")).toBe(true);
  });
  it("keeps a grey between them in order", () => {
    const l = (hex: string) => hexRgb(themeColor(hex, "dark", linear)).reduce((a, b) => a + b);
    expect(l("#141414")).toBeLessThan(l("#1d1d1d"));
    expect(l("#1d1d1d")).toBeLessThan(l("#303030"));
    expect(l("#303030")).toBeLessThan(l("#969696"));
  });
  it("gives the blues the accent and leaves other hues and shadows", () => {
    expect(near(themeColor("#339cff", "dark", linear), "#606acc", 3)).toBe(true);
    expect(themeColor("#ff6764", "dark", linear)).toBe("#ff6764");
    expect(themeColor("rgba(0, 0, 0, 0.34)", "dark", linear)).toBe("rgba(0, 0, 0, 0.34)");
  });
  it("keeps the alpha of a translucent grey", () => {
    expect(themeColor("rgba(255, 255, 255, 0.06)", "dark", linear)).toMatch(/^rgb\(\d+ \d+ \d+ \/ 0\.06\)$/);
  });
  it("spreads the surfaces with the contrast, not the ink", () => {
    const high = { ...linear, contrast: 90 };
    const gap = (t: typeof linear) =>
      hexRgb(themeColor("#303030", "dark", t))[0]! - hexRgb(themeColor("#141414", "dark", t))[0]!;
    expect(gap(high)).toBeGreaterThan(gap(linear));
    expect(themeColor("#dedede", "dark", high)).toBe(themeColor("#dedede", "dark", linear));
  });
});
