import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEARCH } from "./sections";

// Settings' search opens Providers on the element that carries the row's
// `data-setting` (or Line's `id`): every entry must still find one on the cards' page.
const page = ["../ProviderSettings.tsx", "../AntigravitySetup.tsx", "./ProviderVersions.tsx"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");

describe("Settings › Providers keeps a row for every search entry", () => {
  const entries = SEARCH.filter((e) => e.section === "providers");
  it("has its entries", () => expect(entries.length).toBeGreaterThanOrEqual(4));
  for (const entry of entries)
    it(`«${entry.title}» finds ${entry.id}`, () => {
      expect(page.includes(`id="${entry.id}"`) || page.includes(`data-setting="${entry.id}"`)).toBe(true);
    });
});
