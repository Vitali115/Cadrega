import { z } from "zod";

/**
 * Settings › Notifiche: what the island (the notch) may say, for how long, and when it keeps quiet.
 *
 * One document in the core (`notifications.json`), read and changed by patches exactly like
 * Orchestra's settings (`orchestra.ts`): a page sends only what the person changed, the core
 * applies it to what the file holds and answers with the whole settings, a revision and its run.
 * Every window (the notch page included) reads the same document, so a choice made in one window
 * holds in all of them.
 *
 * This file is the contract between the notification engine (which reads these settings and turns
 * them into rules) and the settings page (which shows and changes them). Defaults are the ones
 * chosen for Cadrega 3.5 (sintesi «Notifiche di Cadrega», 6 December 2026).
 */

/**
 * The categories the person can turn on or off. Each notification belongs to exactly one.
 * - `ask`: questions and approvals that stop a chat until the person answers.
 * - `orchestra`: held answers, a paused tree, budget or size reached, a started chat failed, the work finished.
 * - `limits`: usage limits and credits, per account and reset window.
 * - `background`: chats out of sight that finished, forks, background commands.
 * - `errors`: chats that stopped, providers that do not answer. Network and core state always pass, reduced.
 * - `reminders`: «Ricordamelo» reminders the person asked for.
 * - `connect`: another Computer's chat waiting, delegated work.
 * - `providers`: provider updates, another model answered. Login expired and invalid key always pass.
 */
export const NOTIFICATION_CATEGORIES = ["ask", "orchestra", "limits", "background", "errors", "reminders", "connect", "providers"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Duration scale: multiplies every on-screen duration of the engine. */
export const NOTIFICATION_DURATION_SCALE = { short: 0.6, normal: 1, long: 1.6 } as const;
export type NotificationDuration = keyof typeof NOTIFICATION_DURATION_SCALE;

/**
 * A usage window silenced until it resets: the three stages of a limit (near, reached, reset) are
 * not said for it. It expires by itself once `resetsAt` has passed (the engine ignores and the core
 * prunes entries whose reset is in the past). Created from the notification's «Silenzia» action or
 * from the account list in Settings.
 */
export const notificationMuteSchema = z.object({
  /** Provider id: `claude`, `codex`, `grok`… */
  provider: z.string().min(1).max(40),
  /** Account (provider instance) id, as the usage snapshot names it. */
  account: z.string().min(1).max(200),
  /** Usage window id, as the usage snapshot names it (`five_hour`, `seven_day`, `credits`…). */
  window: z.string().min(1).max(80),
  /** When that window resets (Unix ms). Null when the provider gives none: then it holds until unmuted. */
  resetsAt: z.number().int().nullable(),
});
export type NotificationMute = z.infer<typeof notificationMuteSchema>;

/** The key of a mute: one per provider, account and window. */
export function notificationMuteKey(m: Pick<NotificationMute, "provider" | "account" | "window">): string {
  return `${m.provider}\u0000${m.account}\u0000${m.window}`;
}

/** «Non disturbare»: off, for an hour, until tomorrow morning (08:00 local), or until turned off. */
export const NOTIFICATION_DND_MODES = ["off", "hour", "morning", "on"] as const;
export type NotificationDndMode = (typeof NOTIFICATION_DND_MODES)[number];

const categoriesShape = Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, z.boolean().default(true)])) as {
  [K in NotificationCategory]: z.ZodDefault<z.ZodBoolean>;
};

export const notificationSettingsSchema = z.object({
  /** Master switch. Off: only a live call shows; blocking requests stay in their chats and the sidebar. */
  enabled: z.boolean().default(false),
  /** Category switches, all on by default. */
  categories: z.object(categoriesShape).prefault({}),
  /** Started chats that finish: one summary when the whole tree's work is done ("end"), or each one ("each"). */
  orchestraFinished: z.enum(["end", "each"]).default("end"),
  /** Usage percentage from which a limit is said to be near. The «reached» stage is always said. */
  limitThreshold: z.number().int().min(50).max(95).multipleOf(5).default(90),
  /** Say when a limit resets, only if its «reached» was said in that window. */
  limitReset: z.boolean().default(true),
  /** Usage windows silenced until their reset. */
  muted: z.array(notificationMuteSchema).max(64).default([]),
  /** One lever for every duration (`NOTIFICATION_DURATION_SCALE`). */
  duration: z.enum(["short", "normal", "long"]).default("normal"),
  /** «Non disturbare»: nothing arrives animated while it lasts. */
  dnd: z.enum(NOTIFICATION_DND_MODES).default("off"),
  /** When the current «Non disturbare» ends (Unix ms), for `hour` and `morning`; null otherwise. Computed by the page when it sets the mode. */
  dndUntil: z.number().int().nullable().default(null),
  /** While «Non disturbare» lasts, blocking requests still appear, as the resting mark only. */
  dndPassBlocking: z.boolean().default(true),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

export const NOTIFICATION_DEFAULTS: NotificationSettings = notificationSettingsSchema.parse({});

/**
 * A change the person made, and nothing else. Plain fields as they are now; categories merged key
 * by key; mutes added or removed by key (`notificationMuteKey`). No field has a default, so a patch
 * never carries a value nobody chose.
 */
export const notificationSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  categories: z.object(Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, z.boolean().optional()])) as { [K in NotificationCategory]: z.ZodOptional<z.ZodBoolean> }).optional(),
  orchestraFinished: z.enum(["end", "each"]).optional(),
  limitThreshold: z.number().int().min(50).max(95).multipleOf(5).optional(),
  limitReset: z.boolean().optional(),
  /** Mutes to add (replacing one with the same key) and keys to remove. */
  mute: z.object({ add: z.array(notificationMuteSchema).max(64).default([]), remove: z.array(z.string().max(400)).max(64).default([]) }).optional(),
  duration: z.enum(["short", "normal", "long"]).optional(),
  dnd: z.enum(NOTIFICATION_DND_MODES).optional(),
  dndUntil: z.number().int().nullable().optional(),
  dndPassBlocking: z.boolean().optional(),
});
export type NotificationSettingsPatch = z.infer<typeof notificationSettingsPatchSchema>;

