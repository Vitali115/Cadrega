// Review of codex/gemini-account at fa73f5b1: Settings › Provider e modelli with the owner's
// present state, one Gemini sign-in. The catalog as the core makes it for one account: catalog.ts
// lists Gemini accounts only when there are several, or one that is not the first
// (`entries.length > 1 || …`), so the one Gemini sign-in has no account in the catalog. The page adds
// the accounts only the account list has (ProviderSettings.tsx `entries`; the list is the store's,
// cliParts.tsx `providerSetup(client).accounts`), so that sign-in still has its account behind its
// row, and its own view can take it away.
// The real page over real stores, as providerSettings.compact.test.ts draws it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, ProviderAccount } from "@cadrega/contracts";
import { model, versions } from "../test/onboardingFixtures";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { ProviderSettings } = await import("../ProviderSettings");
const { providerSetup } = await import("./cliParts");
const { modelStore } = await import("../models");
const { providerUpdates } = await import("../notch/updates");
const { SettingsNavContext } = await import("./controls");

const codex = { id: "codex:default", name: "Codex", provider: "codex", managed: false, enabled: true, state: "connected" } as ProviderAccount;
const first = { id: "antigravity:default", name: "Gemini", provider: "antigravity", managed: true, enabled: true, state: "connected" } as ProviderAccount;
// What the core sends: the catalog's accounts without the one Gemini account, its model untagged.
const CATALOG = { models: [model("codex", "GPT-6"), model("antigravity", "Gemini", { isDefault: true })], errors: {}, accounts: [codex] } as ModelCatalog;

/** Gemini's own view, with the account list as the page's store has it (null: not read yet). */
function view(listed: ProviderAccount[] | null) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  modelStore(client).catalog.set(CATALOG);
  modelStore(client).readState.set("read");
  providerSetup(client).accounts.set(listed);
  providerUpdates(client).versions.set(versions([]));
  const nav = { section: "providers", sectionLabel: "Provider e modelli", tabs: [], activeTab: "account", setActiveTab() {}, subView: "account/antigravity:default", setSubView() {}, navigate() {}, openWalletScreen() {}, closeSettings() {}, scroller: () => null, claimTabs: () => () => {} };
  const html = renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav as never }, createElement(ProviderSettings, { client, initialAccount: "antigravity:default" })));
  return html.slice(html.indexOf('class="pvx-detail"'));
}

it("lets the one Gemini sign-in be removed from its own view", () => {
  // accounts.list has the account the catalog leaves out.
  const detail = view([codex, first]);
  expect(detail).toContain('aria-label="Impostazioni di Gemini"');
  // «Rimuovi», to press: the account is Cadrega's own.
  expect(detail).toMatch(/<button type="button" class="pvx-act" title="[^"]+" data-detail-act="remove">Rimuovi</);
  expect(detail).not.toMatch(/disabled=""[^>]*data-detail-act="remove"/);
  expect(detail).toMatch(/<button type="button" class="pvx-act" title="[^"]+" data-detail-act="enable">Disattiva</);
  // A Gemini account has no sign-out of its own: it is removed.
  expect(detail).not.toContain('data-detail-act="signout"');
  // Until the list is read there is no account behind that view, and nothing to take away.
  const before = view(null);
  expect(before).toContain('aria-label="Impostazioni di Gemini"');
  // Its place, the way back and the way to its command: nothing that signs in, renames, turns off or removes.
  expect(before).not.toMatch(/data-detail-act="(signin|signout|key|remove-key|rename|enable|remove|remove-confirm)"/);
});
