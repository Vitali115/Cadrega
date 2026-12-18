import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, ProviderAccount, ProviderVersions, UsageSnapshot } from "@cadrega/contracts";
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

const { ProviderSettings, lineState, notAnAccount, providerRows } = await import("../ProviderSettings");
const { providerSetup, attemptOf } = await import("./cliParts");
const { providerEntries } = await import("../providers");
const { modelStore } = await import("../models");
const { providerUpdates } = await import("../notch/updates");
const { appearanceStore } = await import("../appearance");
const { SettingsNavContext } = await import("./controls");

/**
 * Settings › Provider e modelli: a head that says what a new chat starts with, every account a card
 * with its badge in relief and what it needs under it, the providers nobody connected one row away
 * under «Altri provider», an account's own view in the panel's place, and one engine
 * (cliParts.tsx `ProviderSetupStore`) that keeps every sign-in by its account and leaves no account
 * behind when one is called off.
 */
const account = (id: string, name: string, more: Partial<ProviderAccount> = {}) =>
  ({ id, name, provider: id.split(":")[0], managed: true, enabled: true, state: "connected", ...(id.startsWith("claude:") ? { kind: "account" } : {}), ...more }) as ProviderAccount;
const PREFS = { order: [], colors: {}, hidden: [], subagentTint: true };

/** A core that answers as the real one does, and remembers what it was asked. */
function core(accounts: ProviderAccount[], answers: Record<string, (command: any) => unknown> = {}) {
  const calls: any[] = [];
  const client = new Client({
    request: async (command: any) => {
      calls.push(command);
      if (answers[command.method]) return answers[command.method]!(command);
      if (command.method === "accounts.list") return accounts;
      if (command.method === "models.list") return { models: [], errors: {} };
      return null;
    },
    subscribe: () => () => {},
  } as never);
  return { client, calls, asked: (method: string) => calls.filter((c) => c.method === method) };
}
/** The page over what the core has told: its catalog, its accounts, its versions. */
function page(catalog: ModelCatalog, known: ProviderVersions = versions([]), more: { usage?: UsageSnapshot; hidden?: string[]; subView?: string; tab?: string; tabs?: { id: string; label: string }[] } = {}) {
  const { client } = core((catalog.accounts ?? []) as ProviderAccount[]);
  modelStore(client).catalog.set(catalog);
  modelStore(client).readState.set("read");
  providerSetup(client).accounts.set((catalog.accounts ?? []) as ProviderAccount[]);
  providerUpdates(client).versions.set(known);
  if (more.usage) client.usage.set(more.usage);
  if (more.hidden) {
    const store = appearanceStore(client);
    store.state.set({ ...store.state.get(), providers: { ...store.state.get().providers, hidden: more.hidden } });
  }
  const nav = { section: "providers", sectionLabel: "Provider e modelli", tabs: more.tabs ?? [], activeTab: more.tab ?? "account", setActiveTab() {}, subView: more.subView ?? null, setSubView() {}, navigate() {}, openWalletScreen() {}, closeSettings() {}, scroller: () => null, claimTabs: () => () => {} };
  const html = renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav as never }, createElement(ProviderSettings, { client, ...(more.subView ? { initialAccount: more.subView.replace("account/", "") } : {}) })));
  return { client, html };
}
/** An account's card. */
const card = (html: string, id: string) => html.match(new RegExp(`<article role="listitem" data-card="true" data-account="${id}"[\\s\\S]*?</article>`))?.[0] ?? "";
/** «Altri provider», and a provider's row in it. */
const others = (html: string) => (html.includes("data-pvx-unconfigured") ? html.slice(html.indexOf("data-pvx-unconfigured"), html.indexOf("</section>", html.indexOf("data-pvx-unconfigured"))) : "");
const prow = (group: string, id: string) => group.match(new RegExp(`<div class="pvx-prow" data-cli-row="${id}"[\\s\\S]*?(?=<div class="pvx-prow" data-cli-row=|$)`))?.[0] ?? "";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const CATALOG: ModelCatalog = {
  models: [
    model("claude", "Fable 5.2", { isDefault: true }),
    model("codex", "GPT-6.3 Astra"),
    model("claude", "Opus 5.5", { providerInstanceId: "claude:key", accountName: "Claude API" }),
    model("demo", "Demo"),
  ],
  accounts: [
    account("claude:default", "Claude", { managed: false, plan: "max", email: "v@example.com" }),
    account("codex:default", "Codex", { managed: false, plan: "pro" }),
    account("claude:key", "Claude API", { kind: "apiKey" } as never),
    account("claude:2", "Claude 2", { state: "signedOut" }),
    account("antigravity:default", "Gemini", { state: "signedOut" }),
  ],
  errors: { grok: "CLI non trovata" },
} as ModelCatalog;
const VERSIONS = versions([
  version("codex", "Codex", { installed: "0.177.1", latest: "0.178.0", newer: true, canUpdate: true, binaryPath: "/opt/homebrew/bin/codex", installMethod: "brew", updateCommand: "brew upgrade codex" }),
  version("claude", "Claude Code", { installed: "2.4.1", latest: "2.4.1", via: "cadrega", installMethod: "cadrega", runtimeAvailable: true }),
  version("antigravity", "Antigravity", { installed: "1.5.32", binaryPath: "/x/agy" }),
  version("opencode", "OpenCode", { installed: "1.4.23", binaryPath: "/usr/local/bin/opencode", loginCommand: "opencode providers login" }),
  version("grok", "Grok", { via: "self", canInstall: true }),
  version("meta", "Muse", { via: "self", installCommand: "curl -fsSL https://meta.ai/muse/install.sh | bash" }),
]);

