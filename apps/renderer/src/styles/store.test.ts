import { expect, it, vi } from "vitest";
import { CERTIFIED_STYLES, flatStyle, styleDocSchema, styleSheet } from "@cadrega/contracts";

// From GPT-6 Astra's second review (S4, review-tests/second-style.review.test.ts): a style from the
// core, never checked at run time, injected CSS covering the whole interface. Kept as Astra wrote it;
// plus styleSheet() itself, where data becomes CSS, refusing the same document.
it("S4: style data from the core does not inject rules into the page", async () => {
  const sheets: Array<{ textContent: string }> = [];
  const doc = structuredClone(flatStyle());
  (doc.materials.page.fill as { top: string }).top = '#000000;}body::before{content:"Review";position:fixed;inset:0;z-index:2147483647;background:red} :root{--pad:0';
  expect(styleDocSchema.safeParse(doc).success).toBe(false);
  expect(styleSheet(doc)).toBe("");
  vi.stubGlobal("document", { getElementById: () => null, createElement: () => ({ id: "", textContent: "" }), head: { append: (e: { textContent: string }) => sheets.push(e) } });
  try {
    const { StyleStore } = await import("./store");
    const client = { pushes: { add: () => {} }, request: async (q: { method: string }) => (q.method === "style.list" ? { active: doc.id, botLight: false, styles: [] } : doc) };
    await new StyleStore(client as never).refresh();
    expect(sheets.map((x) => x.textContent).join("")).not.toContain("body::before");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("the certified styles are valid styles: the check refuses nothing real", () => {
  for (const style of CERTIFIED_STYLES) expect(styleDocSchema.safeParse(style).success, style.id).toBe(true);
  expect(CERTIFIED_STYLES.some((style) => styleSheet(style) !== "")).toBe(true);
});
