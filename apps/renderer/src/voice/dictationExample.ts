import type { DictationCleanupLevel } from "@cadrega/contracts";

/**
 * The example Settings › Voice › Dictation shows: one sentence as it was said,
 * and what each cleanup level lets in. Each level's text is accepted by the
 * cleanup's own filter at its level and refused at the level below
 * (`acceptCleanedDictation`, dictationExample.test.ts), so the page shows what
 * the filter really does. It stays in Italian, the language it is spoken in.
 */
export const SAID = "Ehm, apri apri package.json e lancia i test, no aspetta, la build e dimmi se passa.";
export const BECOMES: Record<DictationCleanupLevel, string> = {
  light: "Apri apri package.json e lancia i test, no aspetta, la build e dimmi se passa.",
  medium: "Apri apri package.json e lancia la build e dimmi se passa.",
  strong: "Apri package.json e lancia la build e dimmi se passa.",
};

/** What each level deletes, in the filter's own terms (prompts.ts). */
export const LEVEL_SAYS: Record<DictationCleanupLevel, string> = {
  light: "Removes hesitations and filler words (ehm, allora, cioè, tipo, praticamente…).",
  medium: "Also removes what you correct while speaking: the words taken back and the correcting word (no, anzi, aspetta…), keeping what you meant.",
  strong: "Also removes words said twice in a row.",
};

export interface ExamplePiece {
  text: string;
  /** Deleted by the level: drawn crossed out. */
  gone: boolean;
}

/** A token as the filter compares a word: without its final sentence punctuation, in lower case. */
const key = (token: string) => token.replace(/[.,;:!?…]+$/, "").toLowerCase();

/**
 * The said sentence in runs, each kept or deleted: one greedy left-to-right
 * alignment, each word of the cleaned text matched as early as it can be, as the
 * filter aligns them (so of «apri apri» the second goes). The crossed-out words
 * are therefore exactly what the level's text leaves out, never a guess.
 */
export function exampleMarks(said: string, cleaned: string): ExamplePiece[] {
  const out = cleaned.split(/\s+/).filter(Boolean).map(key);
  const pieces: ExamplePiece[] = [];
  let next = 0;
  for (const token of said.split(/\s+/).filter(Boolean)) {
    const gone = !(next < out.length && key(token) === out[next]);
    if (!gone) next++;
    const last = pieces[pieces.length - 1];
    if (last && last.gone === gone) last.text += ` ${token}`;
    else pieces.push({ text: token, gone });
  }
  return pieces;
}