describe("which accounts are cards, and which providers wait under «Altri provider»", () => {
  const entries = providerEntries(CATALOG, PREFS);
  it("lists what works and what is Cadrega's own to sign in, never a default sign-in that is not there", () => {
    const { listed, unconfigured } = providerRows(entries);
    expect(listed.map((e) => e.id)).toEqual(["claude:default", "claude:key", "claude:2", "codex:default", "demo:default"]);
    // Gemini's first account was never connected: its provider is said once, below, with Grok, Muse and OpenCode.
    expect(notAnAccount(entries.find((e) => e.id === "antigravity:default")!)).toBe(true);
    expect(unconfigured).toEqual(["antigravity", "opencode", "mistral", "grok", "meta"]);
  });
  it("hides a dead default of a provider that has another working account, and keeps one turned off", () => {
    const catalog = { models: [model("codex", "GPT-6", { providerInstanceId: "codex:2", accountName: "Codex 2" })], accounts: [account("codex:default", "Codex", { managed: false, state: "unavailable" }), account("codex:2", "Codex 2"), account("claude:default", "Claude", { managed: false, enabled: false, state: "disabled" })], errors: {} } as ModelCatalog;
    const { listed, unconfigured } = providerRows(providerEntries(catalog, PREFS));
    expect(listed.map((e) => e.id)).toEqual(["claude:default", "codex:2"]);
    expect(unconfigured).not.toContain("codex");
    expect(unconfigured).not.toContain("claude");
  });
  it("says an account's state in one word with one tone", () => {
    const of = (id: string) => entries.find((e) => e.id === id)!;
    expect(lineState(of("claude:default"), undefined)).toEqual({ word: "Pronto", tone: "on", ok: true });
    expect(lineState(of("claude:2"), undefined)).toEqual({ word: "Accesso richiesto", tone: "warn", ok: false });
    expect(lineState(of("claude:default"), undefined, "signin")).toMatchObject({ word: "Accesso scaduto", ok: false });
    expect(lineState({ ...of("codex:default"), hidden: true }, undefined)).toEqual({ word: "Nascosto dal selettore", tone: "off", ok: true });
    // Signed in, with no model listed yet: connected, and counted among what works.
    expect(lineState({ ...of("claude:default"), ready: false }, undefined)).toEqual({ word: "Collegato", tone: "on", ok: true });
    expect(lineState(of("claude:2"), { key: "claude:2", provider: "claude", status: "pending", requiresCode: true })).toMatchObject({ tone: "pending", word: "Accesso in corso… · poi incolla il codice qui sotto" });
  });
});

