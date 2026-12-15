import type { RealtimeEngine, VoiceCallCard, VoiceCallRecord, VoiceCallState } from "@cadrega/contracts";
import { intlLocale, t } from "../i18n";

/**
 * The words and the geometry of a call (Voce & Chiamate 3.5), with no DOM: what the pill,
 * the panel, the timeline's card and the tests all read the same way.
 */

/** Why a call did not start or did not go on, so the pill can offer the right way out. */
export type CallErrorKind = "microphone" | "camera" | "auth" | "connection" | "busy" | "other";
export class CallError extends Error {
  constructor(
    readonly kind: CallErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "CallError";
  }
}

const named = (error: unknown) => (error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "");
const text = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error: /, "");

/** The microphone refused, missing or taken: said as what to do about it. */
export function microphoneError(error: unknown): CallError {
  if (error instanceof CallError) return error;
  switch (named(error)) {
    case "NotAllowedError":
    case "SecurityError":
      return new CallError("microphone", t("voice.error.micDenied"));
    case "NotFoundError":
    case "OverconstrainedError":
      return new CallError("microphone", t("voice.error.micNotFound"));
    case "NotReadableError":
    case "AbortError":
      return new CallError("microphone", t("voice.error.micBusy"));
    default:
      return new CallError("microphone", t("voice.error.micFailed", { error: text(error) }));
  }
}

/** The camera or the screen refused, missing or taken. */
export function cameraError(error: unknown, source: "camera" | "screen"): CallError {
  if (error instanceof CallError) return error;
  switch (named(error)) {
    case "NotAllowedError":
    case "SecurityError":
      return new CallError("camera", source === "camera" ? t("voice.error.cameraDenied") : t("voice.error.screenDenied"));
    case "NotFoundError":
    case "OverconstrainedError":
      return new CallError("camera", source === "camera" ? t("voice.error.cameraNotFound") : t("voice.error.screenNotFound"));
    case "NotReadableError":
    case "AbortError":
      return new CallError("camera", source === "camera" ? t("voice.error.cameraBusy") : t("voice.error.screenBusy"));
    default:
      return new CallError("camera", source === "camera" ? t("voice.error.cameraFailed", { error: text(error) }) : t("voice.error.screenFailed", { error: text(error) }));
  }
}

const AUTH = /sign in|signed in|log ?in|accedi|accesso|credenzial|api key|chiave|\b401\b|\b403\b|non è disponibile|not available|unavailable|richiede un thread codex|usa grok|requires a local codex thread|use grok/i;
const BUSY = /già attiva|in avvio in un'altra|attendi|already active|starting in another|wait for the current/i;
const LINK = /non si è collegata|non ha risposto|si è chiusa|closed|network|rete|timeout|collegato al suo core|trasporto|connessione|didn't respond|failed to connect|dropped|connection|transport|connected to its core/i;
/** What went wrong, from whatever was thrown: a CallError keeps its kind, the rest is read from its words. */
export function callError(error: unknown): { kind: CallErrorKind; message: string } {
  const message = text(error) || t("voice.error.callStartFailed");
  if (error instanceof CallError) return { kind: error.kind, message };
  if (BUSY.test(message)) return { kind: "busy", message };
  if (AUTH.test(message)) return { kind: "auth", message };
  if (LINK.test(message)) return { kind: "connection", message };
  return { kind: "other", message };
}
/** Whether another engine may be the way out: not when the microphone, the camera or a busy slot is the reason. */
export const offersEngineSwitch = (kind: CallErrorKind) => kind === "auth" || kind === "connection" || kind === "other";

/** `0:18`, `12:05`, `1:02:09`: a call's length as the timeline's card says it. */
export function callDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000)),
    h = Math.floor(total / 3600),
    m = Math.floor((total % 3600) / 60),
    s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
