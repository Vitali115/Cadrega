import { z } from "zod";
import { providerInstanceSchema } from "./accounts";

/**
 * Who turns a dictation into text (the composer's microphone). Every engine
 * uses a login the person already has on this Mac, never a key of Cadrega's:
 *
 * - codex: ChatGPT's transcription through the Codex login (the only one until
 *   15 November 2026);
 * - claude: Claude Code's dictation stream, with the Claude.ai login;
 * - grok: xAI's speech-to-text, with the Grok login;
 * - meta: Muse Code's own `voice transcribe`;
 * - gemini: through the Antigravity (Google) login, where that login allows it.
 *
 * What was proved for each, and how: research_notes/voice-dictation-provider-check-2026-10-23.md.
 */
export const DICTATION_ENGINES = ["codex", "claude", "grok", "meta", "gemini"] as const;
export type DictationEngine = (typeof DICTATION_ENGINES)[number];
export const dictationEngineSchema = z.enum(DICTATION_ENGINES);

/**
 * Who speaks with the person in a voice chat. codex: the realtime voice of the
 * Codex thread itself (docs/voice.md). grok and gemini: a realtime voice of
 * their own (xAI's, with the Grok login; Gemini Live, where the Antigravity
 * login allows it) that stands in front of the chat's own agent, whatever its
 * provider: what the person asks for is handed to that agent as its turn, and
 * its answer is spoken back.
 */
export const REALTIME_ENGINES = ["codex", "grok", "gemini"] as const;
export type RealtimeEngine = (typeof REALTIME_ENGINES)[number];
export const realtimeEngineSchema = z.enum(REALTIME_ENGINES);

/**
 * The dictation «pulita», as Wispr Flow does it, but only by deleting: no word is
 * added, changed, moved or translated (docs/voice.md › Dettatura). Each level
 * deletes more: light (Leggero): fillers and hesitations; medium (Medio): also
 * what the person corrected while speaking; strong (Forte): also words said twice
 * in a row.
 */
export const DICTATION_CLEANUP_LEVELS = ["light", "medium", "strong"] as const;
export type DictationCleanupLevel = (typeof DICTATION_CLEANUP_LEVELS)[number];

export const voiceSpeedSchema = z.number().min(0.5).max(2);
export const voiceLanguageSchema = z.enum(["auto", "it", "en", "es", "fr", "de", "pt"]);

/** Settings → Voice → Dettatura. */
export const dictationSettingsSchema = z.object({
  engine: dictationEngineSchema.default("codex"),
  /** One of that engine's provider's accounts, when it has more than one; none: its default. */
  account: providerInstanceSchema.optional(),
  /** The language spoken; "auto" lets the engine tell. */
  language: voiceLanguageSchema.default("auto"),
  cleanup: z
    .object({
      enabled: z.boolean().default(false),
      level: z.enum(DICTATION_CLEANUP_LEVELS).default("medium"),
      /** Who rewrites: a provider (and model) the person is signed in to. Omitted: the fastest one available. */
      provider: z.string().max(40).optional(),
      model: z.string().max(160).optional(),
      /**
       * A dictation ended with Send whose text the cleanup changed: "review" (the
       * default, decision A) lands it in the composer with «Originale», unsent;
       * "send" sends the cleaned text at once, exactly once. The owner chooses
       * (15 November 2026). A refused, late or unchanged cleanup, or a dictation
       * not ended with Send, behaves the same in both.
       */
      afterSend: z.enum(["review", "send"]).default("review"),
    })
    .default({ enabled: false, level: "medium", afterSend: "review" }),
});
export type DictationSettings = z.infer<typeof dictationSettingsSchema>;

/**
 * The voice's orb (renderer `voice/orb.ts`): each kind is a shader of its own, not
 * the same one recoloured. mist: wind-blown watercolour clouds (the first one,
 * Codex's voices' own); silk: glossy folds that sway; aurora: curtains of light
 * over a night sky; halo: a light inside a frosted sphere with a lit rim; opal:
 * iridescent colours turning slowly around the middle.
 */
export const ORB_TYPES = ["mist", "silk", "aurora", "halo", "opal"] as const;
export type OrbType = (typeof ORB_TYPES)[number];
/** The orb's colours, each three tones (renderer `voice/looks.ts`). */
export const ORB_PALETTES = [
  "sky",
  "ice",
  "indigo",
  "violet",
  "dusk",
  "rose",
  "coral",
  "ember",
  "amber",
  "lagoon",
  "sage",
  "pine",
  "graphite",
  "pearl",
] as const;
export type OrbPalette = (typeof ORB_PALETTES)[number];
/**
 * What the person chose for one voice's orb. Each part left out is «Automatic»:
 * the voice's own. A kind or colour this version does not know (written by a
 * newer one) reads as Automatic instead of failing the whole settings file.
 */
