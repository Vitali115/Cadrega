import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { lastSeen, seenWhen, seenWords } from "./computers";

/**
 * The ONE rule for when a Computer was last seen, in TypeScript (computers.ts) and in the shell's
 * Rust (apps/shell/src/seen.rs `when`, `words`), tied by SHARED VECTORS: the same file, read by this
 * test and by the shell's (`the_words_are_those_of_the_contracts`).
 */
const { vectors } = JSON.parse(readFileSync(new URL("./fixtures/seen-words.json", import.meta.url), "utf8")) as {
  vectors: Array<{ why: string; at: number | null; now: number; atOffset: number; nowOffset: number; when: string | null; words: string }>;
};

it("every vector: the words, and what follows «visto»", () => {
  for (const v of vectors) {
    expect(seenWords(v.at ?? undefined, v.now, v.atOffset, v.nowOffset), v.why).toBe(v.words);
    if (v.at !== null) expect(seenWhen(v.at, v.now, v.atOffset, v.nowOffset), v.why).toBe(v.when);
  }
});

it("the vectors cover what the rule is about", () => {
  const words = vectors.map((v) => v.words);
  for (const form of [/^visto oggi alle \d{1,2}:\d\d$/, /^visto ieri alle /, /^visto (lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica)$/, /^visto il \d+ \S+$/, /^visto il \d+ \S+ \d{4}$/, /^visto l'/, /º/, /^mai visto$/])
    expect(words.some((w) => form.test(w)), String(form)).toBe(true);
  expect(vectors.some((v) => v.atOffset !== v.nowOffset), "an offset that changed between the two moments").toBe(true);
  expect(vectors.some((v) => v.atOffset < 0), "a zone west of Greenwich").toBe(true);
});

it("in this process's zone, a moment of today is today and nothing seen is never seen", () => {
  const now = Date.now();
  expect(lastSeen(now, now)).toMatch(/^visto oggi alle /);
  expect(lastSeen(undefined, now)).toBe("mai visto");
});
