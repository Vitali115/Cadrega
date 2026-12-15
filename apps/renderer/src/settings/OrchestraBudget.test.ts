import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { orchestraSettingsSchema, type OrchestraSettings } from "@cadrega/contracts";

// The usage page's money functions sit beside its marks, which touch the page on import.
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));

const { BudgetLine, ForkChatsLine, budgetLine, budgetText, parseBudget, quickBudgetLabel } = await import("./OrchestraBudget");

const settings = (change: Partial<OrchestraSettings> = {}) => orchestraSettingsSchema.parse({ enabled: true, ...change });

describe("the budget of one tree (W1)", () => {
  it("is none until the person writes one, and the base settings say so", () => {
    expect(orchestraSettingsSchema.parse({}).budget).toBe(0);
    expect(budgetText(0)).toBe("");
    expect(budgetText(15)).toBe("15");
    expect(budgetText(12.5)).toBe("12.50");
  });

  it("reads dollars as a person writes them, and nothing that is not an amount", () => {
    expect(parseBudget("15")).toBe(15);
    expect(parseBudget(" $15 ")).toBe(15);
    expect(parseBudget("15.5")).toBe(15.5);
    expect(parseBudget("15,50")).toBe(15.5);
    expect(parseBudget("")).toBe(0);
    expect(parseBudget("0")).toBe(0);
    expect(parseBudget("15.")).toBe(15);
    expect(parseBudget("15.123")).toBeNull();
    expect(parseBudget("abc")).toBeNull();
    expect(parseBudget("-3")).toBeNull();
    expect(parseBudget("200000")).toBeNull();
  });

  it("draws a field with the dollar sign and says what happens when the budget is reached", () => {
    const store = { update: vi.fn() };
    const html = renderToStaticMarkup(createElement(BudgetLine, { store, settings: settings({ budget: 15 }), off: false }));
    expect(html).toContain('data-setting="orchestra-budget"');
    expect(html).toContain("Budget di un lavoro");
    expect(html).toContain('value="15"');
    expect(html).toContain(">$</span>");
    expect(html).toContain("arrivano a $15 in tutto, non ne parte nessuna nuova e Cadrega chiede a te se concedere di più");
    const none = renderToStaticMarkup(createElement(BudgetLine, { store, settings: settings(), off: false }));
    expect(none).toContain('placeholder="nessuno"');
    expect(none).toContain('value=""');
    expect(none).toContain("Vuoto: nessun budget.");
    expect(budgetLine(0)).not.toContain("$");
    // Orchestra off: the field is too, and the chips.
    const off = renderToStaticMarkup(createElement(BudgetLine, { store, settings: settings(), off: true }));
    expect(off.match(/disabled=""/g)).toHaveLength(6);
  });

  it("offers the usual amounts as chips, the one in force chosen, none for an amount of one's own", () => {
    const store = { update: vi.fn() };
    const chips = (budget: number) =>
      [...renderToStaticMarkup(createElement(BudgetLine, { store, settings: settings({ budget }), off: false })).matchAll(/role="radio" aria-checked="(true|false)"[^>]*>(?:<span class="st-tile-label">)?([^<]+)/g)].map(
        (m) => `${m[2]}${m[1] === "true" ? "*" : ""}`,
      );
    expect(chips(15)).toEqual(["$5", "$15*", "$25", "$50", "Nessuno"]);
    expect(chips(0)).toEqual(["$5", "$15", "$25", "$50", "Nessuno*"]);
    expect(chips(12.5)).toEqual(["$5", "$15", "$25", "$50", "Nessuno"]);
    expect(quickBudgetLabel(50)).toBe("$50");
    // What a chip writes is in orchestraSettings.save.test.ts, through the page and its store.
  });
});

describe("what a fork does with the chats (W1)", () => {
  it("brings copies by default, each way said in a line with the menu's say for one fork", () => {
    expect(orchestraSettingsSchema.parse({}).forkChats).toBe("copy");
    const store = { update: vi.fn() };
    const copy = renderToStaticMarkup(createElement(ForkChatsLine, { store, settings: settings() }));
    expect(copy).toContain('data-setting="orchestra-fork-chats"');
    expect(copy).toMatch(/role="radio" aria-checked="true"[^>]*>Porta una copia</);
    expect(copy).toContain(">Lasciale all&#x27;originale<");
    expect(copy).toContain("Il menu del fork può scegliere diversamente ogni volta.");
    const leave = renderToStaticMarkup(createElement(ForkChatsLine, { store, settings: settings({ forkChats: "leave" }) }));
    expect(leave).toMatch(/role="radio" aria-checked="true"[^>]*>Lasciale all&#x27;originale</);
    // Never disabled: chats started before Orchestra was turned off can still be forked.
    expect(leave).not.toContain("disabled");
    expect(leave).toContain("Le chat avviate restano alla chat originale");
  });
});
