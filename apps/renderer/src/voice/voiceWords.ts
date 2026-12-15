import type { DictationCleanupLevel, DictationEngines } from "@cadrega/contracts";
import { t } from "../i18n";
import { CLEANER_NAMES, CODEX_SIGN_IN } from "./voiceState";

/**
 * Settings › Voce reads in the active locale. voiceState.ts says a line's state in English (its
 * tests pin the sentences), and so does the core for what it knows alone: what an engine costs,
 * why one cannot work on this Mac. Here are the same sentences as the page reads them, by the
 * sentence as it is said. One this list does not know (a sentence the core changed, an error's own
 * message) is shown as it comes, never dropped: voiceWords.test.ts holds each key against the
 * source that says it. No DOM: the tests read it in Node.
 */
export const SAID_IT: Readonly<Record<string, string>> = {
  // voiceState.ts: a state in a word, and in a sentence.
  get Ready() {
    return t("voice.core.ready");
  },
  get "Not available"() {
    return t("voice.core.notAvailable");
  },
  get "Checking…"() {
    return t("voice.core.checking");
  },
  get "Codex talks with its own voice, in Codex chats only."() {
    return t("voice.core.codexOwnVoice");
  },
  get [CODEX_SIGN_IN]() {
    return t("voice.core.codexSignIn");
  },
  get "Talks directly with your chats and Bots."() {
    return t("voice.core.talksWithChats");
  },
  get "This voice is not available on this Mac."() {
    return t("voice.core.voiceUnavailableOnMac");
  },
  get "Checking who can transcribe on this Mac…"() {
    return t("voice.core.checkingTranscribe");
  },
  get "With the sign-in you already have."() {
    return t("voice.core.withExistingSignIn");
  },
  get "Not available on this Mac."() {
    return t("voice.core.notAvailableOnMac");
  },

  // The core, who talks (packages/core/src/realtime/engines.ts).
  get "xAI's realtime voice, on your Grok sign-in: the audio goes from this Mac to xAI and back, talking directly with your chats and Bots. xAI prices its voice by the minute and does not say whether your subscription includes it; the session reports no usage."() {
    return t("voice.core.grokRealtimeNote");
  },
  get "Gemini cannot be the voice yet: with Antigravity's sign-in Google refuses the live voice session (insufficient permissions), and Antigravity's own live voice works only inside Antigravity, on its own conversations."() {
    return t("voice.core.geminiUnavailable");
  },

  // The core, who transcribes (packages/core/src/dictation/service.ts).
  get "Needs Codex signed in with ChatGPT: sign in under Settings › Providers."() {
    return t("voice.core.codexDictationSignedOut");
  },
  get "No Claude profile is signed in with a Claude.ai account (an API key is not enough): sign in under Settings › Providers."() {
    return t("voice.core.claudeDictationSignedOut");
  },
  get "Uses the service Claude Code dictates with in /voice: an internal protocol of Claude Code, not a public API, which may change with an update."() {
    return t("voice.core.claudeDictationNote");
  },
  get "Grok is not signed in: run «grok login», or sign in to Grok in Settings › Providers."() {
    return t("voice.core.grokDictationSignedOut");
  },
  get "Uses the XAI_API_KEY set on this Mac: every transcription is billed to that key."() {
    return t("voice.core.grokDictationApiKey");
  },
  get "Uses your Grok sign-in on xAI's public API (api.x.ai), which counts the use to your xAI account: it is not documented whether that is part of SuperGrok or billed apart."() {
    return t("voice.core.grokDictationNote");
  },
  get "Muse Code is not installed (no «muse» command)."() {
    return t("voice.core.metaNotInstalled");
  },
  get "Muse Code is not signed in to Meta: run «muse login»."() {
    return t("voice.core.metaSignedOut");
  },
  get "Transcribes with Muse Code's «muse voice transcribe», on its own sign-in."() {
    return t("voice.core.metaDictationNote");
  },
  get "Gemini uses Antigravity's Google sign-in: sign in under Settings › Providers › Antigravity."() {
    return t("voice.core.geminiDictationSignedOut");
  },
  get "Gemini is not enabled for dictation in this version."() {
    return t("voice.core.geminiDictationDisabled");
  },
  get "Antigravity's sign-in must be renewed by Antigravity itself: open a Gemini chat once, then dictate again."() {
    return t("voice.core.geminiDictationRenew");
  },
  get "Uses Antigravity's sign-in and an internal endpoint of Google's tools, which may change; it draws on the same weekly quota as Gemini chats."() {
    return t("voice.core.geminiDictationNote");
  },
  get "Cannot check it right now."() {
    return t("voice.core.cannotCheck");
  },

  // The core, who cleans (packages/core/src/dictation/cleaners.ts).
  get "Grok is not signed in: run «grok login»."() {
    return t("voice.core.grokCleanerSignedOut");
  },
  get "One call to xAI's API with your Grok sign-in, about a tenth of a cent per dictation: xAI counts it to your account, and it is not documented whether that is part of the subscription."() {
    return t("voice.core.grokCleanerNote");
  },
  get "No Claude account signed in with Claude.ai offers Haiku: sign in under Settings › Providers."() {
    return t("voice.core.claudeCleanerNoHaiku");
  },
  get "One Claude Haiku turn with no tools, on your Claude subscription: within your plan's limits. About 3–5 seconds."() {
    return t("voice.core.claudeCleanerNote");
  },
  get "Needs a Codex account signed in with ChatGPT: sign in under Settings › Providers."() {
    return t("voice.core.codexCleanerSignedOut");
  },
  get "An ephemeral Codex thread, with no tools and no saved session, on your ChatGPT account: within your plan's limits (about 13 thousand tokens per dictation). About 4 seconds."() {
    return t("voice.core.codexCleanerNote");
  },
  get "Your Meta account has no active Muse Code subscription: requests are refused (402)."() {
    return t("voice.core.metaCleanerNoSub");
  },
  get "One Muse Code run with no tools, on your Meta subscription. Slow to start: more than 2 seconds."() {
    return t("voice.core.metaCleanerNote");
  },
};

