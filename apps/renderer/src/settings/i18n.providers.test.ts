import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog } from "@cadrega/contracts";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";
import { modelStore } from "../models";

// The page's media queries, read on import by the appearance store: a page with no preference.
vi.hoisted(() => {
  const query = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = query;
  (globalThis as any).window ??= globalThis;
});
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("./ProviderVersions", () => ({ ProviderVersions: () => null }));
import { ProviderSettings } from "../ProviderSettings";
import { AntigravitySetup } from "../AntigravitySetup";
import { SettingsNavContext, useSettingsNav } from "./controls";
import { modalSection } from "./sections";

afterEach(() => resetI18nForTests());

function page() {
  const client = new Client({ request: () => new Promise(() => {}), subscribe: () => () => {} } as any);
  const store = modelStore(client);
  const slot = { provider: "claude", providerInstanceId: "claude:home", model: "opus", effort: "high", fast: false } as const;
  store.catalog.set({
    models: [{ ...slot, label: "Opus", efforts: ["high"], description: "", isDefault: true }],
    errors: {},
    accounts: [
      { id: "claude:work", provider: "claude", kind: "apiKey", name: "Lavoro", managed: true, enabled: true, state: "connected" },
      { id: "claude:home", provider: "claude", kind: "account", name: "Casa", managed: true, enabled: true, state: "connected" },
    ],
  } as ModelCatalog);
  store.loadout.set({ defaultSlot: 0, slots: [slot, null, null, null, null] });
  function Panel({ activeTab }: { activeTab: string }) {
    const value = { ...useSettingsNav(), section: "providers", tabs: modalSection("providers").tabs, activeTab };
    return createElement(SettingsNavContext.Provider, { value }, createElement(ProviderSettings, { client, initialAccount: "claude:work" }));
  }
  return {
    client,
    draw: (activeTab: string) => renderToStaticMarkup(createElement(Panel, { activeTab })),
  };
}

it("says Settings › Providers in English, and in Italian again when switched back", () => {
  const { draw } = page();
  setLocale("en");
  const account = draw("account");
  expect(account).toContain("<h1>Providers &amp; models</h1>");
  expect(account).toContain("<b>2</b> accounts · <b>1</b> provider");
  expect(account).toContain('aria-label="Add an account"');
  expect(account).toContain("Add account");
  expect(account).toContain("Subagents in the account’s color");
  expect(account).toContain("Each chat keeps its own provider and account.");
  expect(account).toMatch(/aria-label="Casa, Connected\. Use ⌥ and the arrow keys to move it\."/);
  expect(account).toContain("Key saved");
  expect(account).toContain("Limits per account");
  expect(account).not.toMatch(/Aggiungi|Collegato|Chiave salvata|Provider e modelli/);

  const models = draw("modelli");
  expect(models).toContain("New chats");
  expect(models).toContain("Default model");
  expect(models).toContain("Refresh catalog");
  expect(models).toContain("In the composer, use ");
  expect(models).toContain('aria-label="Slot 1: Opus"');
  expect(models).toContain("Drag a model here");
  expect(models).toContain("Click a model to add it to the first free slot");
  expect(models).not.toMatch(/Nuove chat|Trascina un modello|Catalogo/);

  setLocale("it");
  expect(draw("account")).toContain("<h1>Provider e modelli</h1>");
});

it("says an account's own sheet and the Antigravity card in English", () => {
  const { client, draw } = page();
  setLocale("en");
  const html = draw("");
  expect(html).toContain('aria-label="Lavoro settings"');
  expect(html).toContain("Change API key");
  expect(html).toContain("Turn off or remove");
  expect(html).toContain("Show in the model picker");
  expect(html).toContain("Anthropic API key · private file");
  const card = renderToStaticMarkup(createElement(AntigravitySetup, { client, refresh: 0, onConnected: async () => {} }));
  expect(card).toContain("Install Antigravity to connect your account");
  expect(card).toContain("Not connected");
  expect(card).toContain('aria-label="Check Antigravity again"');
  setLocale("it");
  const italian = renderToStaticMarkup(createElement(AntigravitySetup, { client, refresh: 0, onConnected: async () => {} }));
  expect(italian).toContain("Installa Antigravity per collegare il tuo account");
  expect(italian).toContain("Non collegato");
});
