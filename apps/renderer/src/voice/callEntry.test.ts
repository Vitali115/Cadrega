/**
 * Where a call starts from (Voce & Chiamate 3.5 v2): the composer's pair on every chat and
 * on the Bots once one engine is ready — the microphone and, beside it, the waveform in the
 * Bot's own colour — the compact «Chat vocale» of a Bot's panel with the voice mixer they
 * share, and what is gone: the Riepilogo's card, the panel's «Voce» tool, any way to open
 * a tab beside the chat.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { composerVoice } from "./composerVoice";
import { BotVoiceSection, botVoiceValue, mixerPlace } from "./BotVoiceSection";
import { botFill, botTint } from "./callTint";
import { VoiceMixer, mixerEngines, voiceName } from "./callParts";
import { callError, clampSpeed, inkOn, offersEngineSwitch, speedLabel, voiceBadge, CallError, cameraError, microphoneError } from "./callFormat";
import { voiceEngines } from "./engines";
import { ada, clientWith, decode, liveCall } from "./callFixtures";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the composer's voice button", () => {
  it("shows as soon as one engine can speak here, and is not held by the one Settings names", () => {
    expect(composerVoice({ configured: "codex", codexReady: true, grokReady: false })).toEqual({ ready: true });
    // Codex chosen in Settings, not signed in (or not a Codex chat): Grok takes the call.
    expect(composerVoice({ configured: "codex", codexReady: false, grokReady: true })).toEqual({ ready: true, engine: "grok" });
    expect(composerVoice({ configured: "grok", codexReady: false, grokReady: true })).toEqual({ ready: true });
    expect(composerVoice({ configured: "grok", codexReady: true, grokReady: false })).toEqual({ ready: true, engine: "codex" });
    expect(composerVoice({ configured: "gemini", codexReady: true, grokReady: true })).toEqual({ ready: true, engine: "grok" });
  });
  it("hides with no engine ready, and in a group of Bots", () => {
    expect(composerVoice({ configured: "codex", codexReady: false, grokReady: false })).toEqual({ ready: false });
    expect(composerVoice({ configured: "grok", codexReady: true, grokReady: true, group: true })).toEqual({ ready: false });
  });
});

describe("the composer's pair: the microphone and the waveform", () => {
  const composer = read("../Composer.tsx"),
    css = read("./voice.css");
  it("on a Bot too: nothing keeps the waveform from a Bot's composer", () => {
    expect(composer).toContain("const realtime = !edit && !editing && !imagine && voiceReady && !!navigator.mediaDevices;");
    expect(composer).not.toMatch(/const realtime = !simple/);
    // A Bot's call is a call with the Bot; a chat's is in the chat. Never a linked side chat.
    expect(composer).toContain('mode: conversation.bot ? "bot" : "inline"');
    expect(composer).not.toContain('"linked"');
  });
  it("the waveform wears the Bot's own colour, with the ink that reads on it; black and grey Bots keep the neutral fill", () => {
    expect(botFill("green", "hex", false)).toBe("#0e9f5a");
    expect(botFill("violet", "hex", true)).not.toBe(botFill("violet", "hex", false));
    expect(botFill("black", "hex", false)).toBeUndefined();
    expect(botFill("gray", "hex", false)).toBeUndefined();
    expect(botFill(undefined, "hex", false)).toBeUndefined();
    for (const hue of ["brown", "red", "orange", "green", "cyan", "blue", "violet", "magenta"]) for (const light of [false, true]) expect(inkOn(botFill(hue, "hex", light)!)).toBe("#ffffff");
    // The fill is a darker step than the ink the waveform of the pill is drawn with.
    expect(botTint("green", "hex", false)).toBe("#72b18c");
    expect(composer).toContain('"--call-fill": callFill, "--call-ink": inkOn(callFill)');
    expect(composer).toContain("botFill(conversation.bot.color, conversation.bot.shape, lightTheme)");
    expect(css).toContain(".chat-composer .submit-button.is-call[data-tinted]{background:var(--call-fill);color:var(--call-ink,#fff)");
  });
  it("the microphone is a neutral round beside it, and typing turns the waveform into Send", () => {
    expect(composer).toContain('${realtime && !inOtherWindow() ? "has-voice-pair" : ""}');
    expect(css).toMatch(/\.chat-composer\.has-voice-pair \.dictation-button\{width:30px;min-width:30px;height:30px;border-radius:var\(--s-button-radius,50%\);background:var\(--s-button-bg,#292929\)/);
    // The waveform is the round button's `voice` action: with content it is `send`, as always.
    expect(composer).toMatch(/: hasContent\s*\? "send"/);
    expect(composer).toContain('${action === "voice" ? "is-call" : ""}');
  });
  it("while a call is on anywhere in the window, no other starts from here", () => {
    expect(composer).toContain('const callBusy = callUi.phase !== "idle" && callUi.phase !== "failed";');
    expect(composer).toMatch(/: action === "voice"\s*\? busy \|\| callBusy/);
  });
});

const grok = { engine: "grok", available: true, voices: [{ id: "liora", label: "Liora · female", description: "Calma e centrata", gender: "f" }, { id: "ara", label: "Ara · female", description: "Calda e amichevole", gender: "f" }, { id: "rex", label: "Rex · male" }], capabilities: { frontAgent: true, liveVoiceSwitch: true, speed: true, videoFrames: true } };

describe("the voice mixer", () => {
  const engines = mixerEngines([grok] as never, true, true);
  const html = decode(renderToStaticMarkup(createElement(VoiceMixer, { engines, value: { engine: "grok", voice: "liora", speed: 1.25, language: "it" }, live: true, onChange() {} })));
  it("the engines with their state, the one speaking checked", () => {
    expect(html).toMatch(/role="radio" class="vc-engine" aria-checked="true"[^>]*><span class="vc-dot is-on"><\/span>Grok/);
    expect(html).toMatch(/role="radio" class="vc-engine" aria-checked="false"[^>]*title="Passa a Codex senza chiudere la chiamata"/);
  });
  it("the pace from 0.5x to 2.0x", () => {
    expect(html).toMatch(/type="range" min="0.5" max="2" step="0.05"[^>]*value="1.25"/);
    expect(html).toContain(">1.25x<");
    expect(speedLabel(1)).toBe("1.0x");
    expect(speedLabel(0.5)).toBe("0.5x");
    expect(speedLabel(2)).toBe("2.0x");
    expect(clampSpeed(3)).toBe(2);
    expect(clampSpeed(0.1)).toBe(0.5);
    expect(clampSpeed(1.26)).toBe(1.25);
  });
  it("every voice with its character, the one speaking checked", () => {
    expect(html).toMatch(/role="option" aria-selected="true" class="vc-voice"[^>]*><span class="vc-voice-name">Liora<svg[^>]*data-icon="check"/);
    expect(html).toContain(">Calma e centrata<");
    expect(html).toContain(">Calda e amichevole<");
    // A voice the service gives no words for is said by what it is.
    expect(html).toContain(">Voce del servizio<");
    expect((html.match(/role="option"/g) ?? []).length).toBe(3);
    expect(voiceName({ id: "liora", label: "Liora · female" })).toBe("Liora");
  });
  it("the language, Auto-detect first", () => {
    expect(html).toMatch(/<select[^>]*>.*<option value="auto">Auto-detect<\/option><option value="it" selected="">Italiano<\/option><option value="en">English<\/option>/s);
    expect(voiceBadge("grok", "liora")).toBe("Grok · Liora");
  });
  it("Codex lists its nine with their words, and says where it cannot speak", () => {
    const [, codex] = mixerEngines(null, false, true);
    expect(codex!.voices).toHaveLength(9);
    expect(codex!.voices.find((v) => v.id === "cove")).toMatchObject({ label: "Cove", description: "Composta e schietta" });
    expect(codex!.reason).toContain("Accedi a Codex");
  });
});

describe("a Bot's «Chat vocale»", () => {
  const settings = { voice: "cove", language: "auto", realtime: { engine: "codex" as const, voices: { grok: "ara" }, speed: 1, language: "auto" } };
  it("its own voice first, the rest as Settings says; Grok where Codex cannot speak", () => {
    expect(botVoiceValue(undefined, settings, "codex")).toEqual({ engine: "codex", voice: "cove", speed: 1, language: "auto" });
    expect(botVoiceValue(undefined, settings, "claude")).toEqual({ engine: "grok", voice: "ara", speed: 1, language: "auto" });
    expect(botVoiceValue({ engine: "grok", voice: "liora", speed: 1.2, language: "it" }, settings, "codex")).toEqual({ engine: "grok", voice: "liora", speed: 1.2, language: "it" });
    // A timbre chosen for another engine is not this engine's.
    expect(botVoiceValue({ engine: "codex", voice: "maple" }, settings, "claude")).toMatchObject({ engine: "grok", voice: "ara" });
  });
  it("two plain rows, as Grok Bot's: «Voce · Liora ⌄» and «Il Bot può chiamarti»; no call button, no video", () => {
    const client = clientWith({}, [{ ...ada, bot: { ...ada.bot!, voice: { engine: "grok", voice: "liora", allowIncomingCalls: true } } }]);
    voiceEngines(client).state.set([grok] as never);
    const html = decode(renderToStaticMarkup(createElement(BotVoiceSection, { client, conversation: client.conversations.get()[0]! })));
    expect(html).toContain(">Chat vocale<");
    expect(html).toMatch(/<button[^>]*class="ba-row is-button vc-bot-row"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"[^>]*><span class="ba-x">Voce<\/span><span class="vc-bot-value"[^>]*>Liora<svg[^>]*data-icon="stChevronDown"/);
    expect(html).toMatch(/role="switch" aria-checked="true" aria-label="Il Bot può chiamarti"/);
    expect((html.match(/class="ba-row[^"]*"/g) ?? []).length).toBe(2);
    // Closed, the mixer is not drawn; the call starts from the composer and lives in the pill.
    expect(html).not.toContain("vc-mixer");
    for (const gone of ["Chiama Bot", "Videochiamata", "Riaggancia", "Velocità", "vc-bot-facts"]) expect(html).not.toContain(gone);
  });
  it("a press opens the voice mixer over the panel: engines, pace, every voice, language", () => {
    const client = clientWith({}, [{ ...ada, bot: { ...ada.bot!, voice: { engine: "grok", voice: "liora" } } }]);
    voiceEngines(client).state.set([grok] as never);
    const html = decode(renderToStaticMarkup(createElement(BotVoiceSection, { client, conversation: client.conversations.get()[0]!, defaultOpen: true })));
    expect(html).toMatch(/class="vc-bot-pop" role="dialog" aria-label="Voce del Bot"/);
    expect(html).toMatch(/aria-haspopup="dialog" aria-expanded="true"/);
    expect(html).toContain('role="radiogroup" aria-label="Motore voce"');
    expect(html).toContain(">Velocità<");
    expect((html.match(/role="option"/g) ?? []).length).toBe(3);
    expect(html).toContain(">Lingua<");
    // Choosing a voice closes it; the pace, the language and the engine keep it open.
    expect(read("./BotVoiceSection.tsx")).toContain("if (patch.voice !== undefined) setOpen(false);");
  });
  it("the mixer's place: under its row, above it when there is more room there, never past the window's sides", () => {
    const viewport = { width: 1280, height: 900 };
    expect(mixerPlace({ left: 940, top: 300, right: 1260, bottom: 340 }, viewport)).toEqual({ left: 928, width: 332, up: false, top: 346, maxHeight: 546 });
    expect(mixerPlace({ left: 940, top: 760, right: 1260, bottom: 800 }, viewport)).toMatchObject({ up: true, bottom: 146, maxHeight: 746 });
    expect(mixerPlace({ left: 0, top: 100, right: 200, bottom: 140 }, { width: 300, height: 900 })).toMatchObject({ left: 8, width: 284 });
  });
  it("with no engine ready it says why, under the rows", () => {
    const none = clientWith({}, [{ ...ada, provider: "claude" }]);
    voiceEngines(none).state.set([{ engine: "grok", available: false, reason: "Accedi a Grok in Provider." }] as never);
    const html = decode(renderToStaticMarkup(createElement(BotVoiceSection, { client: none, conversation: none.conversations.get()[0]! })));
    expect(html).toContain('class="vc-bot-note">Accedi a Grok in Provider.');
  });
  it("a paired Computer's Bot: one row, its voice is this Mac's Grok, and a discreet «Chiama» (its page has no composer button)", () => {
    const html = decode(renderToStaticMarkup(createElement(BotVoiceSection, { client: clientWith({}), conversation: ada, remote: { pin: "pin-9", name: "Mac mini" } })));
    expect(html).toContain("l’audio non arriva a Mac mini");
    expect(html).toContain("Grok · questo Mac");
    expect(html).toMatch(/<button[^>]*class="vc-chip is-strong is-small"[^>]*title="Chiama il Bot"[^>]*>.*Chiama</s);
    expect((html.match(/class="ba-row[^"]*"/g) ?? []).length).toBe(1);
    for (const gone of ['role="switch"', "Videochiamata", "Chiama Bot", "aria-haspopup"]) expect(html).not.toContain(gone);
    const calling = decode(renderToStaticMarkup(createElement(BotVoiceSection, { client: clientWith({ phase: "live", conversationId: "bot-1", call: liveCall({ conversationId: "bot-1" }) }), conversation: ada, remote: { pin: "pin-9", name: "Mac mini" } })));
    expect(calling).toContain("Riaggancia");
  });
});

describe("what is gone: no card in the Riepilogo, no «Voce» tool, no tab beside the chat", () => {
  it("the Riepilogo draws nothing of the voice", () => {
    expect(existsSync(new URL("./VoiceChatCard.tsx", import.meta.url))).toBe(false);
    const panel = read("../ActivityPanel.tsx");
    for (const gone of ["VoiceChatGroup", "VoiceChatCard", "Chat vocale", "Nuova chiamata"]) expect(panel).not.toContain(gone);
  });
  it("«Nuova scheda» and the panel's tools have no «Voce»; nothing opens a `voice` tab", () => {
    const state = read("../workspaceState.ts");
    expect(state).not.toMatch(/type: "voice"/);
    expect(state).not.toContain("openVoice");
    for (const file of ["../workspaceState.ts", "../App.tsx", "../WorkspacePanel.tsx", "../surfaces/hooks.ts", "../surfaces/CallSurface.tsx", "./callNav.ts", "./FloatingCallPill.tsx", "./CallSummaryPill.tsx", "./BotVoiceSection.tsx", "./callStore.ts"])
      for (const gone of ["voice.open", "openVoice", "openPanel", "call.openPanel"]) expect(read(file), `${file} · ${gone}`).not.toContain(gone);
    // A tab an older workspace saved is still shown, read-only.
    expect(read("../WorkspacePanel.tsx")).toContain('tab.type === "voice" ? (');
  });
});

describe("what went wrong, said with its way out", () => {
  it("the microphone and the camera, by what the system said", () => {
    expect(microphoneError(Object.assign(new Error("x"), { name: "NotAllowedError" }))).toMatchObject({ kind: "microphone", message: expect.stringContaining("Privacy e sicurezza › Microfono") });
    expect(microphoneError(Object.assign(new Error("x"), { name: "NotFoundError" })).message).toContain("Nessun microfono");
    expect(microphoneError(Object.assign(new Error("x"), { name: "NotReadableError" })).message).toContain("occupato");
    expect(cameraError(Object.assign(new Error("x"), { name: "NotAllowedError" }), "screen").message).toBe("La condivisione dello schermo non è stata consentita.");
    expect(cameraError(Object.assign(new Error("x"), { name: "NotFoundError" }), "camera")).toMatchObject({ kind: "camera", message: "Nessuna fotocamera trovata." });
  });
  it("the rest by its words: a sign-in, a busy slot, a link", () => {
    expect(callError(new CallError("camera", "x"))).toEqual({ kind: "camera", message: "x" });
    expect(callError(new Error("Per questa chat usa Grok. La voce Codex richiede un thread Codex locale.")).kind).toBe("auth");
    expect(callError(new Error("La chat vocale è già attiva o in avvio in un'altra chat")).kind).toBe("busy");
    expect(callError(new Error("La voce non si è collegata")).kind).toBe("connection");
    expect(callError("Error: qualcosa").message).toBe("qualcosa");
    expect(callError(new Error("")).message).toBe("La chat vocale non è partita.");
  });
  it("another engine is offered when it could help: not for a microphone, a camera or a busy slot", () => {
    expect(["auth", "connection", "other"].map((k) => offersEngineSwitch(k as never))).toEqual([true, true, true]);
    expect(["microphone", "camera", "busy"].map((k) => offersEngineSwitch(k as never))).toEqual([false, false, false]);
  });
});