/** A sentence as the page reads it; one the list does not know, as it comes. */
export const said = (words: string | undefined) => (words ? (Object.hasOwn(SAID_IT, words) ? SAID_IT[words] : words) : undefined);

/** What each cleanup level deletes (dictationExample.ts `LEVEL_SAYS`, in the page's words). */
export const LEVEL_SAID: Record<DictationCleanupLevel, string> = {
  get light() {
    return t("voice.settings.level.light");
  },
  get medium() {
    return t("voice.settings.level.medium");
  },
  get strong() {
    return t("voice.settings.level.strong");
  },
};

/** The cleanup: what it does, or that it is off. */
export const cleanupSaid = (enabled: boolean) => (enabled ? t("voice.settings.cleanup.on") : t("voice.settings.cleanup.off"));

/** What Return does with a text the cleanup changed. */
export const afterSendSaid = (afterSend: "review" | "send") =>
  afterSend === "send" ? t("voice.settings.afterSend.send") : t("voice.settings.afterSend.review");

/** Who cleans (voiceState.ts `cleanerState`, in the page's words): the one chosen, or the fastest available, with what it costs. */
export function cleanerSaid(provider: string | undefined, engines: DictationEngines | null): { say: string; warn: boolean } {
  const cleaners = engines?.cleanup ?? [];
  const chosen = provider ? cleaners.find((c) => c.engine === provider) : undefined;
  if (chosen) return chosen.available ? { say: said(chosen.note) ?? "", warn: false } : { say: said(chosen.reason) ?? t("voice.core.notAvailableOnMac"), warn: true };
  const fastest = engines?.defaultCleanup;
  if (fastest) {
    const name = CLEANER_NAMES[fastest] ?? fastest;
    const note = said(cleaners.find((c) => c.engine === fastest)?.note) ?? "";
    return { say: note ? t("voice.settings.cleaner.fastest", { name, note }) : t("voice.settings.cleaner.fastestPlain", { name }), warn: false };
  }
  if (engines) return { say: t("voice.settings.cleaner.none"), warn: true };
  return { say: t("voice.settings.cleaner.checking"), warn: false };
}

/** «Suggerisci Immediato», and whether «Ho capito» put it away. */
export function effortSaid(on: boolean, dismissed: boolean) {
  if (!on) return t("voice.settings.effort.off");
  if (dismissed) return t("voice.settings.effort.dismissed");
  return t("voice.settings.effort.on");
}

/** The Pill over every app. */
export const pillSaid = (on: boolean) => (on ? t("voice.settings.pill.on") : t("voice.settings.pill.off"));
