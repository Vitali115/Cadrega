import type { DictationCleanupLevel, DictationEngines, RealtimeEngine, VoiceEngineStatus } from "@cadrega/contracts";
import { LEVEL_SAYS } from "./dictationExample";
import { ORB_PALETTE_INFO, ORB_TYPE_INFO, type OrbLook } from "./looks";

/**
 * What Settings › Voice says beside each control: its state in a word (the dot)
 * and in one sentence, the reason it cannot work here where it cannot. Told
 * next to the control it concerns, never in a banner at the top. No DOM: the
 * tests read it in Node.
 */
export interface LineState {
  tone: "on" | "off" | "pending";
  word: string;
  say?: string;
  /** Something stops it working here: the sentence says what to do. */
  warn?: boolean;
}

export const CODEX_SIGN_IN = "Sign in to Codex with ChatGPT in Providers to talk to your Codex chats and start voice chats from the pill.";

/**
 * Who talks in a voice chat. Codex's state is the catalog's (a ChatGPT login with
 * voice); the others' are the core's `voice.engines`, with its reason and note.
 */
export function voiceEngineState(engine: RealtimeEngine, status: VoiceEngineStatus | undefined, read: boolean, codexReady: boolean): LineState {
  if (engine === "codex")
    return codexReady
      ? { tone: "on", word: "Ready", say: "Codex talks with its own voice, in Codex chats only." }
      : { tone: "off", word: "Not available", say: CODEX_SIGN_IN, warn: true };
  if (!read) return { tone: "pending", word: "Checking…" };
  if (status?.available) return { tone: "on", word: "Ready", say: status.note ?? "Talks directly with your chats and Bots." };
  return { tone: "off", word: "Not available", say: status?.reason ?? "This voice is not available on this Mac.", warn: true };
}

/** The timbres: Codex's nine, or how many the service lists (`null`: not read yet). */
export function timbreSay(engine: RealtimeEngine, count: number | null) {
  if (engine === "codex") return "The voice of new voice chats. Codex offers these nine.";
  if (count === null) return "Reading the voices this engine lists…";
  if (count === 0) return "None: this engine lists no voices here.";
  return `${count} voices from the service. It gives no preview: you hear them on the first call.`;
}

/** The orb's look: the voice's own, or the person's choice and what it replaced. */
export function lookSay(name: string, own: OrbLook, chosen: boolean, curated: boolean) {
  const words = `${ORB_TYPE_INFO[own.type].label} in ${ORB_PALETTE_INFO[own.palette].label}`;
  if (chosen) return `Your choice for ${name}. Its own look is ${words}.`;
  return curated ? `${name}'s own look: ${words}.` : `${name}'s own look, drawn from its name: ${words}.`;
}

/** «Suggest Immediato», and whether «Ho capito» put it away. */
export function effortSay(on: boolean, dismissed: boolean) {
  if (!on) return "Off. It never offers to switch.";
  if (dismissed) return "On, but put away with «Ho capito» during a call: it shows again only if you bring it back.";
  return "On. In a Codex call at a higher effort, it offers Immediato for faster spoken answers.";
}

/** Who transcribes, as the core's `dictation.engines` says. */
export function dictationEngineState(status: VoiceEngineStatus | undefined): LineState {
  if (!status) return { tone: "pending", word: "Checking…", say: "Checking who can transcribe on this Mac…" };
  if (status.available) return { tone: "on", word: "Ready", say: status.note ?? "With the sign-in you already have." };
  return { tone: "off", word: "Not available", say: status.reason ?? "Not available on this Mac.", warn: true };
}

/** The cleanup: off, or what its level deletes. */
export function cleanupSay(enabled: boolean, level: DictationCleanupLevel) {
  return enabled ? LEVEL_SAYS[level] : "Off: the text goes in as you said it. On, it only removes: no word is ever added, changed, moved or translated.";
}

/** What Return does with a text the cleanup changed. */
export function afterSendSay(afterSend: "review" | "send") {
  return afterSend === "send"
    ? "The cleaned text goes to the agent without you seeing it. The filter refuses added, changed or reordered words and changed code, but a removed phrase can still change what you meant."
    : "A changed text stays in the message with «Originale»: you read it, then send it. An unchanged, late or refused cleanup is sent at once.";
}

export const CLEANER_NAMES: Record<string, string> = { grok: "Grok", claude: "Claude Haiku", codex: "Codex", meta: "Meta (Muse Code)" };

/** Who cleans: the one chosen, or the fastest available, with its cost in one sentence. */
export function cleanerState(provider: string | undefined, engines: DictationEngines | null): { say: string; warn: boolean } {
  const cleaners = engines?.cleanup ?? [];
  const chosen = provider ? cleaners.find((c) => c.engine === provider) : undefined;
  if (chosen) return chosen.available ? { say: chosen.note ?? "", warn: false } : { say: chosen.reason ?? "Not available on this Mac.", warn: true };
  const fastest = engines?.defaultCleanup;
  if (fastest)
    return { say: `The fastest you have access to: ${CLEANER_NAMES[fastest] ?? fastest}. ${cleaners.find((c) => c.engine === fastest)?.note ?? ""}`.trim(), warn: false };
  if (engines) return { say: "No model you have access to can clean the text: it stays as you said it.", warn: true };
  return { say: "Checking who can clean the text…", warn: false };
}

/** The pill over every app. */
export function pillSay(on: boolean) {
  return on ? "Over every window: start a chat or a voice chat, and follow the chats at work." : "Off: the pill does not show over other apps.";
}
