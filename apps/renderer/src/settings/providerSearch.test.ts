import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEARCH, WELCOME_ROW } from "./sections";

// Settings' search opens Providers on the element that carries the row's
// `data-setting` (or Line's `id`): every entry must still find one on the cards' page.
const page = ["../ProviderSettings.tsx", "../AntigravitySetup.tsx", "./ProviderVersions.tsx"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");

describe("Settings › Providers keeps a row for every search entry", () => {
  // «Benvenuto» is no row: found by the search, it opens the welcome itself (Settings.tsx `openHit`).
  const entries = SEARCH.filter((e) => e.section === "providers" && e.id !== WELCOME_ROW);
  it("has its entries", () => expect(entries.length).toBeGreaterThanOrEqual(4));
  it("opens the welcome from its result instead of looking for a row", () => {
    expect(SEARCH.some((e) => e.id === WELCOME_ROW)).toBe(true);
    expect(page).not.toContain(WELCOME_ROW);
    const shell = readFileSync(new URL("./Settings.tsx", import.meta.url), "utf8");
    expect(shell).toMatch(/if \(!keep && hit\.row === WELCOME_ROW && welcome\) \{\s*onClose\(\);\s*welcome\(\{ manual: true \}\);\s*return;/);
  });
  for (const entry of entries)
    it(`«${entry.title}» finds ${entry.id}`, () => {
      expect(page.includes(`id="${entry.id}"`) || page.includes(`data-setting="${entry.id}"`)).toBe(true);
    });
});
