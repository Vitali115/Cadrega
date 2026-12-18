import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { DictationEngines, ModelCatalog, ProviderVersion, ProviderVersions, VersionedProvider, VoiceEngineStatus } from "@cadrega/contracts";
import { voiceSettingsSchema } from "@cadrega/contracts";
import { CLI_READY, CLI_READY_CATALOG, DEMO_CATALOG, EMPTY, EMPTY_CATALOG, OUTDATED, OUTDATED_CATALOG, PACKAGED, model, versions } from "./onboardingFixtures";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { OnboardingSheet, modelNames, readyProviders, rowState, startingProvider } = await import("../onboarding/OnboardingSheet");
const { ProviderConnect, MAIN, OTHERS, ORDER, vendorName } = await import("../onboarding/providerSteps");
const { adoptAudio, audioFacts } = await import("../onboarding/audio");
const { phaseLabel, providerName, providerSetup } = await import("../settings/cliParts");
const { modelStore } = await import("../models");
const { providerUpdates } = await import("../notch/updates");
const { voiceSettings } = await import("../voice/settings");
const { dictationEngines, voiceEngines } = await import("../voice/engines");
const { DEFAULT_PERMISSION_LEVELS, levelFor, permissionsAt } = await import("../onboarding/defaultPermissions");
const { onboardingOpener, setOnboardingOpener } = await import("../onboarding/onboardingOpener");

