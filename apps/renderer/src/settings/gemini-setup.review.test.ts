// Second reading of codex/gemini-account, head cf6959a8: Settings › Provider e modelli on a Mac
// where Gemini's runtime is not installed (or nobody ever signed in). Something on the page must
// install the runtime and sign the first account in. That was the setup card (AntigravitySetup),
// which the page no longer draws: it is now Gemini's row of the group «Altri provider»
// (ProviderRows.tsx `ProviderSetupRow`), offered while no Gemini account is a card of the list
// (ProviderSettings.tsx `providerRows`), and pressed it runs the one engine (`ProviderSetupStore`).
// The real page over real stores, as providerSettings.compact.test.ts draws it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, ProviderAccount, ProviderVersions } from "@cadrega/contracts";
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

const { ProviderSettings, providerRows } = await import("../ProviderSettings");
const { providerSetup } = await import("./cliParts");
const { providerEntries } = await import("../providers");
const { modelStore } = await import("../models");
const { providerUpdates } = await import("../notch/updates");
const { SettingsNavContext } = await import("./controls");

const PREFS = { order: ["codex:default", "antigravity:default"], colors: {}, hidden: [], subagentTint: true };
const codex = { id: "codex:default", name: "Codex", provider: "codex", managed: false, enabled: true, state: "connected" } as ProviderAccount;
const first = { id: "antigravity:default", name: "Gemini", provider: "antigravity", managed: true, enabled: true } as ProviderAccount;
const GOOGLE = "11111111-2222-4333-8444-555555555555";

/** A core that answers as the real one does, and remembers what it was asked. */
function core(answers: Record<string, (command: any) => unknown> = {}) {
  const calls: any[] = [];
  const client = new Client({
    request: async (command: any) => {
      calls.push(command);
      if (answers[command.method]) return answers[command.method]!(command);
      if (command.method === "accounts.list") return [codex];
      if (command.method === "models.list") return { models: [], errors: {} };
      return null;
    },
    subscribe: () => () => {},
  } as never);
  return { client, calls };
}
/** The page with what the core sends: the account list, the catalog's accounts, Gemini's runtime. */
function page(listed: ProviderAccount[], catalogAccounts: ProviderAccount[], errors: Record<string, string>, known: ProviderVersions) {
  const { client } = core();
  const catalog = { models: [model("codex", "GPT-6")], errors, accounts: catalogAccounts } as ModelCatalog;
  modelStore(client).catalog.set(catalog);
  modelStore(client).readState.set("read");
  providerSetup(client).accounts.set(listed);
  providerUpdates(client).versions.set(known);
  const nav = { section: "providers", sectionLabel: "Provider e modelli", tabs: [], activeTab: "account", setActiveTab() {}, subView: null, setSubView() {}, navigate() {}, openWalletScreen() {}, closeSettings() {}, scroller: () => null, claimTabs: () => () => {} };
  const html = renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav as never }, createElement(ProviderSettings, { client })));
  return { html, ...providerRows(providerEntries(catalog, PREFS)) };
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** Gemini's row of the group «Altri provider»: what replaced the setup card. */
const offer = (html: string) => (html.includes("data-pvx-unconfigured") ? html.slice(html.indexOf("data-pvx-unconfigured"), html.indexOf("</section>", html.indexOf("data-pvx-unconfigured"))) : "").match(/<div class="pvx-prow" data-cli-row="antigravity"[\s\S]*?(?=<div class="pvx-prow" data-cli-row=|$)/)?.[0] ?? "";
const NO_RUNTIME = versions([version("antigravity", "Antigravity", { canInstall: true })]);
const RUNTIME = versions([version("antigravity", "Antigravity", { installed: "1.5.32", binaryPath: "/x/agy" })]);

it("still offers to install Gemini’s runtime when it is not installed, and one press installs it and signs in", async () => {
  // What the core sends without a runtime: the catalog's error for the provider, the first account
  // listed as signed out by the catalog and as unavailable by accounts.list.
  const { html, unconfigured } = page([codex, { ...first, state: "unavailable" }], [codex, { ...first, state: "signedOut" }], { antigravity: "Error: Install the Antigravity ACP runtime in Settings → Providers → Antigravity." }, NO_RUNTIME);
  // The first sign-in that is not there is no row of the list: Gemini is offered under «Altri provider».
  expect(unconfigured).toContain("antigravity");
  expect(html).not.toContain('data-account="antigravity:default"');
  expect(text(offer(html))).toContain("Gemini CLI da installare Installa");
  expect(offer(html)).toMatch(/aria-label="Installa · Gemini" data-cli-act="install"><span>Installa</);

  // What that press does (ProviderSetupRow: `setup.install(provider)`, which signs in after for the
  // providers Cadrega signs in itself, as `setup.install(provider, provider, true)` does): the runtime
  // installed through the core, then Gemini's first sign-in begun, kept on `antigravity:default`.
  const state = versions([version("antigravity", "Antigravity", { canInstall: true })]);
  const { client, calls } = core({
    "provider.cli.update": () => {
      Object.assign(state.versions[0]!, { installed: "1.5.32", binaryPath: "/x/agy" });
      return state;
    },
    "antigravity.login": () => ({ id: GOOGLE, status: "pending", authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=1", requiresCode: true }),
  });
  providerUpdates(client).versions.set(state);
  const setup = providerSetup(client);
  await setup.install("antigravity", "antigravity", true);
  expect(calls.filter((c) => ["provider.cli.update", "antigravity.login", "accounts.add", "accounts.login"].includes(c.method))).toEqual([
    { method: "provider.cli.update", provider: "antigravity", action: "install" },
    { method: "antigravity.login" },
  ]);
  expect(setup.state.get().logins.get("antigravity:default")).toMatchObject({ provider: "antigravity", googleId: GOOGLE, status: "pending", requiresCode: true });
  expect(setup.state.get().doing.antigravity).toBeUndefined();
  expect(setup.state.get().errors.antigravity).toBeUndefined();
});

it("CONFIRMED: with the first account removed and none left, Gemini is offered again, and its sign-in is the first account's", async () => {
  const { html, unconfigured, listed } = page([codex], [codex], {}, RUNTIME);
  expect(listed.map((e) => e.id)).toEqual(["codex:default"]);
  expect(unconfigured).toContain("antigravity");
  expect(text(offer(html))).toContain("Gemini CLI installata Accedi");
  expect(offer(html)).toMatch(/aria-label="Accedi · Gemini" data-cli-act="signin"><span>Accedi</);
  // The press (ProviderSetupRow: `setup.signIn(provider)`) is Gemini's own first sign-in, which brings
  // `antigravity:default` back: no other account is made for it.
  const { client, calls } = core({ "antigravity.login": () => ({ id: GOOGLE, status: "pending", authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=2" }) });
  const setup = providerSetup(client);
  await setup.signIn("antigravity");
  expect(calls.filter((c) => c.method === "antigravity.login")).toEqual([{ method: "antigravity.login" }]);
  expect(calls.some((c) => c.method === "accounts.add" || c.method === "accounts.login")).toBe(false);
  expect([...setup.state.get().logins.keys()]).toEqual(["antigravity:default"]);
});
