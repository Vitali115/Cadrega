import { botProfileSchema, botProfilePatchSchema, type BotProfile } from "./bots";
import type { BotGroup, BotInboxEntry, BotPreview, BotPulse } from "./bot-messages";
import { routineActionSchema, type Routine } from "./routines";
import type { ConversationWork, TurnPlan } from "./turn-plan";
import { CADREGA_DARK_PRO, DEFAULT_THEMES, chromeThemeSchema, glassSchema, languagePreferenceSchema, uiFontSchema } from "./look";
export {
  botProfileSchema,
  botVoiceSchema,
  botInstructions,
  botTurnInstructions,
  botShape,
  botColor,
  defaultBotLook,
  BOT_SHAPES,
  BOT_PICKER_SHAPES,
  BOT_COLORS,
  type BotProfile,
  type BotShape,
  type BotColor,
} from "./bots";
export * from "./bot-messages";
export * from "./routines";
export * from "./turn-plan";
export * from "./projects";
export * from "./diff-stats";
import { z } from "zod";
import { accountCommands, providerInstanceSchema, providerSchema, sameInstance, selectionSchema, type ProviderAccount } from "./accounts";
export * from "./accounts";
import { terminalCommands } from "./terminal";
export * from "./terminal";
import { reviewCommands, type WorkspaceChangedPush } from "./review";
export * from "./review";
import { usageCommands, type UsagePush, type UsageSnapshot } from "./usage";
export * from "./usage";
import { pullRequestCommands, type PullRequestMap, type PullRequestsPush } from "./pull-requests";
export * from "./pull-requests";
import { deviceCommands, type DevicePush } from "./devices";
export * from "./devices";
import { imagineCommands, type ImaginePush } from "./imagine";
export * from "./imagine";
import { spazioCommands, type SpazioPush } from "./spazio";
export * from "./spazio";
export * from "./read-capability";
export * from "./catalog";
import type { CatalogProjects } from "./catalog";
import type { BrowserPush } from "./browser-door";
import {
  browserAccessRequestSchema,
  browserBackRequestSchema,
  browserClipboardRequestSchema,
  browserCloseRequestSchema,
  browserForwardRequestSchema,
  browserNavigateRequestSchema,
  browserOpenServerRequestSchema,
  browserPasteRequestSchema,
  browserReleaseRequestSchema,
  browserReloadRequestSchema,
  browserStateRequestSchema,
  browserTakeRequestSchema,
} from "./browser-door";
export * from "./folders";
export * from "./browser-remote";
export * from "./browser-door";
export * from "./peer";
import { agentStopSubjectSchema, childStopSubjectSchema, stopTargetSchema, type ChatLaunch, type ReadState } from "./continuity";
export * from "./continuity";
import { attachedChatsSchema, chatReferenceSchema, MAX_CHAT_ATTACHMENTS, REMOTE_CHAT_TOKEN_MAX } from "./chat-references";
export * from "./chat-references";
import { artifactReferenceSchema, attachedArtifactsSchema, type ArtifactReference } from "./artifact-references";
export * from "./artifact-references";
import type { ArtifactsPush } from "./artifact-pins";
export * from "./artifact-pins";
import { BOT_PROVIDERS, botRevisionSchema, type BotCreateRecord } from "./bot-door";
export * from "./bot-door";
export * from "./peer-history";
/** What chooses which page a board's or widget's URL serves (read-capability.ts SELECTORS): its revision (a sha256; none: the current one), and the bridge to its frame's host. */
export interface AssetSelectors {
  hash?: string;
  bridge?: boolean;
}
export * from "./shell";
import { styleCommands, type StylePush } from "./styles";
export * from "./styles";
export * from "./look";
import type { MachineKind } from "./machine";
export { MACHINE_KINDS, type MachineKind } from "./machine";
import { walletCommands, type WalletPush } from "./wallet";
export * from "./wallet";
import { appCommands, type AppPush } from "./apps";
export * from "./apps";
import { importCommands, type ImportSourceId } from "./import";
import { widgetCommands } from "./widgets";
export * from "./widgets";
export * from "./notifications";
export * from "./voice-engines";
export * from "./dictation";
import type { DictationCleanup, DictationRequestOptions, DictationTranscript } from "./dictation";
import { dictationSettingsSchema, realtimeSettingsSchema, titleWriterSchema, voiceEngineCommands } from "./voice-engines";
export * from "./voice-realtime";
export * from "./voice-calls";
export * from "./mobile";
import { mobileCommands, type MobileNotice } from "./mobile";
import { voiceCallCommands, type VoiceCallPush } from "./voice-calls";
import { voiceRealtimeEventSchema, type VoiceNotePush, type VoiceOfferPush } from "./voice-realtime";
export * from "./import";
import { workspaceOpSchema, type WorkspaceDoc } from "./workspace-state";
export * from "./workspace-state";
import { sidebarOpSchema, type SidebarState } from "./sidebar-state";
export * from "./sidebar-state";
import type { ChatReference, ItemDetail, ItemPart, PartEvent } from "./activity";
import { semanticSettingsSchema } from "./semantic";
export * from "./semantic";
export * from "./activity";
export * from "./visual";
export * from "./failure";
export * from "./workspace-diff";
export * from "./canvas";
export * from "./canvas-coordination";
import { canvasContextSchema } from "./canvas-coordination";
import { canvasCheckSchema } from "./canvas-tools";
export * from "./fork";
export * from "./orchestra";
/** Delivery 4: work entrusted to another Computer (the delegation, the job, the agent's tool). */
export * from "./delegation";
import { delegationStopSubjectSchema, type Delegation, type DelegationChangedPush, type JobOriginMark, type JobRecord } from "./delegation";
import type { WorkspaceDiff } from "./workspace-diff";
import { canvasUiSchema, type CanvasPush } from "./canvas";
import type { ForkMode, ForkOperation } from "./fork";
import { notificationGroupSchema, limitCycleSchema, notificationSettingsPatchSchema } from "./notifications";
import { orchestraSettingsPatchSchema, orchestraSettingsSchema, type ChatPresence, type OrchestraAsk, type OrchestraForked, type OrchestraHeld, type OrchestraTreeState, type OrchestraLink, type OrchestraOrigin, type OrchestraScore } from "./orchestra";
import type { AccountNeeds, TurnFailure } from "./failure";
import { antigravityCommands } from "./antigravity";
import { appUpdateCommands, type AppUpdatePush } from "./app-update";
export * from "./app-update";
import { providerVersionCommands, type ProviderVersionsPush } from "./provider-versions";
export * from "./antigravity";
export * from "./provider-versions";
import { onboardingCommands } from "./onboarding";
export * from "./onboarding";
export * from "./context";
export * from "./questions";
export * from "./permissions";
import type {
  PermissionMode,
  PermissionPreferences,
  PermissionOption,
} from "./permissions";
import type { Question, Answers } from "./questions";
import type { ContextObservation, ContextView } from "./context";

export const turnModeSchema = z.enum(["plan", "goal"]);
export type TurnMode = z.infer<typeof turnModeSchema>;
export const conversationGoalStatusSchema = z.enum(["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"]);
export type ConversationGoalStatus = z.infer<typeof conversationGoalStatusSchema>;
/** Wall timestamps are milliseconds. timeUsedSeconds excludes pauses through updatedAt. */
export const conversationGoalSchema = z.object({
  objective: z.string(),
  status: conversationGoalStatusSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  timeUsedSeconds: z.number().nonnegative(),
  tokensUsed: z.number().nonnegative().optional(),
  tokenBudget: z.number().nonnegative().nullable().optional(),
  native: z.boolean().optional(),
});
export type ConversationGoal = z.infer<typeof conversationGoalSchema>;
const turnModes = z.array(turnModeSchema).max(4).optional();
export const slashCommandKindSchema = z.enum(["mode", "native", "skill"]);
export type SlashCommandKind = z.infer<typeof slashCommandKindSchema>;
export const slashCommandSchema = z.object({
  id: z.string().max(128),
  command: z.string().min(1).max(128),
  title: z.string().max(128),
  description: z.string().max(400),
  kind: slashCommandKindSchema,
  mode: turnModeSchema.optional(),
  provider: z.string().max(64).optional(),
  source: z.enum(["cadrega", "cli", "project", "user"]).optional(),
  native: z.boolean().optional(),
});
export type SlashCommand = z.infer<typeof slashCommandSchema>;
export const composerCommandsSchema = z.object({
  provider: z.string().max(64),
  commands: z.array(slashCommandSchema),
});
export type ComposerCommands = z.infer<typeof composerCommandsSchema>;

export const permissionModeSchema = z.enum([
  "ask",
  "auto",
  "acceptEdits",
  "fullAccess",
]);
export const permissionPreferencesSchema = z.object({
  codex: z.enum(["ask", "auto", "fullAccess"]).optional(),
  claude: permissionModeSchema.optional(),
  grok: permissionModeSchema.optional(),
  meta: z.enum(["ask", "fullAccess"]).optional(),
  antigravity: z.enum(["ask", "acceptEdits", "fullAccess"]).optional(),
  opencode: z.enum(["ask", "acceptEdits", "fullAccess"]).optional(),
  /** Mistral Vibe's policies: ask, accept-edits, auto-approve (permissions.ts). */
  mistral: z.enum(["ask", "acceptEdits", "fullAccess"]).optional(),
  demo: z.literal("ask").optional(),
});
export type Provider = z.infer<typeof providerSchema>;
/**
 * Smart Continuity: what the session bridge gave a native session that had not seen some turns of
 * its chat (core/src/session-bridge.ts, docs/cronologia.md). Written once, on the turn's «Modello»
 * notice (updated in place) or on a «Continuità» notice of its own; never a journal event of its own.
 * Counts and positions only: the bridge's text is the model's alone and is never stored.
 */
export interface BridgeReceipt {
  mode: "short_bridge" | "long_index" | "history_off";
  /** Turns the native session had not seen. */
  missed: number;
  fromOrdinal: number;
  toOrdinal: number;
  /** What the native session had seen: its binding's `lastTurnEndSeq` (0 for a fresh or lost one). */
  afterSeq: number;
  /** The last missed turn's `endSeq`. */
  throughSeq: number;
  /** The providers of the missed turns, the most frequent first. */
  providers: Provider[];
  /** Code points given to the model. */
  chars: number;
  truncated: boolean;
  /** Replacements made by the secrets mask. */
  masked: number;
  /** The native session could not be resumed, and why (`sessionLost`). */
  lost?: "frame_too_large" | "not_found";
}
declare module "./activity" {
  interface ItemDetail {
    /** Modes selected for the person's message. */
    modes?: TurnMode[];
    /** Only the final assistant reply of the turn that achieved the goal. */
    goalCompleted?: { elapsedSeconds: number };
    /** The session bridge this notice reports (Smart Continuity). Absent on every other item. */
    bridge?: BridgeReceipt;
  }
}
export const loadoutSchema = z.object({
  slots: z.array(selectionSchema.nullable()).length(5),
  defaultSlot: z.number().int().min(0).max(4),
});
export type Loadout = z.infer<typeof loadoutSchema>;
/** The three ways a chat's turns are drawn, from the least to the most open. */
export const transcriptViewSchema = z.enum(["compact", "reasoning", "detailed"]);
export type TranscriptView = z.infer<typeof transcriptViewSchema>;
/**
 * How alive the Panoramica keeps the side chats at work, as a game keeps its graphics
 * (docs/shell.md, "The side chats in the Panoramica"): how many of them stay alive at once
 * (`live`: each has a timeline of its own that follows its chat), how many times a second
 * each one that writes is drawn again (`rate`), and how many drawings a second all of them
 * may take together (`budget`), which is what it costs. A preset, or numbers of one's own.
 */
