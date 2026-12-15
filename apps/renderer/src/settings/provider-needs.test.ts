import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, Push } from "@cadrega/contracts";
import { modelStore } from "../models";

// The page's media queries, read on import by the appearance store: a page with no preference.
vi.hoisted(() => {
  const query = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = query;
  (globalThis as any).window ??= globalThis;
});
// They touch the page on import, and none decides what a card says.
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../AntigravitySetup", () => ({ AntigravitySetup: () => null }));
vi.mock("./ProviderVersions", () => ({ ProviderVersions: () => null }));
import { ProviderSettings } from "../ProviderSettings";
import { appearanceStore } from "../appearance";
import { SettingsNavContext, useSettingsNav } from "./controls";
import { modalSection, settingsTarget, providersAt } from "./sections";

/**
 * Settings › Providers says what an account needs on that account's card, from the same field the
 * island's standing notice reads (`Client.accountNeeds`, the core's `accounts` push): one source,
 * two readers (docs/notch.md).
 */
it("a card says what its account needs, read from the `accounts` push the island reads", () => {
  let push: (push: Push) => void = () => {};
  const client = new Client({
    request: async () => null,
    subscribe: (listener: (push: Push) => void) => {
      push = listener;
      return () => {};
    },
  } as any);
  const catalog: ModelCatalog = {
    models: [],
    errors: {},
    accounts: [
      { id: "claude:work", provider: "claude", kind: "apiKey", name: "Lavoro", managed: true, enabled: true, state: "connected" },
      { id: "claude:home", provider: "claude", kind: "account", name: "Casa", managed: true, enabled: true, state: "connected" },
    ],
  } as ModelCatalog;
  modelStore(client).catalog.set(catalog);
  const draw = () => renderToStaticMarkup(createElement(ProviderSettings, { client, initialAccount: "claude:work" }));
  expect(draw()).not.toContain("Chiave non valida");
  push({ type: "accounts", needs: { "claude:work": "key", "claude:home": "billing" }, only: "needs" });
  expect(client.accountNeeds.get()).toEqual({ "claude:work": "key", "claude:home": "billing" });
  const html = draw();
  expect(html).toContain("Lavoro, Chiave non valida");
  expect(html).toContain("Casa, Pagamento rifiutato");
  // The card the island's «Apri» named is the one open, with what Cadrega can do for it.
  expect(html.match(/Cambia chiave API/g)).toHaveLength(1);
  push({ type: "accounts", needs: {}, only: "needs" });
  expect(draw()).not.toContain("Chiave non valida");
});

it("«Apri» on an account is one string the shell carries as the section", () => {
  expect(providersAt("claude:work")).toBe("providers/claude:work");
  expect(settingsTarget("providers/claude:work")).toEqual({ section: "providers", account: "claude:work" });
  expect(settingsTarget("providers")).toEqual({ section: "providers" });
  expect(settingsTarget("styles/claude:work")).toEqual({ section: "styles" });
  expect(settingsTarget("nowhere")).toEqual({});
});

