import { describe, expect, it } from "vitest";
import { DICTATION_CLEANUP_LEVELS, type DictationCleanupLevel } from "@cadrega/contracts";
import { acceptCleanedDictation, removedWords } from "../../../../packages/core/src/dictation/prompts";
import { BECOMES, SAID, exampleMarks } from "./dictationExample";

// The example Settings shows must tell the truth: what each level lets in is what
// the cleanup's REAL filter accepts at that level, and the words drawn crossed
// out are exactly the ones it deletes.
const below: Partial<Record<DictationCleanupLevel, DictationCleanupLevel>> = { medium: "light", strong: "medium" };
const gone = (level: DictationCleanupLevel) =>
  exampleMarks(SAID, BECOMES[level])
    .filter((p) => p.gone)
    .map((p) => p.text);

describe("the dictation example, against the cleanup's own filter", () => {
  for (const level of DICTATION_CLEANUP_LEVELS) {
    it(`${level}: the filter lets its text in, and the level below does not`, () => {
      expect(acceptCleanedDictation(SAID, BECOMES[level], level)).toBe(BECOMES[level]);
      if (below[level]) expect(acceptCleanedDictation(SAID, BECOMES[level], below[level])).toBeNull();
      // Words really went (the text is held for review with «Originale»).
      expect(removedWords(SAID, BECOMES[level])).toBe(true);
    });

    it(`${level}: what is kept, read in order, is the text that goes in`, () => {
      const kept = exampleMarks(SAID, BECOMES[level])
        .filter((p) => !p.gone)
        .map((p) => p.text)
        .join(" ");
      // The same words, as the filter compares them: only case and sentence punctuation may differ.
      expect(removedWords(kept, BECOMES[level])).toBe(false);
      // Nothing but deletions: every said token is either kept or crossed out, in order.
      expect(
        exampleMarks(SAID, BECOMES[level])
          .map((p) => p.text)
          .join(" "),
      ).toBe(SAID);
    });
  }

  it("crosses out each level's own deletions: fillers, then the correction, then the repetition", () => {
    expect(gone("light")).toEqual(["Ehm,"]);
    expect(gone("medium")).toEqual(["Ehm,", "i test, no aspetta,"]);
    // Of «apri apri» the second goes, as the filter's greedy alignment keeps the first.
    expect(gone("strong")).toEqual(["Ehm,", "apri", "i test, no aspetta,"]);
    expect(exampleMarks(SAID, BECOMES.strong).slice(0, 3)).toEqual([
      { text: "Ehm,", gone: true },
      { text: "apri", gone: false },
      { text: "apri", gone: true },
    ]);
  });

  it("each deleted run is one the filter allows at its level, judged on its own", () => {
    // Taking out only the medium's correction is refused at light and allowed at medium.
    const onlyCorrection = "Ehm, apri apri package.json e lancia la build e dimmi se passa.";
    expect(acceptCleanedDictation(SAID, onlyCorrection, "light")).toBeNull();
    expect(acceptCleanedDictation(SAID, onlyCorrection, "medium")).toBe(onlyCorrection);
    // Taking out only the repetition is refused below strong.
    const onlyRepeat = "Ehm, apri package.json e lancia i test, no aspetta, la build e dimmi se passa.";
    expect(acceptCleanedDictation(SAID, onlyRepeat, "medium")).toBeNull();
    expect(acceptCleanedDictation(SAID, onlyRepeat, "strong")).toBe(onlyRepeat);
  });
});
