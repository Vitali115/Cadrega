import { describe, expect, it } from "vitest";
import { acceptCleanedDictation, removedWords } from "./prompts";

/**
 * The whole symbol class (fifth review), as a property rather than examples:
 * every printable ASCII character that is not a letter or a digit, in every
 * position a cleanup could touch, deleted or swapped for another such
 * character, at every level, is either refused by the filter or held for the
 * person's review (removed: true). Never accepted as «nothing changed».
 */
const SYMBOLS = Array.from({ length: 126 - 33 + 1 }, (_, i) => String.fromCharCode(33 + i)).filter((c) => !/[A-Za-z0-9]/.test(c));
const LEVELS = ["light", "medium", "strong"] as const;
/** Where a symbol sits: the sentence with it, built around a marker «§». */
const POSITIONS: Record<string, (c: string) => string> = {
  "standalone between two words": (c) => `apri ${c} file`,
  "leading a word": (c) => `apri ${c}file adesso`,
  "trailing a non-letter token": (c) => `apri file42${c} adesso`,
  "inside a token": (c) => `apri fi${c}le adesso`,
};
/** What a cleanup may do to it: delete it, or put another symbol in its place. */
function edits(position: (c: string) => string, symbol: string) {
  const raw = position(symbol);
  const outs = [position("").replace(/ {2,}/g, " ")];
  for (const other of SYMBOLS) if (other !== symbol) outs.push(position(other));
  return { raw, outs };
}

describe("every symbol is code: a cleanup cannot delete or change one unseen", () => {
  let cases = 0;
  for (const level of LEVELS)
    for (const [where, position] of Object.entries(POSITIONS))
      it(`${level}: a symbol ${where}`, () => {
        for (const symbol of SYMBOLS) {
          const { raw, outs } = edits(position, symbol);
          for (const out of outs) {
            cases++;
            const accepted = acceptCleanedDictation(raw, out, level);
            // Refused, or held: «removed» true means the person sees it before it goes.
            if (accepted !== null) expect(removedWords(raw, out), `${level} «${raw}» → «${out}»`).toBe(true);
          }
        }
      });
  it("counts every case", () => {
    expect(SYMBOLS).toHaveLength(32);
    expect(cases).toBe(LEVELS.length * Object.keys(POSITIONS).length * SYMBOLS.length * SYMBOLS.length);
  });
});

describe("the other way: commas, final periods and capitals alone still send", () => {
  const said = [
    "apri il file e poi lancia i test",
    "allora apri il file poi dimmi se passa",
    "Ci vediamo martedì alle dieci per rivedere la pull request",
    "controlla la funzione transcribe e dimmi cosa non va",
  ];
  const variants = (s: string) => [
    `${s[0]!.toUpperCase()}${s.slice(1)}.`,
    `${s},`.replace(/ e /, ", e "),
    s.replace(/ poi /, ", poi ").replace(/^./, (c) => c.toUpperCase()) + "!",
    s.toUpperCase(),
    s.replace(/ /, ", ") + "?",
  ];
  for (const level of LEVELS)
    it(`${level}: accepted with removed false`, () => {
      for (const raw of said)
        for (const out of variants(raw)) {
          expect(acceptCleanedDictation(raw, out, level), `«${raw}» → «${out}»`).toBe(out);
          expect(removedWords(raw, out), `«${raw}» → «${out}»`).toBe(false);
        }
    });
});