export const PANORAMICA_PRESETS = {
  /** No chat followed: each window is a picture, taken again four times a second in all. */
  still: { live: 0, rate: 1, budget: 4 },
  light: { live: 4, rate: 5, budget: 16 },
  balanced: { live: 8, rate: 10, budget: 40 },
  fluid: { live: 12, rate: 20, budget: 80 },
  max: { live: 16, rate: 30, budget: 120 },
} as const;
export type PanoramicaPreset = keyof typeof PANORAMICA_PRESETS;
export const panoramicaSchema = z.object({
  /** The preset it started from ("custom" once a number is changed by hand). */
  preset: z.enum(["still", "light", "balanced", "fluid", "max", "custom"]).default("max"),
  live: z.number().int().min(0).max(16).default(PANORAMICA_PRESETS.max.live),
  rate: z.number().int().min(1).max(30).default(PANORAMICA_PRESETS.max.rate),
  budget: z.number().int().min(4).max(120).default(PANORAMICA_PRESETS.max.budget),
});
export type PanoramicaQuality = z.infer<typeof panoramicaSchema>;
/**
 * What a quality gives and costs with `chats` side chats writing at once: how many stay alive
 * and how often each is drawn again, how many are left to the camera (a picture a second
 * each, four a second in all), and about how much of one core the shell spends on them.
 * Measured on the release shell (2026-11-13, scripts/shell/orchestra-pano-bench.mjs, ten
 * chats writing and three): 4% of a core while any chat writes in the open Panoramica
 * (their words coming in, the frames), 0.23% for each drawing a second of a followed chat,
 * 1% for each picture a second by the camera. Ten chats: still 7%, light 13%, balanced 16%,
 * fluid 22%, max 31%; three: light 8%, balanced 11%, max 22%. At rest, whatever the
 * quality, nothing.
 */
export function panoramicaLoad(quality: Pick<PanoramicaQuality, "live" | "rate" | "budget">, chats: number) {
  const alive = Math.max(0, Math.min(chats, quality.live));
  const drawings = Math.min(quality.budget, alive * quality.rate);
  const others = Math.max(0, chats - alive);
  const camera = Math.min(4, others);
  return {
    alive,
    /** Drawings a second of each chat alive. */
    each: alive ? drawings / alive : 0,
    others,
    /** Pictures a second of each chat left to the camera. */
    eachOther: others ? camera / others : 0,
    drawings: drawings + camera,
    /** Of one core, in hundredths. */
    core: chats > 0 ? 4 + drawings * 0.23 + camera : 0,
  };
}
/** Where a turn's plan shows (`Appearance.planPlacement`). */
export const planPlacementSchema = z.enum(["chat", "panel"]);
export type PlanPlacement = z.infer<typeof planPlacementSchema>;
export const appearanceSchema = z.object({
  language: languagePreferenceSchema.optional().catch(undefined),
  theme: z.enum(["system", "light", "dark"]).default("dark"),
  sidebar: glassSchema.default({ enabled: false, intensity: 40 }),
  center: glassSchema.default({ enabled: false, intensity: 40 }),
  panels: glassSchema.default({ enabled: false, intensity: 40 }),
  /** Menus, popovers and dialogs: a tint over the blurred app beneath them.
   * Unlike the regions above it needs no translucent window. */
  menus: glassSchema.default({ enabled: true, intensity: 50 }),
  font: uiFontSchema.default("inter"),
  themes: z
    .object({
      dark: chromeThemeSchema.default(CADREGA_DARK_PRO),
      light: chromeThemeSchema.default(DEFAULT_THEMES.light),
    })
    .default(DEFAULT_THEMES),
  /** Leading glyphs on timeline rows. Off is the text-first default. */
  timelineIcons: z.boolean().default(false),
  /** A new chat's title written by a small model at its first message (docs/sidebar.md, «Il titolo»); absent = on. */
  autoTitles: z.boolean().optional(),
  /** Who writes those titles and «Rigenera titolo»'s (voice-engines.ts `titleWriterSchema`); absent: «Automatico». */
  titleWriter: titleWriterSchema.optional().catch(undefined),
  /** The canvas tools: the marker-and-notes toolbar, or the plain icons. */
  canvasToolbar: z.enum(["fancy", "simple"]).default("fancy"),
  /** ⌘ pressed twice opens the Panoramica, and once closes it (docs/moveset.md). */
  doubleCommand: z.boolean().default(true),
  /** What two fingers sideways walk in the native shell (docs/shell.md, "The moveset's
   * order"): every chat the sidebar lists, in its order (in Projects, project by project),
   * or only the active ones, as before. */
  movesetWalk: z.enum(["sidebar", "active"]).default("sidebar"),
  /** How alive the Panoramica keeps the side chats at work (Settings › Moveset). */
  panoramica: panoramicaSchema.default({ preset: "max", ...PANORAMICA_PRESETS.max }),
  /** How chats open (docs/transcript-view.md): the folded work log, the
   * work with its thinking in the open, or every activity's card open. */
  transcriptView: transcriptViewSchema.default("reasoning"),
  /** Chats whose view was picked from their own menu, newest last. */
  transcriptViews: z
    .record(z.string().max(100), transcriptViewSchema)
    .default({}),
  /** Where a turn's plan («Piano», docs/piano-di-turno.md) shows: in the chat, above the live
   * row (the default), or in the chat's Riepilogo. "panel" shows it there only while that chat's
   * Riepilogo is pinned open, else in the chat: a plan is never in both, never hidden. */
  planPlacement: planPlacementSchema.default("chat"),
  /** Providers as the picker and Settings list them, keyed by instance id:
   * their order, each account's colour preset, and hidden instances. */
  providers: z
    .object({
      order: z.array(z.string().max(100)).max(100).default([]),
      colors: z.record(z.string().max(100), z.string().max(40)).default({}),
      hidden: z.array(z.string().max(100)).max(100).default([]),
      /**
       * The sub-agents' marks in shades of their account's colour (Settings ›
       * Providers, added 17 November 2026): one switch for every account, off by
       * default, when the marks keep the colours their ids give them.
       */
      subagentTint: z.boolean().default(false),
    })
    .default({ order: [], colors: {}, hidden: [], subagentTint: false }),
});
export type Appearance = z.infer<typeof appearanceSchema>;
/** Bots settings, in the app's settings: what reaches the person's Bots from outside. */
export const botsSettingsSchema = z.object({
  /** Any chat may message the Bots, and a Bot may answer the chats that wrote to it. */
  chatMessages: z.boolean().default(false),
  /** Your messages in a Bot's own chat take its colour (Grok Bot's "Colore del Bot"). */
  botColor: z.boolean().default(true),
});
export type BotsSettings = z.infer<typeof botsSettingsSchema>;
/** What an agent's history CLI reaches beyond its own chat. */
export const historySettingsSchema = z.object({
  /** Off: agents are not told about the history CLI, and it refuses them. */
  enabled: z.boolean().default(true),
  /** Off: its own chat and the chats attached to its messages. */
  acrossChats: z.boolean().default(true),
  /** Keys and passwords come back masked in what an agent reads. */
  maskSecrets: z.boolean().default(true),
  /** Search by meaning, on this machine (semantic.ts). */
  semantic: semanticSettingsSchema.default(() => semanticSettingsSchema.parse({})),
});
export type HistorySettings = z.infer<typeof historySettingsSchema>;
export interface GitBranches {
  /** Non-empty porcelain status rows, when available. */
  dirtyFiles?: number;
  current: string;
  branches: string[];
}
/** The working tree against HEAD, untracked files included: the activity panel's branch row. */
export interface GitSummary {
  branch: string;
  additions: number;
  deletions: number;
  files: number;
  /** Some untracked files were too many or too large to count. */
  partial?: boolean;
  /** The branch's upstream as Git names it ("origin/main"), with the commits on each side as last fetched.
   * All three absent when the branch tracks none, when HEAD is detached, or when the upstream is gone. */
  upstream?: string;
  /** Commits on the branch not on its upstream. */
  ahead?: number;
  /** Commits on the upstream not on the branch. */
  behind?: number;
}
/** "File": the files of a chat's folder, relative to it. */
export interface FileList {
  root: string;
  /** Tracked and untracked files plus ignored entries (folders as "dir/"),
   * in tree order (`prepareFileTreeInput`). */
  files: string[];
  /** The ignored entries among `files`: folders are listed on demand. */
  ignored?: string[];
  /** False outside a Git repository (a bounded walk). */
  git?: boolean;
  truncated?: boolean;
}
export interface FileContent {
  path: string;
  size: number;
  binary: boolean;
  /** Null for a binary file. */
  text: string | null;
  truncated: boolean;
  /** "sha256:<hex>" of the bytes on disk, what a save must still find; null
   * when the file was not read whole. */
  version: string | null;
  eol: "lf" | "crlf" | "cr" | "mixed" | "none";
  /** Why the file cannot be edited here. */
  readOnly?: "large" | "binary" | "symlink" | "encoding" | "mixed-eol";
}
export type ModelSelection = z.infer<typeof selectionSchema>;
export interface ModelDescriptor extends ModelSelection {
  /** Other identifiers explicitly reported for this same native model. */
  aliases?: string[];
  resolvedModel?: string;
  accountName?: string;
  label: string;
  description: string;
  efforts: string[];
  fastTier?: string;
  isDefault: boolean;
  /** Listed under "other models" rather than in the provider's main list. */
  secondary?: boolean;
  /** Legacy metadata; current catalogs contain only runtime-reported models. */
  unverified?: boolean;
}
/** Resolve saved aliases within their original provider account only. */
/**
 * A value that names no one model for good: none, the provider's «default», or an alias
 * that moves by itself as the provider releases models («opus», «sonnet»). A real id has a
 * version in it. A chat saves the real id once it is known (docs/settings.md › «Modello della chat»).
 */
export function movingModel(model: string) {
  return !model || model === "default" || !/\d/.test(model.replace(/\[1m\]$/i, ""));
}
/** The same model whatever its spelling: a context suffix or a date stamp. */
export function canonicalModel(model: string) {
  return model.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
}
export function modelMatches(model: ModelDescriptor, selection: { provider: string; providerInstanceId?: string; model: string }) {
  return sameInstance(model, selection) && (selection.model
    ? model.model === selection.model || model.resolvedModel === selection.model || !!model.aliases?.includes(selection.model)
    : model.isDefault);
}
export interface ModelCatalog {
  /** Modes actually advertised by runtimes with dynamic permission capabilities. */
  permissionModes?: Partial<Record<Provider, PermissionMode[]>>;
  accounts?: ProviderAccount[];
  accountErrors?: Record<string, string>;
  voiceAccounts?: Record<string, boolean>;
  models: ModelDescriptor[];
  errors: Partial<Record<Provider, string>>;
  /** Codex is signed in with ChatGPT, whose session transcribes dictation. */
  voice?: boolean;
}
/** A file already on disk under the data directory, addressed by its ID. */
export const attachmentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(200),
  size: z.number().int().nonnegative(),
  type: z.string().max(100),
});
export type Attachment = z.infer<typeof attachmentSchema>;
/** Cadrega's own bounds, not a provider's: agents receive every file by path
 * and read it with their tools; only images are also inlined, and the core
 * adapts those to each provider (see providers/src/images.ts). */
