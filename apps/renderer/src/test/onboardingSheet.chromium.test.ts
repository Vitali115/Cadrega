import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { drivePage, headless, type DrivenPage } from "./headless-chromium";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

/**
 * The welcome and the picker's row of commands under real React and the real stylesheets (Settings ›
 * Provider e modelli has its own: providerSettings.chromium.test.ts),
 * over a core that answers as the real one does (the same commands, the versions read again after
 * each change): what a press asks of the core, what the page says after, and that the sheet holds
 * its shape in a narrow window and in the light theme. `CADREGA_SHOT=/tmp/x.png` saves what the
 * welcome's cases drew (`/tmp/x-welcome.png`, `/tmp/x-providers.png`…), to look at it.
 */
const fixture = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "./apps/renderer/src/fonts/inter.css";
import "./apps/renderer/src/design.css";
import "./apps/renderer/src/theme-light.generated.css";
import "./apps/renderer/src/model-picker.css";
import "./apps/renderer/src/styles/shapes.css";
import { Client } from "@cadrega/client";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";
import { OnboardingSheet } from "./apps/renderer/src/onboarding/OnboardingSheet";
import { CliHintsLive } from "./apps/renderer/src/ModelPicker";
import * as F from "./apps/renderer/src/test/onboardingFixtures";
const $ = window.$ = (s) => document.querySelector(s);
window.all = (s) => [...document.querySelectorAll(s)];
window.words = (s) => ($(s)?.textContent ?? "").replace(/\\s+/g, " ").trim();
const errors = window.errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
const calls = window.calls = [];
window.asked = (method) => calls.filter((c) => c.method === method);
const opened = (provider) => async (url) => { calls.push({ method: "desktop.open", provider, url }); };
window.cadregaDesktop = { platform: "darwin", openClaudeLogin: opened("claude"), openCodexLogin: opened("codex"), openAntigravityLogin: opened("antigravity") };
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.copied = text; } } });