it("keeps picker order, each account's limits and the saved default in the head on both tabs", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const store = modelStore(client);
  const look = appearanceStore(client).state;
  const order = ["claude:home", "claude:work"];
  look.set({ ...look.get(), providers: { ...look.get().providers, order } });
  const slot = { provider: "claude", providerInstanceId: "claude:home", model: "opus", effort: "high", fast: false } as const;
  store.catalog.set({
    models: [{ ...slot, label: "Opus", efforts: ["high"], description: "", isDefault: true }],
    errors: {},
    accounts: [
      { id: "claude:work", provider: "claude", kind: "apiKey", name: "Lavoro", managed: true, enabled: true, state: "connected" },
      { id: "claude:home", provider: "claude", kind: "account", name: "Casa", managed: true, enabled: true, state: "connected" },
    ],
  });
  store.loadout.set({ defaultSlot: 1, slots: [null, slot, null, null, null] });
  client.usage.set({
    scannedAt: null, scanning: false, timeZone: "Europe/Rome",
    accounts: [{
      instanceId: "claude:home", provider: "claude", tokens: null,
      limits: { source: "live", checkedAt: 1, windows: [
        { id: "session", kind: "session", usedPercent: 44 },
        { id: "week", kind: "weekly", usedPercent: 82 },
      ] },
    }],
  });
  function Panel({ activeTab }: { activeTab: string }) {
    const value = { ...useSettingsNav(), section: "providers", tabs: modalSection("providers").tabs, activeTab };
    return createElement(SettingsNavContext.Provider, { value }, createElement(ProviderSettings, { client }));
  }
  const account = renderToStaticMarkup(createElement(Panel, { activeTab: "account" }));
  const models = renderToStaticMarkup(createElement(Panel, { activeTab: "modelli" }));
  for (const html of [account, models]) {
    // The head is one flat card that the tabs name once it is out of sight: the section's name and its count…
    expect(html).toContain('<header class="st-mhero is-flat pvx-limits" data-st-title="">');
    expect(html).toContain("<h1>Provider e modelli</h1>");
    expect(html).toContain("<b>2</b> account · <b>1</b> provider");
    // …the Usage panel's limits in Italian, a gauge per account that has some: Casa's, pressed to open it,
    // with what runs out first as its figure (its week)…
    expect(html).toContain('<section class="uw-limits is-plain" aria-label="Limiti per account">');
    expect(html).toMatch(/<button type="button" class="ul-tile" data-account="claude:home" data-tip="Casa · 5 ore 56% rimasto · Settimana 18% rimasto · letto [^"]+"/);
    expect(html).toContain('<span class="ul-fig is-low">18%</span>');
    // …Lavoro, a key, among the others…
    expect(html).not.toContain('data-account="claude:work"');
    expect(html).toContain('data-tip="Lavoro: A consumo"');
    expect(html).toContain(">+1<");
    // …and the default model with «Aggiungi».
    expect(html).toContain("Opus · Alto");
    expect(html).toContain('aria-label="Aggiungi un account"');
    // Nothing of the fan of cards is left.
    expect(html).not.toMatch(/pvx-(deck|fan-card|spine|face)/);
  }
  // The list under it keeps the picker's order.
  expect(account).toMatch(/aria-label="Casa, Collegato\. [\s\S]*aria-label="Lavoro, Chiave salvata, API key\. /);
  expect(account).toContain('data-setting="add-account"');
  expect(account).not.toContain('data-setting="loadout"');
  expect(models).not.toContain('data-setting="add-account"');
  expect(models.match(/data-slot="/g)).toHaveLength(5);
});

it("says in the list which account is at its limit, and until when", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  modelStore(client).catalog.set({
    models: [],
    errors: {},
    accounts: [
      { id: "claude:full", provider: "claude", kind: "account", name: "Pieno", managed: true, enabled: true, state: "connected" },
      { id: "claude:free", provider: "claude", kind: "account", name: "Libero", managed: true, enabled: true, state: "connected" },
      { id: "claude:model", provider: "claude", kind: "account", name: "Modello", managed: true, enabled: true, state: "connected" },
    ],
  } as ModelCatalog);
  client.usage.set({
    scannedAt: null, scanning: false, timeZone: "Europe/Rome",
    accounts: [
      { instanceId: "claude:full", provider: "claude", tokens: null, limits: { source: "live", checkedAt: 1, windows: [
        { id: "session", kind: "session", usedPercent: 12 },
        { id: "week", kind: "weekly", usedPercent: 100, resetsAt: Date.now() + 2 * 86_400_000 },
      ] } },
      { instanceId: "claude:free", provider: "claude", tokens: null, limits: { source: "live", checkedAt: 1, windows: [{ id: "week", kind: "weekly", usedPercent: 99 }] } },
      // Only one model's week is empty: the account still works with the others.
      { instanceId: "claude:model", provider: "claude", tokens: null, limits: { source: "live", checkedAt: 1, windows: [
        { id: "week", kind: "weekly", usedPercent: 40 },
        { id: "week_fable", kind: "weekly", model: "Fable", usedPercent: 100 },
      ] } },
    ],
  });
  const html = renderToStaticMarkup(createElement(ProviderSettings, { client }));
  // Beside its name, and in what the row says to someone who does not see it; the other account has no tag.
  expect(html).toMatch(/<span class="pvx-account-name"><b>Pieno<\/b><span class="st-tag is-warn">Al limite fino a [a-z]{3},? \d\d:\d\d<\/span><\/span>/);
  expect(html).toMatch(/aria-label="Pieno, Collegato, al limite fino a [a-z]{3},? \d\d:\d\d\. /);
  expect(html).toContain('<span class="pvx-account-name"><b>Libero</b></span>');
  // A model's week alone: the tag names the model, and no time when the core gave none.
  expect(html).toContain('<span class="pvx-account-name"><b>Modello</b><span class="st-tag is-warn">Fable al limite</span></span>');
  expect(html).toContain('aria-label="Modello, Collegato, Fable al limite. ');
  expect(html.match(/st-tag is-warn/g)).toHaveLength(2);
});
