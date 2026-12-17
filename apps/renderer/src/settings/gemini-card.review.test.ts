// Third reading of codex/gemini-account, head ca9c6911: where Settings › Provider e modelli offers
// Gemini's setup, in every state. The setup card (AntigravitySetup) is no longer drawn by the page:
// its job (install the runtime, sign the first account in) is Gemini's row of the group «Altri
// provider» (ProviderRows.tsx `ProviderSetupRow`), and whether Gemini is offered there is decided by
// `providerRows`/`notAnAccount` (ProviderSettings.tsx). The rule changed on purpose: Gemini is under
// «Altri provider» only while no Gemini account is a row of the list; an account of Cadrega's own
// that is signed out, has no runtime or is turned off is its own row, with what it needs said on it.
// The real page over real stores, as providerSettings.compact.test.ts draws it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, ModelDescriptor, ProviderAccount, ProviderVersions } from "@cadrega/contracts";
import { model, version, versions } from "../test/onboardingFixtures";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { ProviderSettings, notAnAccount, providerRows } = await import("../ProviderSettings");
const { providerSetup } = await import("./cliParts");
const { providerEntries } = await import("../providers");
const { modelStore } = await import("../models");
const { providerUpdates } = await import("../notch/updates");
const { SettingsNavContext } = await import("./controls");

const PREFS = { order: [], colors: {}, hidden: [], subagentTint: true };
const SECOND = "antigravity:11111111-2222-4333-8444-555555555555";
const account = (id: string, name: string, more: Partial<ProviderAccount> = {}) => ({ id, name, provider: id.split(":")[0], managed: true, enabled: true, state: "connected", ...more }) as ProviderAccount;
const codex = account("codex:default", "Codex", { managed: false });
const first = (more: Partial<ProviderAccount>) => account("antigravity:default", "Gemini", more);
const second = (more: Partial<ProviderAccount>) => account(SECOND, "Gemini 2", more);
/** Gemini's model, of the first account or of the one named. */
const gemini = (of?: string) => model("antigravity", "Gemini", { isDefault: true, ...(of ? { providerInstanceId: of, accountName: "Gemini 2" } : {}) });
/** What the core tells of Gemini's runtime: not on this Mac and Cadrega can install it, or there. */
const NO_RUNTIME = versions([version("antigravity", "Antigravity", { canInstall: true })]);
const RUNTIME = versions([version("antigravity", "Antigravity", { installed: "1.5.32", binaryPath: "/x/agy" })]);

/** The page with what the core sends: the account list, the catalog's accounts and models, Gemini's runtime. */
function page(listed: ProviderAccount[], catalogAccounts: ProviderAccount[], models: ModelDescriptor[] = [], errors: Record<string, string> = {}, known: ProviderVersions = RUNTIME) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  const catalog = { models: [model("codex", "GPT-6"), ...models], errors, accounts: [codex, ...catalogAccounts] } as ModelCatalog;
  modelStore(client).catalog.set(catalog);
  modelStore(client).readState.set("read");
  providerSetup(client).accounts.set([codex, ...listed]);
  providerUpdates(client).versions.set(known);
  const nav = { section: "providers", sectionLabel: "Provider e modelli", tabs: [], activeTab: "account", setActiveTab() {}, subView: null, setSubView() {}, navigate() {}, openWalletScreen() {}, closeSettings() {}, scroller: () => null, claimTabs: () => () => {} };
  const html = renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav as never }, createElement(ProviderSettings, { client })));
  const entries = providerEntries(catalog, PREFS);
  return { html, entries, ...providerRows(entries) };
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** The group «Altri provider», and Gemini's row in it: what replaced the setup card. */
const others = (html: string) => (html.includes("data-pvx-unconfigured") ? html.slice(html.indexOf("data-pvx-unconfigured"), html.indexOf("</section>", html.indexOf("data-pvx-unconfigured"))) : "");
const offer = (html: string) => others(html).match(/<div class="pvx-prow" data-cli-row="antigravity"[\s\S]*?(?=<div class="pvx-prow" data-cli-row=|$)/)?.[0] ?? "";
/** An account's row of the list. */
const row = (html: string, id: string) => html.match(new RegExp(`<article role="listitem" data-card="true" data-account="${id}"[\\s\\S]*?</article>`))?.[0] ?? "";
/** The Gemini accounts that are rows of the list. */
const geminiRows = (html: string) => [...html.matchAll(/data-card="true" data-account="(antigravity:[a-z0-9-]+)"/g)].map((m) => m[1]);
/** Settings' search finds Gemini in one place: its first row, or «Altri provider» when it has none. */
const once = (html: string) => expect(html.match(/data-setting="antigravity"/g)).toHaveLength(1);

