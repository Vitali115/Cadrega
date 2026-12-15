import { describe, expect, it } from "vitest";
import { answer, windowUnits } from "./mediaQuery";

describe("media queries answered for the shell's window", () => {
  it("answers width and height for the window and leaves the rest to the browser", () => {
    const window = [1323, 867] as const;
    expect(answer("(max-width: 760px)", window)).toBe("(max-width: 0px)");
    expect(answer("(max-width:1100px)", window)).toBe("(max-width: 0px)");
    expect(answer("(min-width: 900px)", window)).toBe("(min-width: 0px)");
    expect(answer("(max-height: 900px) and (prefers-reduced-motion: reduce)", window)).toBe("(min-width: 0px) and (prefers-reduced-motion: reduce)");
    expect(answer("(prefers-color-scheme: dark)", window)).toBe("(prefers-color-scheme: dark)");
  });

  it("makes viewport lengths the window's", () => {
    expect(windowUnits("min(16vh, 150px) 24px 0")).toBe("min(calc(16 * var(--cc-window-vh, 1vh)), 150px) 24px 0");
    expect(windowUnits("max(40px, calc(38dvh - 9px))")).toBe("max(40px, calc(calc(38 * var(--cc-window-vh, 1vh)) - 9px))");
    expect(windowUnits("calc(100vw - 32px)")).toBe("calc(calc(100 * var(--cc-window-vw, 1vw)) - 32px)");
    expect(windowUnits("12px")).toBe("12px");
  });
});
