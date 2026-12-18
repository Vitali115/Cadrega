import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { drivePage, headless, type DrivenPage } from "./headless-chromium";

/**
 * Settings › Provider e modelli under real React and the real stylesheets, over a core that answers
 * as the real one does (the same commands, its state changed by each): the head and its three tabs,
 * the accounts as cards with their limits in ticks, an account's «⋯» and its own view, «Aggiungi
 * account», the providers nobody connected, the five shortcuts and the catalog, the commands'
 * versions. What a press asks of the core, what the page says after, and that the page holds its
 * shape in both themes, in Fumé and in a narrow sheet.
 */
const fixture = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "./apps/renderer/src/fonts/inter.css";
import "./apps/renderer/src/design.css";
import "./apps/renderer/src/theme-light.generated.css";
import "./apps/renderer/src/model-picker.css";
import "./apps/renderer/src/cx.css";
import "./apps/renderer/src/styles/shapes.css";
import "./apps/renderer/src/settings/settings.css";
import { Client } from "@cadrega/client";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";
import { ProviderSettings } from "./apps/renderer/src/ProviderSettings";
import { SettingsNavContext, SettingsToastContext } from "./apps/renderer/src/settings/controls";
import * as F from "./apps/renderer/src/test/onboardingFixtures";
const $ = window.$ = (s) => document.querySelector(s);
window.all = (s) => [...document.querySelectorAll(s)];
window.words = (s) => ($(s)?.textContent ?? "").replace(/\\s+/g, " ").trim();
const errors = window.errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
const calls = window.calls = [];
window.asked = (method) => calls.filter((c) => c.method === method);
window.said = [];
window.saved = [];
const opened = (provider) => async (url) => { calls.push({ method: "desktop.open", provider, url }); };
window.cadregaDesktop = { platform: "darwin", openClaudeLogin: opened("claude"), openCodexLogin: opened("codex"), openAntigravityLogin: opened("antigravity") };
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.copied = text; } } });
// «Esporta» saves a file: what it would save is kept here, and nothing is downloaded.
const realCreate = URL.createObjectURL.bind(URL);
URL.createObjectURL = (blob) => { blob.text().then((text) => window.saved.push(text)); return realCreate(blob); };
HTMLAnchorElement.prototype.click = function () { window.download = this.download; };

const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=1";
const MODELS = { claude: ["Opus 5.5", "Fable 5.2", "Sonnet 4.5"], codex: ["GPT-6.3 Astra", "GPT-6", "GPT-5.5"], antigravity: ["Gemini 4 Neon", "Gemini 3.1 Pro"] };
const account = (id, name, more = {}) => ({ id, provider: id.split(":")[0], name, managed: true, enabled: true, state: "connected", ...(id.startsWith("claude:") ? { kind: "account" } : {}), ...more });
const now = Date.now();
const window5 = (used, more = {}) => ({ id: "five", kind: "session", windowMinutes: 300, usedPercent: used, resetsAt: now + 2 * 3600e3 + 15 * 60e3 + 30e3, ...more });
const week = (used) => ({ id: "week", kind: "weekly", usedPercent: used, resetsAt: now + 4 * 86400e3 });
const limits = (id, provider, plan, windows) => ({ instanceId: id, provider, tokens: null, limits: { source: "live", checkedAt: now, plan, windows } });
const slot = (provider, label, effort, more = {}) => ({ provider, model: label.toLowerCase().replaceAll(" ", "-"), effort, fast: false, ...more });
const efforts = { efforts: ["low", "medium", "high"], effort: "medium", fastTier: true };
/**
 * Codex and Claude from their own commands, signed in, with limits; Gemini's command there, nobody
 * signed in. No order was ever saved: the accounts stand in the picker's own (Claude's, then Codex's).
 */