const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=1&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
const MODELS = { claude: ["Fable 5.2", "Opus 5.5", "Sonnet 5.5"], codex: ["GPT-6.3 Astra", "GPT-6.2 Sol"], antigravity: ["Gemini 4 Neon", "Gemini 3.1 Pro"] };
/** The core: what it holds, and how each command changes it. \`codes\`: its sign-ins end with a code to paste (Claude, Gemini 1.5.32). */
function core(scene) {
  const state = JSON.parse(JSON.stringify(scene));
  state.catalog.accounts ??= [];
  const of = (provider) => state.versions.versions.find((v) => v.provider === provider);
  const lists = (provider, labels, account) => {
    state.catalog.models = state.catalog.models.filter((m) => m.provider !== provider || (account && m.providerInstanceId && m.providerInstanceId !== account.id)).concat(labels.map((label, i) => F.model(provider, label, { isDefault: i === 0, ...(account && !account.id.endsWith(":default") ? { providerInstanceId: account.id, accountName: account.name } : {}) })));
    if (account) state.catalog.accounts = state.catalog.accounts.filter((a) => a.id !== account.id).concat(account);
  };
  const connect = (accountId) => {
    const provider = accountId.split(":")[0];
    const was = state.catalog.accounts.find((a) => a.id === accountId) ?? { id: accountId, provider, name: provider === "antigravity" ? "Gemini" : "Claude", managed: true, enabled: true };
    lists(provider, MODELS[provider], { ...was, state: "connected", ...(provider === "claude" ? { plan: "max" } : {}) });
  };
  let made = 0;
  /** The sign-ins begun and not ended: the core knows of no other. */
  const waiting = new Set();
  // Each answer is its own object, as one that came over the wire is: never the core's state itself.
  return async (command) => {
    calls.push(command);
    await new Promise((done) => setTimeout(done, 15));
    const answer = await handle(command);
    return answer == null ? answer : JSON.parse(JSON.stringify(answer));
  };
  async function handle(command) {
    switch (command.method) {
      case "provider.versions": return state.versions;
      case "models.list": return state.catalog;
      case "loadout.get": return null;
      case "accounts.list": return state.catalog.accounts;
      case "provider.cli.update": {
        const v = of(command.provider);
        if (command.action === "install") Object.assign(v, { installed: v.latest ?? "1.0.0", binaryPath: "/usr/local/bin/" + command.provider, installMethod: "standalone", newer: false }, command.provider === "claude" ? { runtimeAvailable: true, via: "cli", binaryPath: null, installMethod: "npm" } : {});
        else {
          Object.assign(v, { installed: v.latest, newer: false, updatePhase: "done" });
          if (command.provider === "codex") lists("codex", ["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Sol", "GPT-6 Astra"]);
        }
        return state.versions;
      }
      case "provider.cli.binary.set": {
        const v = of(command.provider);
        if (command.path === null) { v.customBinaryPath = null; return state.versions; }
        const copy = (v.alternateBinaries ?? []).find((b) => b.path === command.path);
        if (!copy) throw Error("Non è un eseguibile: " + command.path);
        Object.assign(v, { alternateBinaries: [{ path: v.binaryPath, version: v.installed, source: "homebrew" }], binaryPath: copy.path, installed: copy.version, installMethod: "app", newer: false, canUpdate: false, updateCommand: null });
        if (command.provider === "codex") lists("codex", ["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Sol", "GPT-6 Astra"]);
        return state.versions;
      }
      case "accounts.add": {
        const account = { id: command.provider + ":" + ++made, provider: command.provider, name: command.name, managed: true, enabled: true, ...(command.kind ? { kind: command.kind } : {}), state: command.apiKey ? "connected" : "signedOut" };
        if (command.apiKey) lists("claude", ["Fable 5.2", "Opus 5.5"], account);
        else state.catalog.accounts = state.catalog.accounts.concat(account);
        return account;
      }
      case "accounts.remove": state.catalog.accounts = state.catalog.accounts.filter((a) => a.id !== command.accountId); return null;
      case "accounts.login": waiting.add(command.accountId); return { accountId: command.accountId, status: "pending", authUrl: "https://claude.example/login?state=1", requiresCode: !!state.codes };
      case "accounts.loginStatus": {
        if (!waiting.has(command.accountId)) return null;
        // A sign-in that ends with a code waits for it; the others end by themselves in the browser.
        if (state.codes) return { accountId: command.accountId, status: "pending", authUrl: "https://claude.example/login?state=1", requiresCode: true };
        waiting.delete(command.accountId);
        connect(command.accountId);
        return { accountId: command.accountId, status: "completed" };
      }
      case "accounts.completeLogin": waiting.delete(command.accountId); connect(command.accountId); return { accountId: command.accountId, status: "completed" };
      case "accounts.cancelLogin": waiting.delete(command.accountId); return { accountId: command.accountId, status: "cancelled" };
      case "antigravity.login": return { id: "11111111-2222-4333-8444-555555555555", status: "pending", authUrl: GOOGLE, requiresCode: true };
      case "antigravity.loginStatus": return { id: command.id, status: "pending", authUrl: GOOGLE, requiresCode: true };
      case "antigravity.completeLogin": connect("antigravity:default"); return { id: command.id, status: "completed" };
      case "antigravity.cancelLogin": return { id: command.id, status: "cancelled" };
      case "onboarding.complete": return { completed: true, dismissed: !!command.dismissed, completedAt: 1, shouldShow: false };
      // Who speaks and who transcribes, as the scene says; what the welcome saves is kept as the core keeps it.
      case "voice.settings.get": return state.voiceSettings ?? null;
      case "voice.settings.save": state.voiceSettings = command.settings; return null;
      case "voice.engines": return state.speakers ?? [];
      case "dictation.engines": return state.writers ?? { engines: [], cleanup: [] };
      case "loadout.save": state.loadout = command.loadout; return null;
      default: return null;
    }
  }
}
const account = (id, name, more = {}) => ({ id, provider: id.split(":")[0], name, managed: true, enabled: true, state: "connected", ...(id.startsWith("claude:") ? { kind: "account" } : {}), ...more });
const SCENES = {
  outdated: { versions: F.OUTDATED, catalog: F.OUTDATED_CATALOG },
  empty: { versions: F.EMPTY, catalog: F.EMPTY_CATALOG },
  demo: { versions: F.OUTDATED, catalog: F.DEMO_CATALOG },
  cliReady: { versions: F.CLI_READY, catalog: F.CLI_READY_CATALOG },
  packaged: { versions: F.PACKAGED, catalog: F.EMPTY_CATALOG, codes: true },
  // The welcome with everything there: Codex signed in with a ChatGPT account that has a voice, and ChatGPT's transcription.
  ready: {
    versions: F.CLI_READY,
    catalog: { ...F.OUTDATED_CATALOG, voice: true },
    speakers: [{ engine: "grok", available: false, reason: "Accedi a Grok in Impostazioni › Provider" }],
    writers: { engines: [{ engine: "codex", available: true }, { engine: "claude", available: false, reason: "Accedi a Claude in Impostazioni › Provider" }], cleanup: [] },
  },
  // Gemini alone: it writes, and nobody speaks or transcribes.
  gemini: {
    versions: F.CLI_READY,
    catalog: { models: [F.model("antigravity", "Gemini 4 Neon", { isDefault: true })], accounts: [{ id: "antigravity:default", provider: "antigravity", name: "Gemini", enabled: true, state: "connected" }], errors: {} },
    speakers: [{ engine: "grok", available: false, reason: "Accedi a Grok in Impostazioni › Provider" }],
    writers: { engines: [{ engine: "codex", available: false, reason: "Accedi a ChatGPT in Impostazioni › Provider" }], cleanup: [] },
  },
  // OpenCode and Grok work from their own commands: Grok can speak and transcribe, Codex (the engine Settings start with) cannot.
  grokVoice: {
    versions: F.CLI_READY,
    catalog: F.CLI_READY_CATALOG,
    speakers: [{ engine: "grok", available: true, voices: [{ id: "eve", label: "Eve" }, { id: "leo", label: "Leo" }] }],
    writers: { engines: [{ engine: "codex", available: false, reason: "Accedi a ChatGPT in Impostazioni › Provider" }, { engine: "grok", available: true }, { engine: "meta", available: true }], cleanup: [] },
  },
};
const root = createRoot(document.getElementById("host"));
window.left = 0;
window.settings = [];
window.look = (light, style) => {
  document.body.classList.toggle("synara-light", light);
  $("#theme").textContent = style ? styleSheet(certifiedStyle(style)) : "";
};
/** A page of the app with the welcome on it, or the picker's row of commands. */
window.mount = (what, scene, props = {}) => {
  const client = new Client({ request: core(SCENES[scene]), subscribe: () => () => {} });
  const close = () => { window.left++; flushSync(() => root.render(null)); };
  flushSync(() => root.render(
    what === "sheet" ? <OnboardingSheet client={client} onClose={close} {...props} /> :
    <div className="model-picker-layer" style={{ position: "static", pointerEvents: "auto", width: 422 }}><div className="model-picker"><div className="mp-catalog"><div className="mp-settings"><CliHintsLive client={client} onVersions={() => window.settings.push("versions")} /><button type="button">Gestisci provider…</button></div></div></div></div>
  ));
};
/** Markup drawn by the app's own stylesheets: what a static render of a component looks like on the page. */
window.draw = (html) => flushSync(() => root.render(<div className="new-chat-body" style={{ height: "100vh" }} dangerouslySetInnerHTML={{ __html: html }} />));
window.ready = true;
`;

describe.skipIf(!headless.binary)("the welcome and the CLIs in Chromium", () => {
  let dir: string, page: DrivenPage;
  async function run(expression: string) {
    const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  /** For a report of the real sizes: `CADREGA_MEASURE=/tmp/sizes.txt` appends what the checks below measured. */
  const measured = async (...what: unknown[]) => {
    if (process.env.CADREGA_MEASURE) await appendFile(process.env.CADREGA_MEASURE, what.map((w) => (typeof w === "string" ? w : JSON.stringify(w))).join(" ") + "\n");
  };
  const click = (selector: string) => run(`$('${selector}').click()`);
  const type = (text: string) => page.send("Input.insertText", { text });
  const key = async (key: string) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key });
  };
  const asked = (method: string) => run(`JSON.stringify(asked('${method}'))`).then((json) => JSON.parse(json as string));
  const words = (selector: string) => run(`words('${selector}')`) as Promise<string>;
  /** A page at a size, with one thing mounted on a scene, once its first look at the computer has ended. */
  async function open(what: "sheet" | "picker", scene: "outdated" | "empty" | "demo" | "cliReady" | "packaged" | "ready" | "gemini" | "grokVoice", props: object = {}, size: [number, number] = [1200, 900]) {
    page = await drivePage(join(dir, "page.html"));
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.send("Emulation.setDeviceMetricsOverride", { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
    await expect.poll(() => run("!!window.ready")).toBe(true);
    await run(`mount('${what}', '${scene}', ${JSON.stringify(props)})`);
    if (what === "sheet") await expect.poll(() => run(`!!$('[data-wel-scan="done"]')`)).toBe(true);
    else await expect.poll(() => run('!!$(".mp-cli")')).toBe(true);
  }
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cadrega-benvenuto-"));
    await build({
      stdin: { contents: fixture, resolveDir: process.cwd(), loader: "tsx" },
      outfile: join(dir, "page.js"),
      bundle: true, jsx: "automatic", platform: "browser",
      // The welcome's pictures and sketches as Vite gives them (a URL), its shaders as their text (`?raw`).
      loader: { ".woff2": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
      plugins: [
        {
          name: "raw",
          setup(bundle) {
            bundle.onResolve({ filter: /\?raw$/ }, (args) => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: "raw" }));
            bundle.onLoad({ filter: /.*/, namespace: "raw" }, async (args) => ({ contents: await readFile(args.path, "utf8"), loader: "text" }));
          },
        },
      ],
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

  const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=1&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
  /** The welcome: the step it is on and what is in the list's place, its three rows, its providers, the two steps of connecting one. */
  const at = () => run('[$(".wel").dataset.welAt, $(".wel").dataset.welView]');
  const readout = () => run('all(".wel-readout [data-wel-row]").map((r) => [r.dataset.welRow, r.querySelector("b").textContent, r.querySelector("small").textContent, r.querySelector(".wel-ok") ? "ok" : r.querySelector(".wel-locked") ? "locked" : "wait"])') as Promise<string[][]>;
  const picks = () => run('all("[data-wel-provider]").map((r) => [r.dataset.welProvider, r.dataset.state, r.getAttribute("aria-pressed"), r.querySelector("b").textContent, r.querySelector("small").textContent, r.querySelector(".wel-end").textContent])') as Promise<string[][]>;
  const methods = () => run('all("[data-wel-method]").map((m) => [m.dataset.welMethod, m.dataset.state, m.querySelector(".wel-method-title").textContent, m.querySelector(".wel-method-status").textContent])') as Promise<string[][]>;
  const connecting = () => run('$("[data-wel-connect]")?.dataset.state ?? null');
  /** A choice made in a select, as the person makes it. */
  const choose = (selector: string, value: string) => run(`(() => { const s = $('${selector}'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  /** What the page shows now, kept beside `CADREGA_SHOT` under a name of its own. */
  const shot = async (name: string) => {
    if (!process.env.CADREGA_SHOT) return;
    // The pictures decoded and two frames drawn: what is saved is what the person sees.
    await expect.poll(() => run('[...document.images].every((i) => i.complete && i.naturalWidth > 0)')).toBe(true);
    await run("Promise.all([...document.images].map((i) => i.decode().catch(() => {}))).then(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))))");
    await writeFile(process.env.CADREGA_SHOT.replace(/\.png$/, `-${name}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  };

  it("opens on what it found: three rows in the left column, the planet in the right, one press to start", async () => {
    await open("sheet", "ready");
    // One look: the versions checked, the catalog read, who can speak and who can transcribe asked. Nothing is forced on a first run.
    expect(await asked("provider.versions")).toEqual([{ method: "provider.versions", check: true }]);
    expect(await asked("models.list")).toEqual([{ method: "models.list", refresh: false }]);
    expect((await asked("voice.settings.get")).length).toBe(1);
    expect((await asked("voice.engines")).length).toBe(1);
    expect((await asked("dictation.engines")).length).toBe(1);
    expect(await at()).toEqual(["1", "step"]);
    expect(await words("#wel-title")).toBe("Benvenuto in Cadrega");
    expect(await words("[data-wel-progress]")).toBe("1 di 4");
    expect(await run('$("[data-wel-deck]").innerText')).toBe("Ho trovato Codex sul tuo Mac.\nVoce e trascrizione sono già pronte.");
    // Codex's own badge where the sketch was, sharp at its size; then the voice and the transcription, each ready.
    expect(await readout()).toEqual([
      ["cli", "Codex CLI", "Accesso con ChatGPT", "ok"],
      ["voice", "Voce", "Cove · Codex", "ok"],
      ["transcription", "Trascrizione audio", "ChatGPT · Lingua automatica", "ok"],
    ]);
    expect(await run(`(() => { const img = $('[data-wel-row="cli"] img'); return [img.dataset.relief, img.naturalWidth, Math.round(img.getBoundingClientRect().width), img.complete]; })()`)).toEqual(["codex", 512, 43, true]);
    expect(await run('all(".wel-readout img:not(.provider-relief)").map((i) => [i.complete, i.naturalWidth > 0, Math.round(i.getBoundingClientRect().width)])')).toEqual([[true, true, 56], [true, true, 56]]);
    // The sheet is its own width in a wide window, in two equal columns, and nothing in it runs off or scrolls.
    const box = (await run('(() => { const s = $(".wel").getBoundingClientRect(), p = $(".wel-panel").getBoundingClientRect(), v = $(".wel-visual").getBoundingClientRect(); return [s.width, s.height, p.width, v.width, p.left < v.left, Math.round(v.height - p.height)]; })()')) as number[];
    await measured("welcome 3.5, first step", box);
    expect(box.slice(0, 5)).toEqual([842, 604, 420, 420, true]);
    expect(box[5]).toBe(0);
    expect(await run('[$(".wel-panel").scrollHeight <= $(".wel-panel").clientHeight, $(".wel-panel").scrollWidth <= $(".wel-panel").clientWidth, document.documentElement.scrollWidth <= innerWidth]')).toEqual([true, true, true]);
    expect(await run('all(".wel-row, .wel-actions, .wel-head").every((e) => e.scrollWidth <= e.clientWidth + 1)')).toBe(true);
    // One main action, in the pearl, and the way to the other three steps beside it; nothing to put off.
    expect(await run(`[words('[data-wel-act="start"]'), words('[data-wel-act="customize"]'), all(".wel .is-pearl").length, !!$('[data-wel-act="skip"]')]`)).toEqual(["Inizia con Codex", "Personalizza", 1, false]);
    // The planet's column: the scene (or the still sky where WebGL 2 is not there) fills it, the wordmark is over it, × in its corner.
    expect(["webgl2", "poster"]).toContain(await run('$(".wel-visual").dataset.renderer'));
    expect(await run('(() => { const v = $(".wel-visual").getBoundingClientRect(), c = $(".wel-visual canvas").getBoundingClientRect(), s = $(".wel-sky").getBoundingClientRect(), w = $(".wel-wordmark").getBoundingClientRect(), x = $(".wel-close").getBoundingClientRect(); return [c.width === $(".wel-visual").clientWidth && c.height === v.height, s.width === c.width && s.height === v.height, words(".wel-wordmark"), Math.abs((w.left + w.right) / 2 - (v.left + v.right) / 2) < 1, w.top > v.top && w.bottom < v.top + v.height / 2, Math.round(v.right - x.right), Math.round(x.top - v.top), x.width]; })()')).toEqual([true, true, "Cadrega 3.5", true, true, 15, 15, 29]);
    expect(await run('getComputedStyle($(".wel h1")).fontStyle + " " + getComputedStyle($(".wel h1")).fontSize + " " + getComputedStyle($(".wel h1")).fontWeight + " " + getComputedStyle($(".wel h1")).fontFamily.split(",")[0]')).toBe('normal 26px 400 "Inter Variable"');
    expect(await run('all(".wel *").every((e) => getComputedStyle(e).fontStyle === "normal")')).toBe(true);
    await shot("welcome");
    // A press on the planet replays its dawn: it leaves the sheet where it is.
    await click(".wel-visual");
    expect(await run("window.left")).toBe(0);
    // «Inizia con Codex»: the welcome is done. Codex is what new chats already start on, and its voice works: nothing else is written.
    await click('[data-wel-act="start"]');
    await expect.poll(() => run("window.left")).toBe(1);
    expect(await asked("onboarding.complete")).toEqual([{ method: "onboarding.complete", dismissed: false }]);
    expect(await asked("voice.settings.save")).toEqual([]);
    expect(await asked("loadout.save")).toEqual([]);
  }, 30_000);

  it("is put off on a first run by × or «Salta per ora», never by mistake", async () => {
    await open("sheet", "empty");
    // A new computer: nothing found (Cadrega's own Claude runtime is no command of this computer), nothing to start with.
    expect(await words("[data-wel-deck]")).toBe("Collega il tuo primo provider. Puoi installare gli strumenti che mancano durante la configurazione.");
    expect(await readout()).toEqual([
      ["cli", "Provider e CLI", "Nessuna CLI rilevata", "locked"],
      ["voice", "Voce", "Serve un provider compatibile", "locked"],
      ["transcription", "Trascrizione audio", "Serve un provider compatibile", "locked"],
    ]);
    expect(await run(`[!!$('[data-wel-act="start"]'), words('[data-wel-act="choose"]'), words('[data-wel-act="skip"]'), all(".wel .is-pearl").length, $('[data-wel-act="skip"]').className]`)).toEqual([false, "Scegli un provider", "Salta per ora", 1, "wel-quiet"]);
    await shot("new-mac");
    await key("Escape");
    await run(`$(".st-backdrop").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))`);
    expect(await run("window.left")).toBe(0);
    await click('[data-wel-act="skip"]');
    await expect.poll(() => run("window.left")).toBe(1);
    expect(await asked("onboarding.complete")).toEqual([{ method: "onboarding.complete", dismissed: true }]);
    await page.close();

    // With a provider ready there is no «Salta per ora»: × puts the welcome off, and says so to the core.
    await open("sheet", "ready");
    expect(await run(`$(".wel-close").getAttribute("aria-label")`)).toBe("Chiudi il benvenuto");
    await click(".wel-close");
    await expect.poll(() => run("window.left")).toBe(1);
    expect(await asked("onboarding.complete")).toEqual([{ method: "onboarding.complete", dismissed: true }]);
    expect(await asked("loadout.save")).toEqual([]);
  }, 45_000);

  it("closes freely when it was asked for, writes nothing by closing, and looks at the computer again when asked", async () => {
    for (const leave of [() => key("Escape"), () => click(".wel-close"), () => run(`$(".st-backdrop").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))`)]) {
      await open("sheet", "ready", { manual: true });
      await leave();
      await expect.poll(() => run("window.left")).toBe(1);
      expect(await asked("onboarding.complete")).toEqual([]);
      await page.close();
    }
    // With nothing to start with, the way out under the main action only closes.
    await open("sheet", "empty", { manual: true });
    expect(await words('[data-wel-act="skip"]')).toBe("Chiudi");
    await click('[data-wel-act="skip"]');
    await expect.poll(() => run("window.left")).toBe(1);
    expect(await asked("onboarding.complete")).toEqual([]);
    await page.close();

    await open("sheet", "ready", { manual: true });
    // «Rileva di nuovo»: the rows wait from the press, and the core is really asked again, forced.
    expect(await run(`(async () => { $('[data-wel-act="rescan"]').click(); await new Promise((drawn) => setTimeout(drawn, 0)); return [words('[data-wel-scan="checking"]'), !!$('[data-wel-scan="checking"] .cli-spin'), $('[data-wel-act="start"]').disabled, words('[data-wel-act="start"]'), all("[data-wel-row] small").map((s) => s.textContent), all("[data-wel-row] .wel-end .cli-spin").length]; })()`)).toEqual(["Controllo il Mac…", true, true, "Controllo in corso…", ["Controllo…", "Controllo…", "Controllo…"], 3]);
    await expect.poll(() => run(`!!$('[data-wel-scan="done"]')`)).toBe(true);
    expect(await asked("provider.versions")).toEqual([{ method: "provider.versions", check: true }, { method: "provider.versions", check: true, force: true }]);
    expect((await asked("models.list")).at(-1)).toEqual({ method: "models.list", refresh: true });
    expect(await asked("accounts.list")).toContainEqual({ method: "accounts.list", refresh: true });
    expect((await asked("voice.engines")).length).toBe(2);
    expect((await asked("dictation.engines")).length).toBe(2);
    // Looked at again, it says what it said.
    expect((await readout()).map(([, , sub]) => sub)).toEqual(["Accesso con ChatGPT", "Cove · Codex", "ChatGPT · Lingua automatica"]);
    expect(await words('[data-wel-act="start"]')).toBe("Inizia con Codex");
  }, 60_000);

  it("goes through its four steps: the providers, the voice and the transcription saved as they are chosen, the permissions, and «Inizia con Cadrega»", async () => {
    await open("sheet", "ready");
    await click('[data-wel-act="customize"]');
    expect(await at()).toEqual(["2", "step"]);
    expect(await run('[words("#wel-title"), words("[data-wel-progress]"), words("[data-wel-deck]"), document.activeElement.id]')).toEqual(["Scegli un provider", "2 di 4", "Puoi usare Codex o collegare un altro account.", "wel-title"]);
    // Codex, Claude and Gemini, each with its badge, whose account it is and how it stands; Codex is the one pressed.
    expect(await picks()).toEqual([
      ["codex", "ready", "true", "Codex", "ChatGPT · Collegato", ""],
      ["claude", "auth", "false", "Claude", "Anthropic · Integrato in Cadrega", "Accedi"],
      ["antigravity", "auth", "false", "Gemini", "Google · CLI installata", "Accedi"],
    ]);
    expect(await run(`all("[data-wel-provider] .provider-relief").map((i) => [i.dataset.relief, i.getBoundingClientRect().width, i.naturalWidth])`)).toEqual([["codex", 32, 512], ["claude", 32, 512], ["antigravity", 32, 512]]);
    expect(await run(`[!!$('[data-wel-provider="codex"] .wel-ok'), getComputedStyle($('[data-wel-provider="codex"]')).borderTopColor !== getComputedStyle($('[data-wel-provider="claude"]')).borderTopColor]`)).toEqual([true, true]);
    // The others one row away, their four badges on the row that opens them.
    expect(await run(`[$('[data-wel-act="others"]').getAttribute("aria-expanded"), all(".wel-marks .provider-relief").map((i) => [i.dataset.relief, i.getBoundingClientRect().width])]`)).toEqual(["false", [["opencode", 19], ["mistral", 19], ["grok", 19], ["meta", 19]]]);
    expect(await run(`[words('[data-wel-act="next"]'), $('[data-wel-act="back"]').getAttribute("aria-label"), $(".wel-panel").scrollHeight <= $(".wel-panel").clientHeight]`)).toEqual(["Continua con Codex", "Indietro", true]);
    await shot("providers");
    await click('[data-wel-act="others"]');
    expect((await picks()).slice(3).map(([id, state, , , sub, action]) => [id, state, sub, action])).toEqual([["opencode", "auth", "Terminale · CLI installata", "Configura"], ["mistral", "missing", "Mistral AI", "Configura"], ["grok", "auth", "xAI · CLI installata", "Configura"], ["meta", "auth", "Meta · CLI installata", "Configura"]]);
    // Seven rows and the fold's own: still nothing to scroll.
    expect(await run('[$(".wel-panel").scrollHeight <= $(".wel-panel").clientHeight, all(".wel-marks .provider-relief").length]')).toEqual([true, 0]);
    await shot("providers-others");
    await click('[data-wel-act="others"]');

    await click('[data-wel-act="next"]');
    expect(await at()).toEqual(["3", "step"]);
    expect(await run('[words("#wel-title"), words("[data-wel-progress]"), words("[data-wel-deck]")]')).toEqual(["Voce e trascrizione", "3 di 4", "Scegli una voce per le conversazioni e la lingua in cui vuoi dettare i messaggi."]);
    // Who speaks: Codex's nine voices, the one saved chosen. Who transcribes: ChatGPT alone here, in the language saved.
    expect(await run(`(() => { const s = $('select[data-wel-select="voice"]'); return [s.value, s.options.length, s.selectedOptions[0].textContent, s.getAttribute("aria-label")]; })()`)).toEqual(["codex:cove", 9, "Codex · Cove", "Voce delle conversazioni"]);
    expect(await run(`[$('[data-wel-select="engine"]').tagName, words('[data-wel-select="engine"]'), $('select[data-wel-select="language"]').value, $('select[data-wel-select="language"]').selectedOptions[0].textContent]`)).toEqual(["SMALL", "ChatGPT", "auto", "Lingua automatica"]);
    expect(await words(".wel-footnote")).toBe("Il microfono si attiva solo quando avvii una chiamata o detti un messaggio.");
    await shot("audio");
    // A voice chosen is saved at once, with its engine, as Settings › Voce saves it.
    await choose('select[data-wel-select="voice"]', "codex:breeze");
    await expect.poll(() => asked("voice.settings.save").then((all) => all.length)).toBe(1);
    expect((await asked("voice.settings.save"))[0].settings).toMatchObject({ voice: "breeze", realtime: { engine: "codex" }, dictation: { engine: "codex", language: "auto" } });
    await choose('select[data-wel-select="language"]', "it");
    await expect.poll(() => asked("voice.settings.save").then((all) => all.length)).toBe(2);
    expect((await asked("voice.settings.save"))[1].settings).toMatchObject({ voice: "breeze", dictation: { engine: "codex", language: "it" } });
    expect(await run(`[$('select[data-wel-select="voice"]').value, $('select[data-wel-select="language"]').selectedOptions[0].textContent]`)).toEqual(["codex:breeze", "Italiano"]);

    await click('[data-wel-act="next"]');
    await expect.poll(() => at()).toEqual(["4", "step"]);
    // What works is what was saved: going on writes nothing more.
    expect((await asked("voice.settings.save")).length).toBe(2);
    expect(await run('[words("#wel-title"), words("[data-wel-progress]")]')).toEqual(["Permessi", "4 di 4"]);
    expect(await run('localStorage.getItem("cadrega.defaultPermissions")')).toBeNull();
    expect(await run('all("[data-wel-perm]").map((b) => [b.dataset.welPerm, b.querySelector("b").textContent, b.getAttribute("aria-checked"), b.tabIndex])')).toEqual([["ask", "Chiedi prima", "true", 0], ["acceptEdits", "Accetta modifiche", "false", -1], ["fullAccess", "Accesso completo", "false", -1]]);
    expect(await words('[data-wel-perm="ask"] small')).toBe("Chiedi conferma prima di modificare file o eseguire comandi.");
    await shot("permissions");
    await click('[data-wel-perm="fullAccess"]');
    expect(await run('[all("[data-wel-perm]").map((b) => b.getAttribute("aria-checked")), localStorage.getItem("cadrega.defaultPermissions"), !!$("[data-wel-perm-note]")]')).toEqual([["false", "false", "true"], "fullAccess", false]);
    // The arrows move the choice, and the focus with it. Codex has no «Accetta modifiche»: said, where it would matter.
    await run(`$('[data-wel-perm="fullAccess"]').focus()`);
    await key("ArrowUp");
    expect(await run('[document.activeElement.dataset.welPerm, localStorage.getItem("cadrega.defaultPermissions"), words("[data-wel-perm-note]")]')).toEqual(["acceptEdits", "acceptEdits", "Dove questo livello non c’è (Codex) si parte da «Chiedi prima»."]);
    await key("ArrowUp");
    // «Chiedi prima» is the start: chosen again, nothing is kept. No chat exists yet: nothing is asked of the core for it.
    expect(await run('[document.activeElement.dataset.welPerm, localStorage.getItem("cadrega.defaultPermissions")]')).toEqual(["ask", null]);
    expect(await asked("permissions.configure")).toEqual([]);
    // Back a step, and straight to another from the head.
    await click('[data-wel-act="back"]');
    expect(await at()).toEqual(["3", "step"]);
    await click('[data-wel-step="1"]');
    expect(await run('[$(".wel").dataset.welAt, words("#wel-title"), all(".wel-dot").map((d) => d.getAttribute("aria-current"))]')).toEqual(["1", "Benvenuto in Cadrega", ["step", null, null, null]]);
    // The voice chosen is the one the first step now says.
    expect((await readout())[1]).toEqual(["voice", "Voce", "Breeze · Codex", "ok"]);
    expect((await readout())[2]).toEqual(["transcription", "Trascrizione audio", "ChatGPT · Italiano", "ok"]);
    await click('[data-wel-step="4"]');
    expect(await words('[data-wel-act="finish"]')).toBe("Inizia con Cadrega");
    await click('[data-wel-act="finish"]');
    await expect.poll(() => run("window.left")).toBe(1);
    expect(await asked("onboarding.complete")).toEqual([{ method: "onboarding.complete", dismissed: false }]);
  }, 60_000);

  it("connects Claude with a key, and signs it in through its page, from its own view", async () => {
    await open("sheet", "empty", { initialProvider: "claude", manual: true });
    // Named on the way here: the sheet opens on the providers, with Claude pointed out and nobody chosen.
    expect(await at()).toEqual(["2", "step"]);
    expect(await run(`[words("[data-wel-deck]"), $('[data-wel-provider="claude"]').classList.contains("is-named"), all('[data-wel-provider][aria-pressed="true"]').length, words('[data-wel-act="next"]')]`)).toEqual(["Ne basta uno per iniziare. Puoi collegarne altri anche in seguito.", true, 0, "Avanti"]);
    await click('[data-wel-provider="claude"]');
    expect(await at()).toEqual(["2", "connect"]);
    expect(await run('[words("#wel-title"), words(".wel-deck"), words(\'[data-wel-act="providers"]\'), !!$("[data-wel-progress]"), !!$("[data-wel-scan]")]')).toEqual(["Collega Claude", "Claude è già dentro Cadrega. Per collegarlo ti basta accedere con Claude.", "Provider", false, false]);
    expect(await methods()).toEqual([["1", "done", "Claude", "Integrato in Cadrega"], ["2", "todo", "Accesso Claude", "Da completare"]]);
    expect(await run(`(() => { const i = $(".wel-mark-large img"); return [i.dataset.relief, i.getBoundingClientRect().width, i.naturalWidth]; })()`)).toEqual(["claude", 78, 512]);
    await shot("connect-claude");
    await click('[data-wel-act="key"]');
    expect(await run('[words("#wel-title"), document.activeElement.type, $(\'[data-wel-act="key-save"]\').disabled, words(\'[data-wel-act="key"]\')]')).toEqual(["Chiave API", "password", true, "Usa il tuo account"]);
    await type("sk-ant-prova-123");
    expect(await run(`$('[data-wel-act="key-save"]').disabled`)).toBe(false);
    await click('[data-wel-act="key-save"]');
    // Connected: the view makes way by itself, and Claude is the one chosen.
    await expect.poll(() => run(`[$(".wel").dataset.welView, $('[data-wel-provider="claude"]')?.getAttribute("aria-pressed") ?? null]`)).toEqual(["step", "true"]);
    expect(await asked("accounts.add")).toEqual([{ method: "accounts.add", provider: "claude", name: "Claude", kind: "apiKey", apiKey: "sk-ant-prova-123" }]);
    // The key is nowhere on the page once it is saved.
    expect(await run('document.body.innerHTML.includes("sk-ant-prova-123")')).toBe(false);
    expect((await picks())[1]).toEqual(["claude", "ready", "true", "Claude", "Anthropic · Collegato", ""]);
    expect(await run(`[words("[data-wel-deck]"), words('[data-wel-act="next"]')]`)).toEqual(["Puoi usare Claude o collegare un altro account.", "Continua con Claude"]);
    // Back on the first step it is what the welcome starts with, as a key; and starting writes it down as what new chats start on.
    await click('[data-wel-step="1"]');
    expect((await readout())[0]).toEqual(["cli", "Claude", "Chiave API", "ok"]);
    expect(await words('[data-wel-act="start"]')).toBe("Inizia con Claude");
    await click('[data-wel-act="start"]');
    await expect.poll(() => run("window.left")).toBe(1);
    const saved = await asked("loadout.save");
    expect(saved).toHaveLength(1);
    expect(saved[0].loadout).toMatchObject({ defaultSlot: 0, slots: [{ provider: "claude", providerInstanceId: "claude:1", model: "fable-5.2" }, null, null, null, null] });
    await page.close();

    await open("sheet", "empty", { initialProvider: "claude", manual: true });
    await click('[data-wel-provider="claude"]');
    await click('[data-wel-act="signin"]');
    // Its own page is opened in the browser, and the view waits for it: open it again, copy its link, or call it off.
    await expect.poll(() => asked("desktop.open")).toEqual([{ method: "desktop.open", provider: "claude", url: "https://claude.example/login?state=1" }]);
    expect(await asked("accounts.add")).toEqual([{ method: "accounts.add", provider: "claude", name: "Claude", kind: "account" }]);
    await expect.poll(() => connecting()).toBe("signing");
    expect((await methods())[1]).toEqual(["2", "busy", "Accesso Claude", "Completa nel browser"]);
    expect(await run(`[words('[data-login-act="reopen"]'), $('[data-login-act="reopen"]').classList.contains("is-pearl"), words('[data-login-act="cancel"]'), $('[data-wel-method="2"] [data-cli-copy]').dataset.cliCopy, !!$("[data-login-code]"), !!$('[data-wel-method="2"] .cli-prog')]`)).toEqual(["Riapri browser", true, "Annulla", "https://claude.example/login?state=1", false, true]);
    await shot("connect-signing");
    // The sign-in ends in the browser: the list comes back with Claude connected and chosen.
    await expect.poll(() => run(`[$(".wel").dataset.welView, $('[data-wel-provider="claude"]')?.getAttribute("aria-pressed") ?? null]`), { timeout: 8000 }).toEqual(["step", "true"]);
    expect(await words('[data-wel-act="next"]')).toBe("Continua con Claude");
  }, 60_000);

  it("signs Gemini in with the code Google ends with, pasted in its view", async () => {
    await open("sheet", "cliReady", { manual: true });
    // OpenCode and Grok already work from their own commands: the welcome starts with the first of them.
    expect((await readout())[0]).toEqual(["cli", "OpenCode CLI", "Account collegato", "ok"]);
    expect(await words('[data-wel-act="start"]')).toBe("Inizia con OpenCode");
    await click('[data-wel-act="customize"]');
    expect((await picks()).map(([id, state, pressed]) => [id, state, pressed])).toEqual([["codex", "auth", "false"], ["claude", "auth", "false"], ["antigravity", "auth", "false"]]);
    await click('[data-wel-provider="antigravity"]');
    expect(await run('[words("#wel-title"), words(".wel-deck")]')).toEqual(["Collega Gemini", "La CLI è già sul Mac. Per collegare Gemini ti basta accedere con Google."]);
    expect(await methods()).toEqual([["1", "done", "Gemini CLI", "Installata · v1.5.32"], ["2", "todo", "Accesso Google", "Da completare"]]);
    expect(await words('[data-wel-act="signin"]')).toBe("Accedi con Google");
    await click('[data-wel-act="signin"]');
    await expect.poll(() => asked("desktop.open")).toEqual([{ method: "desktop.open", provider: "antigravity", url: GOOGLE }]);
    await expect.poll(() => connecting()).toBe("signing");
    // The code's field is under the two steps; the page can be opened again and its link copied meanwhile.
    expect((await methods())[1]).toEqual(["2", "busy", "Accesso Google", "Incolla il codice qui sotto"]);
    expect(await run(`(() => { const form = $('[data-login-code="antigravity:default"]'); return [form.querySelector("input").placeholder, form.querySelector("button").disabled, form.getBoundingClientRect().right <= $(".wel-panel").getBoundingClientRect().right, !!form.closest("[data-wel-connect]")]; })()`)).toEqual(["Incolla il codice o l’URL di Google…", true, true, true]);
    await shot("connect-code");
    await click('[data-wel-method="2"] [data-cli-copy]');
    await expect.poll(() => run("window.copied")).toBe(GOOGLE);
    await click('[data-login-act="reopen"]');
    await expect.poll(() => asked("desktop.open")).toHaveLength(2);
    // The sign-in is asked after every two seconds; it waits, and loses nothing meanwhile.
    await run(`$('[data-login-code="antigravity:default"] input').focus()`);
    await type("4/0AbCd-ef");
    await expect.poll(() => asked("antigravity.loginStatus").then((all) => all.length), { timeout: 8000 }).toBeGreaterThanOrEqual(1);
    expect(await run(`[$("[data-wel-connect]").dataset.state, $('[data-login-code="antigravity:default"] input').value, !!$('[data-login-act="cancel"]')]`)).toEqual(["signing", "4/0AbCd-ef", true]);
    await run(`$('[data-login-code="antigravity:default"] button[type="submit"]').click()`);
    await expect.poll(() => run(`[$(".wel").dataset.welView, $('[data-wel-provider="antigravity"]')?.getAttribute("aria-pressed") ?? null]`)).toEqual(["step", "true"]);
    // Gemini's own first sign-in takes its code by its own command.
    expect(await asked("antigravity.completeLogin")).toEqual([{ method: "antigravity.completeLogin", id: "11111111-2222-4333-8444-555555555555", code: "4/0AbCd-ef" }]);
    expect(await asked("accounts.completeLogin")).toEqual([]);
    expect((await picks())[2]).toEqual(["antigravity", "ready", "true", "Gemini", "Google · Collegato", ""]);
    expect(await words('[data-wel-act="next"]')).toBe("Continua con Gemini");
    await page.close();

    // Called off: the attempt is cancelled, and the view offers the sign-in again. Escape goes back to the list, not out.
    await open("sheet", "cliReady", { manual: true, initialProvider: "antigravity" });
    await click('[data-wel-provider="antigravity"]');
    await click('[data-wel-act="signin"]');
    await expect.poll(() => connecting()).toBe("signing");
    await click('[data-login-act="cancel"]');
    await expect.poll(() => connecting()).toBe("auth");
    expect(await asked("antigravity.cancelLogin")).toEqual([{ method: "antigravity.cancelLogin", id: "11111111-2222-4333-8444-555555555555" }]);
    expect(await run(`[!!$('[data-wel-act="signin"]'), !!$("[data-login-code]")]`)).toEqual([true, false]);
    await key("Escape");
    expect(await run('[$(".wel").dataset.welView, window.left]')).toEqual(["step", 0]);
    await key("Escape");
    await expect.poll(() => run("window.left")).toBe(1);
  }, 60_000);

  it("installs Claude where it is not inside the app, then signs in; a sign-in called off leaves no account behind", async () => {
    await open("sheet", "packaged");
    // Gemini's command is on this computer, signed out: said as that, and nothing to start with yet.
    expect(await run('$("[data-wel-deck]").innerText')).toBe("La CLI di Gemini è già installata.\nManca solo l’accesso al tuo account.");
    expect(await readout()).toEqual([
      ["cli", "Gemini CLI", "Installata · accesso necessario", "ok"],
      ["voice", "Voce", "Serve un provider compatibile", "locked"],
      ["transcription", "Trascrizione audio", "Si attiva con Google", "locked"],
    ]);
    await click('[data-wel-act="choose"]');
    // Honest: nothing «built in» is claimed where the runtime is not there.
    expect((await picks()).slice(0, 2)).toEqual([["codex", "missing", "false", "Codex", "ChatGPT", "Installa"], ["claude", "missing", "false", "Claude", "Anthropic", "Installa"]]);
    await click('[data-wel-provider="claude"]');
    expect(await run('[words(".wel-deck"), document.body.textContent.includes("Integrato in Cadrega")]')).toEqual(["Cadrega installerà la CLI di Claude sul Mac. Poi potrai accedere con Claude.", false]);
    expect(await methods()).toEqual([["1", "todo", "Claude CLI", "Da installare"], ["2", "todo", "Accesso Claude", "Dopo l’installazione"]]);
    expect(await run(`[words('[data-wel-act="install"]'), words('[data-wel-act="key"]')]`)).toEqual(["Installa Claude", "Usa una chiave API"]);
    // Busy from the press, in the core's own word, before it has answered.
    expect(await run(`(async () => { $('[data-wel-act="install"]').click(); await new Promise((drawn) => setTimeout(drawn, 0)); const view = $("[data-wel-connect]"); return [view.dataset.state, $('[data-wel-method="1"]').dataset.state, words('[data-wel-method="1"] .wel-method-status'), !!$('[data-wel-method="1"] .cli-prog'), words(".wel-actions .is-pearl"), $(".wel-actions .is-pearl").disabled]; })()`)).toEqual(["updating", "busy", "Installo…", true, "Installo…", true]);
    // Installed first, then its account is made and its page opened: one press.
    await expect.poll(() => connecting()).toBe("signing");
    expect(await run('calls.map((c) => c.method).filter((m) => ["provider.cli.update", "accounts.add", "accounts.login", "desktop.open"].includes(m))')).toEqual(["provider.cli.update", "accounts.add", "accounts.login", "desktop.open"]);
    expect(await asked("provider.cli.update")).toEqual([{ method: "provider.cli.update", provider: "claude", action: "install" }]);
    expect(await asked("accounts.add")).toEqual([{ method: "accounts.add", provider: "claude", name: "Claude", kind: "account" }]);
    // Claude ends with a code too: its field is under the steps.
    expect(await run(`$('[data-login-code="claude:1"] input').placeholder`)).toBe("Incolla il codice di accesso…");
    // Called off: the account this sign-in made goes with it.
    await click('[data-login-act="cancel"]');
    await expect.poll(() => asked("accounts.remove")).toEqual([{ method: "accounts.remove", accountId: "claude:1" }]);
    expect(await asked("accounts.cancelLogin")).toEqual([{ method: "accounts.cancelLogin", accountId: "claude:1" }]);
    await expect.poll(() => connecting()).toBe("auth");
    // Installed on demand: said by its version, with only the sign-in missing. The sign-in is offered
    // again once the calling off is done, never while a press would be lost.
    await expect.poll(() => words('[data-wel-act="signin"]')).toBe("Accedi con Claude");
    expect(await methods()).toEqual([["1", "done", "Claude CLI", "Installata · v1.0.0"], ["2", "todo", "Accesso Claude", "Da completare"]]);
    // Signed in again, and completed with its code.
    await click('[data-wel-act="signin"]');
    await expect.poll(() => run(`!!$('[data-login-code="claude:2"]')`)).toBe(true);
    await run(`$('[data-login-code="claude:2"] input').focus()`);
    await type("codice#stato");
    await run(`$('[data-login-code="claude:2"] button[type="submit"]').click()`);
    await expect.poll(() => run(`[$(".wel").dataset.welView, $('[data-wel-provider="claude"]')?.getAttribute("aria-pressed") ?? null]`)).toEqual(["step", "true"]);
    expect(await asked("accounts.completeLogin")).toEqual([{ method: "accounts.completeLogin", accountId: "claude:2", code: "codice#stato" }]);
    expect(await asked("accounts.remove")).toHaveLength(1);
    expect(await words('[data-wel-act="next"]')).toBe("Continua con Claude");
  }, 60_000);

  it("shows the seven real providers in the demo, with nothing drawn or counted for the demo itself, and connects the others by their own commands", async () => {
    await open("sheet", "demo", { manual: true });
    // Codex's command is there; the demo's models make nobody ready.
    expect((await readout())[0]).toEqual(["cli", "Codex CLI", "Installata · accesso necessario", "ok"]);
    expect(await run(`[!!$('[data-wel-act="start"]'), words('[data-wel-act="skip"]')]`)).toEqual([false, "Chiudi"]);
    await click('[data-wel-act="choose"]');
    await click('[data-wel-act="others"]');
    expect((await picks()).map(([id, state, pressed, , sub, action]) => [id, state, pressed, sub, action])).toEqual([
      ["codex", "auth", "false", "ChatGPT · CLI installata", "Accedi"],
      ["claude", "auth", "false", "Anthropic · Integrato in Cadrega", "Accedi"],
      ["antigravity", "missing", "false", "Google", "Installa"],
      ["opencode", "auth", "false", "Terminale · CLI installata", "Configura"],
      ["mistral", "missing", "false", "Mistral AI", "Configura"],
      ["grok", "missing", "false", "xAI", "Installa"],
      ["meta", "missing", "false", "Meta", "Configura"],
    ]);
    expect(await run('/demo|diagnostic/i.test(document.body.textContent)')).toBe(false);
    expect(await words('[data-wel-act="next"]')).toBe("Avanti");
    // Grok is installed by Cadrega, then signs in from its own command: no account is made for it here.
    await click('[data-wel-provider="grok"]');
    expect(await run('[words("#wel-title"), words(".wel-deck"), words(\'[data-wel-act="install"]\')]')).toEqual(["Collega Grok", "Cadrega installerà la CLI di Grok sul Mac. Poi completa l’accesso dal Terminale.", "Installa Grok"]);
    await click('[data-wel-act="install"]');
    await expect.poll(() => asked("provider.cli.update")).toEqual([{ method: "provider.cli.update", provider: "grok", action: "install" }]);
    await expect.poll(() => connecting()).toBe("auth");
    expect(await methods()).toEqual([["1", "done", "Grok CLI", "Installata · v1.0.0"], ["2", "todo", "Accesso dal Terminale", "Da completare"]]);
    expect(await asked("accounts.add")).toEqual([]);
    // «Verifica l’accesso» looks at the computer again, forced, from here.
    await click('[data-wel-act="recheck"]');
    await expect.poll(() => asked("provider.versions")).toContainEqual({ method: "provider.versions", check: true, force: true });
    await expect.poll(() => run(`!!$('[data-wel-act="recheck"]')`)).toBe(true);
    await click('[data-wel-act="list"]');
    expect(await at()).toEqual(["2", "step"]);
    // Muse is installed only by hand: its command is there to copy, and the fold stayed open.
    await click('[data-wel-provider="meta"]');
    expect(await run('[words(".wel-deck"), words(\'[data-wel-act="recheck"]\')]')).toEqual(["Installa la CLI di Muse dal Terminale. Cadrega la riconosce quando torni qui.", "Rileva la CLI"]);
    await click("[data-wel-connect] [data-cli-copy]");
    await expect.poll(() => run("window.copied")).toBe("curl -fsSL https://meta.ai/muse/install.sh | bash");
    await shot("connect-muse");
    // Mistral Vibe, not on this computer and with no command of the core's: Mistral's own installer, to copy.
    await click('[data-wel-act="list"]');
    await click('[data-wel-provider="mistral"]');
    expect(await run('[words("#wel-title"), words(".wel-deck"), words(\'[data-wel-act="recheck"]\')]')).toEqual(["Collega Mistral Vibe", "Installa la CLI di Mistral Vibe dal Terminale. Cadrega la riconosce quando torni qui.", "Rileva la CLI"]);
    await click("[data-wel-connect] [data-cli-copy]");
    await expect.poll(() => run("window.copied")).toBe("curl -LsSf https://mistral.ai/vibe/install.sh | bash");
    await shot("connect-mistral");
  }, 45_000);

  it("writes down the voice it shows where the one saved cannot work, and says what is missing where nobody can", async () => {
    await open("sheet", "grokVoice");
    // Codex is the engine Settings start with, and only Grok can speak and transcribe here: Grok is what the welcome shows.
    expect((await readout()).slice(1)).toEqual([["voice", "Voce", "Eve · Grok", "ok"], ["transcription", "Trascrizione audio", "Grok · Lingua automatica", "ok"]]);
    await click('[data-wel-step="3"]');
    expect(await run(`(() => { const s = $('select[data-wel-select="voice"]'); return [s.value, [...s.options].map((o) => o.textContent)]; })()`)).toEqual(["grok:eve", ["Grok · Eve", "Grok · Leo"]]);
    expect(await run(`[...$('select[data-wel-select="engine"]').options].map((o) => [o.value, o.textContent, o.selected])`)).toEqual([["grok", "Grok", true], ["meta", "Muse", false]]);
    expect(await asked("voice.settings.save")).toEqual([]);
    // Going on writes down what is shown: the engine with its voice in one save, then who transcribes.
    await click('[data-wel-act="next"]');
    await expect.poll(() => at()).toEqual(["4", "step"]);
    const saved = await asked("voice.settings.save");
    expect(saved).toHaveLength(2);
    expect(saved[0].settings).toMatchObject({ realtime: { engine: "grok", voices: { grok: "eve" } }, dictation: { engine: "codex" } });
    expect(saved[1].settings).toMatchObject({ realtime: { engine: "grok" }, dictation: { engine: "grok", language: "auto" } });
    await page.close();

    // Gemini alone: it writes, and the two rows say what they need, with the way to Codex.
    await open("sheet", "gemini", {}, [726, 680]);
    expect(await words("[data-wel-deck]")).toBe("Puoi iniziare subito a scrivere con Gemini. Puoi personalizzare la configurazione quando vuoi.");
    expect(await readout()).toEqual([
      ["cli", "Gemini CLI", "Accesso con Google", "ok"],
      ["voice", "Voce", "Serve un provider compatibile", "locked"],
      ["transcription", "Trascrizione audio", "Serve un provider compatibile", "locked"],
    ]);
    expect(await words('[data-wel-act="start"]')).toBe("Inizia con Gemini");
    // Between 715 and 865 px the sheet keeps its two columns, the left one never under 378 px.
    expect(await run('[$(".wel").getBoundingClientRect().width, $(".wel-panel").getBoundingClientRect().width, document.documentElement.scrollWidth <= innerWidth, $(".wel-panel").scrollHeight <= $(".wel-panel").clientHeight]')).toEqual([690, 378, true, true]);
    await shot("gemini");
    await click('[data-wel-step="3"]');
    expect(await run('[words("[data-wel-deck]"), all(".wel-audio [data-wel-row]").map((r) => [r.dataset.welRow, r.dataset.state, r.querySelector("small").textContent, !!r.querySelector(".wel-locked")]), !!$("select")]')).toEqual([
      "Puoi già scrivere in chat. Se vuoi parlare o dettare, collega un provider compatibile.",
      [["voice", "locked", "Serve un provider compatibile", true], ["transcription", "locked", "Accedi a ChatGPT in Impostazioni › Provider", true]],
      false,
    ]);
    await shot("audio-locked");
    // «Collega Codex» opens Codex's own view, and comes back here.
    expect(await words('[data-wel-act="connect-codex"]')).toBe("Collega Codex");
    await click('[data-wel-act="connect-codex"]');
    expect(await run('[$(".wel").dataset.welView, words("#wel-title"), words(\'[data-wel-act="providers"]\')]')).toEqual(["connect", "Collega Codex", "Voce e trascrizione"]);
    await click('[data-wel-act="providers"]');
    expect(await at()).toEqual(["3", "step"]);
    // Nothing shown, nothing written: going on saves no engine.
    await click('[data-wel-act="next"]');
    await expect.poll(() => at()).toEqual(["4", "step"]);
    expect(await asked("voice.settings.save")).toEqual([]);
  }, 45_000);

  it("holds its shape in a narrow window and a short one, in the light theme and in Fumé", async () => {
    await open("sheet", "empty", {}, [420, 760]);
    // One column: the planet a band on top, the steps under it; the sheet keeps to the window.
    expect(await run('(() => { const s = $(".wel").getBoundingClientRect(), v = $(".wel-visual").getBoundingClientRect(), p = $(".wel-panel").getBoundingClientRect(); return [s.width, Math.round(v.height), v.width === p.width, v.bottom <= p.top + 1, s.bottom <= innerHeight, s.left >= 12, document.documentElement.scrollWidth <= innerWidth]; })()')).toEqual([396, 169, true, true, true, true, true]);
    expect(await run('[$(".wel-panel").scrollWidth <= $(".wel-panel").clientWidth, all(".wel-row, .wel-actions, .wel-head").every((e) => e.scrollWidth <= e.clientWidth + 1), $(".wel-actions").getBoundingClientRect().bottom <= $(".wel").getBoundingClientRect().bottom]')).toEqual([true, true, true]);
    await shot("narrow");
    await click('[data-wel-act="choose"]');
    await click('[data-wel-act="others"]');
    expect(await run('[all("[data-wel-provider]").length, all("[data-wel-provider]").every((r) => r.scrollWidth <= r.clientWidth + 1 && r.getBoundingClientRect().right <= $(".wel-panel").getBoundingClientRect().right), document.documentElement.scrollWidth <= innerWidth]')).toEqual([7, true, true]);
    await shot("narrow-providers");
    await click('[data-wel-step="1"]');

    const ink = () => run('[getComputedStyle($(".wel")).color, getComputedStyle($(".wel h1")).color, getComputedStyle($(".wel-deck")).color, getComputedStyle($(".wel-button.is-pearl")).backgroundColor, getComputedStyle($(".wel-button.is-pearl")).color]');
    const night = () => run('[getComputedStyle($(".wel-visual")).backgroundColor, getComputedStyle($(".wel-wordmark")).color, getComputedStyle($(".wel-close")).color]');
    const dark = (await ink()) as string[];
    const scene = await night();
    expect(dark[0]).toBe("rgb(252, 252, 252)");
    expect(scene).toEqual(["rgb(17, 17, 17)", "rgb(246, 246, 247)", "rgb(187, 187, 187)"]);
    await run("look(true, null)");
    const light = (await ink()) as string[];
    expect(light[0]).toBe("rgb(26, 28, 31)");
    expect(light[1]).toBe("rgb(26, 28, 31)");
    expect(light[2]).not.toBe(dark[2]);
    // The pearl turns with the theme: light on the dark sheet, dark on the light one.
    expect([dark[3], dark[4], light[3], light[4]]).toEqual(["rgb(252, 252, 252)", "rgb(26, 26, 26)", "rgb(26, 28, 31)", "rgb(255, 255, 255)"]);
    // The planet's column is a night of its own in either theme, and the sketches are turned for the light sheet.
    expect(await night()).toEqual(scene);
    expect(await run('getComputedStyle($(".wel-art img")).filter')).toContain("invert(1)");
    await shot("narrow-light");
    // Fumé gives the sheet its own material, in both themes: never Flat's flat fill.
    const flat = await run('getComputedStyle($(".wel")).backgroundImage');
    await run('look(true, "fume")');
    expect(await run('getComputedStyle($(".wel")).backgroundImage')).not.toBe(flat);
    await run('look(false, "fume")');
    expect(await run('getComputedStyle($(".wel")).backgroundImage')).toContain("gradient");
    expect(await run('[getComputedStyle($(".wel")).color, getComputedStyle($(".wel-button.is-pearl")).backgroundImage.includes("gradient")]')).toEqual(["rgb(252, 252, 252)", true]);
    expect(await night()).toEqual(scene);
    await page.close();

    // A short window: the sheet is never taller than it, and its steps scroll inside their column with the actions still reachable.
    await open("sheet", "ready", { manual: true }, [1200, 520]);
    expect(await run('(() => { const s = $(".wel").getBoundingClientRect(), p = $(".wel-panel"); return [s.top >= 0, s.bottom <= innerHeight, p.scrollHeight > p.clientHeight, getComputedStyle(p).overflowY, $(".wel-visual").getBoundingClientRect().height === p.getBoundingClientRect().height]; })()')).toEqual([true, true, true, "auto", true]);
    await run('$(".wel-panel").scrollTop = 9999');
    expect(await run(`$('[data-wel-act="customize"]').getBoundingClientRect().bottom <= $(".wel").getBoundingClientRect().bottom`)).toBe(true);
    await page.close();
    // The whole sheet, wide, in the light theme and in Fumé.
    await open("sheet", "ready", { manual: true });
    await run("look(true, null)");
    await shot("welcome-light");
    await click('[data-wel-act="customize"]');
    await shot("providers-light");
    await run('look(false, "fume")');
    await shot("providers-fume");
    await click('[data-wel-step="1"]');
    await shot("welcome-fume");
  }, 60_000);

  it("updates a command from the picker's own row, then says the list of models is new", async () => {
    await open("picker", "outdated");
    expect(await run('all(".mp-cli").map((r) => [r.dataset.cli, r.dataset.kind, r.tagName])')).toEqual([["codex", "update", "BUTTON"]]);
    expect(await words(".mp-cli")).toBe("Codex 0.158 → 0.178.0 · Aggiorna per gli ultimi modelli");
    // One line over «Gestisci provider…», inside the picker's own width.
    expect(await run('$(".mp-cli").getBoundingClientRect().bottom <= $(".mp-settings > button:not(.mp-cli)").getBoundingClientRect().top + 1')).toBe(true);
    expect(await run('$(".mp-cli").getBoundingClientRect().right <= $(".mp-catalog").getBoundingClientRect().right')).toBe(true);
    await click(".mp-cli");
    await expect.poll(() => run('$(".mp-cli")?.dataset.kind')).toBe("done");
    expect(await asked("provider.cli.update")).toEqual([{ method: "provider.cli.update", provider: "codex", action: "update" }]);
    expect(await words(".mp-cli")).toBe("Codex 0.178.0 · Elenco modelli aggiornato");
    expect((await asked("models.list")).at(-1)).toEqual({ method: "models.list", refresh: true });
  }, 30_000);

  it("draws the new chat's invitation centered over the composer, in the page's own inks, in both themes", async () => {
    // The page as the app renders it with no provider (its whole tree cannot be bundled here): the
    // real markup of NewChatBody, drawn by the real design.css.
    const { NewChatBody } = await import("../NewChatBody");
    const { modelStore } = await import("../models");
    const { setOnboardingOpener } = await import("../onboarding/onboardingOpener");
    const { setSettingsOpener } = await import("../settings/settingsOpener");
    const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
    modelStore(client).catalog.set({ models: [], errors: {} });
    modelStore(client).readState.set("read");
    const clear = [setOnboardingOpener(() => {}), setSettingsOpener(() => {})];
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(NewChatBody, { client, covered: true, directory: "/tmp/progetto", projects: ["/tmp/progetto"], onDirectory() {}, onNewProject() {}, onCreated: async () => {} }));
    } finally {
      for (const off of clear) off();
    }
    // The page here is a file of its own: the three pictures the app ships are given to it whole.
    for (const name of ["codex", "claude", "gemini"]) {
      const picture = (await readFile(join(process.cwd(), "apps/renderer/src/assets/providers", `${name}.png`))).toString("base64");
      html = html.replace(new RegExp(`href="[^"]*${name}[^"]*\\.png[^"]*"`), `href="data:image/png;base64,${picture}"`);
    }
    expect(html.match(/href="data:image\/png;base64,/g)).toHaveLength(3);
    page = await drivePage(join(dir, "page.html"));
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false });
    await expect.poll(() => run("!!window.ready")).toBe(true);
    await run(`draw(${JSON.stringify(html)})`);
    expect(await words(".nc-zero strong")).toBe("Nessun provider collegato");
    expect(await words(".nc-zero p")).toBe("Per iniziare una chat, usa l’account che hai già con ChatGPT, Claude o Google.");
    const box = JSON.parse((await run('JSON.stringify($(".nc-zero").getBoundingClientRect())')) as string) as { left: number; right: number };
    expect(Math.abs((box.left + box.right) / 2 - 550)).toBeLessThan(2);
    expect(await run('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    // The drawing: 249 px wide on its 300 × 164 grid, over the title, the three reliefs inside it.
    expect(await run('(() => { const a = $(".nc-zero-art").getBoundingClientRect(), t = $(".nc-zero strong").getBoundingClientRect(); return [a.width, Math.round(a.height), a.bottom <= t.top, Math.abs((a.left + a.right) / 2 - 550) < 1, all(".nc-zero-art image").map((i) => { const b = i.getBoundingClientRect(); return b.width > 55 && b.left >= a.left - 4 && b.right <= a.right + 4; })]; })()')).toEqual([249, 136, true, true, [true, true, true]]);
    // Two clean lines under the title, then one action: the pearl, with its arrow.
    expect(await run('(() => { const p = $(".nc-zero p"); return [Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)), p.getBoundingClientRect().width <= 352]; })()')).toEqual([2, true]);
    expect(await run('[all(".nc-zero button").length, words(".nc-zero-button"), $(".nc-zero-button").dataset.action, !!$(".nc-zero-button svg"), $(".nc-zero-button").getBoundingClientRect().height]')).toEqual([1, "Collega un provider", "connect-provider", true, 36]);
    expect(await run('all(".nc-zero *").every((e) => getComputedStyle(e).fontStyle === "normal")')).toBe(true);
    const inks = () => run('[getComputedStyle($(".nc-zero strong")).color, getComputedStyle($(".nc-zero-button")).backgroundColor, getComputedStyle($(".nc-zero-button")).color, getComputedStyle($(".nc-zero-cord path")).stroke, getComputedStyle(document.body).backgroundColor]');
    // The main action is a pearl: light on the dark page, dark on the light one, its words in the page's ground.
    // What cuts the cord out of the orbit is the page's own ground, in either theme: never a black of its own.
    expect(await inks()).toEqual(["rgb(222, 222, 222)", "rgb(222, 222, 222)", "rgb(20, 20, 20)", "rgb(20, 20, 20)", "rgb(20, 20, 20)"]);
    const orbit = await run('getComputedStyle($(".nc-zero-orbit path")).stroke');
    await shot("empty-chat");
    // The marks lift as the action is about to be pressed.
    const middle = JSON.parse((await run('JSON.stringify((({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))($(".nc-zero-button").getBoundingClientRect()))')) as string) as { x: number; y: number };
    expect(await run('getComputedStyle($(".nc-zero-crab")).transform')).toBe("none");
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: middle.x, y: middle.y });
    await expect.poll(() => run('getComputedStyle($(".nc-zero-crab")).transform')).not.toBe("none");
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
    await run("look(true, null)");
    // The light theme's own inks (theme-light.generated.css), read once settled.
    await expect.poll(async () => ((await inks()) as string[])[1]).toBe("rgb(33, 33, 33)");
    expect(((await inks()) as string[]).slice(0, 4)).toEqual(["rgb(33, 33, 33)", "rgb(33, 33, 33)", "rgb(249, 249, 249)", "rgb(249, 249, 249)"]);
    // The drawing's greys are mixed from the page's inks: they turn with them.
    expect(await run('getComputedStyle($(".nc-zero-orbit path")).stroke')).not.toBe(orbit);
    await shot("empty-chat-light");
  }, 30_000);
});