export const MAX_ATTACHMENTS = 100;
export const MAX_ATTACHMENT_BYTES = 1024 * 1024 * 1024;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 4 * 1024 * 1024 * 1024;
/** The inline copy of an image a provider may not accept as uploaded. */
export const INLINE_IMAGE_MAX_EDGE = 2000;
/** 5 MB once base64-encoded, Claude's per-image bound. */
export const INLINE_IMAGE_MAX_BYTES = 3_750_000;
export const INLINE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;
/** "1 GB", "4 GB": for messages that name a limit. */
export const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${Math.round(bytes / 1024 ** 3)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;
/** A dictation clip: 24 kHz mono 16-bit WAV, 48,000 bytes per second. */
export const MAX_VOICE_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_SECONDS = 120;
/** Chats attached to one message: each is read by the agent on demand, none is injected (chat-references.ts). */
const attachedChats = attachedChatsSchema.optional();
/** Artefatti v3: artifacts attached to one message, as pointers the agent reads on demand (artifact-references.ts). */
const attachedArtifacts = attachedArtifactsSchema.optional();
/** A parked draft: its text and the attachments already on disk. */
export const stashEntrySchema = z.object({
  modes: turnModes,
  id: z.string().uuid(),
  text: z.string().max(100_000),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS),
  chats: z.array(chatReferenceSchema).max(MAX_CHAT_ATTACHMENTS).optional(),
  artifacts: attachedArtifacts,
  savedAt: z.number().int().nonnegative(),
  /** Where it was parked; it restores into whichever composer asks. */
  conversationId: z.string().max(64).nullable(),
});
export type StashEntry = z.infer<typeof stashEntrySchema>;
export const MAX_STASH_ENTRIES = 200;
/** The whole document travels in one command, whose body the core caps at
 * 256,000 characters: this is the stash's share of it, as serialized JSON. */
export const MAX_STASH_CHARS = 250_000;
export const stashSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().optional(),
  entries: z.array(stashEntrySchema).max(MAX_STASH_ENTRIES),
  archived: z
    .array(stashEntrySchema.extend({ archivedAt: z.number().int() }))
    .max(MAX_STASH_ENTRIES),
});
export type Stash = z.infer<typeof stashSchema>;
/** The voices Codex's realtime v3 accepts (thread/realtime/listVoices, 0.159). */
export const REALTIME_VOICES = ["juniper", "maple", "spruce", "ember", "vale", "breeze", "arbor", "sol", "cove"] as const;
export const realtimeVoiceSchema = z.enum(REALTIME_VOICES);
export type RealtimeVoice = z.infer<typeof realtimeVoiceSchema>;
export type VoicePhase = "starting" | "active" | "stopping";
/** Settings → Voice: how the realtime voice speaks and where it can be started. */
export const voiceSettingsSchema = z.object({
  voice: realtimeVoiceSchema.default("cove"),
  /** The language it answers in; "auto" follows the person. */
  language: z.enum(["auto", "it", "en", "es", "fr", "de", "pt"]).default("auto"),
  /** How it talks. */
  style: z.enum(["natural", "concise", "warm", "professional"]).default("natural"),
  /** The person's own words for its personality, added to the session's instructions. */
  instructions: z.string().max(4000).default(""),
  /** Suggest «Immediato» when the chat's effort slows the voice's answers. */
  effortNotice: z.boolean().default(true),
  /** «Ho capito» on that suggestion: it does not come back. */
  effortNoticeDismissed: z.boolean().default(false),
  /** The pill over every app: shown, and the shortcut that shows and hides it. */
  pill: z.boolean().default(false),
  pillShortcut: z.string().max(64).default("Alt+Shift+Space"),
  /** Starts a new voice chat from anywhere (empty: none). */
  voiceShortcut: z.string().max(64).default(""),
  /** Who transcribes a dictation, and whether it is cleaned up (voice-engines.ts). */
  dictation: dictationSettingsSchema.default({ engine: "codex", language: "auto", cleanup: { enabled: false, level: "medium", afterSend: "review" } }),
  /** Who speaks in a voice chat (voice-engines.ts). */
  realtime: realtimeSettingsSchema.prefault({}),
});
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
export type RunState =
  | "idle"
  | "running"
  | "approval"
  | "cancelling"
  | "completed"
  | "interrupted"
  | "failed";
