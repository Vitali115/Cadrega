/**
 * The floating call pill (FloatingCallPill.tsx): what it draws in each state of the call —
 * «Mi collego…» from the press, the live call with its four buttons (mixer, transcript,
 * microphone, hang up: no camera, no panel), a Bot ringing with its two answers, a failure
 * with its ways out, the agent at work — when it shows at all, how it comes and goes (kept
 * a moment to leave, never cut), and its geometry: dragged past four pixels and never out of
 * the window, kept where the person left it, its open pieces placed around it, what it takes
 * of the pointer.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Item } from "@cadrega/contracts";
import { FloatingCallPill, otherEngine, pillDrawn, pillShows, pillStatus, workingWords } from "./FloatingCallPill";
import { ada, clientWith, decode, liveCall } from "./callFixtures";
import { clampPill, dragStarted, inkOn, pillAnchor, pillFromAnchor, popoverPlace, sameRects, takenRects, DRAG_THRESHOLD, PILL_EXIT_MS, PILL_MARGIN } from "./callFormat";
import { mixerEngines, waveHeights } from "./callParts";
import type { CallUiState } from "./callStore";

const draw = (state: Partial<CallUiState>) => decode(renderToStaticMarkup(createElement(FloatingCallPill, { client: clientWith(state) })));
const labels = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
const css = readFileSync(new URL("./call-pill.css", import.meta.url), "utf8");

describe("what the pill draws", () => {
  it("nothing at rest", () => {
    expect(draw({})).toBe("");
  });

  it("«Mi collego…» from the press, with only the way out enabled", () => {
    const html = draw({ phase: "connecting", conversationId: "chat-1" });
    expect(html).toContain('data-phase="connecting"');
    expect(html).toContain("Mi collego…");
    expect(html).toContain("Sito nuovo");
    expect(html).toMatch(/<button[^>]*aria-label="Annulla la chiamata"[^>]*>/);
    expect(html).not.toMatch(/<button[^>]*aria-label="Annulla la chiamata"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*aria-label="Trascrizione dal vivo"[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*aria-label="Voce e motore"[^>]*disabled=""/);
  });

  it("a live call: the face, the waveform, the timer and its four buttons in order", () => {
    const html = draw({ phase: "live", conversationId: "chat-1", call: liveCall(), engine: "grok", voice: "liora" });
    expect(labels(html)).toEqual(["Apri la chat con Sito nuovo", "Voce e motore", "Trascrizione dal vivo", "Disattiva il microfono", "Riaggancia"]);
    expect(html).toMatch(/class="vc-time"[^>]*data-clock=""[^>]*>00:1\d</);
    expect(html).toContain('class="vc-wave is-live');
    expect((html.match(/<i><\/i>/g) ?? []).length).toBe(13);
    expect(html).toContain("Voce e motore · Grok · Liora");
    // A regular chat call omits the static voice orb in the top pill; the tint still drives the waveform.
    expect(html).not.toContain('data-kind="orb"');
    expect(html).not.toContain("voice-orb");
    expect(html).toContain('data-no-avatar=""');
    expect(html).toMatch(/--vc-tint:\s*#[0-9a-f]{6}/i);
    expect(html).not.toContain("L’agente sta lavorando");
    expect(html).not.toContain("data-leaving");
  });

  it("no camera, no screen, no panel: the pill is voice alone and the call's one face", () => {
    const html = draw({ phase: "live", conversationId: "chat-1", call: liveCall({ videoEnabled: true }), engine: "grok", voice: "liora" });
    for (const gone of ["Videochiamata", "Fotocamera", "Condividi lo schermo", "Invia fotogramma", "Apri pannello", "Chiudi il video", "vc-pip"]) expect(html).not.toContain(gone);
  });

  it("muted, and the agent at work under the waveform", () => {
    const html = draw({ phase: "live", conversationId: "chat-1", call: liveCall(), engine: "grok", voice: "liora", muted: true, working: true });
    expect(html).toMatch(/<button[^>]*aria-label="Riattiva il microfono"[^>]*aria-pressed="true"[^>]*data-muted=""/);
    expect(html).toMatch(/class="vc-tag"[^>]*data-kind="working"/);
    expect(html).toContain("Ci sto lavorando…");
  });

  it("a Bot's call wears the Bot: its Cubo, its ink for the waveform and its fill for the person's bubbles", () => {
    const html = draw({ phase: "live", conversationId: "bot-1", call: liveCall({ conversationId: "bot-1", kind: "bot" }), engine: "grok", voice: "ara" });
    expect(html).toContain('data-kind="bot"');
    expect(html).toContain('aria-label="Chiamata con Ada"');
    // Violet's ink on the dark page, and the fill white text reads on (bots/palette.ts).
    expect(html).toContain("--vc-tint:#ae91d6");
    expect(html).toContain("--vc-bubble:#7845d7");
    expect(html).toContain("--vc-bubble-ink:#ffffff");
  });

  it("the goodbye of a call ended by voice: «Chiusura…», the voice's settings closed, the hang up still there", () => {
    const html = draw({ phase: "live", conversationId: "bot-1", call: liveCall({ conversationId: "bot-1", kind: "bot" }), engine: "grok", voice: "ara", closing: true });
    expect(html).toMatch(/class="vc-time"[^>]*>Chiusura…</);
    expect(html).toMatch(/<button[^>]*aria-label="Voce e motore"[^>]*disabled=""/);
    expect(html).not.toMatch(/<button[^>]*aria-label="Riaggancia"[^>]*disabled/);
  });

  it("a Bot ringing: its face in its halo, its name and why, and the two answers; a ring that asks for video is a call all the same", () => {
    const ringing = { callId: "ring-1", conversationId: "bot-1", botName: "Ada", botColor: "violet", reason: "Ho finito il report che mi avevi chiesto", at: 1 };
    const html = draw({ phase: "ringing", conversationId: "bot-1", ringing });
    expect(html).toContain('aria-label="Ada ti sta chiamando"');
    expect(html).toContain("Ho finito il report che mi avevi chiesto");
    expect(labels(html)).toEqual(["Rifiuta", "Rispondi"]);
    expect(html).toContain('class="vc-ring-halo"');
    const plain = draw({ phase: "ringing", conversationId: "bot-1", ringing: { ...ringing, reason: undefined, video: true } });
    expect(plain).toContain("Ti sta chiamando…");
    expect(plain).not.toContain("Videochiamata");
  });

  it("a failure says why, with «Riprova»; another engine only where it could help", () => {
    const refused = draw({ phase: "failed", conversationId: "chat-1", engine: "codex", error: { kind: "auth", message: "Accedi a Codex con ChatGPT per usare la sua voce." } });
    expect(refused).toContain('role="alert"');
    expect(refused).toContain("Accedi a Codex con ChatGPT per usare la sua voce.");
    expect(refused).toContain("Riprova");
    expect(refused).toContain("Cambia motore voce");
    const microphone = draw({ phase: "failed", conversationId: "chat-1", error: { kind: "microphone", message: "Il microfono non è consentito." } });
    expect(microphone).toContain("Riprova");
    expect(microphone).not.toContain("Cambia motore voce");
  });
});

describe("how it comes and goes", () => {
  it("shows for a call on, a ring and a failure; not at rest; nothing puts it away", () => {
    expect(pillShows({ phase: "idle" })).toBe(false);
    for (const phase of ["connecting", "live", "ending", "ringing", "failed"] as const) expect(pillShows({ phase })).toBe(true);
  });
  it("is kept a moment after the call's end, to leave: drawn and leaving, then gone", () => {
    expect(pillDrawn(true, false)).toEqual({ drawn: true, leaving: false });
    expect(pillDrawn(true, true)).toEqual({ drawn: true, leaving: false });
    // The call just ended: still drawn, as it last was, on its way out.
    expect(pillDrawn(false, true)).toEqual({ drawn: true, leaving: true });
    expect(pillDrawn(false, false)).toEqual({ drawn: false, leaving: false });
    expect(PILL_EXIT_MS).toBe(200);
  });
  it("comes in with a 260 ms spring from above and smaller, leaves in 200 ms; with reduced motion neither moves", () => {
    const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0]!;
    expect(rule(".vc-pill")).toContain("animation: vc-in 0.26s var(--vc-spring) both");
    expect(css).toContain("--vc-spring: cubic-bezier(0.22, 1, 0.36, 1)");
    expect(css).toMatch(/@keyframes vc-in \{\s*from \{\s*opacity: 0;\s*translate: 0 -10px;\s*scale: 0\.94;/);
    expect(rule(".vc-layer[data-leaving] > *")).toMatch(/animation: vc-out 0\.2s [^;]+ both/);
    expect(css).toMatch(/@keyframes vc-out \{\s*to \{\s*opacity: 0;/);
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".vc-pill,");
    expect(reduced).toContain(".vc-layer[data-leaving] > *,");
    expect(reduced).toContain("animation: none !important");
    // Dragging never restarts the entry: no rule takes the animation away and gives it back.
    expect(css).not.toMatch(/\.vc-pill\[data-dragging\][^{]*\{[^}]*animation/);
  });
  it("the words beside the waveform", () => {
    const at = { switching: false, closing: false };
    expect(pillStatus({ ...at, phase: "connecting" }, 0)).toBe("Mi collego…");
    expect(pillStatus({ ...at, phase: "connecting", switching: true }, 0)).toBe("Cambio motore…");
    expect(pillStatus({ ...at, phase: "live", switching: true }, 5000)).toBe("Cambio voce…");
    expect(pillStatus({ ...at, phase: "live" }, 14_300)).toBe("00:14");
    expect(pillStatus({ ...at, phase: "live" }, 3_725_000)).toBe("1:02:05");
    expect(pillStatus({ ...at, phase: "ending" }, 1)).toBe("Chiusura…");
    expect(pillStatus({ ...at, phase: "live", closing: true }, 9000)).toBe("Chiusura…");
  });
  it("what the agent is doing, in the chat's own words when this page holds the chat", () => {
    const item = (patch: Partial<Item>): Item => ({ id: "i1", conversationId: "bot-1", runId: "run-1", kind: "tool", status: "running", title: "", text: "", ...patch }) as Item;
    expect(workingWords([], "bot-1", "run-1")).toBe("Ci sto lavorando…");
    // Another chat's items say nothing of this call's agent.
    expect(workingWords([item({ conversationId: "chat-9" })], "bot-1", "run-1")).toBe("Ci sto lavorando…");
    const writing = workingWords([item({ kind: "assistant" })], "bot-1", "run-1");
    expect(writing).toBe("Sto scrivendo…");
    // Between two steps the chat says «Sta pensando…»: on the pill the agent is at work.
    expect(workingWords([item({ kind: "reasoning" })], "bot-1", "run-1")).toBe("Ci sto lavorando…");
  });
  it("the ink that reads on a Bot's fill: white on the palette's fills, dark on a light one", () => {
    for (const fill of ["#0e9f5a", "#7845d7", "#116dd2", "#cf2b35", "#8c5d31"]) expect(inkOn(fill)).toBe("#ffffff");
    expect(inkOn("#e6bf60")).toBe("#141414");
    expect(inkOn("not a colour")).toBe("#ffffff");
  });
  it("«Cambia motore voce» goes to an engine ready here that is not the one that failed", () => {
    const engines = mixerEngines([{ engine: "grok", available: true, voices: [{ id: "liora", label: "Liora · female", description: "Calma e centrata" }] }] as never, true, true);
    expect(engines.map((e) => [e.engine, e.ready])).toEqual([["grok", true], ["codex", true]]);
    expect(otherEngine(engines, "codex")?.engine).toBe("grok");
    expect(otherEngine(engines, "grok")?.engine).toBe("codex");
    // Codex speaks only in Codex chats: in another chat it is not a way out.
    const elsewhere = mixerEngines([{ engine: "grok", available: true }] as never, true, false);
    expect(otherEngine(elsewhere, "grok")).toBeUndefined();
    expect(elsewhere[1]!.reason).toContain("solo nelle chat Codex");
    // Not read yet is not «unavailable».
    expect(mixerEngines(null, false, true)[0]).toMatchObject({ engine: "grok", ready: false, pending: true });
  });
  it("the waveform: a low line in silence, bars that rise with the level and stay in range", () => {
    expect(waveHeights(0, 1.3, 9).every((h) => h === 0.12)).toBe(true);
    const loud = waveHeights(1, 1.3, 9);
    expect(loud).toHaveLength(9);
    expect(Math.max(...loud)).toBeGreaterThan(0.3);
    expect(loud.every((h) => h >= 0 && h <= 1)).toBe(true);
    expect(new Set(loud.map((h) => h.toFixed(2))).size).toBeGreaterThan(3);
  });
});

describe("the pill's place", () => {
  const pill = { width: 340, height: 48 },
    viewport = { width: 1280, height: 800 };
  it("a press that moves less than four pixels is a click, not a drag", () => {
    expect(DRAG_THRESHOLD).toBe(4);
    expect(dragStarted({ x: 100, y: 100 }, { x: 102, y: 102 })).toBe(false);
    expect(dragStarted({ x: 100, y: 100 }, { x: 103, y: 103 })).toBe(true);
    expect(dragStarted({ x: 100, y: 100 }, { x: 100, y: 104 })).toBe(true);
  });
  it("never leaves the window", () => {
    expect(clampPill({ x: -200, y: -50 }, pill, viewport)).toEqual({ x: PILL_MARGIN, y: PILL_MARGIN });
    expect(clampPill({ x: 5000, y: 5000 }, pill, viewport)).toEqual({ x: 1280 - 340 - PILL_MARGIN, y: 800 - 48 - PILL_MARGIN });
    expect(clampPill({ x: 300.4, y: 200.6 }, pill, viewport)).toEqual({ x: 300, y: 201 });
    // A window narrower than the pill: at the margin, not off the left edge.
    expect(clampPill({ x: 40, y: 10 }, pill, { width: 300, height: 400 })).toEqual({ x: PILL_MARGIN, y: 10 });
  });
  it("stays where the person left it when the window changes size, and when the chat in front changes", () => {
    const anchor = pillAnchor({ x: 932, y: 744 }, pill, viewport);
    expect(pillFromAnchor(anchor, pill, viewport)).toEqual({ x: 932, y: 744 });
    // Bottom right stays bottom right in a smaller window.
    expect(pillFromAnchor(anchor, pill, { width: 900, height: 600 })).toEqual({ x: 900 - 340 - PILL_MARGIN, y: 600 - 48 - PILL_MARGIN });
    // The place is the window's, not the chat's: nothing of the call's state is in it.
    expect(Object.keys(anchor)).toEqual(["fx", "fy"]);
  });
  it("its open piece goes under it, above it when there is no room below, and never past the sides", () => {
    const pop = { width: 348, height: 320 };
    expect(popoverPlace({ x: 470, y: 58, ...pill }, pop, viewport)).toEqual({ x: 466, y: 114, up: false, room: 800 - 8 - 114 });
    expect(popoverPlace({ x: 470, y: 700, ...pill }, pop, viewport)).toMatchObject({ y: 700 - 8 - 320, up: true });
    // A short window: neither side holds it whole. It goes where there is more room, and is cut to it.
    expect(popoverPlace({ x: 100, y: 58, ...pill }, pop, { width: 900, height: 360 })).toMatchObject({ y: 114, up: false, room: 360 - 8 - 114 });
    expect(popoverPlace({ x: 100, y: 250, ...pill }, pop, { width: 900, height: 360 })).toMatchObject({ y: 8, up: true, room: 250 - 8 - 8 });
    expect(popoverPlace({ x: 8, y: 58, ...pill }, pop, viewport).x).toBe(PILL_MARGIN);
    expect(popoverPlace({ x: 932, y: 58, ...pill }, pop, viewport).x).toBe(1280 - 348 - PILL_MARGIN);
  });
  it("what it takes of the pointer: whole pixels around each piece, nothing for what is not there", () => {
    expect(takenRects([{ left: 10.6, top: 20.2, width: 100.2, height: 48 }, undefined, { left: 0, top: 0, width: 0, height: 10 }])).toEqual([[10, 20, 101, 49]]);
    expect(sameRects([[1, 2, 3, 4]], [[1, 2, 3, 4]])).toBe(true);
    expect(sameRects([[1, 2, 3, 4]], [[1, 2, 3, 5]])).toBe(false);
    expect(sameRects([], [[1, 2, 3, 4]])).toBe(false);
  });
});

it("the Bot's fixture is a Bot", () => expect(ada.bot?.name).toBe("Ada"));
