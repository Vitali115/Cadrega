import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, parseColor, sameTheme, themeIsDark } from "./theme";

describe("the page's colours for the stage", () => {
  it("reads what a browser computes: rgb, rgba, and the srgb form of a mixed colour", () => {
    expect(parseColor("rgb(255, 0, 128)")).toEqual({ rgb: [1, 0, 128 / 255], alpha: 1 });
    expect(parseColor("rgba(0, 0, 0, 0)")).toEqual({ rgb: [0, 0, 0], alpha: 0 });
    expect(parseColor("rgb(20 20 23 / 0.5)")).toEqual({ rgb: [20 / 255, 20 / 255, 23 / 255], alpha: 0.5 });
    expect(parseColor("color(srgb 0.25 0.5 1)")).toEqual({ rgb: [0.25, 0.5, 1], alpha: 1 });
    expect(parseColor("color(srgb 0.25 0.5 1 / 0.4)")!.alpha).toBe(0.4);
    expect(parseColor("transparent")).toBeNull();
    expect(parseColor("")).toBeNull();
  });

  it("a ground is dark or light by how bright it is, and a style is another only when its colours are", () => {
    expect(themeIsDark(DEFAULT_THEME)).toBe(true);
    expect(themeIsDark({ ground: [0.96, 0.96, 0.96], accent: [0, 0, 1] })).toBe(false);
    expect(sameTheme(DEFAULT_THEME, { ground: [...DEFAULT_THEME.ground], accent: [...DEFAULT_THEME.accent] })).toBe(true);
    expect(sameTheme(DEFAULT_THEME, { ground: [0.2, 0.08, 0.09], accent: [...DEFAULT_THEME.accent] })).toBe(false);
  });
});