describe("Settings › Provider e modelli: the head, the accounts as cards, the other providers", () => {
  const { html } = page(CATALOG, VERSIONS, { hidden: ["claude:key"] });

  it("says the section once, what a new chat starts with, and has one «Aggiungi account»", () => {
    const head = html.slice(html.indexOf('<header class="pvx-head"'), html.indexOf("</header>"));
    expect(head).toContain("<h1>Provider e modelli</h1>");
    // No shortcut saved yet: the way to the models, where one is chosen.
    expect(head).toMatch(/data-setting="default-model"><button type="button" class="pvx-default-pick" data-default-model="none">/);
    expect(text(head)).toContain("Scegli un modello per le nuove chat");
    expect(html.match(/data-setting="add-account"/g)).toHaveLength(1);
    expect(head).toMatch(/class="st-button is-primary pvx-pearl pvx-add" data-setting="add-account" aria-label="Aggiungi un account" aria-haspopup="menu" aria-expanded="false"/);
    expect(html.match(/Aggiungi account/g)).toHaveLength(1);
    // The tabs' bar has the tab's own action: on Account, the look at the computer again.
    expect(html).toMatch(/<div class="st-tabs-actions"><button type="button" class="pvx-plain" data-action="recheck"[^>]*>[\s\S]*?Rileva di nuovo/);
    // What the page no longer draws: the gauges' strip in the head, the fold of quick choices, the old lines.
    for (const gone of ["uw-limits", "ul-tile", "pvx-limits", "pvx-add-row", "pvx-headline", "is-line", "st-group-head", "reopen-onboarding", "Primo avvio", "Apri benvenuto", "Non configurati", "Ricontrolla…"]) expect(html, gone).not.toContain(gone);
    // «Versioni» carries a figure only while something is behind: one command here (Codex).
    const tabs = [{ id: "account", label: "Account" }, { id: "modelli", label: "Modelli" }, { id: "versioni", label: "Versioni" }];
    const withTabs = page(CATALOG, VERSIONS, { tabs }).html;
    expect(withTabs).toMatch(/data-tab="versioni"[^>]*>Versioni<small>1<\/small>/);
    expect(withTabs).not.toMatch(/data-tab="account"[^>]*>Account<small>/);
  });

  it("counts the accounts that work over the cards, never the demo", () => {
    // Claude, Codex and the key work; Claude 2 waits for its sign-in.
    expect(text(html.match(/<div class="pvx-title"><h2>[\s\S]*?<\/div>/)![0])).toBe(" I tuoi account 3 attivi su 4 ");
    const all = page({ models: [model("codex", "GPT-6")], accounts: [account("codex:default", "Codex", { managed: false })], errors: {} } as ModelCatalog, VERSIONS).html;
    expect(all).toContain('<span class="pvx-hint" data-pvx-count="true">1 collegato</span>');
  });

  it("draws every account as a card: its badge, its name and what it signs in with, its menu, and what it needs under them", () => {
    expect([...html.matchAll(/data-account="([a-z0-9:-]+)"/g)].map((m) => m[1])).toEqual(["claude:default", "claude:key", "claude:2", "codex:default", "demo:default"]);
    expect(html).toMatch(/<div class="pvx-grid" role="list" aria-label="Account" data-setting="providers">/);
    for (const id of ["claude:default", "claude:key", "claude:2", "codex:default"]) {
      const one = card(html, id);
      expect(one.match(/class="pvx-card-hit"/g), id).toHaveLength(1);
      // The badge in relief, 50 px, shipped with the app.
      expect(one, id).toMatch(new RegExp(`<img class="provider-relief" data-relief="${id.split(":")[0]}" src="[^"]*${id.startsWith("claude") ? "claude" : "codex"}\\.png" width="50" height="50"`));
      // Its «⋯» is beside the part that is pressed, never inside it.
      expect(one.match(/data-row-act="menu"/g), id).toHaveLength(1);
      const hit = one.slice(one.indexOf('class="pvx-card-hit"'), one.indexOf("</button>"));
      expect(hit, id).not.toContain("data-row-act");
      expect(hit, id).toMatch(/title="Trascina, o usa ⌥ e le frecce/);
    }
    const claude = card(html, "claude:default");
    expect(claude).toContain('data-state="ready"');
    expect(claude).toContain('aria-label="Claude, Pronto, Max. Usa ⌥ e le frecce per spostarlo."');
    expect(text(claude)).toContain("Claude Claude Max");
    // No limits read for it: how it signs in, and that there is nothing to show.
    expect(text(claude)).toContain("CLI del Mac Consumi non disponibili");
    expect(text(card(html, "codex:default"))).toContain("Codex ChatGPT Pro");
    // The commands' versions are no longer said on the cards: they are Versioni's.
    for (const id of ["claude:default", "codex:default"]) {
      expect(card(html, id), id).not.toMatch(/v\d+\.\d+\.\d+/);
      expect(card(html, id), id).not.toContain("data-cli-advanced");
    }
  });

  it("says what each account needs where it can be done, and dims only what is hidden or off", () => {
    const signedOut = card(html, "claude:2");
    expect(signedOut).toContain('data-state="todo"');
    expect(signedOut).toContain("pvx-card is-attention");
    expect(text(signedOut)).toContain("Claude 2 Claude Accesso richiesto Accedi");
    expect(signedOut).toMatch(/class="pvx-act" data-row-act="signin"[^>]*>Accedi</);
    const key = card(html, "claude:key");
    expect(text(key)).toContain("Claude API Chiave API · Anthropic");
    expect(key).toContain('aria-label="Claude API, Nascosto dal selettore, API key. Usa ⌥ e le frecce per spostarlo."');
    expect(key).toContain("pvx-card is-off");
    expect(key).toContain('data-icon="eyeOff"');
    expect(card(html, "claude:default")).not.toContain("is-off");
  });

  it("draws an account's limits as ticks, with what is used", () => {
    const usage = {
      accounts: [
        { instanceId: "claude:default", provider: "claude", limits: { plan: "max", windows: [{ id: "five", kind: "session", windowMinutes: 300, usedPercent: 40, resetsAt: Date.now() + 3_600_000 }, { id: "week", kind: "weekly", usedPercent: 58 }, { id: "opus", kind: "weekly", model: "Opus", usedPercent: 12 }] }, readAt: Date.now() },
      ],
    } as unknown as UsageSnapshot;
    const withLimits = page(CATALOG, VERSIONS, { usage }).html;
    expect(withLimits).toContain("<h2>Utilizzo per account</h2>");
    const claude = card(withLimits, "claude:default");
    // The account's own windows, two at most: a model's week is its own view's.
    expect([...claude.matchAll(/<span class="pvx-meter-label">([^<]+)<\/span><span class="pvx-track" role="meter" aria-label="[^"]+" aria-valuenow="(\d+)" aria-valuemin="0" aria-valuemax="100"><span style="width:(\d+)%"><\/span><\/span><strong>(\d+)%<\/strong>/g)].map((m) => m.slice(1))).toEqual([
      ["5 ore", "40", "40", "40"],
      ["Settimana", "58", "58", "58"],
    ]);
    expect(claude).toContain('aria-label="5 ore utilizzato"');
    // Whatever the gauges read, the head keeps its one button.
    expect(withLimits.match(/data-setting="add-account"/g)).toHaveLength(1);
  });

  it("keeps the providers nobody connected under «Altri provider», each with the one thing to do", () => {
    const group = others(html);
    expect(group).toContain("<h2>Altri provider</h2>");
    expect([...group.matchAll(/data-cli-row="([a-z]+)"/g)].map((m) => m[1])).toEqual(["antigravity", "opencode", "mistral", "grok", "meta"]);
    const line = (id: string) => prow(group, id);
    // Gemini's command is there: only its sign-in is missing, one press away.
    expect(line("antigravity")).toContain('data-state="auth"');
    expect(text(line("antigravity"))).toContain("Gemini CLI installata Accedi");
    expect(line("antigravity")).toMatch(/class="pvx-act" aria-label="Accedi · Gemini" data-cli-act="signin"/);
    expect(line("antigravity")).toMatch(/<img class="provider-relief" data-relief="antigravity" src="[^"]*gemini\.png" width="31" height="31"/);
    // OpenCode signs in from its own command: «Configura» opens it, with the command to copy and «Ricontrolla».
    expect(text(line("opencode"))).toContain("OpenCode Accesso dal Terminale Configura");
    expect(line("opencode")).toMatch(/aria-expanded="false" aria-label="Configura · OpenCode" data-cli-act="configure"/);
    expect(line("opencode")).toContain('data-cli-copy="opencode providers login"');
    expect(line("opencode")).toContain('data-cli-act="retry"');
    // Grok is installed in one press; Muse only by hand: its command is there to copy.
    expect(text(line("grok"))).toContain("Grok CLI da installare Installa");
    expect(line("grok")).toMatch(/data-cli-act="install"/);
    expect(text(line("meta"))).toContain("Muse Installazione dal Terminale Configura");
    expect(line("meta")).toContain('data-cli-copy="curl -fsSL https://meta.ai/muse/install.sh | bash"');
    expect(line("meta")).not.toContain('data-cli-act="install"');
    // Mistral Vibe, its command nowhere and the core naming none: Mistral's own installer, to copy.
    expect(text(line("mistral"))).toContain("Mistral Vibe Installazione dal Terminale Configura");
    expect(line("mistral")).toContain('data-cli-copy="curl -LsSf https://mistral.ai/vibe/install.sh | bash"');
    expect(line("mistral")).toMatch(/<img class="provider-relief" data-relief="mistral" src="[^"]*mistral[^"]*\.png" width="31" height="31"/);
    // Small raised buttons only: nothing here is the page's main action.
    expect(group).not.toContain("is-primary");
    // Never the old names.
    for (const old of ["Antigravity", "Meta Code", "Muse Code", "Google ·"]) expect(text(html), old).not.toContain(old);
  });

  it("ends with the sub-agents' switch on one line, where the search finds it", () => {
    const foot = html.slice(html.indexOf("pvx-tint"));
    expect(html).toContain('<div class="st-card pvx-surface pvx-tint" data-setting="subagent-colours">');
    expect(text(foot)).toContain("Subagenti nel colore dell’account");
    expect(foot).toMatch(/role="switch" class="st-switch" aria-checked="(true|false)" aria-label="Subagenti nel colore dell’account"/);
    expect(html).not.toContain(">Colori<");
  });

  it("holds with nothing connected: the providers to connect, and no card", () => {
    const none = page({ models: [], accounts: [], errors: {} } as ModelCatalog, VERSIONS).html;
    expect(none).not.toContain("data-card=");
    expect(none).toContain("<h2>Nessun account collegato</h2>");
    expect(none).toMatch(/<section class="pvx-vacant" data-setting="providers">/);
    expect([...others(none).matchAll(/data-cli-row="([a-z]+)"/g)].map((m) => m[1])).toEqual(["claude", "codex", "antigravity", "opencode", "mistral", "grok", "meta"]);
    // Claude's other way in is beside its button.
    expect(prow(others(none), "claude")).toMatch(/class="cli-link" data-cli-act="key"[^>]*>Usa una API key</);
    // No shortcut and nothing to choose one from: the head says what was found on the computer.
    expect(text(none.slice(0, none.indexOf("</header>")))).toContain("4 CLI rilevate sul");
  });
});

describe("an account's own view", () => {
  const usage = {
    accounts: [{ instanceId: "codex:default", provider: "codex", limits: { plan: "pro", windows: [{ id: "five", kind: "session", windowMinutes: 300, usedPercent: 32, resetsAt: Date.now() + 2 * 3_600_000 + 15 * 60_000 + 30_000 }, { id: "week", kind: "weekly", usedPercent: 58, resetsAt: Date.now() + 4 * 86_400_000 }] }, readAt: Date.now() }],
  } as unknown as UsageSnapshot;
  const view = (id: string, more: object = {}) => {
    const { html } = page(CATALOG, VERSIONS, { subView: `account/${id}`, ...more });
    return html.slice(html.indexOf('class="pvx-detail"'));
  };

  it("takes the panel's place: «← Account», the badge, the name, what it signs in with and how it stands", () => {
    const whole = page(CATALOG, VERSIONS, { subView: "account/codex:default", usage }).html;
    // The section's head and its tabs make way for it.
    expect(whole).not.toContain("pvx-head");
    expect(whole).not.toContain("st-tabs");
    const codex = view("codex:default", { usage });
    expect(codex).toMatch(/<button type="button" class="pvx-plain pvx-back" data-detail-act="back">[\s\S]*?<span>Account<\/span><\/button>/);
    expect(codex).toMatch(/<img class="provider-relief" data-relief="codex" src="[^"]*codex\.png" width="63" height="63"/);
    expect(codex).toContain("<h1><span>Codex</span></h1>");
    expect(codex).toContain('<p data-detail-state="on">ChatGPT Pro · Pronto</p>');
    // Its limits as ticks, each with when it refills.
    expect(codex).toContain('<h2 class="pvx-usage-title">Utilizzo</h2>');
    expect(text(codex)).toContain("5 ore 32% Si azzera fra 2 h 15 min");
    expect(text(codex)).toMatch(/Settimana 58% Si azzera [a-zì]+ alle \d\d:\d\d/);
    // One card of what is the person's to set, a line each.
    expect([...codex.matchAll(/data-detail-line="([a-z]+)"/g)].map((m) => m[1])).toEqual(["signin", "picker", "place", "color", "subagents"]);
    expect(text(codex)).toContain("Accesso CLI del Mac");
    expect(text(codex)).toContain("Mostra nel selettore dei modelli Disponibile nel composer.");
    expect(text(codex)).toContain("Posizione nel selettore 4 di 5");
    expect(text(codex)).toContain("Colore dell’account Violet");
    // The ten colours and Mistral Vibe's own, eleven swatches.
    expect(codex.match(/role="radio" class="pvx-swatch"/g)).toHaveLength(11);
    expect(codex).toMatch(/role="radio" class="pvx-swatch" aria-checked="true" aria-label="Violet, originale di Codex"/);
    expect(text(codex)).toContain("Subagenti nel colore dell’account Vale per tutti gli account.");
    // At its foot its provider's command, a step from Versioni.
    expect(codex).toMatch(/data-detail-act="versions">[\s\S]*?CLI Codex · 0\.177\.1/);
  });

  it("has «Disattiva» and «Rimuovi» in plain sight for every account of Cadrega's own, and neither for the CLI's own sign-in", () => {
    for (const id of ["claude:2", "claude:key"]) {
      const own = view(id);
      expect(own, id).toMatch(/<button type="button" class="pvx-act" title="[^"]+" data-detail-act="enable">Disattiva</);
      expect(own, id).toMatch(/<button type="button" class="pvx-act" title="[^"]+" data-detail-act="remove">Rimuovi</);
      // Its name can be written again from the pencil beside it.
      expect(own, id).toMatch(/aria-label="Rinomina account"[^>]*data-detail-act="rename"/);
      // Nothing folded away, and no headings over the lines.
      expect(own, id).not.toContain("st-advanced");
      expect(own, id).not.toContain("st-sheet-title");
    }
    expect(view("claude:2")).toMatch(/class="pvx-act" data-detail-act="signin">Accedi</);
    expect(view("claude:2")).toContain('<p data-detail-state="warn">Claude · Accesso richiesto</p>');
    expect(view("claude:key")).toMatch(/data-detail-act="key">Cambia chiave API</);
    // The CLI's own sign-in is managed from the CLI: said, and nothing to press.
    const cli = view("codex:default");
    expect(cli).not.toContain('data-detail-act="remove"');
    expect(cli).not.toContain('data-detail-act="enable"');
    expect(cli).not.toContain('data-detail-act="rename"');
    expect(cli).toContain("È l’accesso della CLI di Codex: si gestisce da lì.");
  });
});

describe("the engine every row shares", () => {
  const login = (more: object = {}) => ({ status: "pending", authUrl: "https://claude.ai/oauth?x=1", expiresAt: 0, ...more });

  it("keeps every sign-in by its account, and takes away an account it made when its sign-in is called off", async () => {
    const accounts = [account("claude:old", "Claude", { state: "signedOut" })];
    const { client, asked } = core(accounts, {
      "accounts.add": (c) => {
        const made = account(`${c.provider}:new`, c.name, { state: "signedOut" });
        accounts.push(made);
        return made;
      },
      "accounts.login": (c) => ({ accountId: c.accountId, ...login({ requiresCode: true }) }),
      "accounts.cancelLogin": (c) => ({ accountId: c.accountId, status: "cancelled" }),
    });
    const setup = providerSetup(client);
    // An account that was already there, and a new one of another provider: two sign-ins at once.
    await setup.signInAccount(accounts[0]!);
    const made = await setup.add("codex", "Codex 2");
    await setup.signInAccount(made);
    expect([...setup.state.get().logins.keys()]).toEqual(["claude:old", "codex:new"]);
    expect(setup.state.get().logins.get("claude:old")).toMatchObject({ provider: "claude", status: "pending", requiresCode: true, authUrl: "https://claude.ai/oauth?x=1" });
    expect(attemptOf(setup.state.get().logins, "codex")?.key).toBe("codex:new");
    // The new one called off: its account goes with it. No «Accesso richiesto» row is left behind.
    await setup.cancelSignIn("codex:new");
    expect(asked("accounts.cancelLogin")).toEqual([{ method: "accounts.cancelLogin", accountId: "codex:new" }]);
    expect(asked("accounts.remove")).toEqual([{ method: "accounts.remove", accountId: "codex:new" }]);
    expect(setup.state.get().logins.has("codex:new")).toBe(false);
    // The other sign-in is still there, with its page to open again and its code to paste.
    expect(setup.state.get().logins.get("claude:old")?.status).toBe("pending");
    // An account that was there before is never removed by a cancel.
    await setup.cancelSignIn("claude:old");
    expect(asked("accounts.remove")).toHaveLength(1);
    expect(setup.state.get().logins.size).toBe(0);
  });

  it("pastes the code back to whoever asked for it: the account's sign-in, or Gemini's first", async () => {
    const accounts = [account("claude:a", "Claude", { state: "signedOut" })];
    const { client, asked } = core(accounts, {
      "accounts.login": (c) => ({ accountId: c.accountId, ...login({ requiresCode: true }) }),
      "antigravity.login": () => ({ id: "11111111-2222-4333-8444-555555555555", status: "pending", authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=1", requiresCode: true }),
      "accounts.completeLogin": (c) => ({ accountId: c.accountId, status: "completed" }),
      "antigravity.completeLogin": (c) => ({ id: c.id, status: "completed" }),
    });
    const setup = providerSetup(client);
    await setup.signInAccount(accounts[0]!);
    await setup.signIn("antigravity");
    const google = attemptOf(setup.state.get().logins, "antigravity")!;
    expect(google).toMatchObject({ key: "antigravity:default", requiresCode: true, googleId: "11111111-2222-4333-8444-555555555555" });
    // A code typed is kept by its account while the page shows something else.
    setup.setCode("claude:a", " abc#123 ");
    setup.setCode(google.key, "4/0AbCd");
    expect(setup.state.get().codes).toMatchObject({ "claude:a": " abc#123 ", "antigravity:default": "4/0AbCd" });
    await setup.completeSignIn(google.key, "antigravity");
    expect(asked("antigravity.completeLogin")).toEqual([{ method: "antigravity.completeLogin", id: "11111111-2222-4333-8444-555555555555", code: "4/0AbCd" }]);
    await setup.completeSignIn("claude:a");
    expect(asked("accounts.completeLogin")).toEqual([{ method: "accounts.completeLogin", accountId: "claude:a", code: "abc#123" }]);
    // Both ended well: nothing is left waiting, and the catalog was read again for each.
    expect(setup.state.get().logins.size).toBe(0);
    expect(setup.state.get().codes["claude:a"]).toBeUndefined();
    expect(asked("models.list").every((c) => c.refresh === true)).toBe(true);
    expect(asked("models.list").length).toBeGreaterThanOrEqual(2);
  });

  it("does not lose a sign-in to a hiccup of the connection, and finds again the ones begun before the page", async () => {
    vi.useFakeTimers();
    try {
      const accounts = [account("antigravity:work", "Gemini lavoro", { state: "signedOut" })];
      let fail = true;
      const { client, asked } = core(accounts, {
        "accounts.loginStatus": (c) => {
          if (fail) throw Error("socket closed");
          return { accountId: c.accountId, status: "pending", authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=2", requiresCode: true };
        },
      });
      const setup = providerSetup(client);
      // Begun before this page: nothing here knows of it until the core is asked.
      fail = false;
      await setup.resume();
      expect(setup.state.get().logins.get("antigravity:work")).toMatchObject({ provider: "antigravity", status: "pending", requiresCode: true });
      const stop = setup.watch();
      fail = true;
      await vi.advanceTimersByTimeAsync(2100);
      await vi.advanceTimersByTimeAsync(2100);
      // Two answers lost: the row still has its page, its link and its field.
      expect(asked("accounts.loginStatus").length).toBeGreaterThanOrEqual(3);
      expect(setup.state.get().logins.get("antigravity:work")).toMatchObject({ status: "pending", authUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=2", requiresCode: true });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("installs what is missing before it signs in, and says a refusal on that row alone", async () => {
    const state = versions([version("claude", "Claude Code", { via: "cadrega", runtimeAvailable: false, canInstall: true, installCommand: "npm i -g @anthropic-ai/claude-agent-sdk" })]);
    const accounts: ProviderAccount[] = [];
    const { client, calls } = core(accounts, {
      "provider.versions": () => state,
      "provider.cli.update": () => {
        Object.assign(state.versions[0]!, { installed: "0.3.1", runtimeAvailable: true, via: "cli" });
        return state;
      },
      "accounts.add": (c) => account("claude:1", c.name, { state: "signedOut" }),
      "accounts.login": (c) => ({ accountId: c.accountId, ...login({ requiresCode: true }) }),
    });
    providerUpdates(client).versions.set(state);
    const setup = providerSetup(client);
    await setup.install("claude");
    const order = calls.map((c) => c.method).filter((m) => ["provider.cli.update", "accounts.add", "accounts.login"].includes(m));
    expect(order).toEqual(["provider.cli.update", "accounts.add", "accounts.login"]);
    expect(calls.find((c) => c.method === "provider.cli.update")).toEqual({ method: "provider.cli.update", provider: "claude", action: "install" });
    expect(setup.state.get().logins.get("claude:1")).toMatchObject({ status: "pending", requiresCode: true });
    expect(setup.state.get().doing.claude).toBeUndefined();

    // A refusal: said on the row that asked, with nothing else on the page touched.
    const refusing = core([], { "provider.cli.update": () => Promise.reject(Error("brew: permesso negato")) });
    providerUpdates(refusing.client).versions.set(versions([version("codex", "Codex", { installed: "0.1.0", newer: true, canUpdate: true })]));
    await providerSetup(refusing.client).update("codex");
    expect(providerSetup(refusing.client).state.get().errors).toEqual({ codex: "brew: permesso negato" });
    expect(providerSetup(refusing.client).state.get().doing.codex).toBeUndefined();
  });
});