/** Who can transcribe, as the core lists it. */
const writers = (...ready: string[]): DictationEngines => ({ engines: ["codex", "claude", "grok", "meta", "gemini"].map((engine) => ({ engine, available: ready.includes(engine), ...(ready.includes(engine) ? {} : { reason: `Accedi a ${engine}` }) })), cleanup: [] });
/** Who can speak besides Codex (whose voice is the catalog's). */
const speakers = (...ready: string[]): VoiceEngineStatus[] => [
  { engine: "grok", available: ready.includes("grok"), voices: [{ id: "eve", label: "Eve" }, { id: "leo", label: "Leo" }], ...(ready.includes("grok") ? {} : { reason: "Accedi a Grok in Impostazioni › Provider" }) },
  { engine: "gemini", available: ready.includes("gemini"), reason: "Non ancora su questo Mac" },
];
interface Known {
  versions: ProviderVersions;
  catalog: ModelCatalog;
  speakers?: VoiceEngineStatus[];
  writers?: DictationEngines;
}
/** The sheet as it opens on a page that already knows the computer (asked for from Settings), or on one that does not. */
function sheet(known: Known | null, props: { manual?: boolean; initialProvider?: string } = {}, before?: (client: Client) => void) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  if (known) {
    providerUpdates(client).versions.set(known.versions);
    modelStore(client).catalog.set(known.catalog);
    modelStore(client).readState.set("read");
    voiceEngines(client).state.set(known.speakers ?? speakers());
    dictationEngines(client).state.set(known.writers ?? writers());
  }
  before?.(client);
  return renderToStaticMarkup(createElement(OnboardingSheet, { client, onClose: () => {}, ...props }));
}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** A row of the first step, by what it is about. */
const row = (html: string, key: string) => html.match(new RegExp(`<div class="wel-row" data-wel-row="${key}"[\\s\\S]*?(?=<div class="wel-row" data-wel-row=|</div></section>)`))?.[0] ?? "";
/** A provider's row in the second step. */
const pick = (html: string, id: string) => html.match(new RegExp(`<button type="button" class="wel-row[^"]*" data-wel-provider="${id}"[\\s\\S]*?</button>`))?.[0] ?? "";
const picks = (html: string) => [...html.matchAll(/data-wel-provider="([a-z]+)" data-state="([a-z]+)" aria-pressed="(true|false)"/g)].map((m) => [m[1], m[2], m[3] === "true"]);
const deck = (html: string) => text(html.match(/<p class="wel-deck"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "");
const act = (html: string, name: string) => html.match(new RegExp(`<button[^>]*data-wel-act="${name}"[^>]*>[\\s\\S]*?</button>`))?.[0] ?? "";

/** Codex signed in with a ChatGPT account that has a voice, and ChatGPT's transcription. */
const READY: Known = { versions: CLI_READY, catalog: { ...OUTDATED_CATALOG, voice: true }, writers: writers("codex") };
/** Gemini alone: it writes, and nobody speaks or transcribes. */
const GEMINI: Known = {
  versions: CLI_READY,
  catalog: { models: [model("antigravity", "Gemini 4 Neon", { isDefault: true })], accounts: [{ id: "antigravity:default", provider: "antigravity", name: "Gemini", enabled: true, state: "connected" }] as ModelCatalog["accounts"], errors: {} },
};
/** Codex's command is there, nobody signed in. */
const CLI_ONLY: Known = { versions: versions([CLI_READY.versions[0]!, ...EMPTY.versions.slice(1)]), catalog: EMPTY_CATALOG };

describe("what the welcome reads of a provider", () => {
  it("tells a row's state from what runs it and the models it lists", () => {
    const codex = OUTDATED.versions[0]!;
    expect(rowState("codex", codex, OUTDATED_CATALOG)).toBe("old");
    expect(rowState("codex", { ...codex, newer: false }, OUTDATED_CATALOG)).toBe("ready");
    // Installed, lists nothing: the sign-in is what is missing.
    expect(rowState("codex", codex, EMPTY_CATALOG)).toBe("auth");
    expect(rowState("codex", EMPTY.versions[0], EMPTY_CATALOG)).toBe("missing");
    expect(rowState("grok", undefined, EMPTY_CATALOG)).toBe("missing");
    // Claude's runtime comes with Cadrega unless the core says it does not: a packaged build has
    // none until it is installed, and is never said to be «built in».
    expect(rowState("claude", undefined, EMPTY_CATALOG)).toBe("auth");
    expect(rowState("claude", PACKAGED.versions[1], EMPTY_CATALOG)).toBe("missing");
    expect(rowState("claude", { ...PACKAGED.versions[1]!, runtimeAvailable: true }, EMPTY_CATALOG)).toBe("auth");
  });

  it("never counts the demo as a provider, and lists a provider's models once, the main ones first", () => {
    expect(readyProviders(DEMO_CATALOG)).toEqual([]);
    expect(readyProviders({ models: [model("demo", "Demo"), model("opencode", "Zen"), model("codex", "GPT-6 Astra")] })).toEqual(["codex", "opencode"]);
    expect(modelNames({ models: [model("codex", "Legacy", { secondary: true }), model("codex", "GPT-6 Astra"), model("codex", "GPT-6 Astra"), model("claude", "Opus 5.5")] }, "codex")).toEqual(["GPT-6 Astra", "Legacy"]);
  });

  it("names each provider one way, and whose account it signs in with", () => {
    expect((["claude", "codex", "antigravity", "opencode", "mistral", "grok", "meta"] as const).map(providerName)).toEqual(["Claude", "Codex", "Gemini", "OpenCode", "Mistral Vibe", "Grok", "Muse"]);
    expect([...MAIN]).toEqual(["codex", "claude", "antigravity"]);
    expect([...OTHERS]).toEqual(["opencode", "mistral", "grok", "meta"]);
    expect(ORDER.map((id) => vendorName(id))).toEqual(["ChatGPT", "Anthropic", "Google", "Terminale", "Mistral AI", "xAI", "Meta"]);
  });

  it("starts with the provider pressed, else the one new chats already start on, else the first that works", () => {
    expect(startingProvider(["claude", "codex"], null, undefined)).toBe("codex");
    expect(startingProvider(["claude", "codex"], null, "claude")).toBe("claude");
    expect(startingProvider(["claude", "codex"], "claude", "codex")).toBe("claude");
    // A provider pressed (or named on the way here) that does not work yet is nothing to start with.
    expect(startingProvider(["codex"], "antigravity", undefined)).toBe("codex");
    expect(startingProvider(["opencode", "grok"], null, "codex")).toBe("opencode");
    // The demo is never one of them, and with nothing ready there is nothing to start with.
    expect(startingProvider(["codex"], null, "demo")).toBe("codex");
    expect(startingProvider([], "codex", "codex")).toBeUndefined();
  });

  it("says what a change of command is doing in the core's own phase", () => {
    const codex = OUTDATED.versions[0]!;
    const during = (updatePhase: NonNullable<typeof codex.updatePhase>, more: object = {}) => phaseLabel({ ...codex, updating: true, updatePhase, ...more }, "update");
    expect((["checking", "downloading", "installing", "verifying", "refreshing", "updating"] as const).map((phase) => during(phase))).toEqual(["Controllo…", "Scarico…", "Installo…", "Verifico…", "Aggiorno modelli…", "Aggiorno…"]);
    // A short detail is said after it, a long one left out.
    expect(during("downloading", { updateDetail: "12 MB di 48" })).toBe("Scarico… 12 MB di 48");
    expect(during("downloading", { updateDetail: "x".repeat(60) })).toBe("Scarico…");
    // From the press, before the core has said anything: by what was asked.
    expect(phaseLabel(codex, "update")).toBe("Aggiorno…");
    expect(phaseLabel(EMPTY.versions[0], "install")).toBe("Installo…");
    expect(phaseLabel(codex, "refresh")).toBe("Aggiorno modelli…");
    expect(phaseLabel(codex, "copy")).toBe("Cambio copia…");
  });

  it("starts a new chat at the level chosen, as each provider can take it", () => {
    expect([...DEFAULT_PERMISSION_LEVELS]).toEqual(["ask", "acceptEdits", "fullAccess"]);
    // «Chiedi prima» is every provider's own start: nothing is written on the chat.
    expect(permissionsAt("ask")).toBeUndefined();
    const full = permissionsAt("fullAccess")!;
    expect(full.claude).toBe("fullAccess");
    expect(full.codex).toBe("fullAccess");
    // A provider with no such mode starts at «ask», never at something stronger.
    for (const provider of ["codex", "claude", "grok", "meta", "antigravity", "opencode"]) expect(["ask", "acceptEdits"]).toContain(levelFor(provider, "acceptEdits"));
    expect(permissionsAt("acceptEdits")!.claude).toBe("acceptEdits");
  });

  it("keeps one opener, and lets go of it only for whoever set it", () => {
    const first = vi.fn(), second = vi.fn();
    const clearFirst = setOnboardingOpener(first);
    const clearSecond = setOnboardingOpener(second);
    clearFirst();
    expect(onboardingOpener()).toBe(second);
    onboardingOpener()!({ manual: true, provider: "claude" });
    expect(second).toHaveBeenCalledWith({ manual: true, provider: "claude" });
    clearSecond();
    expect(onboardingOpener()).toBeUndefined();
  });
});

describe("who speaks and who transcribes, as the core says it", () => {
  const settings = voiceSettingsSchema.parse({});

  it("takes Codex's voice from the catalog and the others' from the core, and never from a provider's name", () => {
    // Codex listed among the models is not a ChatGPT sign-in with a voice.
    expect(audioFacts(settings, {}, speakers(), writers())).toMatchObject({ voice: null, voices: [], dictation: null, dictations: [] });
    const codex = audioFacts(settings, { voice: true }, speakers(), writers("codex"));
    expect(codex.voice).toEqual({ engine: "codex", id: "cove", name: "Cove" });
    expect(codex.voices[0]!.voices).toHaveLength(9);
    expect(codex).toMatchObject({ dictation: "codex", dictations: ["codex"], language: "auto" });
    // An account of its own with a voice counts as the default one does.
    expect(audioFacts(settings, { voiceAccounts: { "codex:work": true } }, null, null).voice?.engine).toBe("codex");
  });

  it("shows the engine chosen when it works, else the first that does, and says why the chosen one cannot", () => {
    // Codex is the engine saved, and only Grok can speak here: Grok is who speaks, with its own voice.
    const grok = audioFacts(settings, {}, speakers("grok"), writers("claude", "grok"));
    expect(grok.voice).toEqual({ engine: "grok", id: "eve", name: "Eve" });
    expect(grok.voices.map((v) => v.engine)).toEqual(["grok"]);
    expect(grok).toMatchObject({ dictation: "claude", dictations: ["claude", "grok"] });
    // Both work: the one saved stays, with the voice saved for it.
    const chosen = voiceSettingsSchema.parse({ realtime: { engine: "grok", voices: { grok: "leo" } }, dictation: { engine: "grok", language: "it" } });
    const both = audioFacts(chosen, { voice: true }, speakers("grok"), writers("codex", "grok"));
    expect(both.voice).toEqual({ engine: "grok", id: "leo", name: "Leo" });
    expect(both).toMatchObject({ dictation: "grok", language: "it" });
    // Nobody can: the core's own words for the engine saved.
    const none = audioFacts(chosen, {}, speakers(), writers());
    expect(none).toMatchObject({ voice: null, voiceWhy: "Accedi a Grok in Impostazioni › Provider", dictation: null, dictationWhy: "Accedi a grok" });
  });

  it("writes down the engine shown only where the one saved cannot work, and never before the core has said who can", async () => {
    const saved: unknown[] = [];
    const client = new Client({ request: async (command: { method: string; settings?: unknown }) => (command.method === "voice.settings.save" ? void saved.push(command.settings) : null), subscribe: () => () => {} } as never);
    // The engine saved works: nothing to write.
    await adoptAudio(client, audioFacts(settings, { voice: true }, speakers("grok"), writers("codex")));
    expect(saved).toEqual([]);
    // Not read yet: Grok saved and only Codex known so far is not «Grok cannot».
    voiceSettings(client).state.set(voiceSettingsSchema.parse({ realtime: { engine: "grok" } }));
    await adoptAudio(client, audioFacts(voiceSettings(client).state.get(), { voice: true }, null, null));
    expect(saved).toEqual([]);
    // Read, and Grok cannot while Codex can: Codex and its voice are written, in one save; then who transcribes.
    await adoptAudio(client, audioFacts(voiceSettings(client).state.get(), { voice: true }, speakers(), writers("claude")));
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ voice: "cove", realtime: { engine: "codex" } });
    expect(saved[1]).toMatchObject({ realtime: { engine: "codex" }, dictation: { engine: "claude", language: "auto" } });
  });
});