export const orbLookSchema = z.object({
  type: z.enum(ORB_TYPES).optional().catch(undefined),
  palette: z.enum(ORB_PALETTES).optional().catch(undefined),
});
export type OrbLookChoice = z.infer<typeof orbLookSchema>;

/** Settings → Voice → Modalità voce. */
export const realtimeSettingsSchema = z.object({
  engine: realtimeEngineSchema.default("codex"),
  speed: voiceSpeedSchema.default(1),
  language: voiceLanguageSchema.default("auto"),
  /** One of that engine's provider's accounts, when it has more than one; none: its default. */
  account: providerInstanceSchema.optional(),
  /**
   * Each engine's own voice, by engine name. Codex's stays in `VoiceSettings.voice`,
   * as it was saved before; Grok's and Gemini's are the ids their services list.
   */
  voices: z.record(z.string().max(40), z.string().max(80)).default({}),
  /**
   * The orb the person chose, by engine name and then voice id (added 15 November
   * 2026). A voice not here, or a part left out, has its own look: «Automatic».
   */
  looks: z.record(z.string().max(40), z.record(z.string().max(80), orbLookSchema)).default({}).catch({}),
});
export type RealtimeSettings = z.infer<typeof realtimeSettingsSchema>;

/**
 * Whether an engine can work here now, and why not: in words the person can act
 * on («Accedi a Grok in Impostazioni › Provider», «Muse Code non è installato»).
 */
export interface VoiceEngineStatus {
  engine: string;
  available: boolean;
  reason?: string;
  /** Its provider's accounts the person can choose from, when more than one. */
  accounts?: Array<{ id: string; name: string }>;
  /** For the cleanup: the models that can rewrite. For a realtime engine: its voices. */
  models?: Array<{ id: string; label: string }>;
  voices?: Array<{ id: string; label: string; description?: string; gender?: "f" | "m" }>;
  capabilities?: { frontAgent: boolean; liveVoiceSwitch: boolean; speed: boolean; videoFrames: boolean };
  /** Said once beside it: what it costs, what is not public, what it cannot do. */
  note?: string;
}

/**
 * Who writes a chat's title (docs/sidebar.md, «Il titolo»), as the dictation's cleanup chooses
 * who rewrites: a generator of an account configured in Settings › Providers. Each part left out
 * is «Automatico»: the chat's own provider on its own account when it has a small model on a
 * subscription sign-in, else Claude Haiku, then Codex; never an API key, never Grok. A shape this
 * version does not read (a newer one's) reads as «Automatico».
 */
export const titleWriterSchema = z.object({
  /** A generator of `titles.engines`: claude, codex, grok, meta. */
  provider: z.string().max(40).optional(),
  /** One of its provider's accounts, when it has more than one; none: the first available. */
  account: z.string().max(100).optional(),
  model: z.string().max(160).optional(),
});
export type TitleWriterChoice = z.infer<typeof titleWriterSchema>;

/** The generators' names in the title's words (core titles.ts, Settings › Appearance). */
export const TITLE_WRITER_NAMES: Record<string, string> = { claude: "Claude Haiku", codex: "Codex", grok: "Grok", meta: "Meta (Muse Code)" };
/** A chosen account that is no longer in Settings › Providers: the core's refusal and the page say it alike. */
export const TITLE_ACCOUNT_GONE = "l'account non c'è più in Impostazioni › Provider.";
/** Why the generator the person chose cannot write titles now: one sentence, the same in the core and the page. */
export function titleWriterUnavailable(who: string, why?: string) {
  return `${who}, scelto per scrivere i titoli, non è disponibile${why ? `: ${why}` : "."}`;
}

/** The generators that can write a chat's title, each with whether it works here and how it bills. */
export interface TitleEngines {
  /** `modelsByAccount`: each account's own models (Claude, Codex), so a page offers only those of the account chosen. */
  generators: Array<VoiceEngineStatus & { modelsByAccount?: Record<string, Array<{ id: string; label: string }>> }>;
}

export const voiceEngineCommands = [
  /** The dictation engines and the cleanup's, each with whether it works here and why not. */
  z.object({ method: z.literal("dictation.engines") }),
  /** The realtime voice engines, each with whether it works here, why not, and its voices. */
  z.object({ method: z.literal("voice.engines") }),
  /** Who can write a chat's title (`TitleEngines`): the generators of the accounts in Settings › Providers. */
  z.object({ method: z.literal("titles.engines") }),
] as const;