const USUAL = {
  versions: F.versions([
    F.version("codex", "Codex", { installed: "0.177.1", latest: "0.178.0", newer: true, canUpdate: true, binaryPath: "/opt/homebrew/bin/codex", installMethod: "brew", updateCommand: "brew upgrade codex", customBinaryPath: "/opt/homebrew/bin/codex", alternateBinaries: [{ path: "/usr/local/bin/codex", version: "0.170.0", source: "path", newer: false }] }),
    F.version("claude", "Claude Code", { installed: "2.4.1", latest: "2.4.1", via: "cadrega", installMethod: "cadrega", runtimeAvailable: true }),
    F.version("antigravity", "Antigravity", { installed: "1.5.32", latest: "1.5.32", binaryPath: "/x/agy", runtimeAvailable: true }),
    F.version("opencode", "OpenCode", { installed: "1.4.23", latest: "1.4.23", binaryPath: "/usr/local/bin/opencode", loginCommand: "opencode providers login" }),
    F.version("grok", "Grok", { via: "self", canInstall: true, latest: "0.9.6" }),
    F.version("meta", "Muse", { via: "self", installCommand: "curl -fsSL https://meta.ai/muse/install.sh | bash" }),
  ]),
  catalog: {
    models: [...MODELS.codex.map((label, i) => F.model("codex", label, { isDefault: i === 0, ...efforts })), ...MODELS.claude.map((label, i) => F.model("claude", label, { isDefault: i === 0, ...efforts }))],
    accounts: [account("codex:default", "Codex", { managed: false, plan: "pro" }), account("claude:default", "Claude", { managed: false, plan: "max" })],
    errors: { opencode: "Not signed in" },
  },
  loadout: { defaultSlot: 0, slots: [slot("codex", "GPT-6.3 Astra", "high"), slot("claude", "Opus 5.5", "medium"), slot("codex", "GPT-6", "medium"), null, null] },
  usage: { scannedAt: null, scanning: false, timeZone: "Europe/Rome", accounts: [limits("codex:default", "codex", "pro", [window5(32), week(58)]), limits("claude:default", "claude", "max", [window5(64, { resetsAt: now + 48 * 60e3 }), week(21)])] },
};
const SCENES = {
  usual: USUAL,
  /** An account of Cadrega's own beside the CLIs': its sign-in expired; Codex at its limit; one signed out; a key. */
  states: {
    ...USUAL,
    catalog: {
      ...USUAL.catalog,
      models: [...USUAL.catalog.models.filter((m) => m.provider === "codex"), F.model("claude", "Opus 5.5", { providerInstanceId: "claude:1", accountName: "Claude lavoro", isDefault: true, ...efforts }), F.model("claude", "Opus 5.5", { providerInstanceId: "claude:key", accountName: "Claude API" })],
      accounts: [account("codex:default", "Codex", { managed: false, plan: "pro" }), account("claude:1", "Claude lavoro", { plan: "max", storage: "keyring" }), account("claude:2", "Claude casa", { state: "signedOut" }), account("claude:key", "Claude API", { kind: "apiKey" })],
    },
    loadout: { defaultSlot: 0, slots: [slot("codex", "GPT-6.3 Astra", "high"), null, null, null, null] },
    needs: { "claude:1": "signin" },
    usage: { ...USUAL.usage, accounts: [limits("codex:default", "codex", "pro", [window5(100), week(58)])] },
  },
  /** A new computer: Codex's command and nothing else, nobody signed in. */
  empty: {
    versions: F.versions([F.version("codex", "Codex", { installed: "0.178.0", latest: "0.178.0", binaryPath: "/opt/homebrew/bin/codex" }), F.version("claude", "Claude Code", { via: "cadrega", runtimeAvailable: false, canInstall: true }), F.version("antigravity", "Antigravity", { canInstall: true }), F.version("opencode", "OpenCode", { canInstall: true }), F.version("grok", "Grok", { via: "self", canInstall: true }), F.version("meta", "Muse", { via: "self", installCommand: "curl -fsSL https://meta.ai/muse/install.sh | bash" })]),
    catalog: { models: [], accounts: [], errors: {} },
    loadout: null,
    usage: null,
  },
};
/** The core: what it holds, and how each command changes it. */
function core(scene) {
  const state = JSON.parse(JSON.stringify(scene));
  const of = (provider) => state.versions.versions.find((v) => v.provider === provider);
  const lists = (id, labels) => {
    const a = state.catalog.accounts.find((x) => x.id === id);
    state.catalog.models = state.catalog.models.filter((m) => (m.providerInstanceId ?? m.provider + ":default") !== id).concat(labels.map((label, i) => F.model(a.provider, label, { isDefault: i === 0, ...(id.endsWith(":default") ? {} : { providerInstanceId: id, accountName: a.name }) })));
  };
  const connect = (id) => {
    const provider = id.split(":")[0];
    if (!state.catalog.accounts.some((a) => a.id === id)) state.catalog.accounts.push(account(id, provider === "antigravity" ? "Gemini" : provider));
    Object.assign(state.catalog.accounts.find((a) => a.id === id), { state: "connected", enabled: true });
    lists(id, MODELS[provider] ?? ["Model"]);
  };
  let made = 0;
  const waiting = new Set();
  return async (command) => {
    calls.push(command);
    await new Promise((done) => setTimeout(done, 12));
    const answer = await handle(command);
    return answer == null ? answer : JSON.parse(JSON.stringify(answer));
  };
  async function handle(c) {
    switch (c.method) {
      case "provider.versions": return state.versions;
      case "models.list": return state.catalog;
      case "accounts.list": return state.catalog.accounts;
      case "loadout.get": return state.loadout;
      case "loadout.save": state.loadout = c.loadout; return null;
      case "provider.cli.update": {
        const v = of(c.provider);
        if (c.action === "install") Object.assign(v, { installed: v.latest ?? "1.0.0", binaryPath: "/usr/local/bin/" + c.provider, newer: false }, c.provider === "claude" ? { runtimeAvailable: true, binaryPath: null } : {});
        else Object.assign(v, { installed: v.latest, newer: false, updatePhase: "done" });
        return state.versions;
      }
      case "provider.cli.binary.set": {
        const v = of(c.provider);
        if (c.path === null) { v.customBinaryPath = null; return state.versions; }
        const copy = (v.alternateBinaries ?? []).find((b) => b.path === c.path);
        if (!copy) throw Error("Non è un eseguibile: " + c.path);
        Object.assign(v, { alternateBinaries: [{ path: v.binaryPath, version: v.installed, source: "homebrew" }], binaryPath: copy.path, installed: copy.version, customBinaryPath: copy.path });
        return state.versions;
      }
      case "accounts.add": {
        const made_ = { id: c.provider + ":" + ++made + "n", provider: c.provider, name: c.name, managed: true, enabled: true, ...(c.kind ? { kind: c.kind } : {}), state: c.apiKey ? "connected" : "signedOut" };
        state.catalog.accounts.push(made_);
        if (c.apiKey) lists(made_.id, ["Opus 5.5"]);
        return made_;
      }
      case "accounts.remove": state.catalog.accounts = state.catalog.accounts.filter((a) => a.id !== c.accountId); state.catalog.models = state.catalog.models.filter((m) => m.providerInstanceId !== c.accountId); return null;
      case "accounts.update": {
        const a = state.catalog.accounts.find((x) => x.id === c.accountId);
        if (c.name !== undefined) a.name = c.name;
        if (c.enabled !== undefined) Object.assign(a, { enabled: c.enabled, state: c.enabled ? "connected" : "disabled" });
        if (c.enabled === false) state.catalog.models = state.catalog.models.filter((m) => m.providerInstanceId !== c.accountId);
        if (c.enabled === true) lists(a.id, MODELS[a.provider] ?? ["Model"]);
        return a;
      }
      case "accounts.logout": Object.assign(state.catalog.accounts.find((x) => x.id === c.accountId), { state: "signedOut" }); state.catalog.models = state.catalog.models.filter((m) => m.providerInstanceId !== c.accountId); return null;
      case "accounts.login": waiting.add(c.accountId); return { accountId: c.accountId, status: "pending", authUrl: "https://login.example/" + c.accountId, requiresCode: c.accountId.startsWith("claude:") };
      case "accounts.loginStatus": return waiting.has(c.accountId) ? { accountId: c.accountId, status: "pending", authUrl: "https://login.example/" + c.accountId, requiresCode: c.accountId.startsWith("claude:") } : null;
      case "accounts.completeLogin": waiting.delete(c.accountId); connect(c.accountId); return { accountId: c.accountId, status: "completed" };
      case "accounts.cancelLogin": waiting.delete(c.accountId); return { accountId: c.accountId, status: "cancelled" };
      case "antigravity.login": return { id: "11111111-2222-4333-8444-555555555555", status: "pending", authUrl: GOOGLE, requiresCode: true };
      case "antigravity.loginStatus": return { id: c.id, status: "pending", authUrl: GOOGLE, requiresCode: true };
      case "antigravity.completeLogin": connect("antigravity:default"); return { id: c.id, status: "completed" };
      case "antigravity.cancelLogin": return { id: c.id, status: "cancelled" };
      default: return null;
    }
  }
}
const root = createRoot(document.getElementById("host"));
window.look = (light, style) => {
  document.body.classList.toggle("synara-light", light);
  $("#theme").textContent = style ? styleSheet(certifiedStyle(style)) : "";
};
/** Settings' own sheet round the panel, with the tabs and the views the panel asks of it. */
function Sheet({ client, width, tab0 }) {
  const [tab, setTab] = React.useState(tab0);
  const [view, setView] = React.useState(null);
  window.nav = { tab, view };
  const nav = { section: "providers", sectionLabel: "Provider e modelli", tabs: [{ id: "account", label: "Account" }, { id: "modelli", label: "Modelli" }, { id: "versioni", label: "Versioni" }], activeTab: tab, setActiveTab: setTab, subView: view, setSubView: setView, navigate() {}, openWalletScreen() {}, closeSettings() {}, scroller: () => null, claimTabs: () => () => {} };
  // The sheet's own structure round a panel (Settings.tsx): the scroller, the panel, its pane with the side margins.
  return (
    <div className="st" style={{ position: "static", display: "block" }}>
      <div className="st-modal" style={{ display: "block", width, height: "auto", animation: "none", margin: "0 auto" }}>
        <div className="st-main" style={{ display: "block" }}>
          <div className="st-scroll">
            <div className="st-panel" data-section="providers" style={{ animation: "none" }}>
              <div className="st-pane" style={{ animation: "none" }}>
                <SettingsToastContext.Provider value={(text) => window.said.push(text)}>
                  <SettingsNavContext.Provider value={nav}><ProviderSettings client={client} /></SettingsNavContext.Provider>
                </SettingsToastContext.Provider>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
window.mount = (scene, props = {}) => {
  const S = SCENES[scene];
  const client = window.client = new Client({ request: core(S), subscribe: () => () => {} });
  if (S.usage) client.usage.set(S.usage);
  if (S.needs) client.accountNeeds.set(S.needs);
  flushSync(() => root.render(<Sheet client={client} width={props.width ?? 876} tab0={props.tab ?? "account"} />));
};
window.ready = true;
`;

describe.skipIf(!headless.binary)("Settings › Provider e modelli in Chromium", () => {
  let dir: string, page: DrivenPage;
  async function run(expression: string) {
    const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  const click = (selector: string) => run(`$('${selector}').click()`);
  const type = (text: string) => page.send("Input.insertText", { text });
  const key = async (key: string) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key });
  };
  const asked = (method: string) => run(`JSON.stringify(asked('${method}'))`).then((json) => JSON.parse(json as string));
  const words = (selector: string) => run(`words('${selector}')`) as Promise<string>;
  /** A row of an open menu, by a mark it carries: pressed as the pointer does (CxMenu selects on the release). */
  const choose = (mark: string) => run(`(() => { const row = $('.cx-menu [${mark}]'); for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); })()`);
  /** The sheet at a size, on a scene and a tab, once the accounts and the versions have been read. */
  async function open(scene: "usual" | "states" | "empty", props: { tab?: string; width?: number } = {}, size: [number, number] = [940, 860]) {
    page = await drivePage(join(dir, "page.html"));
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.send("Emulation.setDeviceMetricsOverride", { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    await expect.poll(() => run("!!window.ready")).toBe(true);
    await run(`mount('${scene}', ${JSON.stringify(props)})`);
    await expect.poll(() => run(`asked("accounts.list").length > 0 && asked("provider.versions").length > 0 && !!$("[data-pvx-unconfigured], [data-card], [data-slot], [data-cli-row]")`)).toBe(true);
    // The pictures drawn: a badge that did not load would have no size of its own.
    await expect.poll(() => run('all("img.provider-relief").every((img) => img.complete && img.naturalWidth === 512)')).toBe(true);
  }
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cadrega-provider-"));
    await build({
      stdin: { contents: fixture, resolveDir: process.cwd(), loader: "tsx" },
      outfile: join(dir, "page.js"),
      bundle: true, jsx: "automatic", platform: "browser",
      loader: { ".woff2": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const css = await readFile(join(dir, "page.css"), "utf8");
    await writeFile(join(dir, "page.html"), `<!doctype html><meta charset="utf-8"><style>${css}</style>
      <style id="theme"></style>
      <body><div id="host"></div><script src="page.js"></script>`);
  }, 60_000);
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });
  afterEach(async () => {
    try { expect(await run("window.errors")).toEqual([]); }
    finally { await page?.close(); }
  });
  const shot = async (name: string) => {
    if (process.env.CADREGA_SHOT) await writeFile(process.env.CADREGA_SHOT.replace(/\.png$/, `-${name}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  };

  it("draws the head, the tabs as one pill and the accounts as cards with their limits in ticks", async () => {
    await open("usual");
    // The head: the section's name in the round 26 px, what a new chat starts with, one «Aggiungi account».
    expect(await run('(() => { const s = getComputedStyle($(".pvx-head h1")); return [words(".pvx-head h1"), s.fontSize, s.fontWeight, s.fontStyle, s.fontFamily.includes("Inter")]; })()')).toEqual(["Provider e modelli", "26px", "400", "normal", true]);
    expect(await run('[words(".pvx-default-line > span"), words(".pvx-default-pick"), Math.round($(".pvx-default-pick img.provider-relief").getBoundingClientRect().width)]')).toEqual(["Nuove chat con", "GPT-6.3 Astra", 18]);
    expect(await run('[all("[data-setting=add-account]").length, words("[data-setting=add-account]")]')).toEqual([1, "Aggiungi account"]);
    // The three tabs in one well, the one in front raised; «Versioni» counts what is behind; the tab's own action at the right.
    expect(await run('(() => { const list = getComputedStyle($(".st-tabs-list")); return [all(".st-tab").map((t) => t.textContent), parseFloat(list.borderRadius) > 100, list.paddingLeft, $(".st-tab[aria-selected=true]").dataset.tab, words(".st-tabs-actions")]; })()')).toEqual([["Account", "Modelli", "Versioni1"], true, "3px", "account", "Rileva di nuovo"]);
    // Two cards side by side, each with its badge in relief at 50 px.
    const cards = (await run('all("[data-card]").map((c) => { const r = c.getBoundingClientRect(), img = c.querySelector("img.provider-relief").getBoundingClientRect(); return [c.dataset.account, c.dataset.state, Math.round(r.top), Math.round(r.width), Math.round(img.width), Math.round(img.height), c.querySelector(".pvx-name b").textContent, c.querySelector(".pvx-card-hit small").textContent]; })')) as [string, string, number, number, number, number, string, string][];
    expect(cards.map(([id, state, , , w, h, name, sub]) => [id, state, w, h, name, sub])).toEqual([["claude:default", "ready", 50, 50, "Claude", "Claude Max"], ["codex:default", "ready", 50, 50, "Codex", "ChatGPT Pro"]]);
    expect(cards[0]![2]).toBe(cards[1]![2]);
    expect(Math.abs(cards[0]![3] - cards[1]![3])).toBeLessThanOrEqual(1);
    expect(await words('[data-account="codex:default"] .pvx-tag')).toBe("Predefinito");
    expect(await words("[data-pvx-count]")).toBe("2 collegati");
    // The limits as ticks: the filled share of each track is what is used.
    const meters = await run('all("[data-card] .pvx-meter").map((m) => { const track = m.querySelector(".pvx-track"), fill = track.firstElementChild; return [m.closest("[data-card]").dataset.account, m.querySelector(".pvx-meter-label").textContent, m.querySelector("strong").textContent, Math.round((100 * fill.getBoundingClientRect().width) / track.getBoundingClientRect().width), getComputedStyle(track).maskImage.includes("repeating-linear-gradient") || getComputedStyle(track).webkitMaskImage.includes("repeating-linear-gradient")]; })');
    expect(meters).toEqual([["claude:default", "5 ore", "64%", 64, true], ["claude:default", "Settimana", "21%", 21, true], ["codex:default", "5 ore", "32%", 32, true], ["codex:default", "Settimana", "58%", 58, true]]);
    // The page is neutral: no account's colour behind its card or in its ticks, whatever colour the account wears elsewhere.
    const grey = (colour: string) => { const [r, g, b] = (colour.match(/[\d.]+/g) ?? []).map(Number); return r !== undefined && Math.abs(r - g!) <= 6 && Math.abs(g! - b!) <= 6; };
    const neutral = async () => (await run('all("[data-card]").flatMap((c) => [getComputedStyle(c.querySelector(".pvx-track > span")).backgroundColor, getComputedStyle(c).backgroundImage, getComputedStyle(c).backgroundColor, getComputedStyle(c).borderTopColor])')) as string[];
    const drawn = await neutral();
    expect(drawn.filter((_, i) => i % 4 === 1)).toEqual(["none", "none"]);
    for (const colour of drawn.filter((_, i) => i % 4 !== 1)) expect(grey(colour), colour).toBe(true);
    expect(drawn[0]).toBe(drawn[4]);
    // The providers nobody connected, each with its badge and the one thing to do.
    expect(await run('all("[data-pvx-unconfigured] [data-cli-row]").map((r) => [r.dataset.cliRow, r.dataset.state, r.querySelector(".pvx-prow-info b").textContent, r.querySelector(".pvx-prow-say").textContent, r.querySelector(".pvx-prow-tools .pvx-act")?.textContent])')).toEqual([
      ["antigravity", "auth", "Gemini", "CLI installata", "Accedi"],
      ["opencode", "auth", "OpenCode", "Accesso dal Terminale", "Configura"],
      ["mistral", "missing", "Mistral Vibe", "Installazione dal Terminale", "Configura"],
      ["grok", "missing", "Grok", "CLI da installare", "Installa"],
      ["meta", "missing", "Muse", "Installazione dal Terminale", "Configura"],
    ]);
    // Every row's second column starts on one line, and nothing runs off the sheet's side.
    expect(new Set((await run('all("[data-pvx-unconfigured] .pvx-prow-say").map((s) => Math.round(s.getBoundingClientRect().left))')) as number[]).size).toBe(1);
    expect(await run("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
    await shot("provider-account");

    // The light theme and Fumé: the same shape, the words in the theme's own ink on its own ground.
    const inks = async () => run('(() => { const ink = (el) => getComputedStyle(el).color; return [ink($(".pvx-head h1")), ink($("[data-card] .pvx-name b")), getComputedStyle($(".st-modal")).colorScheme, all("[data-card]").map((c) => Math.round(c.getBoundingClientRect().height))]; })()') as Promise<[string, string, string, number[]]>;
    const dark = await inks();
    await run('look(true, null)');
    const light = await inks();
    expect([dark[0], light[0]]).toEqual(["rgb(252, 252, 252)", "rgb(26, 28, 31)"]);
    expect(light[1]).toBe("rgb(26, 28, 31)");
    expect(light[3]).toEqual(dark[3]);
    // Neutral on the light ground too: the ticks in the theme's own ink.
    for (const colour of (await neutral()).filter((_, i) => i % 4 !== 1)) expect(grey(colour), colour).toBe(true);
    await shot("provider-account-light");
    for (const [isLight, style] of [[false, "fume"], [true, "fume"]] as const) {
      await run(`look(${isLight}, "${style}")`);
      expect((await inks())[3], `${style} ${isLight ? "light" : "dark"}`).toEqual(dark[3]);
      expect(await run("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
    }
    await shot("provider-account-fume-light");
  }, 45_000);

  it("holds in a narrow sheet: one column, the head's button a round one, nothing off its side", async () => {
    await open("usual", { width: 420 }, [460, 1100]);
    const tops = (await run('all("[data-card]").map((c) => Math.round(c.getBoundingClientRect().top))')) as number[];
    expect(tops[1]!).toBeGreaterThan(tops[0]!);
    expect(await run('(() => { const add = $("[data-setting=add-account]"), r = add.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), getComputedStyle(add.querySelector("span")).display]; })()')).toEqual([34, 34, "none"]);
    expect(await run('all("[data-card], .pvx-prow, .pvx-head, .st-tabs").every((e) => e.getBoundingClientRect().right <= $(".st-modal").getBoundingClientRect().right + 0.5)')).toBe(true);
    expect(await run("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
    // The five shortcuts become five lines, the catalog one column.
    await click('[data-tab="modelli"]');
    await expect.poll(() => run('all("[data-slot]").length')).toBe(5);
    const slots = (await run('all("[data-slot]").map((s) => { const r = s.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.height)]; })')) as [number, number][];
    expect(new Set(slots.map(([left]) => left)).size).toBe(1);
    expect(slots.every(([, tall]) => tall <= 60)).toBe(true);
    expect(await run("document.documentElement.scrollWidth <= document.documentElement.clientWidth")).toBe(true);
    await shot("provider-models-narrow");
  }, 45_000);

  it("says what each account needs on its card, with the press that answers it", async () => {
    await open("states", {}, [940, 1000]);
    expect(await words("[data-pvx-count]")).toBe("2 attivi su 4");
    const cards = await run('all("[data-card]").map((c) => [c.dataset.account, c.dataset.state, c.querySelector(".pvx-problem b")?.textContent ?? "", c.querySelector(".pvx-problem small")?.textContent ?? "", c.querySelector(".pvx-problem .pvx-act")?.textContent ?? ""])');
    expect(cards).toEqual([
      ["claude:1", "todo", "Accesso scaduto", "", "Ricollega"],
      ["claude:2", "todo", "Accesso richiesto", "", "Accedi"],
      ["claude:key", "ready", "Chiave API di Anthropic", "Consumi non disponibili", ""],
      // Its own window has nothing left: when it refills, and the way to another model (new chats start on it).
      ["codex:default", "limit", "Limite raggiunto", "Si azzera fra 2 h 15 min", "Cambia modello"],
    ]);
    await shot("provider-states");
    // «Cambia modello» goes where the model new chats start on is chosen.
    await click('[data-account="codex:default"] [data-row-act="change-model"]');
    await expect.poll(() => run("window.nav.tab")).toBe("modelli");
    await click('[data-tab="account"]');
    // «Ricollega» begins that account's own sign-in: its page opened, the card says it and holds the code's field.
    await click('[data-account="claude:1"] [data-row-act="reconnect"]');
    await expect.poll(() => run(`$('[data-account="claude:1"]').dataset.state`)).toBe("signing");
    expect(await asked("accounts.login")).toEqual([{ method: "accounts.login", accountId: "claude:1" }]);
    expect(await asked("desktop.open")).toEqual([{ method: "desktop.open", provider: "claude", url: "https://login.example/claude:1" }]);
    expect(await run(`[words('[data-account="claude:1"] .pvx-problem b'), all('[data-account="claude:1"] [data-login-act]').map((b) => b.dataset.loginAct), !!$('[data-account="claude:1"] [data-login-code="claude:1"]'), !!$('[data-account="claude:1"] .cli-prog')]`)).toEqual(["Accesso in corso…", ["reopen", "cancel"], true, true]);
    await run(`$('[data-account="claude:1"] [data-login-code] input').focus()`);
    await type("abc#123");
    await click('[data-account="claude:1"] [data-login-code] button[type=submit]');
    await expect.poll(() => asked("accounts.completeLogin")).toEqual([{ method: "accounts.completeLogin", accountId: "claude:1", code: "abc#123" }]);
    await expect.poll(() => run(`!$('[data-account="claude:1"] [data-login-code="claude:1"]')`)).toBe(true);
    // Called off, a sign-in leaves the account as it was: asked of the core, never removed.
    await click('[data-account="claude:2"] [data-row-act="signin"]');
    await expect.poll(() => run(`$('[data-account="claude:2"]').dataset.state`)).toBe("signing");
    await click('[data-account="claude:2"] [data-login-act="cancel"]');
    await expect.poll(() => asked("accounts.cancelLogin")).toEqual([{ method: "accounts.cancelLogin", accountId: "claude:2" }]);
    await expect.poll(() => run(`$('[data-account="claude:2"]').dataset.state`)).toBe("todo");
    expect(await asked("accounts.remove")).toEqual([]);
  }, 45_000);

  it("offers an account's «⋯»: new chats, the picker, its place, and its own view", async () => {
    await open("usual");
    await click('[data-account="claude:default"] [data-row-act="menu"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    // The CLI's own sign-in is not Cadrega's to rename, turn off or remove.
    expect(await run('all(".cx-menu [role=menuitem], .cx-menu [role=menuitemradio]").map((r) => r.textContent.trim())')).toEqual(["Gestisci account", "Usa per le nuove chat", "Nascondi nel selettore", "Sposta dopo"]);
    // «Usa per le nuove chat»: the shortcut that has its model becomes the default, saved, and said.
    await choose('data-menu-act="default"');
    await expect.poll(() => asked("loadout.save").then((all) => all.at(-1)?.loadout?.defaultSlot)).toBe(1);
    await expect.poll(() => words(".pvx-default-pick")).toBe("Opus 5.5");
    expect(await run('[words(\'[data-account="claude:default"] .pvx-tag\'), !!$(\'[data-account="codex:default"] .pvx-tag\'), window.said]')).toEqual(["Predefinito", false, ["Nuove chat con Opus 5.5"]]);
    // «Nascondi nel selettore»: saved with the appearance, and only what is pressed dims.
    await click('[data-account="claude:default"] [data-row-act="menu"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    await choose('data-menu-act="hidden"');
    await expect.poll(() => asked("appearance.save").then((all) => all.at(-1)?.appearance?.providers?.hidden)).toEqual(["claude:default"]);
    expect(await run(`(() => { const card = $('[data-account="claude:default"]'); return [card.classList.contains("is-off"), Number(getComputedStyle(card.querySelector(".pvx-card-hit")).opacity) < 1, !!card.querySelector('[data-icon="eyeOff"]')]; })()`)).toEqual([true, true, true]);
    // «Gestisci account» opens its own view, in the panel's place.
    await click('[data-account="codex:default"] [data-row-act="menu"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    await choose('data-menu-act="manage"');
    await expect.poll(() => run('!!$(".pvx-detail")')).toBe(true);
    expect(await run('[window.nav.view, !!$(".pvx-head"), !!$(".st-tabs")]')).toEqual(["account/codex:default", false, false]);
  }, 45_000);

  it("draws an account's own view, and saves what is set there", async () => {
    await open("states", {}, [940, 900]);
    await run(`$('[data-account="claude:1"] .pvx-card-hit').dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }))`);
    await expect.poll(() => run('!!$(".pvx-detail")')).toBe(true);
    expect(await run('(() => { const img = $(".pvx-detail-head img.provider-relief").getBoundingClientRect(), h = getComputedStyle($(".pvx-detail-head h1")); return [words(".pvx-back"), Math.round(img.width), words(".pvx-detail-head h1"), h.fontSize, h.fontWeight, words(".pvx-detail-copy p"), all("[data-detail-line]").map((l) => l.dataset.detailLine)]; })()')).toEqual(["Account", 63, "Claude lavoro", "26px", "400", "Claude · Claude Max · Accesso scaduto", ["signin", "picker", "place", "color", "subagents"]]);
    expect(await run('[words(\'[data-detail-line="signin"] .pvx-copy\'), all(\'[data-detail-line="signin"] [data-detail-act]\').map((b) => b.dataset.detailAct), words(\'[data-detail-line="place"] .pvx-tools\'), all(".pvx-swatch").length, $(".pvx-swatch[aria-checked=true]").dataset.swatch]')).toEqual(["AccessoAccount · Portachiavi", ["signin", "signout"], "1 di 4", 11, "aqua"]);
    await shot("provider-detail");
    // Its name, from the pencil: kept on Return, asked of the core.
    await click('[data-detail-act="rename"]');
    await expect.poll(() => run('document.activeElement === $(".pvx-name-input")')).toBe(true);
    await type("Claude studio");
    await key("Enter");
    await expect.poll(() => asked("accounts.update")).toEqual([{ method: "accounts.update", accountId: "claude:1", name: "Claude studio" }]);
    await expect.poll(() => words(".pvx-detail-head h1")).toBe("Claude studio");
    // Its place in the picker, its colour, the picker's switch, the sub-agents' switch: each saved with the appearance.
    const providers = () => asked("appearance.save").then((all) => all.at(-1)?.appearance?.providers);
    expect(await run('[$(\'[data-detail-act="earlier"]\').disabled, $(\'[data-detail-act="later"]\').disabled]')).toEqual([true, false]);
    await click('[data-detail-act="later"]');
    await expect.poll(() => providers().then((p) => p?.order?.slice(0, 2))).toEqual(["claude:2", "claude:1"]);
    await expect.poll(() => words('[data-detail-line="place"] .pvx-tools')).toBe("2 di 4");
    await click('.pvx-swatch[data-swatch="coral"]');
    await expect.poll(() => providers().then((p) => p?.colors?.["claude:1"])).toBe("coral");
    expect(await run('$(".pvx-swatch[aria-checked=true]").dataset.swatch')).toBe("coral");
    await click('[data-detail-line="picker"] [role="switch"]');
    await expect.poll(() => providers().then((p) => p?.hidden)).toEqual(["claude:1"]);
    expect(await words('[data-detail-line="picker"] .pvx-copy small')).toBe("Le chat esistenti mantengono il loro account.");
    await click('[data-detail-line="subagents"] [role="switch"]');
    await expect.poll(() => providers().then((p) => p?.subagentTint)).toBe(true);
    // «Disattiva», then «Rimuovi» only after its confirmation: each asked of the core for this account.
    await click('[data-detail-act="enable"]');
    await expect.poll(() => asked("accounts.update").then((all) => all.at(-1))).toEqual({ method: "accounts.update", accountId: "claude:1", enabled: false });
    await expect.poll(() => words('[data-detail-act="enable"]')).toBe("Riattiva");
    await click('[data-detail-act="remove"]');
    expect(await asked("accounts.remove")).toEqual([]);
    expect(await words(".pvx-foot-say")).toContain("Rimuovere «Claude studio»");
    await click('[data-detail-act="remove-confirm"]');
    await expect.poll(() => asked("accounts.remove")).toEqual([{ method: "accounts.remove", accountId: "claude:1" }]);
    // Removed: back to the cards, without it.
    await expect.poll(() => run('[!!$(".pvx-detail"), all("[data-card]").map((c) => c.dataset.account)]')).toEqual([false, ["claude:2", "claude:key", "codex:default"]]);
    // The CLI's own sign-in: its limits with when each refills, its command a step from Versioni, nothing to turn off.
    await run(`$('[data-account="codex:default"] .pvx-card-hit').dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }))`);
    await expect.poll(() => run('!!$(".pvx-detail")')).toBe(true);
    expect(await run('[all(".pvx-detail-usage .pvx-meter").map((m) => m.textContent), !!$("[data-detail-act=enable]"), !!$("[data-detail-act=remove]"), !!$("[data-detail-act=rename]"), words(".pvx-foot-say"), words("[data-detail-act=versions]")]')).toEqual([["5 ore100%Si azzera fra 2 h 15 min", expect.stringMatching(/^Settimana58%Si azzera [a-zì]+ alle \d\d:\d\d$/)], false, false, false, "È l’accesso della CLI di Codex: si gestisce da lì.", "CLI Codex · 0.177.1"]);
    await click("[data-detail-act=versions]");
    await expect.poll(() => run('[window.nav.tab, window.nav.view, !!$(".pvx-versions")]')).toEqual(["versioni", null, true]);
  }, 60_000);

  it("adds an account in one press from «Aggiungi account», and leaves none behind when its sign-in is called off", async () => {
    await open("usual");
    await click('[data-setting="add-account"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    expect(await run('[$("[data-setting=add-account]").getAttribute("aria-expanded"), all(".cx-menu [data-add]").map((r) => [r.dataset.add, !!r.querySelector("img.provider-relief") || r.dataset.add === "more"])]')).toEqual(["true", [["codex", true], ["claude", true], ["claude-key", true], ["antigravity", true], ["more", true]]]);
    // Codex, in a press: its account made by the next free name, its sign-in begun on its own card.
    await choose('data-add="codex"');
    await expect.poll(() => asked("accounts.login").then((all) => all.length)).toBe(1);
    expect(await asked("accounts.add")).toEqual([{ method: "accounts.add", provider: "codex", name: "Codex 2", storage: "keyring" }]);
    expect(await asked("accounts.login")).toEqual([{ method: "accounts.login", accountId: "codex:1n" }]);
    await expect.poll(() => run(`$('[data-account="codex:1n"]')?.dataset.state`)).toBe("signing");
    expect(await run(`[words('[data-account="codex:1n"] .pvx-name b'), all('[data-account="codex:1n"] [data-login-act]').map((b) => b.dataset.loginAct), $('[data-account="codex:1n"] [data-login-code]').closest(".cli-fold").classList.contains("is-open")]`)).toEqual(["Codex 2", ["reopen", "cancel"], false]);
    expect(await asked("desktop.open")).toEqual([{ method: "desktop.open", provider: "codex", url: "https://login.example/codex:1n" }]);
    // It has a colour of its own, written down with the others'.
    await expect.poll(() => asked("appearance.save").then((all) => typeof all.at(-1)?.appearance?.providers?.colors?.["codex:1n"])).toBe("string");
    // Called off: the attempt cancelled, and the account it made taken away with it.
    await click('[data-account="codex:1n"] [data-login-act="cancel"]');
    await expect.poll(() => asked("accounts.remove")).toEqual([{ method: "accounts.remove", accountId: "codex:1n" }]);
    expect(await asked("accounts.cancelLogin")).toEqual([{ method: "accounts.cancelLogin", accountId: "codex:1n" }]);
    await expect.poll(() => run('all("[data-card]").map((c) => c.dataset.account)')).toEqual(["claude:default", "codex:default"]);
    // Gemini has no account yet: the press is its provider's own first sign-in, on its row under «Altri provider».
    await click('[data-setting="add-account"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    await choose('data-add="antigravity"');
    await expect.poll(() => run(`$('[data-cli-row="antigravity"]').dataset.state`)).toBe("signing");
    expect(await asked("antigravity.login")).toEqual([{ method: "antigravity.login" }]);
    expect(await run(`[!!$('[data-cli-row="antigravity"] [data-login-code="antigravity:default"]'), all('[data-cli-row="antigravity"] [data-login-act]').map((b) => b.dataset.loginAct)]`)).toEqual([true, ["reopen", "cancel"]]);
    // The code Google ends with, pasted under the row: Gemini becomes a card, and leaves «Altri provider».
    await run(`$('[data-cli-row="antigravity"] [data-login-code] input').focus()`);
    await type("4/0AbCd");
    await click('[data-cli-row="antigravity"] [data-login-code] button[type=submit]');
    await expect.poll(() => asked("antigravity.completeLogin")).toEqual([{ method: "antigravity.completeLogin", id: "11111111-2222-4333-8444-555555555555", code: "4/0AbCd" }]);
    await expect.poll(() => run('[all("[data-card]").map((c) => c.dataset.account), all("[data-pvx-unconfigured] [data-cli-row]").map((r) => r.dataset.cliRow)]')).toEqual([["claude:default", "codex:default", "antigravity:default"], ["opencode", "mistral", "grok", "meta"]]);
    // «Altre opzioni…» is the dialog where the name, the colour and the place of the credentials are chosen first.
    await click('[data-setting="add-account"]');
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    await choose('data-add="more"');
    await expect.poll(() => run('!!$(".st-dialog")')).toBe(true);
    expect(await run('[words(".st-dialog h2"), all(".st-dialog .pvx-swatch").length]')).toEqual(["Aggiungi un account Claude", 11]);
  }, 60_000);

  it("connects what nobody connected from its row: a command to copy, an install in one press", async () => {
    await open("usual");
    // OpenCode signs in from its own command: «Configura» opens it, to copy, with «Ricontrolla» for after.
    expect(await run(`$('[data-cli-row="opencode"] .pvx-prow-say').title`)).toBe("Not signed in");
    await click('[data-cli-row="opencode"] [data-cli-act="configure"]');
    await expect.poll(() => run(`$('[data-cli-configure="opencode"]').closest(".cli-fold").classList.contains("is-open")`)).toBe(true);
    await click('[data-cli-configure="opencode"] [data-cli-copy]');
    await expect.poll(() => run("window.copied")).toBe("opencode providers login");
    const before = (await asked("provider.versions")).length;
    await click('[data-cli-row="opencode"] [data-cli-act="retry"]');
    await expect.poll(() => asked("provider.versions").then((all) => all.slice(before))).toEqual([{ method: "provider.versions", check: true, force: true }]);
    // Grok is installed in one press, the row busy at once in the core's own word; it signs in from its command after.
    expect(await run(`(async () => { $('[data-cli-row="grok"] [data-cli-act="install"]').click(); await new Promise((drawn) => setTimeout(drawn, 0)); const row = $('[data-cli-row="grok"]'); return [row.dataset.state, words('[data-cli-row="grok"] .ob-live'), !!row.querySelector(".cli-prog")]; })()`)).toEqual(["updating", "Installo…", true]);
    await expect.poll(() => run(`$('[data-cli-row="grok"]').dataset.state`)).toBe("auth");
    expect(await asked("provider.cli.update")).toEqual([{ method: "provider.cli.update", provider: "grok", action: "install" }]);
    expect(await run(`[words('[data-cli-row="grok"] .pvx-prow-say'), words('[data-cli-row="grok"] .pvx-prow-tools .pvx-act')]`)).toEqual(["Accesso dal Terminale", "Configura"]);
    // Nobody was signed in by an install of a command that signs in by itself.
    expect(await asked("accounts.add")).toEqual([]);
    // «Rileva di nuovo»: the accounts and the catalog read again, the computer looked at again.
    const lists = (await asked("accounts.list")).length;
    await click('[data-action="recheck"]');
    await expect.poll(() => asked("accounts.list").then((all) => all.length)).toBeGreaterThan(lists);
    expect((await asked("accounts.list")).at(-1)).toEqual({ method: "accounts.list", refresh: true });
    expect((await asked("models.list")).at(-1)).toEqual({ method: "models.list", refresh: true });
  }, 45_000);

  it("on a new computer says so, and offers every provider with the one thing to do", async () => {
    await open("empty");
    expect(await run('[all("[data-card]").length, words(".pvx-vacant h2"), words(".pvx-default-line")]')).toEqual([0, "Nessun account collegato", "1 CLI rilevata sul Mac"]);
    expect(await run('all("[data-pvx-unconfigured] [data-cli-row]").map((r) => [r.dataset.cliRow, r.dataset.state, r.querySelector(".pvx-prow-say").textContent, r.querySelector(".pvx-prow-tools .pvx-act")?.textContent])')).toEqual([
      ["claude", "missing", "CLI da installare", "Installa"],
      ["codex", "auth", "CLI installata", "Accedi"],
      ["antigravity", "missing", "CLI da installare", "Installa"],
      ["opencode", "missing", "CLI da installare", "Installa"],
      ["mistral", "missing", "Installazione dal Terminale", "Configura"],
      ["grok", "missing", "CLI da installare", "Installa"],
      ["meta", "missing", "Installazione dal Terminale", "Configura"],
    ]);
    // Claude's other way in is a key, typed under its row: its runtime installed first, then the key's account made.
    await click('[data-cli-row="claude"] [data-cli-act="key"]');
    await expect.poll(() => run(`document.activeElement === $('[data-cli-row="claude"] .ob-key input')`)).toBe(true);
    await type("sk-ant-test");
    await click('[data-cli-row="claude"] .ob-key button[type=submit]');
    await expect.poll(() => asked("accounts.add")).toEqual([{ method: "accounts.add", provider: "claude", name: "Claude", kind: "apiKey", apiKey: "sk-ant-test" }]);
    expect((await asked("provider.cli.update"))[0]).toEqual({ method: "provider.cli.update", provider: "claude", action: "install" });
    await expect.poll(() => run('all("[data-card]").map((c) => c.dataset.account)')).toEqual(["claude:1n"]);
    // Codex's command is there: its row signs in with ChatGPT, through an account of Cadrega's own.
    await click('[data-cli-row="codex"] [data-cli-act="signin"]');
    await expect.poll(() => asked("accounts.login").then((all) => all.length)).toBe(1);
    expect((await asked("accounts.add")).at(-1)).toEqual({ method: "accounts.add", provider: "codex", name: "Codex", storage: "keyring" });
    expect(await asked("desktop.open")).toEqual([{ method: "desktop.open", provider: "codex", url: "https://login.example/codex:2n" }]);
  }, 45_000);

  it("fills, sets and exports the five shortcuts of the composer from Modelli", async () => {
    await open("usual", { tab: "modelli" });
    expect(await words(".st-tabs-actions")).toBe("Esporta");
    // Five cards: the default starred, the others with their «⋯», the free ones dashed.
    expect(await run('all("[data-slot]").map((s) => [s.querySelector("kbd").textContent, s.querySelector("b")?.textContent ?? "", s.querySelector("small")?.textContent ?? s.querySelector("span:last-child").textContent, s.classList.contains("is-default"), s.querySelector(".pvx-slot-head svg")?.dataset.icon ?? "", getComputedStyle(s).borderTopStyle, s.querySelector("img.provider-relief") ? Math.round(s.querySelector("img.provider-relief").getBoundingClientRect().width) : 0])')).toEqual([
      ["⌥ 1", "GPT-6.3 Astra", "Codex · Alto", true, "star", "solid", 40],
      ["⌥ 2", "Opus 5.5", "Claude · Medio", false, "more", "solid", 40],
      ["⌥ 3", "GPT-6", "Codex · Medio", false, "more", "solid", 40],
      ["⌥ 4", "", "Aggiungi", false, "", "dashed", 0],
      ["⌥ 5", "", "Aggiungi", false, "", "dashed", 0],
    ]);
    const row = new Set((await run('all("[data-slot]").map((s) => Math.round(s.getBoundingClientRect().top))')) as number[]);
    expect(row.size).toBe(1);
    // The catalog: a card for every account, its models with their key or a «+».
    const catalog = () => run('all("[data-catalog]").map((g) => [g.querySelector("h3").textContent, all(`[data-catalog="${g.dataset.catalog}"] .pvx-model`).map((m) => [m.querySelector(".pvx-model-main").textContent, m.querySelector(".pvx-model-key").textContent, m.querySelector(".pvx-model-key").dataset.modelAct])])');
    expect(await catalog()).toEqual([
      ["Claude", [["Opus 5.5", "⌥ 2", "remove"], ["Fable 5.2", "", "add"], ["Sonnet 4.5", "", "add"]]],
      ["Codex", [["GPT-6.3 Astra", "⌥ 1", "remove"], ["GPT-6", "⌥ 3", "remove"], ["GPT-5.5", "", "add"]]],
    ]);
    await shot("provider-models");
    // «+» puts a model in the first free shortcut, saved; its «⌥ N» takes it out again.
    const slots = () => asked("loadout.save").then((all) => all.at(-1)?.loadout?.slots?.map((s: { model: string } | null) => s?.model ?? null));
    await click('[data-model="fable-5.2"] [data-model-act="add"]');
    await expect.poll(() => slots()).toEqual(["gpt-6.3-astra", "opus-5.5", "gpt-6", "fable-5.2", null]);
    // Its menu opens on it: the model's own reasoning, set from there.
    await expect.poll(() => run('!!$(".cx-menu")')).toBe(true);
    await key("Escape");
    await expect.poll(() => run('!$(".cx-menu")')).toBe(true);
    expect(await run('[$(\'[data-slot="3"] b\').textContent, $(\'[data-model="fable-5.2"] .pvx-model-key\').textContent]')).toEqual(["Fable 5.2", "⌥ 4"]);
    await click('[data-model="gpt-6"] [data-model-act="remove"]');
    await expect.poll(() => slots()).toEqual(["gpt-6.3-astra", "opus-5.5", null, "fable-5.2", null]);
    // A model dragged from the catalog onto a shortcut takes its place.
    await run(`(() => { const data = new DataTransfer(), from = $('[data-model="sonnet-4.5"] .pvx-model-main'), to = $('[data-slot="4"]'); from.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data })); to.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data })); to.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data })); })()`);
    await expect.poll(() => slots()).toEqual(["gpt-6.3-astra", "opus-5.5", null, "fable-5.2", "sonnet-4.5"]);
    // ⌥ and the arrows move a shortcut; the default follows its model.
    await run(`$('[data-slot="0"]').focus()`);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", modifiers: 1 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", modifiers: 1 });
    await expect.poll(() => asked("loadout.save").then((all) => [all.at(-1)?.loadout?.defaultSlot, all.at(-1)?.loadout?.slots?.[1]?.model])).toEqual([1, "gpt-6.3-astra"]);
    // The filter narrows the catalog to what is typed.
    await run('$(".pvx-find input").focus()');
    await type("sonnet");
    await expect.poll(() => catalog()).toEqual([["Claude", [["Sonnet 4.5", "⌥ 5", "remove"]]]]);
    await run('(() => { const input = $(".pvx-find input"); input.select(); })()');
    await type("zzz");
    await expect.poll(() => words(".pvx-catalog")).toBe("Nessun modello trovato.");
    // «Esporta» saves the shortcuts as they are, as a file.
    await click('[data-action="export"]');
    await expect.poll(() => run("window.saved.length")).toBe(1);
    const saved = JSON.parse((await run("window.saved[0]")) as string);
    expect([await run("window.download"), saved.version, saved.defaultSlot, saved.slots.map((s: { model: string } | null) => s?.model ?? null)]).toEqual(["cadrega-loadout.json", 1, 1, ["opus-5.5", "gpt-6.3-astra", null, "fable-5.2", "sonnet-4.5"]]);
  }, 60_000);

  it("updates, installs and points a command elsewhere from Versioni, one line per command", async () => {
    await open("usual", { tab: "versioni" });
    expect(await words(".st-tabs-actions")).toBe("Cerca aggiornamenti");
    // Opening the tab asks the core to check (it throttles); the tab's own action asks now.
    const before = (await asked("provider.versions")).length;
    await click('[data-cli-act="check"]');
    await expect.poll(() => asked("provider.versions").then((all) => all.slice(before))).toEqual([{ method: "provider.versions", check: true, force: true }]);
    expect(await run('[all("[data-cli-list=installed] [data-cli-row]").map((r) => r.dataset.cliRow), all("[data-cli-list=missing] [data-cli-row]").map((r) => r.dataset.cliRow), words("[data-cli-pending]")]')).toEqual([["codex", "claude", "antigravity", "opencode"], ["grok", "meta"], "1 aggiornamento"]);
    const rows = () => run('all("[data-cli-row]").map((r) => [r.dataset.cliRow, r.dataset.state, r.querySelector(".pvx-vrow-copy").textContent, r.querySelector(".pvx-vrow-state").textContent, r.querySelector(".pvx-vrow-tools .pvx-act")?.textContent ?? (r.querySelector(".pvx-vrow-tools .pvx-ok") ? "✓" : "")])');
    expect(await rows()).toEqual([
      ["codex", "old", "Codexv0.177.1", "v0.178.0 disponibile", "Aggiorna"],
      ["claude", "ready", "Claudev2.4.1", "Aggiornata", "✓"],
      ["antigravity", "ready", "Geminiv1.5.32", "Aggiornata", "✓"],
      ["opencode", "ready", "OpenCodev1.4.23", "Aggiornata", "✓"],
      ["grok", "missing", "Grok", "Non installata", "Installa"],
      ["meta", "missing", "Muse", "Dal Terminale", "Configura"],
    ]);
    // Every command one line, its state on one column with the others'.
    expect(await run('all("[data-cli-row] .pvx-vrow-main").every((r) => Math.round(r.getBoundingClientRect().height) === 56)')).toBe(true);
    expect(new Set((await run('all(".pvx-vrow-state").map((s) => Math.round(s.getBoundingClientRect().left))')) as number[]).size).toBe(1);
    // «›» opens where it runs from, its copies and the command for the Terminal.
    await click('[data-cli-row="codex"] .pvx-vrow-more');
    await expect.poll(() => run(`$('[data-cli-details="codex"]').closest(".cli-fold").classList.contains("is-open")`)).toBe(true);
    expect(await run(`[words('[data-cli-details="codex"] .cli-row-path'), all('[data-cli-details="codex"] [data-cli-bin]').map((b) => b.dataset.cliBin), $('[data-cli-details="codex"] .cli-bins').getBoundingClientRect().right <= $('[data-cli-row="codex"]').getBoundingClientRect().right]`)).toEqual(["/opt/homebrew/bin/codex", ["active", "/usr/local/bin/codex"], true]);
    // A path, a version and a command are set in the app's own face, never in a terminal's.
    expect(await run(`['.cli-row-path', '.cli-bin-path', '.cli-bin-v', '.cli-cmd code', '.cli-field'].map((part) => { const family = getComputedStyle($('[data-cli-details="codex"] ' + part)).fontFamily; return family.includes("Inter") && !/mono|menlo|consolas/i.test(family); })`)).toEqual([true, true, true, true, true]);
    await shot("provider-versions");
    await click('[data-cli-details="codex"] [data-cli-copy]');
    await expect.poll(() => run("window.copied")).toBe("brew upgrade codex");
    // Another copy on this computer chosen, then the choice given back to Cadrega: each asked of the core.
    await click('[data-cli-details="codex"] [data-cli-bin="/usr/local/bin/codex"]');
    await expect.poll(() => asked("provider.cli.binary.set")).toEqual([{ method: "provider.cli.binary.set", provider: "codex", path: "/usr/local/bin/codex" }]);
    await expect.poll(() => words('[data-cli-row="codex"] .pvx-vrow-copy')).toBe("Codexv0.170.0");
    await click('[data-cli-reset="codex"]');
    await expect.poll(() => asked("provider.cli.binary.set").then((all) => all.at(-1))).toEqual({ method: "provider.cli.binary.set", provider: "codex", path: null });
    // «Aggiorna»: the row busy at once in the core's own word, then up to date, with what it brought said for a moment.
    expect(await run(`(async () => { $('[data-cli-row="codex"] [data-cli-act="update"]').click(); await new Promise((drawn) => setTimeout(drawn, 0)); const row = $('[data-cli-row="codex"]'); return [row.dataset.state, !!row.querySelector(".cli-prog"), row.querySelector(".pvx-vrow-state").textContent, !!row.querySelector('[data-cli-act="update"]')]; })()`)).toEqual(["updating", true, "Aggiorno…", false]);
    await expect.poll(() => run(`$('[data-cli-row="codex"]').dataset.state`)).toBe("ready");
    expect(await run(`all('[data-cli-row="codex"] .st-tag.is-ok').map((t) => t.textContent)`)).toEqual(["Aggiornato"]);
    await expect.poll(() => words("[data-cli-pending]")).toBe("Tutto aggiornato");
    // «Versioni» no longer counts anything behind.
    expect(await run('all(".st-tab").map((t) => t.textContent)')).toEqual(["Account", "Modelli", "Versioni"]);
    // From Versioni an install is only an install: nobody is signed in from here.
    await click('[data-cli-row="grok"] [data-cli-act="install"]');
    await expect.poll(() => run(`$('[data-cli-list="installed"] [data-cli-row="grok"]') !== null`)).toBe(true);
    expect(await asked("provider.cli.update")).toEqual([
      { method: "provider.cli.update", provider: "codex", action: "update" },
      { method: "provider.cli.update", provider: "grok", action: "install" },
    ]);
    expect(await asked("accounts.add")).toEqual([]);
    // Muse only by hand: «Configura» opens its command, to copy.
    await click('[data-cli-row="meta"] [data-cli-act="configure"]');
    await expect.poll(() => run(`$('[data-cli-details="meta"]').closest(".cli-fold").classList.contains("is-open")`)).toBe(true);
    expect(await run(`$('[data-cli-details="meta"] [data-cli-copy]').dataset.cliCopy`)).toBe("curl -fsSL https://meta.ai/muse/install.sh | bash");
    expect(await words(".pvx-note")).toMatch(/La versione della CLI vale per tutti gli account dello stesso provider\.$/);
    // Nothing runs off the panel's side, and nothing was said over the page.
    expect(await run('all("[data-cli-row]").every((r) => r.scrollWidth <= r.clientWidth + 1)')).toBe(true);
    expect(await run('!!$(".st-alert")')).toBe(false);
  }, 60_000);
});
