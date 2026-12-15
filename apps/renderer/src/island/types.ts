import type { ReactNode } from "react";

/**
 * The island's content model. Any part of the app pushes an «activity» into an
 * IslandQueue (queue.ts); the queue ranks them, the state machine (machine.ts)
 * decides how the island shows the first ones, and Island.tsx draws them with
 * the renderers each activity brings for each of its sizes.
 */

/** How the island is showing: nothing, a dot, a pill with two sides, or a card. */
export type IslandMode = "hidden" | "minimal" | "compact" | "expanded";

/** The accents an activity may use; each maps to an --isl-* colour that follows the theme. */
export type IslandTone = "neutral" | "accent" | "ok" | "warn" | "danger" | "info" | "voice" | "you";

/**
 * Priorities, highest first. A live call owns the island; what stops the work
 * (credits out, a refused payment, a login gone, a chat that asks) comes next;
 * then what wants a look (budget reached, a failure), then work in progress,
 * then news that can wait (a finished chat, an update).
 */
export const PRIORITY = {
  call: 100,
  blocking: 80,
  attention: 60,
  live: 40,
  info: 20,
  /** A short confirmation: done, copied, installed. */
  quiet: 10,
  ambient: 0,
} as const;

/** A button an activity offers in its expanded card (and, for some, in compact). */
export interface ActivityAction {
  id: string;
  label: string;
  /** One of the island's own icons (icons.tsx), by name. */
  icon?: string;
  /** primary = the action the card is about; danger = destructive (end a call); toggle = on/off (mute). */
  tone?: "default" | "primary" | "danger" | "toggle";
  /** For toggles: whether it is on. */
  pressed?: boolean;
  disabled?: boolean;
  /** Removing the activity once the action ran. */
  dismisses?: boolean;
  /** Also offered on the compact pill, small, on its right (the one thing to do: «Apri»). */
  compact?: boolean;
  /**
   * What the action stands for beyond its words: an amount, an approval's id and text. Part
   * of what a button showed (`actionFace`): a press acts only while it is unchanged.
   */
  key?: string;
  /** Collapsing the island once the action ran (default: true for non-toggles). */
  collapses?: boolean;
  run?: (ctx: ActivityContext<any>) => void;
}

/** What a renderer gets. */
export interface ActivityContext<D = unknown> {
  activity: Activity<D>;
  data: D;
  mode: IslandMode;
  queueCount?: number;
  restingCount?: number;
  clock?: { totalMs: number; expiresAt: number; pausedAt: number | null };
  /**
   * Runs an action AS IT WAS DRAWN (the object the button rendered): only while the activity is
   * the same occurrence and the action still shows the same (`actionFace`); otherwise nothing.
   * The one rule for every button of the island (Island.tsx `press`).
   */
  press: (drawn: ActivityAction) => void;
  /** `press` of the action with this id as this activity was drawn. */
  act: (actionId: string) => void;
  dismiss: () => void;
  expand: () => void;
  collapse: () => void;
  /** Whether motion is reduced (prefers-reduced-motion, or the host's own switch). */
  reducedMotion: boolean;
}

export type Renderer<D> = (ctx: ActivityContext<D>) => ReactNode;

export interface ActivityRenderers<D> {
  /** Compact, left of the centre (where the camera sits on a phone). */
  leading?: Renderer<D>;
  /** Compact, right of the centre. */
  trailing?: Renderer<D>;
  /** The 38 px dot: alone, or beside another activity. Falls back to `leading`. */
  minimal?: Renderer<D>;
  /** The card. */
  expanded: Renderer<D>;
}

/**
 * An arrival: `peek` brings the activity to the front in its compact form for
 * `ms`; `open` pops the card open (the default). A peek never covers the page.
 */
export type ActivityAlert = boolean | { ms?: number; mode?: "peek" | "open" };

export interface ActivityInput<D = unknown> {
  limitCycle?: import("@cadrega/contracts").NotificationMute;
  receipt?: import("@cadrega/contracts").NotificationIdentity;
  occurrence?: string;
  notificationTopic?: string;
  presentation?: import("../notch/model").NotificationPresentation;
  /** Stable: pushing the same id again updates the activity in place. */
  id: string;
  /** "call", "notice", "live", or a kind of the app's own. */
  kind: string;
  /** Higher shows first; see PRIORITY. */
  priority: number;
  /** Read aloud and shown as a tooltip. */
  label: string;
  data: D;
  render: ActivityRenderers<D>;
  actions?: ActivityAction[];
  tone?: IslandTone;
  /** Stays until removed. Otherwise it leaves after `ttlMs` (default 8 s). */
  persistent?: boolean;
  ttlMs?: number;
  /**
   * Stays until the person has seen it (its card open, or the pointer on the
   * island while it is in front); from then it leaves after these ms.
   */
  untilSeenMs?: number;
  /** The person may dismiss it (a close button, Escape on its card). */
  dismissible?: boolean;
  /**
   * Shows itself on arrival for `ms` (default 4 s open, 2.6 s as a peek), then
   * settles. See machine.ts for when it may take the island.
   */
  alert?: ActivityAlert;
  /** Same group: pushing replaces the others of the group (one «login expired» per provider). */
  group?: string;
  /** How it rests when it is the main activity and the island is not open. Default compact. */
  rest?: "compact" | "minimal";
  /** The card's outline: a rounded card (r 42) or a pill (r = height / 2), as the file draws both. */
  shape?: "card" | "pill";
  /** Pushing again with `alert` re-alerts even though the id is known (a call that changes state). */
  realert?: boolean;
  /** Screen readers say it at once (a failure) instead of politely. */
  assertive?: boolean;
}

/** An activity as the queue keeps it. */
export interface Activity<D = unknown> extends ActivityInput<D> {
  /** When it was first pushed (ms). Ties in priority go to the newest. */
  createdAt: number;
  updatedAt: number;
  /** In-place content changes; a new occurrence starts at zero. */
  revision?: number;
  /** Visible time left for a timed notification while it waits off screen. */
  remainingMs?: number;
  /** When it leaves by itself, or null while waiting or persistent. */
  expiresAt: number | null;
  /** When it last asked to pop open, or null. */
  alertedAt: number | null;
  /** The queue's count of alerts when it last asked to pop open: the machine's watermark compares these. */
  alertSeq: number | null;
  /** Push order: breaks ties between activities pushed in the same millisecond. */
  seq: number;
  /** When the person saw it, or null. */
  seenAt: number | null;
}

export interface IslandSnapshot {
  version: number;
  /** Ranked: first is the main one. */
  activities: readonly Activity[];
}

/**
 * What a button showed for an action: its id, words, tone, state and what it stands for. A
 * press acts only while the activity's current action has the same face (and the button has
 * been on screen with it for the arming time, parts.tsx `IslandButton`).
 */
export function actionFace(a: ActivityAction) {
  return [a.id, a.label, a.tone ?? "", a.pressed ? "on" : "", a.disabled ? "off" : "", a.key ?? ""].join("\u0000");
}