/** A turn that ran on another model than the one its chat asked for (`Conversation.modelSwap`). */
export interface ModelSwap {
  turnId: string;
  /** The model id the chat asked for, and its name. */
  asked: string;
  askedName: string;
  /** The models that answered instead, and their names (same order). */
  got: string[];
  gotNames: string[];
}
/** «ha girato su Opus 5.5 invece di Fable 5.2»: the swap's words, the turn's notice and the island's. */
export function modelSwapWords(swap: Pick<ModelSwap, "askedName" | "gotNames">) {
  return `ha girato su ${swap.gotNames.join(", ")} invece di ${swap.askedName}`;
}
export interface Conversation {
  goal?: ConversationGoal | null;
  linkedVoiceChatId?: string;
  voiceLinkOf?: string;
  /** Source project for a managed worktree. The chat itself always works in cwd. */
  projectCwd?: string;
  providerInstanceId?: string;
  /** A projectless agent with its own persistent working directory. */
  bot?: BotProfile;
  /** A chat without a project (Recents): `cwd` is a folder the core made for it. */
  projectless?: boolean;
  /** Soft deletion retains journal, sessions and the working directory. */
  botDeletedAt?: number;
  /**
   * Delivery 4: the profile's revision, raised by every change of the profile or of a Bot's model
   * (`bot.update`); absent = 0. Read with the profile in the same record: a change made on another
   * revision is refused as `stale` (bot-door.ts).
   */
  botRevision?: number;
  /** Delivery 4: the creation this Bot came from (`bot.create` with `createId`): who asked, its id and subject, never changed. */
  botCreate?: BotCreateRecord;
  forkOperationId?: string;
  /**
   * A fork shows its source's rows through `cutoff` rather than a copy of them
   * (docs/forks.md). Set when the fork is made and never changed.
   */
  base?: { conversationId: string; cutoff: number };
  /**
   * A fork: the chat it was made from, which `base` may skip (a cut at an
   * inherited turn reads that turn's owner), and its family's first chat, the
   * one that is no fork. The sidebar's projects show a family under it. Set
   * when the fork is made; for older forks, read from their fork operation.
   */
  forkOf?: string;
  forkRoot?: string;
  id: string;
  title: string;
  /**
   * Whose the title is: `person`, set by `conversation.rename`; `model`, written by a model (at a
   * new chat's start, or by `conversation.retitle`). Absent: the first message's words, or a
   * title given at creation (an older chat, a Bot, a chat Orchestra started). A title written at
   * the start never replaces one that has a source (docs/sidebar.md, «Il titolo»).
   */
  titleSource?: "person" | "model";
  cwd: string;
  provider: Provider;
  model: string;
  effort?: string;
  fast?: boolean;
  /**
   * The model its provider refused for this chat («model not found», «not allowed»), until
   * the chat's model changes: the composer says it «non disponibile». Never a local guess.
   */
  modelRefused?: string;
  state: RunState;
  runId: string | null;
  updatedAt: number;
  /** First creation, independent of activity or renaming. Older journals recover it on read. */
  createdAt?: number;
  canSteer?: boolean;
  /** Active turn supports explicit human «Interrompi e invia» handoff (never stored across restarts). */
  canInterruptAndSend?: boolean;
  /** A realtime voice session is on in this chat (never stored across restarts). */
  voice?: VoicePhase;
  /**
   * The last turn ran on another model than the chat asked (docs/notch.md): the turn, the model
   * asked and the ones that answered, with their names. Made where the turn's «Modello» notice
   * is made, and that notice's words come from it; the island reads it too. Replaced by every
   * turn that ends: absent when the last turn ran on what it asked.
   */
  modelSwap?: ModelSwap;
  /**
   * The outcome of the last `fork.create` run asked from this chat (docs/notch.md, «A fork's
   * outcome»): one record per run, made where the whole command settled (the history's copy and
   * Orchestra's finalisation), never before. Its own id (that run's), whether it succeeded, when,
   * the turn and the mode that request named, and the fork's own chat when there is one and it is
   * listed (its card, `ForkRecovery`, says the rest). The island says «Fork riuscito» and «Fork non
   * riuscito» from this alone. A chat's own: a fork made from it starts with none.
   */
  forkOutcome?: {
    id: string;
    ok: boolean;
    at: number;
    turnId: string;
    mode?: ForkMode;
    /** The fork made, when listed, and its title when the outcome was made: the notice needs nothing else. */
    fork?: string;
    forkTitle?: string;
    /** Where «Apri» goes (the fork, or else the chat that asked); absent when neither can be opened (in the Cestino). */
    open?: string;
  };
  runningProvider?: Provider;
  runningProviderInstanceId?: string;
  permissions?: PermissionPreferences;
  /** Set only after native initialization / control acknowledgement; never restored at boot. */
  runningPermissionMode?: PermissionMode;
  /** The last turn failed or was interrupted: it can continue; `failure` says why it stopped. */
  resume?: { turnId: string; provider: Provider; failure?: TurnFailure };
  /** A Bot's last message, for its sidebar row. */
  preview?: BotPreview;
  /**
   * When the person last read this conversation: a date kept for the pages that have not moved to
   * `outcome`/`seen` (wire 4); what is unread is `outcome > seen` (continuity.ts `readStateOf`).
   */
  readAt?: number;
  /** When its last turn ended: a date, for the dates and filters shown. */
  turnEndedAt?: number;
  /**
   * When the chat's last turn as the journal holds it began (the open one while `runId` is set, the
   * last that ended otherwise): the turn's own `startedAt`, so a restart of the core, a page that
   * reconnects and another Computer's catalog all read the same date. The sidebar's «4m 12s» in In
   * corso counts from it. A wait for the person inside the turn (a permission, a question) does not
   * move it: the turn goes on; a resumed or new turn is a turn of its own and starts its own count.
   * Derived when the record is published (bootstrap, pushes, the catalog), never stored, like
   * `lastTurnId`. Absent for a chat without a turn and from a core before it: the sidebar counts
   * from `updatedAt` then.
   */
  turnStartedAt?: number;
  /**
   * Wire 4, «letta» (continuity.ts `ReadState`): the chat's readable outcomes, counted by its core in
   * the transaction that makes each one durable, and the outcome the person was last shown. Unread is
   * `outcome > seen`. Absent on a record written before wire 4: `readStateOf` reads it.
   */
  outcome?: number;
  seen?: number;
  /**
   * The turn whose work goes on in the chat's session after it ended (agents still running), set only
   * while that work is provably that turn's alone: what a Stop of the residual work names
   * (`run.cancel` with `{ kind: "background", turnId }`). Absent: no such Stop is armed.
   */
  backgroundTurnId?: string;
  /**
   * Wire 4: the id of the chat's last turn as the journal holds it (the active one, or the last
   * that ended). Derived when the record is published (bootstrap, pushes), never stored: the chat's
   * stored record has none. Absent for a chat without a turn. What «Ferma le chat avviate» names
   * (`orchestra.stopStarted`'s `turnId`).
   */
  lastTurnId?: string;
  /**
   * The performance session (26 Nov): the chat's open turn is SILENT, nothing of its run heard for
   * the engine's `SILENT_AFTER` (packages/core/src/silence.ts): what draws it at work (glyph,
   * shimmer, dots, marks) rests, still, and its elapsed times go on counting. Present only while
   * it holds and only beside a `runId`; the core pushes the record once when it begins and once
   * when it ends (the run's next event, or its end). Live state, derived when the record is
   * published (bootstrap, pushes), never stored: the chat's stored record has none, and after a
   * core's restart an open turn becomes silent again on its own. A beat that only re-times a
   * running tool or agent is no news; a chat that waits for the person may be silent too.
   * Absent from an older Computer: drawn at work, as before.
   */
  silent?: true;
  /**
   * The recoverable creation this chat came from (`conversation.create` with `launchId`): its id,
   * unique among this Computer's chats, and the subject it was made with, never changed. A fork has
   * none of its source's.
   */
  launch?: ChatLaunch;
  /** Bot messages waiting for the running turn to end. */
  inbox?: BotInboxEntry[];
  /**
   * Routine (docs/routine.md): what this chat or Bot runs by itself when a trigger fires, with each
   * routine's recent runs and revisions. Only this Computer's core writes them (routines.ts).
   */
  routines?: Routine[];
  /**
   * The turn plan (docs/piano-di-turno.md): the steps of the chat's last run as the agent keeps
   * them, written by the core alone after each accepted update (the agent's `update_plan` or the
   * provider's own plan), `ended` once that run ended. A new run of the chat starts with none.
   * What the Activity panel's «Piano» draws; the timeline draws the same list from the run's plan item.
   */
  plan?: TurnPlan;
  /**
   * Durable multi-turn objectives (`set_goals` on `cadrega_turn`): survives turns, Orchestra
   * delegation, and provider/account switches. Written by the core alone.
   */
  work?: ConversationWork;
  /** Questions the agent can keep working without. Answered as ordinary messages. */
  deferredQuestions?: { id: string; runId: string; title: string; options?: string[] }[];
  /** Set on a group chat between Bots, which runs no model of its own. */
  group?: BotGroup;
  /** On a Bot: the chats that wrote to it, the only ones it may answer. */
  contacts?: string[];
  /** An agent started this chat: its starter, its place in the tree, how its turns end (docs/orchestra.md). */
  orchestra?: OrchestraLink;
  /**
   * Delivery 4, on an ASKING chat: the work it entrusted to other Computers (delegation.ts), each
   * written before anything was dialled; its core alone writes them. `delegationsRevision` grows
   * with every change (`delegation.list`'s `revision`).
   */
  delegations?: Delegation[];
  delegationsRevision?: number;
  /**
   * Delivery 4, on a JOB's root chat at the Computer that runs it: who asked, immutable
   * (delegation.ts `JobOriginMark`). Such a chat cannot entrust work to another Computer.
   */
  jobOrigin?: JobOriginMark;
  /** Delivery 4, on a job's root chat: its reports, sends and waiting words (delegation.ts `JobRecord`), its core's alone. */
  job?: JobRecord;
  /** Times its started chats' results woke this chat since the person last wrote here. */
  orchestraWakes?: number;
  /** The scores its agent wrote: tasks, what each needs, and how far each has got. */
  scores?: OrchestraScore[];
  /** The person stopped this chat: answers of its started chats wait for them to write again. */
  orchestraPaused?: boolean;
  /** Unread answers of started chats held back from automatic delivery (derived live, never stored). */
  orchestraHeld?: OrchestraHeld;
  /** Derived work of this root, using the same settlement rules as its Orchestra panel. */
  orchestraWork?: OrchestraTreeState["work"];
  /** On the first chat of a tree: chats the person allowed it past the setting (`orchestra.more`). */
  orchestraMore?: number;
  /**
   * On the first chat of a tree: its own budget in dollars, in place of the
   * setting's. Absent: the setting's applies. 0: this work has no budget, whatever
   * the setting says. Above 0: its budget. The person sets it (`orchestra.budget`),
   * or its agent when the person names one; an agent may set one where none is in
   * force or lower the one in force, never raise or remove it.
   */
  orchestraBudget?: number;
  /** On the first chat of a tree: dollars the person allowed it past its budget (`orchestra.more`). */
  orchestraBudgetMore?: number;
  /** On the first chat of a tree: its started chats have used their budget, and nothing was allowed since. */
  orchestraOver?: { at: number };
  /**
   * On the first chat of a tree: the chats of it that ask the person something
   * now (a question, a permission), the oldest first. Kept on the conversation
   * so that every place the person looks can show it: the sidebar's row, the
   * list of what waits for them, the panels.
   */
  orchestraAsks?: OrchestraAsk[];
  /** On the first chat of a tree: a start was refused because the tree is full, and nothing was allowed since. */
  orchestraFull?: { at: number };
  /** Another chat's agent started this one, and it is tied to it no longer (or never was). */
  orchestraWas?: OrchestraOrigin;
  /** A fork of a chat that had started chats: whether copies of them came along, or they stayed with the original. */
  orchestraForked?: OrchestraForked;
  /** Brought in from another app (docs/import.md): where from, and how far. */
  imported?: ImportedFrom;
}
/** Where an imported chat came from, kept on the chat (docs/import.md). */
export interface ImportedFrom {
  source: ImportSourceId;
  threadId: string;
  /** The source's home the thread lives in (for Codex, its CODEX_HOME). */
  home: string;
  /** When it was imported, and last brought up to date. */
  at: number;
  updatedAt: number;
  /** The folder the thread worked in, as the source recorded it. */
  folder: string | null;
  branch?: string;
  /** The source's last turn the chat holds, and how many it holds. */
  lastTurn: string | null;
  turns: number;
  /** `importing` until its whole history is written. */
  state: "importing" | "ready" | "failed";
  /** Why it stopped, in the import's own words; `errorDetail`, the technical message beside it. */
  error?: string;
  errorDetail?: string;
  /** A chat without a project: the folder Cadrega made for it, which the move into the project replaces. */
  placeholder?: string;
  /** When it moved into the project of its folder, once (never again after). */
  homed?: number;
  /** How its first native turn went: a fork of the thread, or the history, and why. */
  native?: { mode: "fork" | "history"; at: number; reason?: string; detail?: string; threadId?: string };
  /**
   * A source turn written in parts (docs/import.md, «Il journal»): saved with each
   * chunk, in the same transaction. `done` holds the (short) keys of the source
   * records already in the journal: what is written is known by identity, never by
   * position. A part closed while the thread was still at work (`provisional`), or
   * left by a failed import, is followed by part `part + 1` with the records it lacks.
   */
  partial?: { turn: string; part: number; done: string[]; marks?: string[]; from?: number; markFrom?: number; provisional?: boolean };
  /**
   * The thread changed in Codex so that records already imported are gone (a rewrite the
   * content cannot reconcile): the chat stays as it is and takes no more of the thread;
   * `import.thread` with `fresh` imports it again from scratch into a chat that replaces it.
   */
  changed?: boolean;
  /** Imported again from scratch: the chat that took this one's place (this one is archived). */
  replacedBy?: string;
  /**
   * Imported again from scratch in place of this chat. It takes that place only once it is
   * whole (that chat's `replacedBy` names it); until then, and for good if it never got
   * there, it stays archived and the thread's chat is the one it was to replace.
   */
  replaces?: string;
  /** How many times its thread was imported from scratch before it: its ids are of their own. */
  generation?: number;
  /** The thread took back (rolled back) turns this chat already holds: they stay here. */
  diverged?: { turns: number; at: number };
  /** What the import could not read, in plain words (an older shape it does not know). */
  missing?: string;
  /** Turns rebuilt from an older rollout's shapes (Codex before turns had a start and an end in the file). */
  legacy?: number;
}
export type ItemKind = "user" | "assistant" | "reasoning" | "tool" | "notice";
export interface Item extends ItemDetail {
  id: string;
  conversationId: string;
  runId: string;
  kind: ItemKind;
  title: string;
  text: string;
  status: "running" | "completed" | "failed" | "interrupted";
  provider: Provider;
  order: number;
  seq: number;
  length: number;
  attachments?: Attachment[];
  turnId?: string;
  native?: NativeReferences;
  parts?: ItemPart[];
}
export interface NativeReferences {
  sessionId?: string;
  threadId?: string;
  agentThreadId?: string;
  turnId?: string;
  itemId?: string;
  messageId?: string;
  /** Claude transcript UUID, distinct from its API message.id. */
  assistantMessageId?: string;
}
export interface EventContext {
  turnId: string;
  runId: string;
  sessionBindingId?: string;
  sessionGeneration?: number;
  /** The lane of the item this event concerns: an execution id, or "root". */
  scope?: string;
}
export interface EventMetadata {
  schemaVersion: 1 | 2;
  eventId: string;
  occurredAt: number;
  context?: EventContext;
}
export type TurnStatus =
  | "running"
  | "completed"
  | "failed"
  | "interrupted"
  | "unknown";
