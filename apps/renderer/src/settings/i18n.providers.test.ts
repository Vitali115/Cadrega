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
  // The catalog as read: the head counts nothing while it is still being read.
  store.readState.set("read");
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
  // What a new chat starts with, said in the head.
  expect(account).toContain("<span>New chats with</span>");
  expect(account).toContain('aria-label="Default model"');
  expect(account).toContain('aria-label="Add an account"');
  expect(account).toContain("Add account");
  // What the heading counts: the accounts that work, said once.
  expect(account).toContain("<h2>Your accounts</h2>");
  expect(account).toMatch(/<span class="pvx-hint" data-pvx-count="true">2 connected<\/span>/);
  expect(account).toContain("Subagents in the account’s color");
  expect(account).toContain("Each chat keeps its own provider and account.");
  expect(account).toMatch(/aria-label="Casa, Ready\. Use ⌥ and the arrow keys to move it\."/);
  // The cards' own words, the tab bar's look at the computer, the providers nobody connected.
  expect(account).toContain('aria-label="Casa options"');
  expect(account).toContain("API key · Anthropic");
  expect(account).toContain("Usage not available");
  expect(account).toContain("<span>Default</span>".replace("<span>", '<span class="pvx-tag">'));
  expect(account).toContain("Detect again");
  expect(account).toContain("<h2>Other providers</h2>");
  expect(account).not.toMatch(/Aggiungi|Collegato|collegati|Pronto|Rileva|Altri provider|Provider e modelli|Consumi|Predefinito/);

  const models = draw("modelli");
  expect(models).toContain("<h2>Shortcuts in the composer</h2>");
  expect(models).toContain("Drag a model onto a position. Select a shortcut to change reasoning and speed.");
  expect(models).toContain('aria-label="Position 1: Opus, default"');
  expect(models).toContain('aria-label="Position 2: empty"');
  expect(models).toContain("<span>Add</span>");
  expect(models).toContain("<h2>Catalog</h2>");
  expect(models).toContain('placeholder="Filter models"');
  expect(models).toContain('aria-label="Export models"');
  // The model in a shortcut says its key, and the press beside it takes it out again.
  expect(models).toContain('aria-label="Remove Opus from shortcuts (⌥ 1)"');
  expect(models).not.toMatch(/Scorciatoie|Trascina un modello|Catalogo|Aggiungi|Esporta|Posizione/);

  const versions = draw("versioni");
  expect(versions).toContain("Check for updates");
  expect(versions).not.toMatch(/Cerca aggiornamenti|Versioni non/);

  setLocale("it");
  expect(draw("account")).toContain("<h1>Provider e modelli</h1>");
});

it("says an account's own view and the Antigravity card in English", () => {
  const { client, draw } = page();
  setLocale("en");
  const html = draw("");
  expect(html).toContain('aria-label="Lavoro settings"');
  expect(html).toContain("Change API key");
  // «Turn off» and «Remove» are in plain sight at its foot.
  expect(html).toMatch(/data-detail-act="enable">Turn off</);
  expect(html).toMatch(/data-detail-act="remove">Remove</);
  expect(html).not.toContain("Turn off or remove");
  expect(html).toContain("Show in the model picker");
  expect(html).toContain("Available in the composer.");
  expect(html).toContain("Position in the picker");
  expect(html).toContain("Account color");
  expect(html).toContain("Applies to every account.");
  expect(html).toContain("Anthropic API key");
  expect(html).toContain('aria-label="Rename account"');
  const card = renderToStaticMarkup(createElement(AntigravitySetup, { client, refresh: 0, onConnected: async () => {} }));
  expect(card).toContain("Install Antigravity to connect your account");
  expect(card).toContain("Not connected");
  expect(card).toContain('aria-label="Check Antigravity again"');
  setLocale("it");
  const italian = renderToStaticMarkup(createElement(AntigravitySetup, { client, refresh: 0, onConnected: async () => {} }));
  expect(italian).toContain("Installa Antigravity per collegare il tuo account");
  expect(italian).toContain("Non collegato");
});
