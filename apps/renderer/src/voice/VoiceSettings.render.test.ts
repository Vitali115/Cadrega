import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import { REALTIME_VOICES, voiceSettingsSchema, type DictationEngines, type VoiceEngineStatus, type VoiceSettings } from "@cadrega/contracts";
import { modalSection } from "../settings/sections";

// Settings' Round 2, §6: Voce without a hero and without the orb. The page drawn as the modal
// mounts it, on each of its tabs, over stores this file holds (no core, no DOM).
const settings = new Cell<VoiceSettings>(voiceSettingsSchema.parse({}));
const engines = new Cell<VoiceEngineStatus[] | null>(null);
const dictation = new Cell<DictationEngines | null>(null);
const catalog = new Cell<{ voice?: boolean; voiceAccounts?: Record<string, boolean> }>({ voice: true });
vi.mock("../surfaces/context", () => ({ surfaceContext: new Cell({ visible: true }) }));
vi.mock("../models", async () => ({ ...(await vi.importActual<object>("../models")), modelStore: () => ({ catalog }) }));
vi.mock("./settings", () => ({ voiceSettings: () => ({ state: settings, load: async () => true, save: async () => {} }) }));
vi.mock("./engines", async () => ({
  ...(await vi.importActual<object>("./engines")),
  voiceEngines: () => ({ state: engines, load: async () => {} }),
  dictationEngines: () => ({ state: dictation, load: async () => {} }),
}));

const { SettingsNavContext } = await import("../settings/controls");
const { VoiceSettingsPanel, voiceGroups } = await import("./VoiceSettings");

const GROK_NOTE =
  "xAI's realtime voice, on your Grok sign-in: the audio goes from this Mac to xAI and back, talking directly with your chats and Bots. xAI prices its voice by the minute and does not say whether your subscription includes it; the session reports no usage.";
/** What the core lists for Grok (a few of its 28), and for Gemini, which has no voice here. */
const READ: VoiceEngineStatus[] = [
  {
    engine: "grok",
    available: true,
    note: GROK_NOTE,
    voices: [
      { id: "eve", label: "Eve · female", description: "Energica e allegra", gender: "f" },
      { id: "ara", label: "Ara · female", description: "Calda e amichevole", gender: "f" },
      { id: "aurora", label: "Aurora · female", description: "Serena e stabile", gender: "f" },
      { id: "rex", label: "Rex · male", description: "Autorevole e incisiva", gender: "m" },
      { id: "atlas", label: "Atlas · male" },
      { id: "nova", label: "Nova" },
    ],
  },
  { engine: "gemini", available: false, reason: "Gemini cannot be the voice yet." },
];
const parse = (input: unknown) => voiceSettingsSchema.parse(input);

function page(tab: string, onSection = true) {
  const def = modalSection("voice");
  const nav = {
    section: "voice",
    sectionLabel: def.label,
    tabs: def.tabs,
    activeTab: tab,
    setActiveTab: () => {},
    subView: null,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  };
  return renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav }, createElement(VoiceSettingsPanel, { client: {} as Client, ...(onSection ? { onSection: () => {} } : {}) })));
}
const rows = (markup: string) => [...markup.matchAll(/data-setting="([^"]+)"/g)].map(([, id]) => id);
const groups = (markup: string) => [...markup.matchAll(/<h2>(.*?)<\/h2>/g)].map(([, title]) => title);
/** A row's markup, from its anchor to the next row's. */
const row = (markup: string, id: string) => markup.slice(markup.indexOf(`data-setting="${id}"`)).split(/<div class="st-row[ "]/)[0]!;

beforeEach(() => {
  settings.set(parse({}));
  engines.set(READ);
  dictation.set(null);
  catalog.set({ voice: true });
});