describe("the welcome on a first run", () => {
  const html = sheet(null);

  it("looks at the computer before it says anything of it", () => {
    expect(html).toContain('data-onboarding="first-run"');
    expect(html).toMatch(/<section class="wel" role="dialog" aria-modal="true" aria-labelledby="wel-title" tabindex="-1" data-wel-at="1" data-wel-view="step">/);
    expect(html).toMatch(/<h1 id="wel-title" tabindex="-1">Benvenuto in Cadrega<\/h1>/);
    expect(deck(html)).toMatch(/^Cerco sul (Mac|computer) gli strumenti che puoi già usare\.$/);
    // Three rows wait in their places, each with its sketch.
    expect([...html.matchAll(/data-wel-row="([a-z]+)"/g)].map((m) => m[1])).toEqual(["cli", "voice", "transcription"]);
    for (const key of ["cli", "voice", "transcription"]) {
      expect(text(row(html, key)), key).toContain("Controllo…");
      expect(row(html, key), key).toContain("cli-spin");
      expect(row(html, key), key).not.toMatch(/wel-ok|wel-locked/);
    }
    expect(text(row(html, "cli"))).toContain("Provider e CLI");
    // The three sketches ship with the app (a file of its own, or inlined by the bundler): never a mark of a provider yet.
    expect(html.match(/<img src="[^"]*(?:\.svg|image\/svg\+xml)[^"]*" alt="" draggable="false"\/>/g)).toHaveLength(3);
    expect(html).not.toContain("provider-relief");
    // The way on waits for the look; the way out does not.
    expect(act(html, "start")).toMatch(/disabled=""[^>]*>Controllo in corso…/);
    expect(act(html, "skip")).toContain("Salta per ora");
    expect(html).toMatch(/role="status" data-wel-scan="checking">.*?Controllo il (Mac|computer)…/);
    expect(html).not.toContain('data-wel-act="rescan"');
  });

  it("says where it is among its four steps", () => {
    expect([...html.matchAll(/data-wel-step="(\d)" title="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual([["1", "Rilevamento"], ["2", "Provider"], ["3", "Voce e trascrizione"], ["4", "Permessi"]]);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toMatch(/data-wel-step="1"[^>]*aria-current="step"/);
    expect(html).toMatch(/<span data-wel-progress="true">1 di 4<\/span>/);
  });

  it("draws the planet's column: the still sky under the canvas, the wordmark, and × over it", () => {
    // On a page with no window the scene is the still sky: what shows where WebGL 2 is not there.
    expect(html).toMatch(/<button type="button" class="wel-visual" data-renderer="poster" aria-label="Cadrega 3\.5 · Riproduci l’alba"><span class="wel-sky" aria-hidden="true"><\/span><canvas aria-hidden="true"><\/canvas><span class="wel-wordmark"><svg class="wel-brand"/);
    expect(text(html.slice(html.indexOf("wel-wordmark")))).toMatch(/^[^A-Z]*Cadrega 3\.5/);
    // A first run can always be put off: × is there, and it is not inside the planet's button.
    expect(html).toMatch(/<\/button><button type="button" class="wel-close" aria-label="Chiudi il benvenuto" title="Chiudi" data-wel-act="close">/);
    // Never a name set in italics, and nothing fetched from elsewhere.
    expect(html).not.toMatch(/<(i|em)\b/);
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
  });
});

describe("the welcome's first step, from what is really there", () => {
  it("says Codex, the voice and the transcription are ready, and starts in one press", () => {
    const html = sheet(READY);
    expect(deck(html)).toMatch(/^Ho trovato Codex sul tuo (Mac|computer)\. Voce e trascrizione sono già pronte\.$/);
    // The provider found takes the sketch's place with its own badge.
    const cli = row(html, "cli");
    expect(cli).toMatch(/<img class="provider-relief" data-relief="codex"/);
    expect(text(cli)).toBe("Codex CLI Accesso con ChatGPT");
    expect(text(row(html, "voice"))).toBe("Voce Cove · Codex");
    expect(text(row(html, "transcription"))).toBe("Trascrizione audio ChatGPT · Lingua automatica");
    for (const key of ["cli", "voice", "transcription"]) expect(row(html, key), key).toMatch(/<span class="wel-ok" role="img" aria-label="Pronto">/);
    expect(html).not.toContain("wel-locked");
    // One main action, and the way to the other three steps.
    expect(act(html, "start")).toMatch(/class="wel-button is-pearl" data-wel-act="start">Inizia con Codex</);
    expect(act(html, "customize")).toMatch(/class="wel-button is-smoked" data-wel-act="customize">Personalizza</);
    expect(html.match(/is-pearl/g)).toHaveLength(1);
    expect(html).not.toContain('data-wel-act="skip"');
    expect(html).toMatch(/data-wel-act="rescan" data-wel-scan="done">.*?Rileva di nuovo/);
  });

  it("says Gemini can write, and that voice and transcription need another provider", () => {
    const html = sheet(GEMINI);
    expect(deck(html)).toBe("Puoi iniziare subito a scrivere con Gemini. Puoi personalizzare la configurazione quando vuoi.");
    expect(row(html, "cli")).toMatch(/data-relief="antigravity"/);
    expect(text(row(html, "cli"))).toBe("Gemini CLI Accesso con Google");
    expect(text(row(html, "voice"))).toBe("Voce Serve un provider compatibile");
    expect(text(row(html, "transcription"))).toBe("Trascrizione audio Serve un provider compatibile");
    expect(row(html, "cli")).toContain("wel-ok");
    for (const key of ["voice", "transcription"]) expect(row(html, key), key).toMatch(/<span class="wel-locked" role="img" aria-label="Da configurare"/);
    // Why, in the core's own words, on the lock.
    expect(row(html, "transcription")).toContain('title="Accedi a codex"');
    expect(act(html, "start")).toContain("Inizia con Gemini");
  });

  it("tells a command that is there from an account that is connected", () => {
    const html = sheet(CLI_ONLY);
    expect(deck(html)).toBe("La CLI di Codex è già installata. Manca solo l’accesso al tuo account.");
    expect(row(html, "cli")).toMatch(/data-relief="codex"/);
    expect(text(row(html, "cli"))).toBe("Codex CLI Installata · accesso necessario");
    // What its sign-in would bring, said as that and still locked.
    expect(text(row(html, "voice"))).toBe("Voce Disponibile dopo l’accesso");
    expect(text(row(html, "transcription"))).toBe("Trascrizione audio Si attiva con ChatGPT");
    expect(html.match(/wel-locked/g)).toHaveLength(2);
    // Nothing to start with: the main action goes to the providers, and the sheet can be put off.
    expect(html).not.toContain('data-wel-act="start"');
    expect(act(html, "choose")).toMatch(/class="wel-button is-pearl" data-wel-act="choose">Scegli un provider</);
    expect(act(html, "skip")).toMatch(/class="wel-quiet" data-wel-act="skip">Salta per ora</);
  });

  it("says a new computer has nothing yet, and never counts Cadrega's own runtime as a command found", () => {
    // Claude's runtime ships with this build: it is not something found on the computer.
    const html = sheet({ versions: EMPTY, catalog: EMPTY_CATALOG });
    expect(deck(html)).toBe("Collega il tuo primo provider. Puoi installare gli strumenti che mancano durante la configurazione.");
    expect(text(row(html, "cli"))).toBe("Provider e CLI Nessuna CLI rilevata");
    expect(row(html, "cli")).not.toContain("provider-relief");
    expect(html.match(/wel-locked/g)).toHaveLength(3);
    expect(html).not.toContain("wel-ok");
    expect(act(html, "choose")).toContain("Scegli un provider");
    expect(act(html, "skip")).toContain("Salta per ora");
  });

  it("never counts the demo as a provider, nor draws anything for it", () => {
    const html = sheet({ versions: OUTDATED, catalog: DEMO_CATALOG }, { manual: true });
    expect(html).toContain('data-onboarding="manual"');
    // Codex's command is on this computer; the demo's models make nobody ready.
    expect(text(row(html, "cli"))).toBe("Codex CLI Installata · accesso necessario");
    expect(html).not.toContain('data-wel-act="start"');
    expect(html).not.toMatch(/demo|Diagnostic/i);
    // Asked for, the way out only closes.
    expect(act(html, "skip")).toMatch(/>Chiudi</);
    expect(html).not.toContain("Salta per ora");
  });

  it("starts with the provider new chats already start on, whichever kind it is", () => {
    const html = sheet({ versions: CLI_READY, catalog: CLI_READY_CATALOG }, { manual: true });
    expect(text(row(html, "cli"))).toBe("OpenCode CLI Account collegato");
    expect(act(html, "start")).toContain("Inizia con OpenCode");
    const saved = sheet({ versions: CLI_READY, catalog: CLI_READY_CATALOG }, {}, (client) => modelStore(client).loadout.set({ defaultSlot: 1, slots: [null, { provider: "grok", model: "grok-5", effort: "", fast: false }, null, null, null] }));
    expect(act(saved, "start")).toContain("Inizia con Grok");
    // A Claude account that is an API key says so.
    const key = sheet({ versions: EMPTY, catalog: { models: [model("claude", "Fable 5.2")], accounts: [{ id: "claude:1", provider: "claude", kind: "apiKey", name: "Claude", managed: true, enabled: true, state: "connected" }] as ModelCatalog["accounts"], errors: {} } });
    expect(text(row(key, "cli"))).toBe("Claude Chiave API");
  });
});

describe("the welcome's second step: a provider each row, with the one thing to do about it", () => {
  const html = sheet({ versions: OUTDATED, catalog: OUTDATED_CATALOG }, { manual: true, initialProvider: "claude" });

  it("opens on the providers when one was named on the way here, and points it out", () => {
    expect(html).toMatch(/data-wel-at="2" data-wel-view="step"/);
    expect(html).toMatch(/<h1 id="wel-title" tabindex="-1">Scegli un provider<\/h1>/);
    expect(html).toMatch(/<span data-wel-progress="true">2 di 4<\/span>/);
    expect(html).toMatch(/class="wel-dot is-done" data-wel-step="1"/);
    expect(deck(html)).toBe("Puoi usare Codex o collegare un altro account.");
    // Claude is not connected: pointed out, never chosen. Codex works, and is the one pressed.
    expect(picks(html)).toEqual([["codex", "old", true], ["claude", "auth", false], ["antigravity", "missing", false]]);
    expect(pick(html, "claude")).toContain('class="wel-row is-named"');
    expect(pick(html, "codex")).toContain('class="wel-row"');
    // A name that is no provider opens the sheet as if none had been said.
    expect(sheet({ versions: OUTDATED, catalog: OUTDATED_CATALOG }, { initialProvider: "demo" })).toMatch(/data-wel-at="1"/);
  });

  it("says each of the three in two lines, its badge before them and its action after", () => {
    const codex = pick(html, "codex");
    expect(codex).toMatch(/<img class="provider-relief" data-relief="codex"[^>]*width="32" height="32"/);
    expect(text(codex)).toBe("Codex ChatGPT · Collegato");
    expect(codex).toMatch(/<span class="wel-end"><span class="wel-ok" role="img" aria-label="Collegato">/);
    const claude = pick(html, "claude");
    expect(text(claude)).toBe("Claude Anthropic · Integrato in Cadrega Accedi");
    const gemini = pick(html, "antigravity");
    expect(gemini).toMatch(/data-relief="antigravity"/);
    expect(text(gemini)).toBe("Gemini Google Installa");
    // The old names are nowhere: Gemini is never «Antigravity», Claude never «Claude Code».
    for (const old of ["Antigravity", "Claude Code", "Meta Code"]) expect(text(html), old).not.toContain(old);
  });

  it("keeps the others one row away, their badges on the row that opens them", () => {
    expect(html).toMatch(/<button type="button" class="wel-more" aria-expanded="false" data-wel-act="others">Altri provider<span class="wel-marks" aria-hidden="true">/);
    expect([...html.slice(html.indexOf("wel-marks")).matchAll(/data-relief="([a-z]+)"[^>]*width="19"/g)].map((m) => m[1])).toEqual(["opencode", "mistral", "grok", "meta"]);
    expect(html).not.toContain('data-wel-provider="opencode"');
    // Named on the way here, one of them opens the fold and is pointed out among its rows.
    const muse = sheet({ versions: OUTDATED, catalog: OUTDATED_CATALOG }, { manual: true, initialProvider: "meta" });
    expect(muse).toMatch(/class="wel-more" aria-expanded="true"/);
    expect(muse).toMatch(/class="wel-page is-expanded" data-wel-page="providers"/);
    expect(picks(muse).map(([id]) => id)).toEqual(["codex", "claude", "antigravity", "opencode", "mistral", "grok", "meta"]);
    // OpenCode is there and signs in from its own command; Grok is installed in one press; Muse only by hand.
    expect(text(pick(muse, "opencode"))).toBe("OpenCode Terminale · CLI installata Configura");
    expect(text(pick(muse, "grok"))).toBe("Grok xAI Installa");
    expect(text(pick(muse, "meta"))).toBe("Muse Meta Configura");
    // Mistral Vibe, not on this computer: Mistral's own command to run, by Mistral AI's account.
    expect(text(pick(muse, "mistral"))).toBe("Mistral Vibe Mistral AI Configura");
    expect(pick(muse, "meta")).toContain("is-named");
    // The fold's own row shows no badge once its rows are in sight.
    expect(muse).toMatch(/<span class="wel-marks" aria-hidden="true"><\/span>/);
  });

  it("goes on with the provider chosen, or without one", () => {
    expect(act(html, "next")).toMatch(/class="wel-button is-pearl" data-wel-act="next">Continua con Codex</);
    expect(act(html, "back")).toMatch(/title="Indietro" aria-label="Indietro"/);
    const none = sheet({ versions: EMPTY, catalog: EMPTY_CATALOG }, { initialProvider: "codex" });
    expect(deck(none)).toBe("Ne basta uno per iniziare. Puoi collegarne altri anche in seguito.");
    expect(picks(none)).toEqual([["codex", "missing", false], ["claude", "auth", false], ["antigravity", "missing", false]]);
    expect(act(none, "next")).toMatch(/data-wel-act="next">Avanti</);
    expect(act(none, "next")).not.toContain("disabled");
    // Other providers that already work are chosen like the three.
    const cli = sheet({ versions: CLI_READY, catalog: CLI_READY_CATALOG }, { manual: true, initialProvider: "grok" });
    expect(picks(cli).filter(([, , pressed]) => pressed)).toEqual([["grok", "ready", true]]);
    expect(text(pick(cli, "opencode"))).toBe("OpenCode Terminale · Collegato Scegli");
    expect(act(cli, "next")).toContain("Continua con Grok");
  });

  it("says on a row what is being done to it, where its action was", () => {
    const busy = (set: (client: Client) => void, scene: Known = { versions: CLI_READY, catalog: EMPTY_CATALOG }) => sheet(scene, { manual: true, initialProvider: "codex" }, set);
    const installing = busy((client) => providerSetup(client).state.set({ ...providerSetup(client).state.get(), doing: { antigravity: "install" } }), { versions: OUTDATED, catalog: EMPTY_CATALOG });
    expect(pick(installing, "antigravity")).toContain('data-state="updating"');
    expect(text(pick(installing, "antigravity"))).toBe("Gemini Google Installo…");
    expect(pick(installing, "antigravity")).toContain("cli-spin");
    const signing = busy((client) => providerSetup(client).state.set({ ...providerSetup(client).state.get(), logins: new Map([["codex:1", { key: "codex:1", provider: "codex" as const, status: "pending" as const, authUrl: "https://example.test/login" }]]) }));
    expect(pick(signing, "codex")).toContain('data-state="signing"');
    expect(text(pick(signing, "codex"))).toBe("Codex ChatGPT · CLI installata Accesso in corso…");
    const failed = busy((client) => providerSetup(client).state.set({ ...providerSetup(client).state.get(), errors: { codex: "rete assente" } }));
    expect(text(pick(failed, "codex"))).toBe("Codex ChatGPT · Non riuscito Accedi");
  });
});

describe("connecting a provider from the welcome", () => {
  /** The view of one provider, over what the core told and what the engine is doing. */
  function connect(provider: VersionedProvider, known: { versions: ProviderVersions; catalog: ModelCatalog }, before?: (client: Client) => void, change?: (v: ProviderVersion) => ProviderVersion) {
    const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
    providerUpdates(client).versions.set(known.versions);
    modelStore(client).catalog.set(known.catalog);
    before?.(client);
    const found = known.versions.versions.find((v) => v.provider === provider);
    return renderToStaticMarkup(createElement(ProviderConnect, { client, provider, v: found && change ? change(found) : found, catalog: known.catalog, onBack: () => {} }));
  }
  const method = (html: string, n: number) => html.match(new RegExp(`<div class="wel-method" data-wel-method="${n}"[\\s\\S]*?(?=<div class="wel-method"|</div></div>)`))?.[0] ?? "";
  const primary = (html: string) => html.match(/<button[^>]*class="wel-button is-pearl"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
  const quiet = (html: string) => html.match(/<button[^>]*class="wel-quiet"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
  const login = (provider: "claude" | "codex" | "antigravity", key: string, more: object = {}) => (client: Client) =>
    providerSetup(client).state.set({ ...providerSetup(client).state.get(), logins: new Map([[key, { key, provider, status: "pending" as const, authUrl: "https://example.test/login", ...more }]]) });

  it("installs what is missing in one press, and says the two things between a provider and its models", () => {
    const html = connect("antigravity", { versions: OUTDATED, catalog: EMPTY_CATALOG });
    expect(html).toMatch(/data-wel-page="connect" data-wel-connect="antigravity" data-state="missing"/);
    expect(html).toMatch(/<img class="provider-relief" data-relief="antigravity"[^>]*width="78" height="78"/);
    expect(html).toMatch(/<h1 id="wel-title" tabindex="-1">Collega Gemini<\/h1>/);
    expect(deck(html)).toMatch(/^Cadrega installerà la CLI di Gemini sul (Mac|computer)\. Poi potrai accedere con Google\.$/);
    expect(text(method(html, 1))).toBe("1 Gemini CLI Da installare");
    expect(text(method(html, 2))).toBe("2 Accesso Google Dopo l’installazione");
    expect(primary(html)).toMatch(/data-wel-act="install">Installa Gemini</);
    expect(quiet(html)).toMatch(/data-wel-act="list">Torna ai provider</);
  });

  it("signs in where the command is already there, with Claude's key as the other way", () => {
    const codex = connect("codex", { versions: CLI_READY, catalog: EMPTY_CATALOG });
    expect(codex).toContain('data-state="auth"');
    expect(deck(codex)).toMatch(/^La CLI è già sul (Mac|computer)\. Per collegare Codex ti basta accedere con ChatGPT\.$/);
    expect(method(codex, 1)).toContain('data-state="done"');
    expect(text(method(codex, 1))).toBe("Codex CLI Installata · v0.178.0");
    expect(text(method(codex, 2))).toBe("2 Accesso ChatGPT Da completare");
    expect(primary(codex)).toMatch(/data-wel-act="signin">Accedi con ChatGPT</);
    // Claude's runtime is Cadrega's own where the core carries it: never «CLI», and a key is the other way in.
    const claude = connect("claude", { versions: CLI_READY, catalog: EMPTY_CATALOG });
    expect(deck(claude)).toBe("Claude è già dentro Cadrega. Per collegarlo ti basta accedere con Claude.");
    expect(text(method(claude, 1))).toBe("Claude Integrato in Cadrega");
    expect(primary(claude)).toContain("Accedi con Claude");
    expect(quiet(claude)).toMatch(/data-wel-act="key">Usa una chiave API</);
    // A packaged Cadrega has no Claude runtime inside: it is installed first, and nothing «built in» is claimed.
    const packaged = connect("claude", { versions: PACKAGED, catalog: EMPTY_CATALOG });
    expect(packaged).toContain('data-state="missing"');
    expect(text(packaged)).not.toContain("Integrato in Cadrega");
    expect(text(method(packaged, 1))).toBe("1 Claude CLI Da installare");
    expect(primary(packaged)).toMatch(/data-wel-act="install">Installa Claude</);
    expect(quiet(packaged)).toContain("Usa una chiave API");
  });

  it("takes Claude's key in a field of its own, and nothing of it anywhere else", () => {
    const html = connect("claude", { versions: CLI_READY, catalog: EMPTY_CATALOG }, (client) => providerSetup(client).keyField("claude", true));
    expect(html).toMatch(/<h1 id="wel-title" tabindex="-1">Chiave API<\/h1>/);
    expect(deck(html)).toBe("Collega Claude con una chiave API di Anthropic.");
    expect(html).toMatch(/<form id="[^"]+" class="wel-key">[\s\S]*?<input type="password" autoComplete="off"[^>]*placeholder="Incolla la chiave API" aria-label="Chiave API di Anthropic" value=""\/>/);
    expect(html).not.toContain("wel-method");
    // The main action sends the field's own form, and waits for a key.
    expect(primary(html)).toMatch(/type="submit" form="[^"]+"[^>]*disabled=""[^>]*data-wel-act="key-save">Collega Claude</);
    expect(quiet(html)).toMatch(/data-wel-act="key">Usa il tuo account</);
  });

  it("waits for a sign-in with its page to open again, its link to copy and the way to call it off", () => {
    const html = connect("claude", { versions: CLI_READY, catalog: EMPTY_CATALOG }, login("claude", "claude:1"));
    expect(html).toContain('data-state="signing"');
    expect(method(html, 2)).toContain('data-state="busy"');
    expect(text(method(html, 2))).toBe("Accesso Claude Completa nel browser");
    expect(method(html, 2)).toContain('data-cli-copy="https://example.test/login"');
    expect(method(html, 2)).toContain('aria-label="Copia link"');
    expect(method(html, 2)).toContain("cli-prog");
    expect(primary(html)).toMatch(/data-login-act="reopen">Riapri browser</);
    expect(quiet(html)).toMatch(/data-login-act="cancel">Annulla</);
    // No code asked for: no field for one.
    expect(html).not.toContain("data-login-code");
  });

  it("opens the field for the code a sign-in ends with, for Claude and for Gemini alike", () => {
    const claude = connect("claude", { versions: CLI_READY, catalog: EMPTY_CATALOG }, login("claude", "claude:1", { requiresCode: true }));
    expect(text(method(claude, 2))).toBe("Accesso Claude Incolla il codice qui sotto");
    expect(claude).toMatch(/<form class="ob-key" data-login-code="claude:1">/);
    expect(claude).toContain('placeholder="Incolla il codice di accesso…"');
    expect(claude).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Completa/);
    const gemini = connect("antigravity", { versions: CLI_READY, catalog: EMPTY_CATALOG }, login("antigravity", "antigravity:default", { requiresCode: true, googleId: "11111111-2222-4333-8444-555555555555" }));
    expect(gemini).toContain('data-state="signing"');
    expect(gemini).toMatch(/<form class="ob-key" data-login-code="antigravity:default">/);
    expect(gemini).toContain('placeholder="Incolla il codice o l’URL di Google…"');
    expect(primary(gemini)).toContain('data-login-act="reopen"');
    expect(quiet(gemini)).toContain('data-login-act="cancel"');
  });

  it("gives the others what there is to do by hand: the command to copy, and a look again", () => {
    // Muse is installed only from the Terminal: its command is there to copy.
    const muse = connect("meta", { versions: OUTDATED, catalog: EMPTY_CATALOG });
    expect(deck(muse)).toBe("Installa la CLI di Muse dal Terminale. Cadrega la riconosce quando torni qui.");
    expect(text(method(muse, 1))).toBe("1 Muse CLI Da rilevare");
    expect(text(method(muse, 2))).toBe("2 Accesso dal Terminale Dopo l’installazione");
    expect(muse).toContain('data-cli-copy="curl -fsSL https://meta.ai/muse/install.sh | bash"');
    expect(primary(muse)).toMatch(/data-wel-act="recheck">Rileva la CLI</);
    // Grok is installed by Cadrega, then signs in from its own command.
    const grok = connect("grok", { versions: OUTDATED, catalog: EMPTY_CATALOG });
    expect(deck(grok)).toMatch(/^Cadrega installerà la CLI di Grok sul (Mac|computer)\. Poi completa l’accesso dal Terminale\.$/);
    expect(primary(grok)).toMatch(/data-wel-act="install">Installa Grok</);
    expect(grok).not.toContain("data-cli-copy");
    // OpenCode is there and lists nothing: its own command signs it in, and the sheet looks again.
    const opencode = connect("opencode", { versions: CLI_READY, catalog: EMPTY_CATALOG });
    expect(deck(opencode)).toBe("Accedi a OpenCode dal Terminale. Cadrega riconosce l’account quando torni qui.");
    expect(text(method(opencode, 1))).toBe("OpenCode CLI Installata · v1.4.23");
    expect(opencode).toContain('data-cli-copy="opencode providers login"');
    expect(primary(opencode)).toMatch(/data-wel-act="recheck">Verifica l’accesso</);
    expect(quiet(opencode)).toContain("Torna ai provider");
  });

  it("connects Mistral Vibe with Mistral's installer, then `vibe-acp --setup`, an API key the other way", () => {
    // Not on this computer, and the core names no command for it: Mistral's own installer, to copy.
    const missing = connect("mistral", { versions: versions([]), catalog: EMPTY_CATALOG });
    expect(missing).toMatch(/data-wel-page="connect" data-wel-connect="mistral" data-state="missing"/);
    expect(missing).toMatch(/<img class="provider-relief" data-relief="mistral" src="[^"]*mistral[^"]*\.png" width="78" height="78"/);
    expect(missing).toMatch(/<h1 id="wel-title" tabindex="-1">Collega Mistral Vibe<\/h1>/);
    expect(deck(missing)).toBe("Installa la CLI di Mistral Vibe dal Terminale. Cadrega la riconosce quando torni qui.");
    expect(text(method(missing, 1))).toBe("1 Mistral Vibe CLI Da rilevare");
    expect(missing).toContain('data-cli-copy="curl -LsSf https://mistral.ai/vibe/install.sh | bash"');
    expect(primary(missing)).toMatch(/data-wel-act="recheck">Rileva la CLI</);
    expect(missing).not.toContain("data-wel-key-way");
    // Installed, signed in to nothing: its setup signs in to a Mistral account or takes an API key.
    const installed = versions([{ provider: "mistral", label: "Mistral Vibe", installed: "2.1.0", latest: "2.1.0", via: "cli", newer: false, binaryPath: "/Users/me/.local/bin/vibe-acp" }]);
    const auth = connect("mistral", { versions: installed, catalog: EMPTY_CATALOG });
    expect(auth).toContain('data-state="auth"');
    expect(deck(auth)).toBe("Accedi a Mistral Vibe dal Terminale. Cadrega riconosce l’account quando torni qui.");
    expect(text(method(auth, 1))).toBe("Mistral Vibe CLI Installata · v2.1.0");
    expect(auth).toContain('data-cli-copy="vibe-acp --setup"');
    expect(auth).toMatch(/<p class="wel-under wel-note" data-wel-key-way="MISTRAL_API_KEY">Con una chiave API di Mistral \(console\.mistral\.ai\): «vibe-acp --setup» la chiede e la conserva per Vibe; Vibe legge anche MISTRAL_API_KEY dall’ambiente\.<\/p>/);
    expect(primary(auth)).toMatch(/data-wel-act="recheck">Verifica l’accesso</);
    // The core's own command, when it names one, comes first.
    const told = connect("mistral", { versions: installed, catalog: EMPTY_CATALOG }, undefined, (v) => ({ ...v, loginCommand: "vibe --setup" }));
    expect(told).toContain('data-cli-copy="vibe --setup"');
    // Connected: «Continua», and the key's way no more (its setup command stays, as the others' do, to switch account).
    const ready = connect("mistral", { versions: installed, catalog: { models: [model("mistral", "Devstral 2")], errors: {} } });
    expect(ready).toContain('data-state="ready"');
    expect(primary(ready)).toMatch(/data-wel-act="done">Continua/);
    expect(ready).not.toContain("data-wel-key-way");
  });

  it("says an install phase by phase, and a refusal where it was asked, with another try", () => {
    const codex = { versions: EMPTY, catalog: EMPTY_CATALOG };
    const busy = connect("codex", codex, undefined, (v) => ({ ...v, updating: true, updatePhase: "downloading", updateDetail: "12 MB di 48" }));
    expect(busy).toContain('data-state="updating"');
    expect(method(busy, 1)).toContain('data-state="busy"');
    expect(text(method(busy, 1))).toBe("Codex CLI Scarico… 12 MB di 48");
    expect(method(busy, 1)).toContain("cli-prog");
    expect(primary(busy)).toMatch(/disabled="">Scarico… 12 MB di 48</);
    // From the press, before the core has told anything.
    const pressed = connect("codex", codex, (client) => providerSetup(client).state.set({ ...providerSetup(client).state.get(), doing: { codex: "install" } }));
    expect(text(method(pressed, 1))).toBe("Codex CLI Installo…");
    const failed = connect("codex", codex, undefined, (v) => ({ ...v, updatePhase: "error", updateError: "brew: permesso negato" }));
    expect(failed).toMatch(/<div class="ob-failed" role="alert"><p class="cli-error">Installazione non riuscita\. brew: permesso negato<\/p>/);
    expect(failed).toContain('data-line-act="retry"');
    expect(failed).toContain("brew install codex");
    // It can be tried again from the main action too.
    expect(primary(failed)).toMatch(/data-wel-act="install">Installa Codex</);
    const refused = connect("claude", { versions: CLI_READY, catalog: EMPTY_CATALOG }, (client) =>
      providerSetup(client).state.set({ ...providerSetup(client).state.get(), logins: new Map([["claude:1", { key: "claude:1", provider: "claude" as const, status: "failed" as const }]]) }),
    );
    expect(refused).toMatch(/<p class="cli-error">Accesso non riuscito\.<\/p>/);
    expect(primary(refused)).toContain("Accedi con Claude");
  });
});