/** The settings with a patch applied: by the core on the file's content, by a page on what it shows. */
export function applyNotificationPatch(settings: NotificationSettings, patch: NotificationSettingsPatch): NotificationSettings {
  const { categories, mute, ...plain } = patch;
  const next: NotificationSettings = { ...settings };
  for (const [key, value] of Object.entries(plain)) if (value !== undefined) (next as Record<string, unknown>)[key] = value;
  if (categories) {
    const merged = { ...settings.categories };
    for (const [key, value] of Object.entries(categories)) if (value !== undefined) merged[key as NotificationCategory] = value;
    next.categories = merged;
  }
  if (mute) {
    const byKey = new Map(settings.muted.map((m) => [notificationMuteKey(m), m]));
    for (const key of mute.remove) byKey.delete(key);
    for (const m of mute.add) byKey.set(notificationMuteKey(m), m);
    next.muted = [...byKey.values()].slice(-64);
  }
  // Turning «Non disturbare» off clears its end.
  if (next.dnd === "off" || next.dnd === "on") next.dndUntil = null;
  return notificationSettingsSchema.parse(next);
}

/** Two patches as one, the later winning field by field, category by category, mute by mute. */
export function mergeNotificationPatches(a: NotificationSettingsPatch | null, b: NotificationSettingsPatch): NotificationSettingsPatch {
  if (!a) return b;
  const merged: NotificationSettingsPatch = { ...a, ...b };
  if (a.categories || b.categories) merged.categories = { ...a.categories, ...b.categories };
  if (a.mute || b.mute) {
    // a's changes first, then b's: a mute added then removed is removed, removed then added is added.
    const added = new Map<string, NotificationMute>();
    const removed = new Set<string>();
    for (const step of [a.mute, b.mute]) {
      for (const m of step?.add ?? []) {
        const key = notificationMuteKey(m);
        added.set(key, m);
        removed.delete(key);
      }
      for (const key of step?.remove ?? []) {
        added.delete(key);
        removed.add(key);
      }
    }
    merged.mute = { add: [...added.values()], remove: [...removed] };
  }
  return merged;
}

/** Whether «Non disturbare» is in force at `now` (Unix ms). */
export function notificationDndActive(s: Pick<NotificationSettings, "dnd" | "dndUntil">, now: number): boolean {
  if (s.dnd === "off") return false;
  if (s.dnd === "on") return true;
  return s.dndUntil != null && now < s.dndUntil;
}

/** When a «Non disturbare» mode set at `now` ends: an hour later, or the next 08:00 local time. */
export function notificationDndUntil(mode: NotificationDndMode, now: number): number | null {
  if (mode === "hour") return now + 60 * 60 * 1000;
  if (mode === "morning") {
    const d = new Date(now);
    d.setHours(8, 0, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

/**
 * The commands, named here so both sides agree (wired in the core by the engine work):
 * - `{ method: "notifications.settings.read" }` → `{ settings, revision, run }`
 * - `{ method: "notifications.settings.patch", patch }` → `{ settings, revision, run }`
 * After a patch the core tells every window, so the notch page applies the change at once.
 */
export const NOTIFICATION_SETTINGS_COMMANDS = { read: "notifications.settings.read", patch: "notifications.settings.patch" } as const;

/** NotificationLedger in the native engine. A missing deadline is a provisional cycle. */
export const limitCycleSchema = z.object({
  provider: z.string(), account: z.string(), window: z.string(), pct: z.number(),
  resetsAt: z.number().nullable(), stage: z.enum(["near", "reached"]), dismissed: z.boolean().optional(), announced: z.boolean().optional(),
});
export type LimitCycle = z.infer<typeof limitCycleSchema>;
export const notificationLedgerSchema = z.object({
  cycles: z.array(limitCycleSchema).default([]),
  groups: z.record(z.string(), z.object({
    at: z.number(), until: z.number(), consumer: z.string(), seen: z.array(z.string()), count: z.number(),
  })).default({}),
  history: z.array(z.object({ key: z.string(), occurrence: z.string(), at: z.number(), status: z.enum(["presented", "suppressed"]) })).default([]),
  leases: z.array(z.object({ key: z.string(), occurrence: z.string(), consumer: z.string(), token: z.string(), until: z.number() })).default([]),
  pendingLimits: z.array(z.object({ cycle: limitCycleSchema, stage: z.enum(["near", "reached", "reset"]), occurrence: z.string(), at: z.number() })).default([]),
  receipts: z.record(z.string(), z.string()).default({}),
});
export type NotificationLedger = z.infer<typeof notificationLedgerSchema>;
export interface LimitDelivery {
  events: { cycle: LimitCycle; occurrence?: string; stage: "near" | "reached" | "reset" }[];
  nextWake: number | null;
}


export const notificationGroupSchema = z.object({
  key: z.string().min(1).max(400),
  occurrence: z.string().min(1).max(400),
  consumer: z.string().uuid(),
  cooldown: z.number().int().min(3000).max(600000),
  count: z.number().int().positive().optional(),
});
export type NotificationGroup = z.infer<typeof notificationGroupSchema>;

export interface NotificationIdentity { key: string; occurrence: string }
export interface NotificationReservation { granted: boolean; suppressed?: boolean; token?: string; until?: number }
