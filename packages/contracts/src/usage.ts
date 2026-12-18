import { z } from "zod";
import { providerInstanceSchema } from "./accounts";

/**
 * Usage of each provider account: the subscription windows its CLI reports
 * (percentages, resets) and the tokens its own transcripts record. Read per
 * instance, so two Codex accounts are two rows. See docs/usage.md.
 */
export type UsageProvider = "codex" | "claude" | "grok" | "mistral";
export type UsageWindowKind = "session" | "weekly" | "monthly" | "other";

/** One rolling allowance: Codex's five hours or week, Claude's, Grok's credits, Mistral Vibe's plan. */
export interface UsageWindow {
  /** Stable per provider, so a live update lands on the row a read drew:
   * primary/secondary (Codex), five_hour/seven_day (Claude), credits (Grok),
   * budget (Mistral Vibe's `_account/read` budget: usagePercentage, resetAt),
   * model:<name> for a weekly window that counts one model only. */
  id: string;
  kind: UsageWindowKind;
  /** Share used, 0–100. */
  usedPercent: number;
  /** When it refills, epoch ms. */
  resetsAt?: number;
  windowMinutes?: number;
  /** Set on a window that counts one model (Claude's per-model weekly). */
  model?: string;
}

export interface UsageLimits {
  /** When the windows were read or last updated, epoch ms. */
  checkedAt: number;
  /** A turn's own notification, a read through the CLI, or the last rollout. */
  source: "live" | "probe" | "transcript";
  windows: UsageWindow[];
  plan?: string;
  /** Codex credits balance, in the provider's units. */
  credits?: { balance?: number; unlimited?: boolean };
  /** Codex resets banked on the account. */
  resetCredits?: number;
  /** The last read failed; these are the last good windows. */
  stale?: boolean;
  /** Nothing to show: an account without subscription limits, signed out, or unreadable. */
  unavailable?: {
    reason: "unsupported" | "signedOut" | "failed";
    message?: string;
  };
}

export interface TokenCounts {
  /** Input not served from cache. */
  input: number;
  cachedInput: number;
  cacheWrite: number;
  /** Includes reasoning. */
  output: number;
  reasoning: number;
}
export const tokenTotal = (t: TokenCounts) =>
  t.input + t.cachedInput + t.cacheWrite + t.output;

export interface UsageAccount {
  instanceId: string;
  provider: UsageProvider;
  limits: UsageLimits | null;
  /** From the CLI's transcripts: the local day and the last seven days, today included. */
  tokens: { today: number; week: number } | null;
  /** Other instances signed in to the same account: one capacity, shared. */
  sharedWith?: string[];
}

export interface UsageSnapshot {
  accounts: UsageAccount[];
  /** When the transcripts were last read; null before the first scan. */
  scannedAt: number | null;
  scanning: boolean;
  /** The core's zone, where "today" is counted. */
  timeZone: string;
}

/** Tokens of one local day, one instance, one model. */
export interface UsageDay {
  day: string;
  instanceId: string;
  provider: UsageProvider;
  model: string;
  tokens: TokenCounts;
  /** Model responses counted. */
  records: number;
  /** Transcript sessions that contributed. */
  sessions: number;
}
/** A window's value at one moment, for its history. */
export interface UsageLimitPoint {
  instanceId: string;
  windowId: string;
  kind: UsageWindowKind;
  usedPercent: number;
  resetsAt?: number;
  at: number;
  source: "live" | "probe" | "rollout";
}
export interface UsageHistory {
  sinceDay: string;
  untilDay: string;
  timeZone: string;
  days: UsageDay[];
  limits: UsageLimitPoint[];
}

/* ------------------------------------------------------------- report */

