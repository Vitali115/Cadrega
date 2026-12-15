import { expect, it } from "vitest";
import { computerName, FORMAT_CHARACTERS, NAME_MAX, nameProblem, shownName } from "./computers";

/**
 * The ONE rule for a computer's name (GPT-6.2 Astra's eighth reading, finding 5): the page, the
 * helper, the commands, the trust list, a Computer's file and the hello take it from here; the
 * shell's title (apps/shell/src/core.rs) copies it.
 */
const BIDI = [0x61c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];

it("a name is one line of 1 to 64 characters, read in the order it was typed", () => {
  expect(computerName("  Mac mini  ")).toBe("Mac mini");
  expect(computerName("é".repeat(NAME_MAX))).toBe("é".repeat(NAME_MAX));
  expect(computerName("😀".repeat(NAME_MAX))).toBe("😀".repeat(NAME_MAX)); // characters, not UTF-16 units
  expect(computerName("a".repeat(NAME_MAX + 1))).toBeUndefined();
  for (const bad of ["", "   ", "Sala\nNord", "Sala\rNord", "a\tb", "a\u0000b", "a\u0085b", "a\u2028b", "a\u2029b", "a\u00adb", "a\u200bb", "a\ufeffb", "\ud800", 42, null, undefined])
    expect(computerName(bad), JSON.stringify(bad)).toBeUndefined();
  for (const mark of BIDI) expect(computerName(`Studio${String.fromCodePoint(mark)}`), mark.toString(16)).toBeUndefined();
});

it("the format characters are listed as Unicode's Cf, every bidirectional control among them (what Rust copies)", () => {
  for (const [from, to] of FORMAT_CHARACTERS) for (let c = from; c <= to; c++) expect(/\p{Cf}/u.test(String.fromCodePoint(c)), c.toString(16)).toBe(true);
  for (const mark of BIDI) expect(FORMAT_CHARACTERS.some(([from, to]) => from <= mark && mark <= to), mark.toString(16)).toBe(true);
  let listed = 0;
  for (const [from, to] of FORMAT_CHARACTERS) listed += to - from + 1;
  let cf = 0;
  for (let c = 0; c <= 0x10ffff; c++) if ((c < 0xd800 || c > 0xdfff) && /\p{Cf}/u.test(String.fromCodePoint(c))) cf++;
  // This engine's Unicode may know more format characters than the list: then add them here and in core.rs.
  expect(listed).toBeLessThanOrEqual(cf);
});

it("a name someone else said is shown on one line, cut, or replaced; never refused into nothing", () => {
  expect(shownName("Sala\nNord\u202c")).toBe("Sala Nord");
  expect(shownName("\u202eMac\u2066")).toBe("Mac");
  expect(shownName("x".repeat(200))).toBe("x".repeat(NAME_MAX));
  expect(shownName("😀".repeat(200))).toBe("😀".repeat(NAME_MAX));
  expect(shownName("\n\u202e")).toBe("un altro Computer");
  expect(shownName(7)).toBe("un altro Computer");
});

it("the page says what is wrong with a typed name, by the same rule", () => {
  expect(nameProblem("Studio")).toBeUndefined();
  expect(nameProblem("  ")).toBe("Scrivi un nome.");
  expect(nameProblem("a".repeat(NAME_MAX + 1))).toBe(`Al massimo ${NAME_MAX} caratteri.`);
  expect(nameProblem("Sala\u202eNord")).toMatch(/una riga/);
  expect(nameProblem("Sala\nNord")).toMatch(/una riga/);
});