describe("Voce › Chat vocale", () => {
  it("opens under a plain head: no hero, no orb, who talks now and «Ascolta» at its right", () => {
    const voce = page("voce");
    expect(voce).not.toContain("st-mhero");
    expect(voce).not.toMatch(/voice-orb|<canvas|voice-swatch|st-vo-stage|st-tiles/);
    expect(voce).not.toMatch(/Orb|Tipo|Colore/);
    expect(voce).toContain('<header class="st-page-head" data-st-title=""><div class="st-page-copy"><h1>Voce</h1><p>Chi ti risponde a voce, come detti i messaggi e la Pill.</p></div><div class="st-page-actions">');
    // The wave's five bars, the engine and the voice, the dot, the button with its honest tooltip.
    const head = voce.slice(voce.indexOf("st-page-actions"), voce.indexOf("</header>"));
    expect(head.match(/<i><\/i>/g)).toHaveLength(5);
    expect(head).toContain('<span class="st-vo-wave" aria-hidden="true">');
    expect(head).toContain('<b>Codex</b><span class="st-vo-sep"> · </span>Cove');
    expect(head).toContain('<i class="st-vo-dot is-on" role="img" aria-label="Pronto" data-tip="Pronto"></i>');
    expect(head).toMatch(/<button type="button" aria-pressed="false" data-tip="Come si muove mentre parla\. Senza suono: il timbro si sente alla prima chiamata\." class="st-button is-ghost st-vo-listen">.*Ascolta<\/button>/);
    expect(head).not.toContain("provider-mark");
    // The tabs right under it, the first in front.
    expect([...voce.matchAll(/role="tab" data-tab="([^"]+)" aria-selected="(true|false)"/g)].map(([, id, on]) => `${id}:${on}`)).toEqual(["voce:true", "dettatura:false", "pill:false"]);
  });

  it("has two groups, and the engine and its voice as one selector the search still lands on", () => {
    const voce = page("voce");
    expect(groups(voce)).toEqual(["Chi parla", "In chiamata"]);
    expect(rows(voce)).toEqual(["voice-engine", "voice", "language", "style", "personality", "effort-notice"]);
    const engine = row(voce, "voice-engine");
    expect(engine).toContain('<div class="st-row-title">Voce</div>');
    expect(engine).toContain("Codex parla con la sua voce, solo nelle chat Codex.");
    expect(engine).toContain('<span class="st-found-target" data-setting="voice"><button type="button" class="st-vo-pick" aria-label="Voce: Codex, Cove" aria-haspopup="menu" aria-expanded="false">');
    expect(engine).toContain('<span class="st-vo-pick-name">Cove</span><span class="st-vo-pick-words">Composta e diretta</span>');
    expect(engine).not.toContain("st-segmented");
    expect(engine).not.toContain("Apri Provider");
    expect(engine).not.toContain("st-status");
  });

  it("says a ready engine in one line, the core's whole note behind it", () => {
    settings.set(parse({ realtime: { engine: "grok", voices: { grok: "ara" } } }));
    const voce = page("voce");
    expect(voce).toContain('<b>Grok</b><span class="st-vo-sep"> · </span>Ara');
    const engine = row(voce, "voice-engine");
    expect(engine).toContain('aria-label="Voce: Grok, Ara"');
    expect(engine).toContain('<span class="st-vo-pick-words">Calda e amichevole</span>');
    expect(engine).toMatch(/<span data-tip="La voce in tempo reale di xAI, con il tuo accesso a Grok:[^"]*la sessione non riporta alcun consumo\." data-tip-place="above">Parla con le tue chat e i tuoi Bot\. xAI la fa pagare al minuto\.<\/span>/);
  });

  it("says beside the selector why an engine cannot work, and where to go", () => {
    catalog.set({});
    let voce = page("voce");
    let engine = row(voce, "voice-engine");
    expect(voce).toContain('<i class="st-vo-dot is-off" role="img" aria-label="Non disponibile" data-tip="Non disponibile"></i>');
    expect(engine).toContain('<span class="st-status is-off"><i></i>Non disponibile</span>');
    expect(engine).toContain('<span class="st-vo-warn">Accedi a Codex con ChatGPT in Provider e modelli');
    expect(engine).toContain("Apri Provider");
    // Drawn where there is nowhere to go, no button.
    expect(row(page("voce", false), "voice-engine")).not.toContain("Apri Provider");
    // Grok without its login: the core's reason as it comes, and Provider is where it is signed in.
    settings.set(parse({ realtime: { engine: "grok" } }));
    engines.set([{ engine: "grok", available: false, reason: "Grok is not signed in." }]);
    engine = row(page("voce"), "voice-engine");
    expect(engine).toContain('<span class="st-vo-warn">Grok is not signed in.</span>');
    expect(engine).toContain("Apri Provider");
    expect(engine).toContain('aria-label="Voce: Grok, Eve"');
    // Not read yet: nothing is called unavailable.
    engines.set(null);
    voce = page("voce");
    engine = row(voce, "voice-engine");
    expect(voce).toContain('<i class="st-vo-dot is-pending"');
    expect(engine).toContain("Controllo…");
    expect(engine).not.toContain("st-status");
    expect(engine).not.toContain("Apri Provider");
    // Gemini, kept from before: it says why, and Provider would not help.
    settings.set(parse({ realtime: { engine: "gemini" } }));
    engines.set(READ);
    engine = row(page("voce"), "voice-engine");
    expect(engine).toContain('aria-label="Voce: Gemini, Puck"');
    expect(engine).toContain('<span class="st-vo-warn">Gemini cannot be the voice yet.</span>');
    expect(engine).not.toContain("Apri Provider");
  });

  it("shows the personality kept as a quotation, and offers to write one where there is none", () => {
    expect(row(page("voce"), "personality")).toMatch(/Scrive?i<\/button>/);
    expect(page("voce")).not.toContain("st-vo-quote");
    settings.set(parse({ instructions: "  Dammi del tu.  " }));
    const personality = row(page("voce"), "personality");
    expect(personality).toContain("Modifica</button>");
    expect(personality).toContain('<q class="st-vo-quote">Dammi del tu.</q>');
  });
});

describe("the selector's voices", () => {
  const heads = (list: ReturnType<typeof voiceGroups>) => list.map((g) => `${g.rule ? "— " : ""}${g.label}: ${g.none ? `(${g.none})` : g.voices.map((v) => v.name).join(" ")}`);

  it("are every engine's, under a heading each: Codex, the service's women and men, then Gemini with none", () => {
    const list = voiceGroups(parse({}), READ);
    expect(heads(list)).toEqual([
      `Codex: ${REALTIME_VOICES.map((v) => v[0]!.toUpperCase() + v.slice(1)).join(" ")}`,
      "— Grok · voci femminili: Eve Ara Aurora",
      "Grok · voci maschili: Rex Atlas",
      "Grok · altre voci: Nova",
      "— Gemini: (Non ancora su questo Mac)",
    ]);
    // Each voice with its character: Codex's and xAI's own words, else the core's.
    expect(list[0]!.voices.every((v) => !!v.words)).toBe(true);
    expect(list[1]!.voices.map((v) => v.words)).toEqual(["Energica e solare", "Calda e amichevole", "Serena e stabile"]);
    expect(list[2]!.voices.map((v) => v.words)).toEqual(["Sicuro e chiaro", undefined]);
    expect(list[1]!.engine).toBe("grok");
    expect(list[4]!.voices).toEqual([]);
  });

  it("keep an engine that lists none choosable while it could talk here", () => {
    // Not read yet, then without its login: one row, the voice kept for it or its default.
    expect(heads(voiceGroups(parse({}), null)).slice(1)).toEqual(["— Grok: Eve", "— Gemini: (Non ancora su questo Mac)"]);
    expect(voiceGroups(parse({}), null)[1]!.voices[0]).toEqual({ id: "eve", name: "Eve", words: "Controllo…" });
    const kept = parse({ realtime: { engine: "codex", voices: { grok: "rex" } } });
    expect(voiceGroups(kept, [{ engine: "grok", available: false, reason: "Not signed in." }])[1]!.voices).toEqual([{ id: "rex", name: "Rex", words: "Non disponibile" }]);
    // Gemini only where it is the engine already: the choice in front is always in the list.
    expect(heads(voiceGroups(parse({ realtime: { engine: "gemini" } }), READ)).at(-1)).toBe("— Gemini: Puck");
    // A service that lists no gender: one heading, its name.
    expect(heads(voiceGroups(parse({}), [{ engine: "grok", available: true, voices: [{ id: "a", label: "A" }, { id: "b", label: "B · female" }] }]))[1]).toBe("— Grok · voci femminili: B");
    expect(heads(voiceGroups(parse({}), [{ engine: "grok", available: true, voices: [{ id: "a", label: "A" }] }]))[1]).toBe("— Grok: A");
  });
});

describe("Voce › Dettatura", () => {
  const READY: DictationEngines = {
    engines: [
      { engine: "codex", available: true, accounts: [{ id: "codex", name: "Codex" }, { id: "codex:2", name: "Codex 2" }] },
      { engine: "claude", available: false, reason: "No Claude profile is signed in with a Claude.ai account (an API key is not enough): sign in under Settings › Providers." },
    ],
    cleanup: [{ engine: "claude", available: true, note: "One Claude Haiku turn with no tools, on your Claude subscription: within your plan's limits. About 3–5 seconds." }],
    defaultCleanup: "claude",
  };

  it("is two groups in Italian: who transcribes, and the cleanup with its example under «Livello»", () => {
    dictation.set(READY);
    settings.set(parse({ dictation: { engine: "codex", cleanup: { enabled: true, level: "medium", afterSend: "review" } } }));
    const dettatura = page("dettatura");
    expect(groups(dettatura)).toEqual(["Trascrizione", "Pulizia del testo"]);
    expect(rows(dettatura)).toEqual(["dictation-engine", "dictation-account", "dictation-language", "dictation-cleanup", "dictation-level", "dictation-after-send", "dictation-cleaner"]);
    expect(dettatura).not.toMatch(/dictation-mic|Microfono/);
    expect(dettatura).not.toMatch(/st-hero-line|st-sheet|voice-dex/);
    expect(dettatura).not.toMatch(/Transcribes|Clean up|With Return|Cleaned by|Language|Not available|Goes in|You said/);
    expect(row(dettatura, "dictation-engine")).toContain('<div class="st-row-title">Trascrive</div><div class="st-row-description"><span>Con l&#x27;accesso che hai già.</span></div>');
    // The account belongs to the engine, the three of the cleanup to its switch: indented under them.
    expect([...dettatura.matchAll(/class="st-row is-sub st-vo-row" data-setting="([^"]+)"/g)].map(([, id]) => id)).toEqual(["dictation-account", "dictation-level", "dictation-after-send", "dictation-cleaner"]);
    expect(row(dettatura, "dictation-account")).toContain("L&#x27;account ChatGPT che trascrive.");
    const level = row(dettatura, "dictation-level");
    expect(level).toContain("Toglie anche ciò che correggi parlando (no, anzi, aspetta…), tenendo ciò che intendevi.");
    expect(level).toMatch(/>Leggera<\/button>.*aria-checked="true"[^>]*>Media<\/button>.*>Forte<\/button>/);
    // One struck-through sentence: what the level takes out, crossed.
    expect(level).toContain('<div class="st-row-extra"><p class="st-vo-said" aria-live="polite"><small>Hai detto</small>');
    expect([...level.matchAll(/<del>(.*?)<\/del>/g)].map(([, gone]) => gone)).toEqual(["Ehm,", "i test, no aspetta,"]);
    expect(row(dettatura, "dictation-after-send")).toContain("Un testo cambiato resta nel messaggio con «Originale»: lo leggi, poi lo invii.");
    expect(row(dettatura, "dictation-cleaner")).toContain("Il più veloce a cui hai accesso: Claude Haiku. Un turno di Claude Haiku senza strumenti");
  });

  it("with the cleanup off keeps its one row, which says so", () => {
    dictation.set(READY);
    settings.set(parse({ dictation: { engine: "codex", cleanup: { enabled: false } } }));
    const dettatura = page("dettatura");
    expect(rows(dettatura)).toEqual(["dictation-engine", "dictation-account", "dictation-language", "dictation-cleanup"]);
    expect(row(dettatura, "dictation-cleanup")).toContain("Spenta: il testo entra come l&#x27;hai detto.");
    expect(dettatura).not.toContain("st-vo-said");
  });

  it("says in Italian why an engine cannot transcribe, beside it", () => {
    dictation.set(READY);
    settings.set(parse({ dictation: { engine: "claude" } }));
    const engine = row(page("dettatura"), "dictation-engine");
    expect(engine).toContain('<span class="st-status is-off"><i></i>Non disponibile</span>');
    expect(engine).toContain('<span class="st-vo-warn">Nessun profilo Claude ha l&#x27;accesso di un account Claude.ai (una chiave API non basta): accedi in Impostazioni › Provider e modelli.</span>');
    // One account, or none: no account row.
    expect(rows(page("dettatura"))).not.toContain("dictation-account");
    // Not read yet.
    dictation.set(null);
    expect(row(page("dettatura"), "dictation-engine")).toContain("Controllo chi può trascrivere su questo Mac…");
  });
});

describe("Voce › Pill", () => {
  it("draws the Pill before its row, and its two shortcuts", () => {
    const off = row(page("pill"), "pill");
    expect(off).toContain('class="voice-pill-art is-off"');
    expect(off).toContain("Spenta: la Pill non compare sopra le altre app.");
    settings.set(parse({ pill: true }));
    const pill = page("pill");
    expect(groups(pill)).toEqual(["Pill", "Scorciatoie"]);
    expect(rows(pill)).toEqual(["pill", "shortcuts"]);
    expect(pill).not.toContain("st-vo-desk");
    expect(row(pill, "pill")).toContain('<div class="st-row-leading"><span class="voice-pill-art" aria-hidden="true">');
    expect(row(pill, "pill")).toContain("Avvia una chat o una chat vocale e segui le chat al lavoro, da qualunque app.");
    expect(row(pill, "shortcuts")).toContain("<kbd>⌥</kbd><kbd>⇧</kbd><kbd>Spazio</kbd>");
    expect(pill).toContain('<span class="st-tag">Nessuna</span>');
  });
});
