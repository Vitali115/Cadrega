// Settings › Orchestra in English: the words of the page, the size's lines and the Costellazione's
// follow the language in force, and come back to Italian with it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ORCHESTRA_SIZES, orchestraSettingsSchema } from "@cadrega/contracts";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";

vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../OrchestraMark", () => ({ OrchestraMark: () => null }));

const { OrchestraScene, OrchestraNumbers, sizeLines, sizeNumbers, sizeName, meterWords, SIZE_PRESETS } = await import("./OrchestraSize");
const { stallSay, stallLabel, accountDetail } = await import("./OrchestraAccounts");
const { budgetLine, quickBudgetLabel, forkChatsChoices } = await import("./OrchestraBudget");
const { constellationWords } = await import("./constellationLayout");
const { resonanceWords } = await import("./ResonanceScene");
const { Cell } = await import("@cadrega/client");

afterEach(() => resetI18nForTests());

const settings = orchestraSettingsSchema.parse({ enabled: true, size: "recommended", ...ORCHESTRA_SIZES.recommended });

it("says the sizes, their numbers and what they cost in English", () => {
  setLocale("en");
  expect(SIZE_PRESETS.map((p) => p.label)).toEqual(["Light", "Recommended", "Large", "Max", "Unlimited"]);
  expect(sizeName({ parallel: 6, depth: 3, total: 40, wakes: 30 })).toBe("Custom");
  expect(sizeNumbers(ORCHESTRA_SIZES.recommended)).toBe("4 at once · 2 levels · 24 chats · 24 wake-ups");
  expect(sizeNumbers({ parallel: 1, depth: 1, total: 1, wakes: 1 })).toBe("1 at once · 1 level · 1 chat · 1 wake-up");
  expect(sizeLines(ORCHESTRA_SIZES.recommended).allow).toBe("Up to 4 chats at work at once, on 2 levels. The tree grows to 24 chats, then asks you whether to go on.");
  expect(sizeLines({ parallel: 1, depth: 1, total: 5 }).cost).toBe(
    "One chat at a time finishes later, but keeps only one agent process open. With one level, started chats don’t start others. A bigger tree works longer without you.",
  );
  expect(meterWords(16)).toEqual({ word: "hot", label: "16 chats at work at once: hot" });
  expect(constellationWords(ORCHESTRA_SIZES.light)).toBe("Your chat at the center; one level: 8 chats on level 1. 2 work at once; the others wait for a turn.");
  expect(resonanceWords()).toBe("The constellation’s pearls trade light through the center. Drag to rotate the scene.");
});

it("draws the banner and the numbers in English, and in Italian again", () => {
  setLocale("en");
  const store = { state: new Cell(settings), update: vi.fn() };
  const html = renderToStaticMarkup(createElement(OrchestraScene, { store, settings }));
  expect(html).toContain('title="On: every session gets Orchestra’s tools."');
  expect(html).toContain('aria-label="Agents can start chats"');
  expect(html).toContain("<h2>Tree size</h2>");
  expect(html).toContain(">Recommended<");
  expect(renderToStaticMarkup(createElement(OrchestraNumbers, { store, settings }))).toContain("Set the numbers by hand");
  setLocale("it");
  expect(renderToStaticMarkup(createElement(OrchestraScene, { store, settings }))).toContain("<h2>Grandezza dell&#x27;albero</h2>");
});

it("says the accounts, the stall warning and the budget in English", () => {
  setLocale("en");
  expect(stallLabel(0)).toBe("never");
  expect(stallSay(1)).toBe("After a minute without a step, whoever started the chat is told it may be stuck.");
  expect(stallSay(12)).toContain("After 12 minutes");
  expect(accountDetail({ id: "codex:b", name: "API", provider: "codex", enabled: true, authType: "api_key" } as never).text).toBe("API key · pay per use");
  expect(budgetLine(0)).toContain("Empty: no budget.");
  expect(quickBudgetLabel(0)).toBe("None");
  expect(forkChatsChoices().map(([, label]) => label)).toEqual(["Bring a copy", "Leave with the original"]);
});
