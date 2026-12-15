import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { computerName, NAME_MAX, OTHER_COMPUTER, shownName } from "./computers";

/**
 * The ONE rule for a computer's name, in TypeScript (computers.ts) and in the shell's Rust
 * (apps/shell/src/core.rs `computer_name_of`, `shown_name`), tied by SHARED VECTORS: the same file,
 * read by this test and by the shell's (core.rs, `the_name_rule_is_the_one_of_the_contracts`), each
 * name with the verdict both must give and the form a name someone else said is shown in.
 */
const { fallback, vectors } = JSON.parse(readFileSync(new URL("./fixtures/name-vectors.json", import.meta.url), "utf8")) as {
  fallback: string;
  vectors: Array<{ why: string; name: string; valid: string | null; shown: string }>;
};

it("every vector: computerName's verdict and shownName's form", () => {
  expect(OTHER_COMPUTER).toBe(fallback);
  for (const vector of vectors) {
    expect(computerName(vector.name) ?? null, vector.why).toBe(vector.valid);
    expect(shownName(vector.name), vector.why).toBe(vector.shown);
  }
});

it("the vectors cover what the rule is about", () => {
  const names = vectors.map((vector) => vector.name);
  expect(names).toContain("A".repeat(65));
  expect(names).toContain("");
  expect(names).toContain("   ");
  expect(names.some((name) => name.includes("\n"))).toBe(true);
  expect(names.some((name) => name.includes(" "))).toBe(true);
  for (const mark of ["‎", "‏", "؜", "‪", "‫", "‬", "‭", "‮", "⁦", "⁧", "⁨", "⁩"])
    expect(names.some((name) => name.includes(mark)), mark.codePointAt(0)!.toString(16)).toBe(true);
  expect(vectors.some((vector) => vector.valid && [...vector.valid].length === NAME_MAX && vector.valid.length > NAME_MAX)).toBe(true);
});