/** Every harness whose history can be read, Cadrega's own or not. */
export type UsageSourceProvider = UsageProvider | "meta" | "antigravity" | "opencode";
/** Where a session ran: Cadrega, or the harness's own app, CLI or SDK. */
export type UsageEnvironment =
  | "cadrega"
  | "codex-app"
  | "codex-cli"
  | "codex-ide"
  | "codex-exec"
  | "claude-cli"
  | "claude-desktop"
  | "claude-ide"
  | "claude-sdk"
  | "grok-cli"
  | "antigravity"
  | "opencode"
  | "vibe-cli"
  | "other";
export type UsageResolution = "hour" | "day" | "week" | "month";
export type UsageGroupBy = "chat" | "project" | "account" | "model" | "bot" | "environment";
export type UsageMetric = "time" | "tokens" | "cost";

/** What one slice of the history amounts to. */
export interface UsageFigures {
  tokens: TokenCounts;
  /** API estimate in US dollars: list prices, or what the harness itself reported. */
  cost: number;
  /** Tokens of models without a known price, left out of `cost`. */
  unpriced: number;
  /** What the cache saved against uncached input, in dollars. */
  cacheSavings: number;
  /** Turns that started in the slice. */
  runs: number;
  /** Sum of the turns' durations inside the slice: parallel turns add up. */
  agentMs: number;
  /** Time with at least one turn running: the union of the turns. */
  activeMs: number;
  /** Distinct sessions (Cadrega chats or native sessions). */
  sessions: number;
}
/** One series of the charts: an account (instance), or a harness outside Cadrega. */
export interface UsageSeries {
  key: string;
  provider: UsageSourceProvider;
  instanceId?: string;
}
export interface UsagePoint {
  /** Start of the bucket, epoch ms, in the report's zone. */
  start: number;
  /** `YYYY-MM-DD` of the bucket's first day; for hours, the hour 0–23 too. */
  day: string;
  hour?: number;
  /** Per series key: tokens, dollars and active time in this bucket. */
  parts: Record<string, { tokens: number; cost: number; activeMs: number }>;
  /** Active time of the bucket over every series (a union, not a sum). */
  activeMs: number;
}
export interface UsageRow {
  /** Stable within a grouping: a conversation id, a session id, a folder, a model. */
  id: string;
  label: string;
  /** Second line: a chat's project and harness, a project's folder. */
  detail?: string;
  provider?: UsageSourceProvider;
  instanceId?: string;
  conversationId?: string;
  bot?: { id: string; name: string };
  environment?: UsageEnvironment;
  /** Project folder (a Cadrega chat's `cwd`, or a native session's). */
  cwd?: string;
  models: string[];
  /** When the row was last active, epoch ms. */
  lastAt: number;
  figures: UsageFigures;
}
export interface UsageCoverage {
  provider: UsageSourceProvider;
  instanceId?: string;
  /** Oldest record kept, epoch ms; null when nothing was read. */
  since: number | null;
  files: number;
  /** Transcripts the harness has deleted since: their figures are still kept. */
  gone: number;
}
export interface UsageReport {
  sinceDay: string;
  untilDay: string;
  timeZone: string;
  resolution: UsageResolution;
  total: UsageFigures;
  series: UsageSeries[];
  points: UsagePoint[];
  /** Only when asked for, sorted by the requested metric, at most `limit`. */
  rows: UsageRow[];
  /** Rows before the limit. */
  rowCount: number;
  coverage: UsageCoverage[];
  pricing: { source: "litellm" | "bundled"; fetchedAt: number | null; unpricedModels: string[] };
  scannedAt: number | null;
  scanning: boolean;
}
export interface UsageReportFilter {
  environment?: UsageEnvironment;
  /** An instance id, or a harness outside Cadrega ("antigravity"). */
  series?: string;
  model?: string;
  /** A project folder, as a row of the project grouping reports it. */
  cwd?: string;
  conversationId?: string;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const usageFilterSchema = z
  .object({
    environment: z
      .enum(["cadrega", "codex-app", "codex-cli", "codex-ide", "codex-exec", "claude-cli", "claude-desktop", "claude-ide", "claude-sdk", "grok-cli", "antigravity", "opencode", "vibe-cli", "other"])
      .optional(),
    series: z.string().min(1).max(120).optional(),
    model: z.string().min(1).max(200).optional(),
    cwd: z.string().min(1).max(8192).optional(),
    conversationId: z.string().min(1).max(200).optional(),
  })
  .strict();
export const usageCommands = [
  z.object({ method: z.literal("usage.snapshot") }),
  /** Reads what is older than a few minutes (limits, new transcript lines);
   * `force` reads again now, as the menu's refresh button does. Answers at
   * once with what is known; the new values arrive as a `usage` push. */
  z.object({
    method: z.literal("usage.refresh"),
    instanceId: providerInstanceSchema.optional(),
    force: z.boolean().optional(),
  }),
  z.object({
    method: z.literal("usage.history"),
    sinceDay: day,
    untilDay: day,
    timeZone: z.string().min(1).max(64).optional(),
  }),
  /** Time, tokens and cost of [sinceDay, untilDay], per bucket and per row of
   * a grouping, attributed to Cadrega's chats and projects where it can be. */
  z.object({
    method: z.literal("usage.report"),
    sinceDay: day,
    untilDay: day,
    timeZone: z.string().min(1).max(64).optional(),
    resolution: z.enum(["hour", "day", "week", "month"]),
    groupBy: z.enum(["chat", "project", "account", "model", "bot", "environment"]).optional(),
    metric: z.enum(["time", "tokens", "cost"]).optional(),
    search: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    filter: usageFilterSchema.optional(),
  }),
] as const;

export type UsagePush = { type: "usage"; snapshot: UsageSnapshot };

const PLAN_NAMES: Record<string, string> = {
  prolite: "Pro 5x",
  promax: "Pro Max",
  self_serve_business_prolite: "Business",
  self_serve_business_usage_based: "Business",
  ent26: "Enterprise",
  enterprise_cbp_automation: "Enterprise",
  enterprise_cbp_usage_based: "Enterprise",
  unknown: "",
};
/** A plan in one wording: Claude's sign-in says "Claude Ultra", its usage "max";
 * Codex answers with the `PlanType` of its app-server schema. An unknown value
 * is still shown, tidied: the providers add plans without notice. */
export function planLabel(plan: string | null | undefined) {
  const value = plan?.trim().replace(/^(?:claude|chatgpt)\s+/i, "") ?? "";
  return (
    PLAN_NAMES[value.toLowerCase()] ??
    value
      .split(/[_\s]+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ")
  );
}
/** Ultra has no five-hour limit once Anthropic has verified the account; until
 * then a temporary one applies. Reading it from the windows, not from the plan
 * alone, is what tells the two apart. */
export const isUltra = (plan: string | null | undefined) => planLabel(plan) === "Ultra";

/** The window that binds: the one with the least left among the account's own
 * windows (a per-model one counts only while that model is chosen). */
export function bindingWindow(
  limits: UsageLimits | null | undefined,
  model?: string,
): UsageWindow | undefined {
  let best: UsageWindow | undefined;
  for (const w of limits?.windows ?? []) {
    if (w.model && (!model || !sameModelName(w.model, model))) continue;
    if (!best || w.usedPercent > best.usedPercent) best = w;
  }
  return best;
}
const sameModelName = (window: string, model: string) =>
  model.toLowerCase().replace(/[^a-z0-9]/g, "").includes(window.toLowerCase().replace(/[^a-z0-9]/g, ""));

/** Share left in a window, 0–100, rounded as the UI shows it. */
export const leftPercent = (w: UsageWindow) =>
  Math.round(100 - Math.max(0, Math.min(100, w.usedPercent)));

export type Headroom = "ok" | "low" | "critical" | "exhausted";
export const headroomOf = (left: number): Headroom =>
  left <= 0 ? "exhausted" : left <= 10 ? "critical" : left <= 25 ? "low" : "ok";