it("CONFIRMED: Gemini's setup by state: no runtime, not signed in, signed in, turned off, the first removed with another left", () => {
  // No runtime: the list says unavailable. The first sign-in is not an account to list: Gemini is
  // offered under «Altri provider», where one press installs the runtime and signs in.
  let p = page([first({ state: "unavailable" })], [first({ state: "signedOut" })], [], { antigravity: "x" }, NO_RUNTIME);
  expect(notAnAccount(p.entries.find((e) => e.id === "antigravity:default")!)).toBe(true);
  expect(p.unconfigured).toContain("antigravity");
  expect(geminiRows(p.html)).toEqual([]);
  expect(text(offer(p.html))).toContain("Gemini CLI da installare Installa");
  expect(offer(p.html)).toMatch(/aria-label="Installa · Gemini" data-cli-act="install"><span>Installa</);
  expect(offer(p.html)).not.toContain('data-cli-act="signin"');
  once(p.html);

  // The runtime, nobody signed in: offered there too, with the sign-in alone.
  p = page([first({ state: "signedOut" })], [first({ state: "signedOut" })], [], { antigravity: "x" });
  expect(p.unconfigured).toContain("antigravity");
  expect(geminiRows(p.html)).toEqual([]);
  expect(text(offer(p.html))).toContain("Gemini CLI installata Accedi");
  expect(offer(p.html)).toMatch(/aria-label="Accedi · Gemini" data-cli-act="signin"><span>Accedi</);
  expect(offer(p.html)).not.toContain('data-cli-act="install"');
  once(p.html);

  // Signed in: Gemini is a row of the list, and is not offered.
  p = page([first({ state: "connected" })], [first({ state: "connected" })], [gemini()]);
  expect(p.unconfigured).not.toContain("antigravity");
  expect(offer(p.html)).toBe("");
  expect(geminiRows(p.html)).toEqual(["antigravity:default"]);
  expect(row(p.html, "antigravity:default")).toContain('aria-label="Gemini, Pronto. ');
  expect(row(p.html, "antigravity:default")).toContain('data-state="ready"');
  once(p.html);

  // The first turned off, another signed in: not offered. The one turned off keeps its row, with «Riattiva».
  p = page([first({ enabled: false, state: "disabled" }), second({ state: "connected" })], [first({ enabled: false, state: "disabled" }), second({ state: "connected" })], [gemini(SECOND)]);
  expect(p.unconfigured).not.toContain("antigravity");
  expect(offer(p.html)).toBe("");
  expect(geminiRows(p.html)).toEqual(["antigravity:default", SECOND]);
  expect(row(p.html, "antigravity:default")).toMatch(/data-row-act="enable"[^>]*>Riattiva</);
  expect(row(p.html, SECOND)).toContain('aria-label="Gemini 2, Pronto. ');
  once(p.html);

  // The first removed, another left and signed in: not offered, so nothing there brings antigravity:default back.
  p = page([second({ state: "connected" })], [second({ state: "connected" })], [gemini(SECOND)]);
  expect(p.unconfigured).not.toContain("antigravity");
  expect(offer(p.html)).toBe("");
  expect(geminiRows(p.html)).toEqual([SECOND]);
  once(p.html);

  // The first removed, another left, no runtime. The setup card used to come back here; now that
  // account is its own row and installs from it («Installa e accedi»), and Gemini is not offered a
  // second time under «Altri provider».
  p = page([second({ state: "unavailable" })], [second({ state: "signedOut" })], [], { antigravity: "x" }, NO_RUNTIME);
  expect(notAnAccount(p.entries.find((e) => e.id === SECOND)!)).toBe(false);
  expect(p.unconfigured).not.toContain("antigravity");
  expect(offer(p.html)).toBe("");
  expect(geminiRows(p.html)).toEqual([SECOND]);
  expect(text(row(p.html, SECOND))).toContain("Gemini 2 Gemini · Google Accesso richiesto Installa e accedi");
  expect(row(p.html, SECOND)).toMatch(/data-row-act="signin"[^>]*>Installa e accedi</);
  once(p.html);

  // The same with the runtime there: its row signs in, nothing to install.
  p = page([second({ state: "signedOut" })], [second({ state: "signedOut" })], [], { antigravity: "x" });
  expect(p.unconfigured).not.toContain("antigravity");
  expect(row(p.html, SECOND)).toMatch(/data-row-act="signin"[^>]*>Accedi</);
  expect(text(row(p.html, SECOND))).not.toContain("Installa");
  once(p.html);
});

// The one corner: no runtime and the only Gemini account turned off. The setup card was asked for
// here; now a turned-off account is always its own row with «Riattiva», and Gemini is not under «Altri
// provider» while it is. Turned on again it is the first sign-in that is not there, and the
// install is offered: the runtime can be installed in two presses, from the page.
it("keeps a turned-off only Gemini account as a row with «Riattiva», and offers the install once it is on again", () => {
  let p = page([first({ enabled: false, state: "disabled" })], [first({ enabled: false, state: "disabled" })], [], {}, NO_RUNTIME);
  expect(notAnAccount(p.entries.find((e) => e.id === "antigravity:default")!)).toBe(false);
  expect(p.unconfigured).not.toContain("antigravity");
  expect(offer(p.html)).toBe("");
  expect(geminiRows(p.html)).toEqual(["antigravity:default"]);
  expect(text(row(p.html, "antigravity:default"))).toContain("Gemini Google Disattivato Riattiva");
  expect(row(p.html, "antigravity:default")).toContain('data-state="off"');
  expect(row(p.html, "antigravity:default")).toMatch(/data-row-act="enable"[^>]*>Riattiva</);
  // Nothing on a turned-off row signs in or installs.
  expect(row(p.html, "antigravity:default")).not.toContain('data-row-act="signin"');
  once(p.html);

  p = page([first({ state: "unavailable" })], [first({ state: "signedOut" })], [], { antigravity: "x" }, NO_RUNTIME);
  expect(p.unconfigured).toContain("antigravity");
  expect(geminiRows(p.html)).toEqual([]);
  expect(offer(p.html)).toMatch(/data-cli-act="install"><span>Installa</);
  once(p.html);
});