/** `00:14`: the running timer on the pill. */
export function callTimer(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000)),
    h = Math.floor(total / 3600),
    m = Math.floor((total % 3600) / 60),
    s = total % 60;
  return `${h ? `${h}:` : ""}${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

type Ended = Pick<VoiceCallCard, "videoEnabled" | "direction" | "kind"> & { status: VoiceCallState["status"] };
/** «Chiamata terminata», «Videochiamata terminata», «Chiamata rifiutata»… */
export function callOutcome(call: Ended) {
  const video = call.videoEnabled || call.kind === "video";
  switch (call.status) {
    case "declined":
      return video ? t("voice.outcome.videoDeclined") : t("voice.outcome.declined");
    case "missed":
      return call.direction === "incoming" ? (video ? t("voice.outcome.videoMissed") : t("voice.outcome.missed")) : t("voice.outcome.unanswered");
    case "failed":
      return video ? t("voice.outcome.videoFailed") : t("voice.outcome.failed");
    default:
      return video ? t("voice.outcome.videoEnded") : t("voice.outcome.ended");
  }
}
/** The card's first line: `0:18 · Chiamata terminata`; a call never answered has no length. */
export function callHeadline(call: Ended & { durationMs: number }) {
  const outcome = callOutcome(call);
  return call.status === "declined" || call.status === "missed" ? outcome : `${callDuration(call.durationMs)} · ${outcome}`;
}
/** `01:17`: a finished call's length on its line in the timeline, as the pill's timer says it. */
export const callLength = (ms: number) => callTimer(Math.round(Math.max(0, ms) / 1000) * 1000);
/**
 * A finished call's line in the timeline, as Grok Bot's: what the call was about (the title
 * the core's summary gave it, else the summary's first line, else «Chat vocale»; a call never
 * answered says how it went) and its length.
 */
export function callCardTitle(call: Ended & Pick<VoiceCallCard, "summary"> & { title?: string }) {
  if (call.status === "declined" || call.status === "missed") return callOutcome(call);
  const title = call.title?.trim() || call.summary?.trim().split(/\n/)[0]?.trim();
  if (title) return title.length > 120 ? `${title.slice(0, 119).trimEnd()}…` : title;
  return call.status === "failed" ? callOutcome(call) : t("voice.chatTitle");
}
/** Whether the line has a length to say: a call that was answered. */
export const callHasLength = (call: Pick<Ended, "status">) => call.status !== "declined" && call.status !== "missed";
/** The card's second line, or nothing. */
export function callSummaryLine(call: Pick<VoiceCallCard, "summaryStatus" | "summary">): { text: string; pending: boolean } | null {
  if (call.summaryStatus === "pending") return { text: t("voice.summary.pending"), pending: true };
  if (call.summaryStatus === "none") return null;
  const summary = call.summary?.trim();
  if (summary) return { text: summary, pending: false };
  return call.summaryStatus === "unavailable" ? { text: t("voice.summary.unavailable"), pending: false } : null;
}

export const ENGINE_NAMES: Record<RealtimeEngine, string> = { codex: "Codex", grok: "Grok", gemini: "Gemini" };
export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
/** `Grok · Liora`. */
export const voiceBadge = (engine: RealtimeEngine, voice: string) => `${ENGINE_NAMES[engine] ?? cap(engine)} · ${cap(voice) || t("voice.defaultVoice")}`;

export const LANGUAGES: Array<{ id: VoiceCallRecord["language"]; label: string }> = [
  { id: "auto", label: "Auto-detect" },
  { id: "it", label: "Italiano" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
  { id: "fr", label: "Français" },
  { id: "de", label: "Deutsch" },
  { id: "pt", label: "Português" },
];
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
/** `1.0x`, `1.25x`. */
export const speedLabel = (speed: number) => `${Number.isInteger(speed * 10) ? speed.toFixed(1) : speed.toFixed(2)}x`;
/** The slider's value, on the contract's range and to the nearest twentieth. */
export const clampSpeed = (speed: number) => Math.min(2, Math.max(0.5, Math.round(speed * 20) / 20));

/** `13 dic 2026, 04:07`. */
export function callDate(at: number, locale = intlLocale()) {
  return new Date(at).toLocaleString(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
/** `04:07`. */
export function callClock(at: number, locale = intlLocale()) {
  return new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

const LIVE = new Set<VoiceCallState["status"]>(["connecting", "live", "ending"]);
export const callIsLive = (status: VoiceCallState["status"] | undefined) => !!status && LIVE.has(status);
export const callIsOver = (status: VoiceCallState["status"] | undefined) => !!status && !LIVE.has(status) && status !== "ringing";

// ---------------------------------------------------------------- geometry

export type Rect = [x: number, y: number, width: number, height: number];
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
/** How long the pill takes to leave: the page keeps it (and the pointer under it) that long after the call's end. */
export const PILL_EXIT_MS = 200;
/** Black or white, whichever reads on a fill: the waveform button on a Bot's colour. */
export function inkOn(fill: string): "#ffffff" | "#141414" {
  const hex = /^#?([0-9a-f]{6})$/i.exec(fill.trim())?.[1];
  if (!hex) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // White until the fill is light enough that black has the better contrast by a clear margin.
  return luminance > 0.42 ? "#141414" : "#ffffff";
}
/** A press that moved less than this is a click on what is under it, not a drag. */
export const DRAG_THRESHOLD = 4;
/** The pill never leaves the window: this much of the edge stays clear around it. */
export const PILL_MARGIN = 8;

/** Whether a pointer moved far enough from its press to be dragging. */
export const dragStarted = (from: Point, to: Point, threshold = DRAG_THRESHOLD) => Math.hypot(to.x - from.x, to.y - from.y) >= threshold;

/** The pill's top-left corner, kept inside the viewport with its margin; a pill wider than the window sits at the margin. */
export function clampPill(at: Point, pill: Size, viewport: Size, margin = PILL_MARGIN): Point {
  const maxX = Math.max(margin, viewport.width - pill.width - margin),
    maxY = Math.max(margin, viewport.height - pill.height - margin);
  return { x: Math.round(Math.min(maxX, Math.max(margin, at.x))), y: Math.round(Math.min(maxY, Math.max(margin, at.y))) };
}
/** Where the pill first shows: the top centre, under the window's island. */
export function restingPill(pill: Size, viewport: Size, top = 58): Point {
  return clampPill({ x: (viewport.width - pill.width) / 2, y: top }, pill, viewport);
}
/**
 * A place kept as fractions of the free room, so the pill stays where the person left it
 * when the window resizes (and comes back there on the next call).
 */
export function pillAnchor(at: Point, pill: Size, viewport: Size, margin = PILL_MARGIN) {
  const roomX = viewport.width - pill.width - margin * 2,
    roomY = viewport.height - pill.height - margin * 2;
  return { fx: roomX > 0 ? (at.x - margin) / roomX : 0.5, fy: roomY > 0 ? (at.y - margin) / roomY : 0 };
}
export function pillFromAnchor(anchor: { fx: number; fy: number }, pill: Size, viewport: Size, margin = PILL_MARGIN): Point {
  const roomX = Math.max(0, viewport.width - pill.width - margin * 2),
    roomY = Math.max(0, viewport.height - pill.height - margin * 2);
  return clampPill({ x: margin + roomX * anchor.fx, y: margin + roomY * anchor.fy }, pill, viewport, margin);
}
/** A popover under the pill, or above it when there is no room below; never past the window's sides. */
export function popoverPlace(pill: { x: number; y: number; width: number; height: number }, popover: Size, viewport: Size, gap = 8, margin = PILL_MARGIN) {
  const below = pill.y + pill.height + gap,
    above = pill.y - gap - popover.height;
  // The room each side leaves: what does not fit whole goes where there is more of it, and is cut to it.
  const roomBelow = viewport.height - margin - below,
    roomAbove = pill.y - gap - margin;
  const up = popover.height > roomBelow && (above >= margin || roomAbove > roomBelow);
  const x = Math.min(Math.max(margin, pill.x + pill.width / 2 - popover.width / 2), Math.max(margin, viewport.width - popover.width - margin));
  return { x: Math.round(x), y: Math.round(up ? Math.max(margin, above) : below), up, room: Math.max(0, Math.floor(up ? roomAbove : roomBelow)) };
}
/** What the shell is told the page takes of the pointer: whole CSS pixels, nothing of no size. */
export function takenRects(boxes: Array<{ left: number; top: number; width: number; height: number } | null | undefined>): Rect[] {
  const out: Rect[] = [];
  for (const box of boxes) {
    if (!box) continue;
    const x = Math.floor(box.left),
      y = Math.floor(box.top),
      width = Math.ceil(box.left + box.width) - x,
      height = Math.ceil(box.top + box.height) - y;
    if (width > 0 && height > 0) out.push([x, y, width, height]);
  }
  return out;
}
export const sameRects = (a: Rect[], b: Rect[]) => a.length === b.length && a.every((r, i) => r.every((v, j) => v === b[i]![j]));
