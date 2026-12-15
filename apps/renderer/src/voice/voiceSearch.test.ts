import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEARCH } from "../settings/sections";

// Settings' search opens a page on the element that carries the row's
// `data-setting` (Line's `id`, or a control's own wrapper): every Voice entry
// must still find one in the page as A drew it.
const page = ["VoiceSettings.tsx", "DictationSettings.tsx"].map((f) => readFileSync(new URL(`./${f}`, import.meta.url), "utf8")).join("\n");

describe("Settings › Voice keeps a row for every search entry", () => {
  const entries = SEARCH.filter((e) => e.section === "voice");
  it("has its entries", () => expect(entries.length).toBeGreaterThanOrEqual(9));
  for (const entry of entries)
    it(`«${entry.title}» finds ${entry.id}`, () => {
      expect(page.includes(`id="${entry.id}"`) || page.includes(`data-setting="${entry.id}"`)).toBe(true);
    });
});
