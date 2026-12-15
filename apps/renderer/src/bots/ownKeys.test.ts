import { expect, it } from "vitest";
import { botColor, botShape } from "@cadrega/contracts";
import { avatarLook, stillSvg } from "./cubo";

/**
 * From GPT-6 Astra's third reading (D4 and its control, review-tests/third-data.review.test.ts):
 * a Bot's colour or shape comes from a core, maybe another Computer's, and an inherited key
 * ("__proto__", "constructor") read from a plain table broke its drawing. Copied as written, plus
 * the shape side and "toString".
 */
it.each(["__proto__", "constructor", "toString"])("D4: an inherited key %s in a core's Bot colour or shape does not break the drawing", (value) => {
  expect(botColor(value)).toBe("blue");
  expect(botShape(value)).toBe("hex");
  expect(() => avatarLook(botShape("hex"), botColor(value))).not.toThrow();
});

it("control: hostile shape and colour are clamped and the still has no injected markup", () => {
  for (const value of ['"><style data-review-injected>body{display:none}</style>', "red;position:fixed"]) {
    const shape = botShape(value),
      look = avatarLook(shape, botColor(value));
    const svg = stillSvg({ shape, size: 24, ink: look.ink });
    expect(svg).not.toContain("data-review-injected");
    expect(svg).not.toContain("position:fixed");
  }
});
