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
  // No account has limits to show: no ticks are drawn for them.
  expect(draw()).not.toContain("pvx-meter");
  push({ type: "accounts", needs: { "claude:work": "key", "claude:home": "billing" }, only: "needs" });
  expect(client.accountNeeds.get()).toEqual({ "claude:work": "key", "claude:home": "billing" });
  const html = draw();
  expect(html).toContain("Lavoro, Chiave non valida");
  expect(html).toContain("Casa, Pagamento rifiutato");
  // The need is the card's one state word, and a key that is refused is entered again from its card.
  expect(html).toMatch(/<article role="listitem" data-card="true" data-account="claude:work" data-state="todo"[\s\S]*?<div class="pvx-problem"><span class="pvx-copy"><b>Chiave non valida<\/b><\/span><button type="button" class="pvx-act" data-row-act="key">Inserisci chiave</);
  expect(html).toMatch(/<article role="listitem" data-card="true" data-account="claude:home" data-state="todo"[\s\S]*?<b>Pagamento rifiutato<\/b>/);
  expect(html.match(/data-row-act="key"/g)).toHaveLength(1);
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

it("keeps picker order, each account's limits on its card and the saved default in the head on both tabs", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const store = modelStore(client);
  const look = appearanceStore(client).state;
  const order = ["claude:home", "claude:work"];
  look.set({ ...look.get(), providers: { ...look.get().providers, order } });
  const slot = { provider: "claude", providerInstanceId: "claude:home", model: "opus", effort: "high", fast: false } as const;
  store.catalog.set({
    // Each account lists a model: both can run chats.
    models: [
      { ...slot, label: "Opus", efforts: ["high"], description: "", isDefault: true },
      { ...slot, providerInstanceId: "claude:work", accountName: "Lavoro", model: "sonnet", label: "Sonnet", efforts: ["high"], description: "", isDefault: false },
    ],
    errors: {},
    accounts: [
      { id: "claude:work", provider: "claude", kind: "apiKey", name: "Lavoro", managed: true, enabled: true, state: "connected" },
      { id: "claude:home", provider: "claude", kind: "account", name: "Casa", managed: true, enabled: true, state: "connected" },
    ],
  });
  store.loadout.set({ defaultSlot: 1, slots: [null, slot, null, null, null] });
  // The catalog is read: the head counts what it found.
  store.readState.set("read");
  client.usage.set({
    scannedAt: null, scanning: false, timeZone: "Europe/Rome",
    accounts: [{
      instanceId: "claude:home", provider: "claude", tokens: null,
      limits: { source: "live", checkedAt: 1, windows: [
        { id: "session", kind: "session", windowMinutes: 300, usedPercent: 44 },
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
    // The head is the same on every tab, and the tabs name the section once it is out of sight: its name…
    const head = html.slice(html.indexOf('<header class="pvx-head" data-st-title="">'), html.indexOf("</header>"));
    expect(head).toContain("<h1>Provider e modelli</h1>");
    // …what a new chat starts with (the saved default: the second shortcut, Casa's Opus), chosen from its menu…
    expect(head).toMatch(/<span>Nuove chat con<\/span><button type="button" class="pvx-default-pick" data-default-model="1" aria-label="Modello predefinito" aria-haspopup="menu" aria-expanded="false" title="Modello predefinito · Casa · Alto">/);
    expect(head).toMatch(/<img class="provider-relief" data-relief="claude" src="[^"]*claude\.png" width="18" height="18"[^>]*\/><span>Opus<\/span>/);
    // …and the one «Aggiungi account», which opens its menu.
    expect(html.match(/data-setting="add-account"/g)).toHaveLength(1);
    expect(head).toMatch(/data-setting="add-account" aria-label="Aggiungi un account" aria-haspopup="menu" aria-expanded="false">[\s\S]*?<span>Aggiungi account<\/span><\/button>/);
    // The gauges are no longer a strip in the head, and nothing of the fan of cards is left.
    expect(html).not.toMatch(/uw-limits|ul-tile|pvx-limits|pvx-(deck|fan-card|spine|face)/);
  }
  // The cards keep the picker's order, each said for who does not see it.
  expect(account).toMatch(/aria-label="Casa, Pronto\. [\s\S]*aria-label="Lavoro, Pronto, API key\. /);
  expect([...account.matchAll(/data-card="true" data-account="([a-z:]+)"/g)].map((m) => m[1])).toEqual(order);
  // Casa's limits on its own card, as ticks; new chats start on it, said beside its name.
  const casa = account.match(/<article role="listitem" data-card="true" data-account="claude:home"[\s\S]*?<\/article>/)![0];
  expect(casa).toContain('<span class="pvx-name"><b>Casa</b><span class="pvx-tag">Predefinito</span></span>');
  expect([...casa.matchAll(/<span class="pvx-meter-label">([^<]+)<\/span>[\s\S]*?<strong>(\d+)%<\/strong>/g)].map((m) => [m[1], m[2]])).toEqual([["5 ore", "44"], ["Settimana", "82"]]);
  // Lavoro, a key, has none to read: said, not drawn.
  const lavoro = account.match(/<article role="listitem" data-card="true" data-account="claude:work"[\s\S]*?<\/article>/)![0];
  expect(lavoro).not.toContain("pvx-meter");
  expect(lavoro).toContain("Consumi non disponibili");
  expect(lavoro).not.toContain("Predefinito");
  expect(account).toContain('<span class="pvx-hint" data-pvx-count="true">2 collegati</span>');
  expect(account).not.toContain('data-setting="loadout"');
  // The tabs' bar has the tab's own action: the look at the computer on Account, the export on Modelli.
  expect(account).toMatch(/<div class="st-tabs-actions"><button type="button" class="pvx-plain" data-action="recheck">[\s\S]*?Rileva di nuovo<\/span><\/button>/);
  expect(models).not.toContain('data-action="recheck"');
  expect(models).toMatch(/<div class="st-tabs-actions"><button type="button" class="pvx-plain" aria-label="Esporta modelli" data-action="export">[\s\S]*?Esporta<\/span><\/button>/);
  expect(models).not.toContain('data-setting="providers"');
  expect(models).not.toContain("data-card=");
  expect(models.match(/data-slot="/g)).toHaveLength(5);
  // The saved default is the second shortcut, starred; the others wait for a model.
  expect(models).toMatch(/class="pvx-slot is-set is-default"[^>]*data-slot="1"/);
  expect(models.match(/class="pvx-slot"/g)).toHaveLength(4);
});

it("says in the list which account is at its limit, and until when", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const fable = (id: string, name: string) => ({ provider: "claude", providerInstanceId: id, accountName: name, model: "fable", label: "Fable", efforts: [], effort: "", description: "", fast: false, isDefault: false });
  modelStore(client).catalog.set({
    // Each account lists a model: it can run chats, whatever its limits say.
    models: [fable("claude:full", "Pieno"), fable("claude:free", "Libero"), fable("claude:model", "Modello")],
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
  const card = (id: string) => html.match(new RegExp(`<article role="listitem" data-card="true" data-account="${id}"[\\s\\S]*?</article>`))![0];
  // Its own window with nothing left: said under the card, with when it refills and the way to its limits,
  // and in what the card says to someone who does not see it.
  const full = card("claude:full");
  expect(full).toContain('data-state="limit"');
  expect(full).toContain("pvx-card is-attention");
  expect(full).toMatch(/<div class="pvx-problem"><span class="pvx-copy"><b>Limite raggiunto<\/b><small>Si azzera [a-zì]+ alle \d\d:\d\d<\/small><\/span><button type="button" class="pvx-act" data-row-act="limits">Vedi limiti</);
  expect(full).toMatch(/aria-label="Pieno, Pronto, al limite fino a [a-z]{3},? \d\d:\d\d\. /);
  expect(full).not.toContain("pvx-meter");
  // Nearly there is not there: its ticks, and no word.
  const free = card("claude:free");
  expect(free).toContain('data-state="ready"');
  expect(free).toContain('<span class="pvx-name"><b>Libero</b></span>');
  expect(free).toMatch(/aria-valuenow="99"/);
  // A model's week alone: the account still works, a tag names the model, and no time when the core gave none.
  const model = card("claude:model");
  expect(model).toContain('data-state="ready"');
  expect(model).toContain('<span class="pvx-name"><b>Modello</b><span class="pvx-tag is-warn">Fable al limite</span></span>');
  expect(model).toContain('aria-label="Modello, Pronto, Fable al limite. ');
  expect(model).toMatch(/<span class="pvx-meter-label">Settimana<\/span>[\s\S]*?<strong>40%<\/strong>/);
  expect(html.match(/pvx-tag is-warn/g)).toHaveLength(1);
});