export interface Turn {
  id: string;
  conversationId: string;
  runId: string;
  selection: ModelSelection;
  /** Requested policy at admission; later native changes have separate receipts. */
  permissionMode?: PermissionMode;
  effectiveModel: string | null;
  workspace: string;
  providerInstanceId: string;
  sessionBindingId: string | null;
  sessionGeneration: number | null;
  status: TurnStatus;
  startedAt: number;
  endedAt: number | null;
  startSeq: number;
  endSeq: number | null;
  native: NativeReferences;
  /**
   * A cursor is usable for a future fork only after provider confirmation. A
   * failed turn keeps one only when the provider confirmed its own boundary.
   * `mistral-assistant`: Mistral Vibe's `messageId` of the turn's last assistant
   * message (`assistant-<uuid>`), the same live and on a `session/load` replay;
   * a fork finds there the user entry that opened the turn and passes that id
   * as `session/fork`'s `_meta.messageId` (Vibe keeps that whole turn).
   */
  checkpoint: { kind: "codex-turn" | "claude-assistant" | "grok-prompt" | "meta-turn" | "opencode-message" | "mistral-assistant" | "demo-turn"; id: string } | null;
  /** Why the turn failed, when the provider said so. */
  failure?: TurnFailure;
  legacy: boolean;
  phase?: "working" | "waiting_for_agents";
  phaseSeq?: number;
  resumedQuestion?: {
    id: string;
    answers: Answers;
    skipped?: string[];
    details?: string;
  };
  inputQueueId?: string;
}
export interface Session {
  bindingId: string;
  conversationId: string;
  provider: Provider;
  providerInstanceId: string;
  workspace: string;
  generation: number;
  nativeId: string;
  runtimeSignature: string | null;
  model: string | null;
  /** End of this session's last Cadrega turn; never evidence of history reads. */
  lastTurnEndSeq: number;
  legacy: boolean;
}
export interface HistoryAccess {
  runId: string;
  turnId: string;
  sessionBindingId: string;
}
export interface HistoryRead {
  /** The chat read, when it is not the one that read it. */
  chatId?: string;
  itemId: string;
  itemSeq: number;
  partId?: string;
  partRevision?: number;
  kind: "excerpt" | "content";
  /** Offsets and counts are Unicode code points, matching SQLite substr. */
  offset: number | null;
  count: number;
  length: number;
}
export type EventPayload =
  | { type: "workspace.diff"; conversationId: string; diff: WorkspaceDiff }
  | { type: "fork.updated"; conversationId: string; operation: ForkOperation }
  | { type: "outbox.updated"; conversationId: string; message: QueuedMessage }
  | {
      type: "question.opened";
      conversationId: string;
      checkpoint: QuestionCheckpoint;
    }
  | { type: "question.closed"; conversationId: string; requestId: string }
  | {
      type: "turn.phase";
      conversationId: string;
      turnId: string;
      phase: "working" | "waiting_for_agents";
    }
  | {
      type: "context.updated";
      conversationId: string;
      observation: ContextObservation;
    }
  | { type: "conversation"; conversation: Conversation }
  | { type: "item.start"; item: Omit<Item, "order" | "seq" | "length"> }
  | { type: "item.delta"; conversationId: string; itemId: string; text: string }
  | PartEvent
  | {
      type: "item.update";
      conversationId: string;
      itemId: string;
      patch: ItemDetail & { title?: string; native?: NativeReferences };
    }
  | {
      type: "item.complete";
      conversationId: string;
      itemId: string;
      status: Item["status"];
    }
  | {
      type: "session";
      conversationId: string;
      provider: Provider;
      nativeId: string;
      watermark: number;
      model?: string;
    }
  | {
      type: "turn.started";
      conversationId: string;
      turn: Omit<Turn, "startSeq" | "endSeq">;
    }
  | { type: "session.bound"; conversationId: string; session: Session }
  | {
      type: "turn.native";
      conversationId: string;
      turnId: string;
      native: NativeReferences;
      checkpoint?: NonNullable<Turn["checkpoint"]>;
    }
  | {
      type: "turn.completed";
      conversationId: string;
      turnId: string;
      status: "completed" | "failed" | "interrupted";
      endedAt: number;
      /** Why a failed turn failed, as the provider reported it. */
      failure?: TurnFailure;
      /**
       * A failed turn's own native boundary, confirmed by the provider at the
       * failure. Without it a failed turn keeps no checkpoint.
       */
      checkpoint?: NonNullable<Turn["checkpoint"]>;
    }
  | {
      type: "history.read";
      conversationId: string;
      access: HistoryAccess;
      action: string;
      reads: HistoryRead[];
      /** The query completed; transport delivery/model retention are not proven. */
      evidence: "query-result";
    };
/** Unstamped drafts are accepted in-process; the core stamps before queueing. */
export type Event = EventPayload & Partial<EventMetadata>;
export type JournalEvent = EventPayload & EventMetadata & { schemaVersion: 2 };
export type SavedEvent = Event & { seq: number };
export interface Approval {
  id: string;
  conversationId: string;
  runId: string;
  title: string;
  detail: string;
  native?: NativeReferences;
  questions?: Question[];
  recovery?: "new_turn";
  provider?: Provider;
  resource?: string;
  reason?: string;
  options?: PermissionOption[];
  /**
   * When the core opened it: since when the chat waits for the person («waiting for approval · 3m»
   * in the sidebar). Kept in a question's checkpoint, so a question recovered after a restart says
   * the moment it was asked. Absent from a core before it, and on a question checkpointed before
   * it: the sidebar counts from the chat's `updatedAt` then.
   */
  createdAt?: number;
}
export interface QuestionCheckpoint {
  approval: Approval;
  turnId: string;
  selection: ModelSelection;
  workspace: string;
  nativeSessionId: string;
}
export interface QueuedMessage {
  modes?: TurnMode[];
  id: string;
  conversationId: string;
  text: string;
  attachments: Attachment[];
  chats?: ChatReference[];
  /** Artefatti v3: the artifacts it attaches, as sent (artifact-references.ts). */
  artifacts?: ArtifactReference[];
  selection: ModelSelection;
  /** The message of the chat it answers (item id). */
  replyTo?: string;
  state: "queued" | "sending" | "uncertain" | "sent" | "removed";
  revision: number;
  /**
   * Wire 4: the revision of the row's last transition to «sending», the admission it carries; kept by
   * the `sent` or `uncertain` that followed it. What a Stop of that admission names
   * (`run.cancel` with `{ kind: "admission", queueId, sendingRevision }`).
   */
  sendingRevision?: number;
  updatedAt: number;
  runId?: string;
  delivery?: "provider" | "input_channel" | "new_turn";
  error?: string;
}
export type Push =
  | { type: "events"; events: SavedEvent[] }
  /** Images came to these chats (an item with media, an image attached), to every window:
   * a chat's item events reach only the windows that read it, and a page that shows its
   * images without reading it (the Media tab, the summary's strip) would never know. */
  | { type: "media"; conversationIds: string[] }
  | { type: "approvals"; approvals: Approval[] }
  /** Delivery 2: this Computer's projects as its catalog publishes them (catalog.ts `CatalogProjects`), for its own shell. */
  | { type: "projects"; projects: CatalogProjects }
  /** Delivery 3 (browser-door.ts): a page's state, the switch «Browser da altri Computer», a copy, a download. */
  | BrowserPush
  | {
      type: "executions";
      conversationId: string;
      executions: ExecutionSummary[];
    }
  | { type: "workspace.lease"; leaseId: string }
  | { type: "reset"; error?: string }
  /** What a Bot is doing, for every window's avatars; null when it rests. */
  | { type: "bot.pulse"; conversationId: string; pulse: BotPulse | null }
  /** Delivery 4: a chat's delegations changed: read `delegation.list` again past `revision`. */
  | { type: "notifications.settings.changed" }
  | DelegationChangedPush
  /** Only to windows holding a watch lease on that folder. */
  | WorkspaceChangedPush
  | CanvasPush
  /** Artefatti v3: the pinned widgets and media changed (artifact-pins.ts). */
  | ArtifactsPush
  /** Limits and tokens of every provider account, whenever they change. */
  | UsagePush
  /** The provider accounts changed: one added, renamed, turned on or off, signed in or out.
   * Each window reads `models.list` again (the colour each account wears, docs/settings.md).
   * `needs`: every account that needs the person now (the island's standing notice and its
   * Settings › Providers row read this one field); `only: "needs"` when nothing else changed,
   * so no window reads the catalog again for it. */
  | { type: "accounts"; needs?: AccountNeeds; only?: "needs" }
  /** Every chat's pull requests, whenever one of them changes. */
  | PullRequestsPush
  /** Dispositivo's settings or its open simulator changed. */
  | DevicePush
  /** A generation of the Immagini page started, advanced or finished. */
  | ImaginePush
  /** A page of Spazio changed, by the person or by an agent. */
  | SpazioPush
  /** A style changed or another came into use, by the person or by an agent. */
  | StylePush
  /** A Wallet connection changed: signed in, used up, added. */
  | WalletPush
  /** An app was turned on or off, installed or published. */
  | AppPush
  /** The tabs and panels changed; also the first message of every connection. */
  | WorkspacePush
  /** The sidebar's arrangement changed; also the first message of every connection. */
  | SidebarPush
  /** The appearance was saved. */
  | AppearancePush
  /** Something the voice in front of a chat's agent should know or say. */
  | VoiceCallPush
  | VoiceNotePush
  /** Words held back as a possible echo, offered to the person to send. */
  | VoiceOfferPush
  | MobileNotice
  /** The providers' commands as last checked: installed and latest versions. */
  | ProviderVersionsPush
  | AppUpdatePush;
/**
 * A document every page shows, whole, at its revision. Revisions only grow,
 * across restarts of the core too: a page keeps the newest it has seen and
 * ignores older ones. `clientId` is the page whose batch made this revision.
 */
export type WorkspacePush = { type: "workspace"; workspace: WorkspaceDoc; revision: number; clientId?: string };
export type SidebarPush = { type: "sidebar"; sidebar: SidebarState; revision: number; clientId?: string };
/** The appearance as saved, and the page that saved it. */
export type AppearancePush = { type: "appearance"; appearance: Appearance; clientId?: string };
export type ExecutionStatus =
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped"
  | "unobserved";
export interface ExecutionActivation {
  id: string;
  runId: string;
  /** The provider's id for the tool call that activated it, when known. */
  nativeItemId?: string;
  /** The instruction this activation received, bounded; shown as the lane's opening message. */
  prompt?: string;
  status: ExecutionStatus;
  startSeq: number;
  endSeq: number | null;
  startedAt: number | null;
  endedAt: number | null;
}
/** An agent or background job of a conversation: state and counts, never its transcript. */
export interface ExecutionSummary {
  id: string;
  conversationId: string;
  runId: string;
  kind: "agent" | "background-command" | "background-task";
  name: string;
  parentId: string | null;
  status: ExecutionStatus;
  resolution?: string;
  startSeq: number;
  endSeq: number | null;
  lastSeq: number;
  startedAt: number | null;
  endedAt: number | null;
  activations: ExecutionActivation[];
  items: number;
  tools: number;
  pending: number;
  lastTitle?: string;
  /** What the execution did last, in a few words: a command, files read or edited, a search. */
  lastActivity?: string;
  /** The provider's own progress line for the execution, when it sends one. */
  lastProgress?: string;
  /** The tokens it has used so far, when the provider says. */
  tokens?: number;
  /** A background process: its command line, bounded, and where it ran. */
  command?: string;
  cwd?: string;
  /** The tool that started a background process: "Bash", "Monitor". */
  tool?: string;
  /** The provider that runs it: its agent's mark follows. */
  provider?: Provider;
  /** Observed model reported by the provider for this agent execution, when known. */
  model?: string;
  /** Model requested in the agent tool call, when specified. */
  requestedModel?: string;
  /** Effort requested or reported for this agent execution, when known. */
  effort?: string;
  taskId?: string;
  taskType?: string;
  nativeThreadId?: string;
  background?: boolean;
  depth?: number;
  control?: { stop: "requested" | "accepted" | "failed"; at: number; error?: string };
  /**
   * The execution is a whole chat this chat's agent started: the chat and what
   * it is doing now. Its rows are that chat's own, never this one's.
   */
  chat?: ChatPresence;
}
export interface Page {
  diffs?: WorkspaceDiff[];
  context?: ContextView;
  items: Item[];
  before: number | null;
  /** Set only by a forward page: records newer than this one still exist. */
  after?: number | null;
  /** Durable clocks for exactly the runs represented by this bounded page. */
  turns?: Turn[];
  /** A run too long to read whole: the page holds only its part nearest the cursor. */
  cut?: string;
  /**
   * Wire 4, «letta»: the chat's committed pair (continuity.ts `ReadState`) as of this page's own
   * read, the page and the pair of one snapshot: every outcome the pair counts has its content in
   * the page or before it, so a window's first load never depends on the order of two streams. On
   * the chat's NEWEST page only (no `before`, no `after`, the whole chat or its root lane): an older
   * or a newer page, or another agent's lane, would carry ends it does not hold, and has none. None
   * either for a chat not yet committed, and from a core before wire 4.
   */
  state?: ReadState;
}
export const commandSchema = z.discriminatedUnion("method", [
  ...accountCommands,
  ...antigravityCommands,
  ...providerVersionCommands,
  ...onboardingCommands,
  ...appUpdateCommands,
  ...terminalCommands,
  ...reviewCommands,
  ...usageCommands,
  ...pullRequestCommands,
  ...imagineCommands,
  ...spazioCommands,
  ...styleCommands,
  ...walletCommands,
  ...appCommands,
  ...importCommands,
  ...widgetCommands,
  ...voiceEngineCommands,
  ...voiceCallCommands,
  ...mobileCommands,
  ...deviceCommands,
  /** Routine: the person's own gestures from the panel (sospendi, riprendi, esegui ora, elimina, annulla la modifica). */
  routineActionSchema.extend({ method: z.literal("routine.action") }),
  z.object({ method: z.literal("bot.delete"), conversationId: z.string() }),
  z.object({ method: z.literal("bot.restore"), conversationId: z.string() }),
  z.object({
    method: z.literal("bot.create"),
    /**
     * Delivery 4: the attempt's id (bot-door.ts): the same request asked again by the same asker
     * answers the same Bot, another one under the same id is refused. Required from afar.
     */
    createId: z.string().uuid().optional(),
    profile: botProfileSchema.default(() => botProfileSchema.parse({})),
    selection: selectionSchema.extend({
      provider: z.enum(BOT_PROVIDERS),
    }),
  }),
  /** A group's members, as its panel's Membri changes them: Bots join or leave. */
  z.object({
    method: z.literal("bot.group.members"),
    conversationId: z.string(),
    add: z.array(z.string()).default([]),
    remove: z.array(z.string()).default([]),
  }),
  z.object({
    method: z.literal("bot.update"),
    conversationId: z.string(),
    /** Delivery 4: the `botRevision` the change was made on; another is refused (`stale`). Required from afar. */
    expectedRevision: botRevisionSchema.optional(),
    patch: botProfilePatchSchema,
    selection: selectionSchema
      .extend({ provider: z.enum(BOT_PROVIDERS) })
      .optional(),
  }),
  z.object({
    method: z.literal("workspace.diff"),
    conversationId: z.string(),
    runId: z.string(),
  }),
  z.object({
    method: z.literal("fork.create"),
    conversationId: z.string(),
    turnId: z.string(),
    requestId: z.string().uuid(),
    mode: z.enum(["current", "worktree"]).optional(),
    /** The chats the forked chat started: copies come along, or they stay with the original. The setting (`forkChats`) when left out. */
    orchestra: z.enum(["copy", "leave"]).optional(),
  }),
  z.object({ method: z.literal("fork.get"), requestId: z.string().uuid() }),
  z.object({
    method: z.literal("permissions.configure"),
    conversationId: z.string(),
    provider: providerSchema,
    mode: permissionModeSchema,
  }),
  z.object({
    method: z.literal("queue.add"),
    modes: turnModes,
    id: z.string().uuid(),
    conversationId: z.string(),
    text: z.string().trim().max(100_000),
    attachments: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).default([]),
    chats: attachedChats,
    artifacts: attachedArtifacts,
    selection: selectionSchema,
    replyTo: z.string().uuid().optional(),
  }),
  z.object({
    method: z.literal("queue.edit"),
    modes: turnModes,
    /** Wire 4: the chat of the row; another chat's row, or none, is refused (`wrong_chat`). */
    conversationId: z.string(),
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    text: z.string().trim().max(100_000),
    attachments: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).default([]),
    chats: attachedChats,
    artifacts: attachedArtifacts,
    selection: selectionSchema,
  }),
  z.object({
    method: z.literal("queue.remove"),
    conversationId: z.string(),
    id: z.string().uuid(),
    revision: z.number().int().positive(),
  }),
  z.object({
    method: z.literal("queue.send"),
    /** Checked under the row's own order, before a row already sent is answered as it is. */
    conversationId: z.string(),
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    mode: z.enum(["steer", "next_turn", "interrupt_and_send"]),
    retryUncertain: z.boolean().default(false),
    expectedRunId: z.string().min(1).max(128).optional(),
  }),
  z.object({ method: z.literal("bootstrap") }),
  z.object({
    method: z.literal("composer.commands"),
    provider: z.string().min(1).max(64).optional(),
    cwd: z.string().min(1).max(4096).optional(),
    conversationId: z.string().min(1).max(128).optional(),
  }),
  z.object({
    method: z.literal("models.list"),
    refresh: z.boolean().optional(),
  }),
  z.object({ method: z.literal("loadout.get") }),
  z.object({ method: z.literal("loadout.save"), loadout: loadoutSchema }),
  /** The arrangement and its revision: `{ sidebar, revision }`. */
  z.object({ method: z.literal("sidebar.get") }),
  /** Changes to the arrangement, applied in order; answers `{ revision }`, and
   * every page hears the result as a `sidebar` push. `seq` numbers the page's
   * batches: one sent again (a timeout) is answered, not applied again. */
  z.object({
    method: z.literal("sidebar.apply"),
    ops: z.array(sidebarOpSchema).min(1).max(500),
    clientId: z.string().max(64).optional(),
    seq: z.number().int().nonnegative().optional(),
  }),
  z.object({ method: z.literal("voice.settings.get") }),
  z.object({ method: z.literal("voice.settings.save"), settings: voiceSettingsSchema }),
  z.object({ method: z.literal("bots.settings.get") }),
  z.object({ method: z.literal("bots.settings.save"), settings: botsSettingsSchema }),
  z.object({ method: z.literal("orchestra.settings.get") }),
  /** The whole settings, as an older page and the shell write them; one write at a time for the file. */
  z.object({ method: z.literal("orchestra.settings.save"), settings: orchestraSettingsSchema }),
  /** The settings and their revision (`orchestra.settings.get` answers the settings alone). */
  z.object({ method: z.literal("orchestra.settings.read") }),
  /** A change the person made, applied by the core to what the file holds; answers like `read`. */
  z.object({ method: z.literal("orchestra.settings.patch"), patch: orchestraSettingsPatchSchema }),
  /** Settings › Notifiche and their revision (packages/contracts/src/notifications.ts). */
  z.object({ method: z.literal("notifications.settle"), consumer: z.string().uuid(), token: z.string().uuid(), status: z.enum(["presented", "suppressed", "release"]) }),
  notificationGroupSchema.extend({ method: z.literal("notifications.group") }),
  z.object({ method: z.literal("notifications.limits") }),
  z.object({ method: z.literal("notifications.dismiss"), cycle: limitCycleSchema }),
  z.object({ method: z.literal("notifications.claim"), consumer: z.string().uuid(), suppressed: z.boolean().optional(), key: z.string().min(1).max(400), occurrence: z.string().min(1).max(400) }),
  z.object({ method: z.literal("notifications.settings.read") }),
  /** A change the person made to Settings › Notifiche, applied by the core to what the file holds; answers like `read`. */
  z.object({ method: z.literal("notifications.settings.patch"), patch: notificationSettingsPatchSchema }),
  /** The chats a chat's agent started, theirs under them, each with what it is doing. */
  z.object({ method: z.literal("orchestra.chats"), conversationId: z.string() }),
  /** A started chat becomes a row of the sidebar, or goes back under its starter. */
  z.object({ method: z.literal("orchestra.show"), conversationId: z.string(), shown: z.boolean() }),
  /** A started chat becomes the person's own: a row of the sidebar, told to its starter no more. */
  z.object({ method: z.literal("orchestra.detach"), conversationId: z.string() }),
  /** The person allows the tree this chat is of that many more chats. */
  z.object({
    method: z.literal("orchestra.more"),
    conversationId: z.string(),
    chats: z.number().int().min(1).max(500).optional(),
    /** Dollars more for the tree's budget. One of the two at least. */
    budget: z.number().positive().max(100000).optional(),
  }),
  /**
   * The person sets the budget of the tree this chat is of, in dollars, in
   * place of the setting's: 0 is no budget for this work, null takes its own
   * away and the setting's applies again. What they had allowed past the old one goes with it.
   */
  z.object({ method: z.literal("orchestra.budget"), conversationId: z.string(), budget: z.number().min(0).max(100000).nullable() }),
  /**
   * Stops a started chat and everything under it; on a starter, every chat it started (this Mac's
   * «Ferma tutte», local only). With `subject` (delivery 1): only the started chat named, as it was
   * drawn (continuity.ts `childStopSubjectSchema`), checked before any effect; answers
   * `childStopAnswerSchema`. The only form another Computer's window may send.
   */
  z.object({ method: z.literal("orchestra.stop"), conversationId: z.string(), subject: childStopSubjectSchema.optional() }),
  /**
   * Wire 4, «Ferma le chat avviate»: the chats this chat started, at every level, never the chat
   * itself nor a run of its own (`orchestra.stop` on a chat another agent started stops it too).
   * `turnId` is the chat's last turn as the control was drawn (`Conversation.lastTurnId`): admitted
   * only when the chat has no active run and its last turn is still that one; else refused (409,
   * `state`), and nothing is stopped or marked. Answers `{ stopped }`, the chats stopped.
   */
  z.object({ method: z.literal("orchestra.stopStarted"), conversationId: z.string(), turnId: z.string().min(1).max(128) }),
  /**
   * Manually delivers held unread answers from started chats to this chat, clearing pause and wake
   * exhaustion. Optional `turnId` makes the button idempotent against a chat that has already moved on.
   */
  z.object({
    method: z.literal("orchestra.deliver"),
    conversationId: z.string(),
    turnId: z.string().min(1).max(128).optional(),
  }),
  /** Clears `orchestraPaused` on this chat and resumes pending deliveries and paused scores. */
  z.object({
    method: z.literal("orchestra.resume"),
    conversationId: z.string(),
  }),
  /**
   * Delivery 4 (delegation.ts): the work this chat entrusted to other Computers, as its core keeps
   * it, with the reach its link says now; answers `DelegationList`. Admitted from another
   * Computer's window for a chat of this one (the door's row, exact fields).
   */
  z.object({ method: z.literal("delegation.list"), conversationId: z.string().min(1).max(128) }),
  // Delivery 4: whether this Mac takes jobs and which providers it can run one on (Impostazioni › Computer).
  z.object({ method: z.literal("jobs.offer") }),
  /**
   * Stops ONE delegation as it was drawn (`subject`), checked before any effect (409 `state`,
   * `wrong_chat`); answers `DelegationStopAnswer`. The stop reaches the other Computer now or when
   * it is reachable again.
   */
  z.object({ method: z.literal("delegation.stop"), conversationId: z.string().min(1).max(128), subject: delegationStopSubjectSchema }),
  z.object({ method: z.literal("history.settings.get") }),
  z.object({ method: z.literal("history.settings.save"), settings: historySettingsSchema }),
  z.object({ method: z.literal("history.semantic.status") }),
  z.object({ method: z.literal("history.semantic.cancel"), engine: z.string().max(64) }),
  z.object({ method: z.literal("history.semantic.forget"), engine: z.string().max(64) }),
  z.object({ method: z.literal("history.semantic.rebuild") }),
  z.object({ method: z.literal("history.semantic.benchmark") }),
  z.object({ method: z.literal("history.map") }),
  z.object({ method: z.literal("history.map.measure"), what: z.enum(["contents", "disk"]) }),
  z.object({ method: z.literal("history.log"), limit: z.number().int().min(1).max(5000).default(200) }),
  z.object({ method: z.literal("appearance.get") }),
  /** The whole choice; every page hears it as an `appearance` push carrying `clientId`. */
  z.object({
    method: z.literal("appearance.save"),
    appearance: appearanceSchema,
    clientId: z.string().max(64).optional(),
  }),
  /** Read-only: the branches of the repository at cwd, or null outside one. */
  z.object({
    method: z.literal("git.branches"),
    cwd: z.string().min(1).max(4096),
  }),
  /** The branch menu of a new chat: switch the repository at cwd to a branch, or
   * create it from the current one and switch to it. Git refuses what would lose work. */
  z.object({
    method: z.literal("git.checkout"),
    cwd: z.string().min(1).max(4096),
    branch: z.string().min(1).max(255),
    create: z.boolean().default(false),
  }),
  /** «Inizializza Git»: make a repository in a chat's folder that is in none (git-branch.ts
   * `initRepository`), answered with its branches. Refused in a folder already inside one. */
  z.object({
    method: z.literal("git.init"),
    cwd: z.string().min(1).max(4096),
  }),
  /** Read-only: branch and uncommitted line totals of the repository at cwd, or null outside one. */
  z.object({
    method: z.literal("git.summary"),
    cwd: z.string().min(1).max(4096),
  }),
  /** Read-only: the stable local id of the checkout at cwd (projects.ts `ProjectRef`; core/project-ids.ts), or null. */
  z.object({
    method: z.literal("project.id"),
    cwd: z.string().min(1).max(4096),
  }),
  /**
   * Read-only: this Computer's checkouts of a repository (projects.ts `githubRepository`), each
   * with its local id, branch, head, changes and whether a chat runs in it (`CheckoutCandidate[]`).
   * Only checkouts the asker may reach (folder-rule.ts admits each); never a switch, reset or pull.
   */
  z.object({
    method: z.literal("projects.candidates"),
    repository: z.string().min(1).max(512),
  }),
  /** Read-only: whether this Computer reaches GitHub the approved way (gh found and logged in), for the window from afar to say what to do there. */
  z.object({
    method: z.literal("github.status"),
  }),
  /**
   * Delivery 2 (folders.ts): the places another Computer may browse, choose and create in; the
   * subfolders of one of them; one new folder inside one. Under the folder rule, on this Computer.
   */
  z.object({ method: z.literal("folders.roots") }),
  z.object({ method: z.literal("folders.list"), path: z.string().min(1).max(4096) }),
  z.object({ method: z.literal("folders.create"), parent: z.string().min(1).max(4096), name: z.string().min(1).max(255) }),
  /**
   * Delivery 3 (browser-door.ts, over browser-remote.ts's shapes): another Computer's browser, live.
   * The switch's read; the states of a chat's pages; take and release with the control generation;
   * navigate, back, forward, reload, close, paste; «open a server of this chat»; the copied text's
   * read. Decided on the Computer that owns the pages (its switch, the page's chat, the hold).
   */
  browserAccessRequestSchema.strip(),
  browserStateRequestSchema.strip(),
  browserTakeRequestSchema.strip(),
  browserReleaseRequestSchema.strip(),
  browserNavigateRequestSchema.strip(),
  browserBackRequestSchema.strip(),
  browserForwardRequestSchema.strip(),
  browserReloadRequestSchema.strip(),
  browserCloseRequestSchema.strip(),
  browserPasteRequestSchema.strip(),
  browserOpenServerRequestSchema.strip(),
  browserClipboardRequestSchema.strip(),
  /** Read-only, for the "File" tab: the folder's files and one file's text. */
  z.object({
    method: z.literal("files.list"),
    cwd: z.string().min(1).max(4096),
  }),
  z.object({
    method: z.literal("files.read"),
    cwd: z.string().min(1).max(4096),
    path: z.string().min(1).max(4096),
  }),
  z.object({
    method: z.literal("files.savedDigest"),
    checkKey: z.string().min(1).max(100),
    cwd: z.string().min(1).max(4096),
    path: z.string().min(1).max(4096),
  }),
  /** The tabs and panels and their revision: `{ workspace, revision }`. */
  z.object({ method: z.literal("workspace.get") }),
  /** Changes to the tabs and panels, applied in order; answers `{ revision }`, and
   * every page hears the result as a `workspace` push. `seq` numbers the page's
   * batches: one sent again (a timeout) is answered, not applied again. */
  z.object({
    method: z.literal("workspace.apply"),
    ops: z.array(workspaceOpSchema).min(1).max(500),
    clientId: z.string().max(64).optional(),
    seq: z.number().int().nonnegative().optional(),
  }),
  z.object({ method: z.literal("stash.get") }),
  /** Reject stale snapshots from another view before replacing the stash. */
  z.object({ method: z.literal("stash.save"), stash: stashSchema, expectedRevision: z.number().int().nonnegative().optional() }),
  z.object({ method: z.literal("canvas.list") }),
  /** Artefatti v3: the pinned widgets and media (artifact-pins.ts), newest pin first: `{ pins: ArtifactPin[] }`. */
  z.object({ method: z.literal("artifacts.pins") }),
  /** Artefatti v3: pins or unpins any artifact (a canvas or a page in its own document, a widget or a media in the core's pins): `{ pinned }`. */
  z.object({ method: z.literal("artifacts.pin"), ref: artifactReferenceSchema, pinned: z.boolean() }),
  /** Artefatti v3: what draws a reference (`ArtifactThumb`): its shape, and a picture that already exists. */
  /** `appearance`: the mode the caller paints in, which still of a widget it gets (absent: the dark one). */
  z.object({ method: z.literal("artifacts.thumb"), ref: artifactReferenceSchema, appearance: z.enum(["dark", "light"]).optional() }),
  z.object({ method: z.literal("canvas.access") }),
  // How wide the chat's text is: new visuals are laid out at it.
  z.object({
    method: z.literal("visual.width"),
    width: z.number().int().min(100).max(4000),
  }),
  // A widget of the chat as a board of the chat's canvas: made once, then found.
  z.object({
    method: z.literal("visual.toCanvas"),
    conversationId: z.string().min(1).max(200),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().max(200).optional(),
  }),
  z.object({ method: z.literal("canvas.get"), id: z.string().uuid() }),
  z.object({ method: z.literal("canvas.context"), input: canvasContextSchema }),
  z.object({ method: z.literal("canvas.check"), input: canvasCheckSchema }),
  /** Configs arrive as the UI or a file has them; the store normalizes and validates. */
  z.object({
    method: z.literal("canvas.create"),
    title: z.string().max(200).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    /** Artefatti v3: the project (its folder) and the chat it is made for; the chat's folder when only the chat is given. */
    project: z.string().min(1).max(4096).optional(),
    conversationId: z.string().min(1).max(128).optional(),
  }),
  z.object({
    method: z.literal("canvas.save"),
    id: z.string().uuid(),
    config: z.record(z.string(), z.unknown()),
    ui: canvasUiSchema.optional(),
    pinned: z.boolean().optional(),
    /** The revision the UI last read: a different one on disk refuses the write. */
    baseRevision: z.number().int().nonnegative().optional(),
  }),
  z.object({
    method: z.literal("canvas.duplicate"),
    id: z.string().uuid(),
    title: z.string().max(200).optional(),
  }),
  z.object({ method: z.literal("canvas.delete"), id: z.string().uuid() }),
  /** Boards' previews as they stand; what is not current gets made, `urgent` first. */
  z.object({
    method: z.literal("canvas.previews"),
    id: z.string().uuid(),
    boards: z.array(z.string().min(1).max(200)).max(500).optional(),
    urgent: z.boolean().optional(),
  }),
  z.object({
    method: z.literal("conversation.create"),
    providerInstanceId: providerInstanceSchema.optional(),
    /** The project folder; omitted for a chat without a project. */
    cwd: z.string().min(1).max(4096).optional(),
    /** A chat in Recents: the core makes its folder under the chats root. */
    projectless: z.boolean().optional(),
    /** Create an isolated checkout on launch, from a local branch or HEAD. */
    worktree: z.object({
      baseBranch: z.string().min(1).max(256).optional(),
    }).optional(),
    /** Words the projectless folder or worktree branch is named after (the first message). */
    nameHint: z.string().max(4000).optional(),
    provider: providerSchema,
    title: z.string().max(160).default("New chat"),
    permissions: permissionPreferencesSchema.optional(),
    /**
     * Wire 4, the recoverable creation: the launcher's id of this attempt. The first create keeps it
     * on the chat with the subject asked (continuity.ts `LaunchSubject`); a create of the same id and
     * subject finds that chat and reconfigures nothing; another subject is refused (`conflict`).
     * Without it, every create makes a chat, as before.
     */
    launchId: z.string().uuid().optional(),
    /** The model the launcher showed, applied by the first create of a `launchId` alone. */
    selection: selectionSchema.optional(),
  }),
  /**
   * Wire 4, «letta»: `{ conversationId, through }`, the outcome the person was shown (a visit, «Segna
   * come letta»), applied as `seen = max(seen, min(through, outcome))`; or `{ conversationId, unread:
   * true }`, «Segna come non letta», `seen = max(0, outcome - 1)`. Exactly one of the two. Answers
   * `{ outcome, seen }` once written (continuity.ts `readAnswerSchema`).
   */
  z
    .object({
      method: z.literal("conversation.read"),
      conversationId: z.string(),
      through: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      unread: z.literal(true).optional(),
    })
    .refine((c) => (c.through === undefined) !== (c.unread === undefined), "conversation.read takes through or unread, one of them"),
  z.object({
    method: z.literal("conversation.rename"),
    conversationId: z.string(),
    title: z.string().trim().min(1).max(200),
  }),
  /**
   * «Rigenera titolo»: the core writes the chat's title again with a one-shot model call beside
   * the chat, from its first request, its latest ones and its latest answer (core titles.ts), over
   * any title it has. Answers the updated Conversation, or fails with a reason the page shows. A
   * second ask while one runs joins it.
   */
  z.object({
    method: z.literal("conversation.retitle"),
    conversationId: z.string(),
  }),
  z.object({
    method: z.literal("conversation.configure"),
    providerInstanceId: providerInstanceSchema.optional(),
    conversationId: z.string(),
    provider: providerSchema,
    model: z.string().max(160).default(""),
    effort: z.string().max(32).default(""),
    fast: z.boolean().default(false),
  }),
  z.object({
    method: z.literal("timeline.page"),
    conversationId: z.string(),
    before: z.number().int().positive().optional(),
    /** Pages forward from this order instead; `before` is then ignored. */
    after: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(100).default(60),
    /** "root" for the conversation itself, an execution id for one agent's lane; omitted, every lane. */
    scope: z.string().max(64).optional(),
    /** Grow the page to whole runs, so no turn is ever read in part. */
    wholeRuns: z.boolean().optional(),
  }),
  z.object({
    method: z.literal("events.scopes"),
    clientId: z.string().min(1).max(64),
    conversationId: z.string(),
    /** Lanes whose item events this connection receives, besides root and summaries. */
    scopes: z.array(z.string().max(64)).max(16),
  }),
  z.object({
    method: z.literal("execution.stop"),
    conversationId: z.string(),
    executionId: z.string().max(64),
    /**
     * Delivery 1: an AGENT of that chat at the activation drawn (continuity.ts
     * `agentStopSubjectSchema`), checked before any effect; answers `agentStopAnswerSchema`. Without
     * it (this Mac's own pages) any execution of the chat, as before. The only form another
     * Computer's window may send.
     */
    subject: agentStopSubjectSchema.optional(),
  }),
  z.object({
    /** The chat's images (ChatMedia), from the whole journal, not the loaded window. */
    method: z.literal("media.list"),
    conversationId: z.string(),
  }),
  z.object({
    /** A chat's turns, each opened by a person's message (the shell's ruler of chapters). */
    method: z.literal("chapters.list"),
    conversationId: z.string(),
  }),
  z.object({
    method: z.literal("executions.list"),
    conversationId: z.string(),
    before: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(200).default(60),
  }),
  z.object({
    method: z.literal("turns.list"),
    conversationId: z.string(),
    before: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(100).default(60),
  }),
  z.object({
    /**
     * Opens Codex's realtime voice on this chat (or, without conversationId, on a
     * new chat without a project) from the renderer's WebRTC offer; answers with
     * the remote SDP. Codex only: v3 over WebRTC is what a ChatGPT login allows.
     */
    method: z.literal("voice.start"),
    callId: z.string().max(80).optional(),
    clientId: z.string().max(200).optional(),
    conversationId: z.string().optional(),
    sdp: z.string().min(1).max(200_000),
    voice: realtimeVoiceSchema.optional(),
    /** For a new chat: the model and account it starts with. */
    selection: selectionSchema.optional(),
  }),
  z.object({
    method: z.literal("voice.stop"),
    conversationId: z.string(),
    /** The call to stop, from the window that holds it: a late stop of another call does nothing. */
    callId: z.string().max(80).optional(),
  }),
  z.object({
    /** «Usa Immediato»: the chat's effort, now for the voice's turns and after. */
    method: z.literal("voice.effort"),
    conversationId: z.string(),
    effort: z.string().max(32),
  }),
  z.object({
    /** Typed while the voice is on: context for the voice, not a new turn. */
    method: z.literal("voice.text"),
    conversationId: z.string(),
    text: z.string().trim().min(1).max(20_000),
    /** The call it is typed into (a voice in front of the agent): another call's text is refused. */
    callId: z.string().max(80).optional(),
    /**
     * «Invia questa richiesta» on an offer (VoiceOfferPush): the core sends the words it
     * kept for that offer, if it is still the current one, and only once.
     */
    offerId: z.string().max(80).optional(),
  }),
  z.object({
    /**
     * Opens a realtime voice that stands in front of the chat's agent (an engine
     * other than codex, voice-realtime.ts), or, without conversationId, on a new
     * chat without a project, as the pill does. The core mints the engine's
     * short-lived secret and answers with a VoiceConnection: the login stays here.
     */
    method: z.literal("voice.connect"),
    conversationId: z.string().optional(),
    /** The model and account the chat works with: a new chat starts with it, an existing one is set to it. */
    selection: selectionSchema.optional(),
    /** The window's own connection to the core: when it goes, the call goes with it. */
    clientId: z.string().max(80).optional(),
  }),
  z.object({
    /** What the voice in front of the agent heard, said and called. */
    method: z.literal("voice.realtime"),
    conversationId: z.string(),
    /** VoiceConnection.callId: an event of another call is refused. */
    callId: z.string().min(1).max(80),
    event: voiceRealtimeEventSchema,
  }),
  z.object({
    method: z.literal("run.start"),
    modes: turnModes,
    conversationId: z.string(),
    text: z.string().trim().max(100_000),
    attachments: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).default([]),
    chats: attachedChats,
    artifacts: attachedArtifacts,
    /**
     * A new chat's starting model, taken with its first message. An existing chat runs on
     * its own: the person's pick is `conversation.configure`, and a selection sent with a
     * message to it is ignored (docs/settings.md › «Modello della chat»).
     */
    selection: selectionSchema.optional(),
    /** The message of this chat the new one answers. */
    replyTo: z.string().uuid().optional(),
  }),
  z.object({
    method: z.literal("goal.set"),
    conversationId: z.string(),
    objective: z.string().trim().min(1).max(100_000).optional(),
    status: z.enum(["active", "paused", "complete"]).optional(),
  }),
  z.object({ method: z.literal("goal.clear"), conversationId: z.string() }),
  z.object({
    method: z.literal("item.react"),
    conversationId: z.string(),
    itemId: z.string().uuid(),
    emoji: z.string().trim().min(1).max(32),
    on: z.boolean(),
  }),
  /**
   * Wire 4, Stop with its subject (continuity.ts `StopTarget`): the run shown, one row's admission at
   * its «sending» revision, or a turn's residual work; resolved before any effect, never the chat as a
   * whole. Answers `{ cancelled, stop }` (`stopAnswerSchema`).
   */
  z.object({ method: z.literal("run.cancel"), conversationId: z.string(), target: stopTargetSchema }),
  /** A message handed to the running provider and not taken yet: withdraw it, or send it now. */
  z.object({
    method: z.enum(["input.withdraw", "input.now"]),
    conversationId: z.string(),
    queueId: z.string().uuid(),
  }),
  z.object({
    method: z.literal("run.resume"),
    conversationId: z.string(),
    turnId: z.string(),
  }),
  z.object({
    method: z.literal("context.refresh"),
    conversationId: z.string(),
  }),
  z.object({
    method: z.literal("question.reply"),
    conversationId: z.string().min(1),
    runId: z.string().min(1),
    id: z.string().uuid(),
    /** Null dismisses just this question, without sending a message. */
    answer: z.string().trim().min(1).max(24000).nullable(),
  }),
  z.object({
    method: z.literal("approval.resolve"),
    /** Wire 4: the chat and the run of the request shown; another's is refused (`wrong_chat`, `wrong_run`). */
    conversationId: z.string(),
    runId: z.string(),
    id: z.string(),
    allow: z.boolean(),
    optionId: z.string().min(1).max(100).optional(),
    skipped: z.array(z.string()).max(50).default([]),
    details: z.string().trim().max(24000).default(""),
    attachments: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).default([]),
    answers: z
      .record(
        z.string(),
        z.union([
          z.string().max(24000),
          z.array(z.string().max(24000)).max(100),
        ]),
      )
      .optional(),
  }),
  z.object({
    method: z.literal("history"),
    conversationId: z.string(),
    action: z.enum(["stats", "show", "search", "turns", "chats"]),
    query: z.string().max(500).optional(),
    itemId: z.string().optional(),
    partId: z.string().max(300).optional(),
    after: z.number().int().min(0).default(0),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(50).default(10),
    /**
     * Reads this chat instead of the conversation's own: an id of this Computer, or (delivery 4) the
     * token of an attached chat of another Computer (`<pin>/chat/<id>`, chat-references.ts).
     */
    chat: z.string().max(REMOTE_CHAT_TOKEN_MAX).optional(),
    /** Searches every chat the conversation may read. */
    all: z.boolean().default(false),
    kinds: z.array(z.enum(["user", "assistant", "reasoning", "tool", "notice"])).max(5).optional(),
    /** The person's messages and the main agent's, without tools, reasoning or subagents. */
    dialog: z.boolean().default(false),
    turn: z.string().max(200).optional(),
    /** With an item: this many rows before and after it. */
    around: z.number().int().min(1).max(20).optional(),
    oldest: z.boolean().default(false),
    match: z.enum(["all", "any", "phrase"]).default("all"),
    /** Search by meaning as well as by the words. */
    meaning: z.boolean().default(false),
  }),
]);
export type Command = z.input<typeof commandSchema>;
export type ParsedCommand = z.output<typeof commandSchema>;
export interface Bootstrap {
  conversations: Conversation[];
  approvals: Approval[];
  defaultCwd: string;
  providers: { id: Provider; label: string; available: boolean }[];
  /** Null: no cap on simultaneous turns, as in T3 Code and Synara. */
  maxRuns: number | null;
  outbox?: QueuedMessage[];
  /** The Bots at work when the window connected. */
  pulses?: Record<string, BotPulse>;
  /** Limits and tokens per provider account, as last read. */
  usage?: UsageSnapshot;
  /** Each chat's pull requests, as last read. */
  pullRequests?: PullRequestMap;
  /** The kind of Mac this core runs on, when it could tell. */
  machine?: MachineKind;
  /** Delivery 2: this Computer's projects, by the same projector its catalog uses (catalog.ts `CatalogProjects`). */
  projects?: CatalogProjects;
}
export interface Transport {
  /** A network window receives its folder lease identity from the attached stream. */
  readonly streamLeases?: true;
  /** The live link to the core as it drops (false) and opens again (true): the island's «Mi ricollego…». */
  onLink?(listener: (up: boolean) => void): () => void;
  upload?(file: File, signal?: AbortSignal): Promise<Attachment>;
  /** Attaches a file on this machine by path (a Finder copy, a dropped file). */
  importPath?(path: string, signal?: AbortSignal): Promise<Attachment>;
  /** The provider-sized copy of an image attachment. */
  uploadInline?(id: string, image: Blob, signal?: AbortSignal): Promise<void>;
  /** A WAV clip, transcribed by the core with the engine Settings name; no login ever leaves it. */
  transcribe?(
    audio: Uint8Array<ArrayBuffer>,
    cwd: string,
    accountId?: string,
    options?: DictationRequestOptions,
  ): Promise<DictationTranscript>;
  /** A dictation's text, cleaned as Settings say (or kept as said, with the reason). */
  cleanDictation?(text: string, options?: { signal?: AbortSignal }): Promise<DictationCleanup>;
  /** A dictation has started: the cleaner Settings name readies itself meanwhile. */
  prepareDictation?(): Promise<void>;
  attachmentURL?(id: string): string;
  /** Authenticated URL for a Store asset path returned by apps.list / apps.preview (`/app-store/...`). */
  storeAssetURL?(path: string): string;
  /** A workspace document (a canvas today): a flat string map, or null if new. */
  loadDocument?(id: string): Promise<Record<string, string> | null>;
  saveDocument?(id: string, data: Record<string, string>): Promise<void>;
  /** A canvas board's source: where it loads from, and how it is stored. */
  canvasAssetURL?(artifactId: string, board: string, key: string, selectors?: AssetSelectors): string;
  putCanvasAsset?(
    artifactId: string,
    board: string,
    data: Blob | string,
    signal?: AbortSignal,
  ): Promise<void>;
  deleteCanvasAsset?(artifactId: string, board: string): Promise<void>;
  /** A board's preview picture (`canvas.previews` names the file). */
  canvasPreviewURL?(artifactId: string, file: string, key: string, board?: string): string;
  /** A still of a page shown in the chat (canvas_show). */
  canvasPosterURL?(artifactId: string, file: string, key: string, board?: string): string;
  /** Artefatti v3: a canvas as a zip to download (`/canvas/<id>/export.zip`), this Mac's own. */
  canvasExportURL?(artifactId: string): string;
  /** Artefatti v3: a Spazio page as Markdown to download (`/spazio/<id>/export.md`), this Mac's own. */
  pageExportURL?(pageId: string): string;
  /**
   * A widget shown in the chat (show_widget): its page, or one of its stills (`sha256`: its
   * page's, which the still belongs to). `board`, `sha256`: the element a window on another
   * Computer signs its read for (read-capability.ts).
   */
  widgetURL?(path: string, key: string, sha256?: string, selectors?: Pick<AssetSelectors, "bridge">): string;
  watch?(conversationId: string): Promise<void>;
  /** Identifies this live connection to the core, so its lane selection can change without reconnecting. */
  clientId?: string;
  /** On abort, release the caller promptly. Cancel the underlying request when the transport
   * supports it. Callers must stay correct even if the command reached the core. */
  request<T = unknown>(command: Command, signal?: AbortSignal): Promise<T>;
  subscribe(listener: (push: Push) => void): () => void;
}
