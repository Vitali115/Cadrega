import { personEnvironment } from "../../shared/src/person-environment";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { isUltra, type UsageLimits, type UsageWindow, type UsageWindowKind } from "@cadrega/contracts";

/**
 * What a provider reports about the signed-in account's subscription windows,
 * mapped once here so a live update lands on the row a full read drew. Native
 * shapes: Codex app-server `account/rateLimits/*` (docs: learn.chatgpt.com/docs/app-server),
 * the Claude Agent SDK's `get_usage` and `rate_limit_event`, Grok's billing
 * endpoint. See docs/usage.md.
 */

/** Sparse: windows merge by id onto the account's snapshot; the rest stays. */
export interface LimitsUpdate {
  windows: UsageWindow[];
  plan?: string;
  credits?: UsageLimits["credits"];
}

const SESSION = 5 * 60,
  WEEK = 7 * 24 * 60,
  MONTH = 30 * 24 * 60;
export const clampPercent = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : 0;
const kindOf = (minutes: number): UsageWindowKind =>
  minutes >= MONTH ? "monthly" : minutes >= WEEK ? "weekly" : "session";
const epochMs = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value < 1e12
      ? value * 1000
      : value
    : undefined;
const isoMs = (value: unknown) => {
  if (typeof value !== "string" || !value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
};

/* ------------------------------------------------------------------ Codex */

interface CodexWindowRaw {
  usedPercent?: number;
  used_percent?: number;
  windowDurationMins?: number | null;
  window_minutes?: number | null;
  resetsAt?: number | null;
  resets_at?: number | null;
}
/** `RateLimitSnapshot` of the app-server, or the rollouts' snake_case copy. */
export interface CodexRateLimitSnapshot {
  limitId?: string | null;
  limit_id?: string | null;
  planType?: string | null;
  plan_type?: string | null;
  primary?: CodexWindowRaw | null;
  secondary?: CodexWindowRaw | null;
  credits?: {
    hasCredits?: boolean;
    has_credits?: boolean;
    unlimited?: boolean | null;
    balance?: string | number | null;
  } | null;
}

/** Only the account's main allowance: model or feature quotas (Spark,
 * `base_model_inference`) have their own ids and do not replace it. */
export const codexMainLimit = (s: CodexRateLimitSnapshot) => {
  const id = s.limitId ?? s.limit_id;
  return !id || id === "codex";
};
/** `primary`/`secondary` are positions: the duration decides the kind. Paid
 * plans have five hours and a week, Free and Go one month; `prolite` reports
 * only the week, in `primary`. */
export function codexWindows(s: CodexRateLimitSnapshot): UsageWindow[] {
  if (!codexMainLimit(s)) return [];
  const plan = s.planType ?? s.plan_type;
  const monthly = plan === "free" || plan === "go";
  const out: UsageWindow[] = [];
  for (const [id, raw, fallback] of [
    ["primary", s.primary, monthly ? MONTH : SESSION],
    ["secondary", s.secondary, WEEK],
  ] as const) {
    if (!raw) continue;
    const used = raw.usedPercent ?? raw.used_percent;
    if (typeof used !== "number" || !Number.isFinite(used)) continue;
    const minutes = raw.windowDurationMins ?? raw.window_minutes ?? fallback;
    const resetsAt = epochMs(raw.resetsAt ?? raw.resets_at);
    out.push({
      id,
      kind: kindOf(minutes),
      usedPercent: clampPercent(used),
      windowMinutes: minutes,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return out;
}
function codexCredits(s: CodexRateLimitSnapshot): UsageLimits["credits"] {
  const c = s.credits;
  if (!c) return undefined;
  const balance = typeof c.balance === "number" ? c.balance : Number(c.balance);
  const has = c.hasCredits ?? c.has_credits;
  if (!has && !c.unlimited) return undefined;
  return {
    ...(Number.isFinite(balance) ? { balance } : {}),
    ...(c.unlimited ? { unlimited: true } : {}),
  };
}
/** The live notification `account/rateLimits/updated`: a sparse snapshot. */
export function codexUpdate(s: CodexRateLimitSnapshot | undefined): LimitsUpdate | undefined {
  if (!s || !codexMainLimit(s)) return undefined;
  const windows = codexWindows(s);
  const plan = s.planType ?? s.plan_type ?? undefined;
  const credits = codexCredits(s);
  if (!windows.length && !plan && !credits) return undefined;
  return { windows, ...(plan ? { plan } : {}), ...(credits ? { credits } : {}) };
}
export interface CodexRateLimitsRead {
  rateLimits?: CodexRateLimitSnapshot | null;
  rateLimitsByLimitId?: Record<string, CodexRateLimitSnapshot> | null;
  rateLimitResetCredits?: { availableCount?: number } | null;
}
/** A full `account/rateLimits/read`: authoritative, replaces the windows. */
export function codexLimits(read: CodexRateLimitsRead, now = Date.now()): UsageLimits {
  const main = read.rateLimitsByLimitId?.codex ?? read.rateLimits ?? {};
  const plan = main.planType ?? undefined;
  const credits = codexCredits(main);
  const resets = read.rateLimitResetCredits?.availableCount;
  const windows = codexWindows(main);
  return {
    checkedAt: now,
    source: "probe",
    windows: sortWindows(windows),
    ...(plan ? { plan } : {}),
    ...(credits ? { credits } : {}),
    ...(typeof resets === "number" && resets > 0 ? { resetCredits: resets } : {}),
    ...(windows.length ? {} : { unavailable: { reason: "unsupported" as const, message: "No subscription limits for this account." } }),
  };
}

/* ----------------------------------------------------------------- Claude */

interface ClaudeWindowRaw {
  utilization: number | null;
  resets_at: string | null;
}
export interface ClaudeUsageRead {
  subscription_type?: string | null;
  rate_limits_available: boolean;
  rate_limits: {
    five_hour?: ClaudeWindowRaw | null;
    seven_day?: ClaudeWindowRaw | null;
    model_scoped?: Array<{ display_name: string } & ClaudeWindowRaw>;
  } | null;
}
const modelWindowId = (name: string) =>
  `model:${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
/** `get_usage`: percentages already 0–100, ISO resets, per-model weeklies apart. */
export function claudeLimits(read: ClaudeUsageRead, now = Date.now()): UsageLimits {
  const plan = read.subscription_type ?? undefined;
  if (!read.rate_limits_available)
    return {
      checkedAt: now,
      source: "probe",
      windows: [],
      ...(plan ? { plan } : {}),
      unavailable: { reason: "unsupported", message: "This sign-in has no subscription limits (API key or cloud provider)." },
    };
  // Available but empty: the account has limits and this read did not get them.
  if (!read.rate_limits)
    return {
      checkedAt: now,
      source: "probe",
      windows: [],
      ...(plan ? { plan } : {}),
      unavailable: { reason: "failed", message: "Claude did not report this account's limits." },
    };
  const windows: UsageWindow[] = [];
  const add = (id: string, kind: UsageWindowKind, minutes: number, raw?: ClaudeWindowRaw | null, model?: string) => {
    if (!raw || typeof raw.utilization !== "number") return;
    // Whole seconds, as the events have them: the read's fraction changes each
    // time, and would make every read a new reset.
    const resetsAt = Math.floor((isoMs(raw.resets_at) ?? 0) / 1000) * 1000;
    windows.push({
      id,
      kind,
      usedPercent: clampPercent(raw.utilization),
      windowMinutes: minutes,
      ...(resetsAt ? { resetsAt } : {}),
      ...(model ? { model } : {}),
    });
  };
  // Absent on a verified Ultra account, which has no five-hour limit.
  add("five_hour", "session", SESSION, read.rate_limits.five_hour);
  add("seven_day", "weekly", WEEK, read.rate_limits.seven_day);
  for (const scoped of read.rate_limits.model_scoped ?? [])
    if (typeof scoped?.display_name === "string")
      add(modelWindowId(scoped.display_name), "weekly", WEEK, scoped, scoped.display_name);
  return { checkedAt: now, source: "probe", windows: sortWindows(windows), ...(plan ? { plan } : {}) };
}
export interface ClaudeRateLimitInfo {
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
  /** Every window on each event, since CLI 2.1.295 at least, and an event whenever
   * one's rounded percentage, reset or status moves. `utilization` above then comes
   * only near a limit. The CLI marks it @internal and the SDK's types leave it out:
   * if it goes, turns stop updating and the core reads at their end again. */
  unifiedWindows?: {
    five_hour?: { utilization?: number; resetsAt?: number } | null;
    seven_day?: { utilization?: number; resetsAt?: number } | null;
    seven_day_overage_included?: { utilization?: number; resetsAt?: number } | null;
  } | null;
}
/**
 * `rate_limit_event`, with a 0–1 utilization: the window it is about and, where
 * the CLI sends them, all of them. The event names the per-model bucket only by
 * type (`seven_day_overage_included`), so it travels as `model:*` and lands on
 * the per-model window a read already named; with none named it is dropped (see
 * applyUpdate), never guessed.
 */
export const SCOPED_WINDOW = "model:*";
export function claudeUpdate(info: ClaudeRateLimitInfo | undefined): LimitsUpdate | undefined {
  if (!info) return undefined;
  const windows = new Map<string, UsageWindow>();
  const add = (id: string, kind: UsageWindowKind, minutes: number, utilization?: number, reset?: number) => {
    if (typeof utilization !== "number") return;
    const resetsAt = epochMs(reset);
    // Rounded off: 0.07 * 100 is 7.000000000000001, and would differ from a read's 7.
    windows.set(id, { id, kind, usedPercent: clampPercent(Math.round(utilization * 10_000) / 100), windowMinutes: minutes, ...(resetsAt ? { resetsAt } : {}) });
  };
  if (info.rateLimitType === "five_hour") add("five_hour", "session", SESSION, info.utilization, info.resetsAt);
  if (info.rateLimitType === "seven_day") add("seven_day", "weekly", WEEK, info.utilization, info.resetsAt);
  if (info.rateLimitType === "seven_day_overage_included") add(SCOPED_WINDOW, "weekly", WEEK, info.utilization, info.resetsAt);
  add("five_hour", "session", SESSION, info.unifiedWindows?.five_hour?.utilization, info.unifiedWindows?.five_hour?.resetsAt);
  add("seven_day", "weekly", WEEK, info.unifiedWindows?.seven_day?.utilization, info.unifiedWindows?.seven_day?.resetsAt);
  add(SCOPED_WINDOW, "weekly", WEEK, info.unifiedWindows?.seven_day_overage_included?.utilization, info.unifiedWindows?.seven_day_overage_included?.resetsAt);
  return windows.size ? { windows: [...windows.values()] } : undefined;
}

/* ------------------------------------------------------------------- Grok */

/** The tier the Grok CLI itself shows, from the settings it caches at each start
 * (`subscription_tier_display`: "Free", "SuperGrok"…); billing does not say it. */
export function grokPlan(cache: string): string | undefined {
  try {
    const { payload } = JSON.parse(cache) as { payload?: unknown };
    const settings = (typeof payload === "string" ? JSON.parse(payload) : payload) as { settings?: { subscription_tier_display?: unknown } };
    const tier = settings?.settings?.subscription_tier_display;
    return typeof tier === "string" && tier.trim() ? tier.trim() : undefined;
  } catch {
    return undefined;
  }
}
export interface GrokBilling {
  config?: {
    creditUsagePercent?: number;
    currentPeriod?: { type?: string; end?: string };
  };
}
export function grokLimits(body: GrokBilling, now = Date.now()): UsageLimits {
  const used = body.config?.creditUsagePercent;
  if (typeof used !== "number" || !Number.isFinite(used))
    return { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "unsupported", message: "This sign-in reports no credits." } };
  const type = body.config?.currentPeriod?.type?.replace(/^USAGE_PERIOD_TYPE_/, "");
  const kind: UsageWindowKind = type === "WEEKLY" ? "weekly" : type === "MONTHLY" ? "monthly" : "other";
  const resetsAt = isoMs(body.config?.currentPeriod?.end);
  return {
    checkedAt: now,
    source: "probe",
    windows: [
      {
        id: "credits",
        kind,
        usedPercent: clampPercent(used),
        ...(kind === "weekly" ? { windowMinutes: WEEK } : kind === "monthly" ? { windowMinutes: MONTH } : {}),
        ...(resetsAt ? { resetsAt } : {}),
      },
    ],
  };
}
/** A JWT's `exp` in ms, without verifying it (only to skip a request bound to fail). */
function jwtExpiry(token: string): number | undefined {
  try {
    const exp = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}
/** Grok's own login only: an API key or a custom deployment is left to the CLI. */
export async function readGrokUsage(env: NodeJS.ProcessEnv = personEnvironment(), signal?: AbortSignal): Promise<UsageLimits> {
  const now = Date.now();
  if (env.XAI_API_KEY?.trim())
    return { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "unsupported", message: "Grok runs with an API key: no subscription credits." } };
  if (
    ["GROK_OIDC_ISSUER", "GROK_OAUTH2_ISSUER", "GROK_AUTH_PROVIDER_COMMAND", "GROK_LOCAL_AUTH", "GROK_CLI_CHAT_PROXY_BASE_URL", "GROK_CONFIG", "GROK_CONFIG_PATH"].some((name) => env[name]?.trim())
  )
    return { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "unsupported", message: "Custom Grok sign-in: credits are not read." } };
  const home = env.GROK_HOME?.trim() || join(homedir(), ".grok");
  for (const file of ["config.toml", "managed_config.toml", "requirements.toml"]) {
    const text = await readFile(join(home, file), "utf8").catch(() => "");
    // These sections change the account or the endpoint: leave them to the CLI.
    if (/^\s*(?:\[\[?\s*)?["']?(?:auth|grok_com_config|endpoints)["']?\s*[.\]=]/m.test(text))
      return { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "unsupported", message: "Custom Grok configuration: credits are not read." } };
  }
  let token: string | undefined;
  try {
    const credentials = JSON.parse(env.GROK_AUTH?.trim() || (await readFile(join(home, "auth.json"), "utf8"))) as Record<string, { key?: string; auth_mode?: string }>;
    const credential =
      credentials["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828"] ?? credentials["https://accounts.x.ai/sign-in"];
    token = credential?.auth_mode === "api_key" ? undefined : credential?.key?.trim();
  } catch {
    token = undefined;
  }
  if (!token) return { checkedAt: now, source: "probe", windows: [], unavailable: { reason: "signedOut", message: "Sign in with grok login." } };
  // The access token is short-lived and the Grok CLI renews it when it runs;
  // Cadrega never refreshes or writes credentials. An expired one is a failed
  // read (the last values stay, marked stale), not a signed-out account.
  const plan = grokPlan(await readFile(join(home, "settings_cache.json"), "utf8").catch(() => ""));
  const named = plan ? { plan } : {};
  const expired = { checkedAt: now, source: "probe" as const, windows: [], ...named, unavailable: { reason: "failed" as const, message: "Grok's saved sign-in has expired; it renews with the next Grok turn." } };
  if ((jwtExpiry(token) ?? Infinity) <= now) return expired;
  const response = await fetch("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
    headers: { Authorization: `Bearer ${token}` },
    signal: signal ?? AbortSignal.timeout(10_000),
  });
  if (response.status === 401 || response.status === 403) return expired;
  if (!response.ok) throw new Error(`Grok billing answered ${response.status}`);
  return { ...grokLimits((await response.json()) as GrokBilling, now), ...named };
}

/* ---------------------------------------------------------------- merging */

const ORDER: Record<UsageWindowKind, number> = { session: 0, weekly: 1, monthly: 2, other: 3 };
export const sortWindows = (windows: Iterable<UsageWindow>) =>
  [...windows].sort(
    (a, b) => ORDER[a.kind] - ORDER[b.kind] || Number(!!a.model) - Number(!!b.model) || a.id.localeCompare(b.id),
  );
const sameWindow = (a: UsageWindow, b: UsageWindow) =>
  a.id === b.id && a.kind === b.kind && a.usedPercent === b.usedPercent && a.resetsAt === b.resetsAt && a.windowMinutes === b.windowMinutes && a.model === b.model;

/**
 * Folds a sparse update onto what is published: windows upsert by id, a window
 * the update omits keeps its value, a missing reset or duration keeps the last
 * known one. An account that has no windows by nature stays so. Returns the
 * same object when nothing changed.
 */
export function applyUpdate(
  previous: UsageLimits | null | undefined,
  update: LimitsUpdate,
  source: UsageLimits["source"],
  now = Date.now(),
): UsageLimits | null | undefined {
  if (previous?.unavailable?.reason === "unsupported") return previous;
  const merged = new Map((previous?.windows ?? []).map((w) => [w.id, w] as const));
  let changed = !previous || !!previous.unavailable || !!previous.stale;
  for (const raw of update.windows) {
    let w = raw;
    if (raw.id === SCOPED_WINDOW) {
      const scoped = [...merged.values()].find((x) => x.model);
      if (!scoped) continue;
      w = { ...raw, id: scoped.id, model: scoped.model };
    }
    const old = merged.get(w.id);
    // The read said this verified Ultra account has no session limit: a turn's
    // headers do not bring it back.
    if (!old && w.kind === "session" && isUltra(previous?.plan) && previous?.windows.length) continue;
    const next: UsageWindow = {
      ...w,
      ...(w.resetsAt === undefined && old?.resetsAt !== undefined ? { resetsAt: old.resetsAt } : {}),
      ...(w.windowMinutes === undefined && old?.windowMinutes !== undefined ? { windowMinutes: old.windowMinutes } : {}),
    };
    // One point lower in the same window is rounding, not a refill: Claude's read
    // rounds up (33 %) and its events to the nearest point (32 %).
    if (old && next.resetsAt === old.resetsAt && next.usedPercent < old.usedPercent && old.usedPercent - next.usedPercent <= 1) continue;
    if (!old || !sameWindow(old, next)) {
      merged.set(w.id, next);
      changed = true;
    }
  }
  if (update.plan && update.plan !== previous?.plan) changed = true;
  if (update.credits && JSON.stringify(update.credits) !== JSON.stringify(previous?.credits)) changed = true;
  if (!changed) return previous;
  const { unavailable: _u, stale: _s, ...rest } = previous ?? ({} as Partial<UsageLimits>);
  return {
    ...rest,
    checkedAt: now,
    source,
    windows: sortWindows(merged.values()),
    ...(update.plan ?? previous?.plan ? { plan: update.plan ?? previous?.plan } : {}),
    ...(update.credits ?? previous?.credits ? { credits: update.credits ?? previous?.credits } : {}),
  };
}
/** After a read: a failure keeps the last good windows (marked stale);
 * "unsupported" and "signed out" are authoritative. */
export function afterRead(
  published: UsageLimits | null | undefined,
  read: UsageLimits,
): UsageLimits {
  if (read.unavailable?.reason === "failed" && published && published.windows.length)
    return { ...published, stale: true };
  return read;
}
/** A window whose reset has passed is full again until the next reading says
 * otherwise; when it refills next is unknown (a five-hour window starts at the
 * first use after a reset), so the time is dropped rather than guessed. */
export function settle(limits: UsageLimits | null | undefined, now = Date.now()): UsageLimits | null | undefined {
  if (!limits) return limits;
  let changed = false;
  const windows = limits.windows.map((w) => {
    if (w.resetsAt === undefined || w.resetsAt > now) return w;
    changed = true;
    const { resetsAt: _r, ...rest } = w;
    return { ...rest, usedPercent: 0 };
  });
  return changed ? { ...limits, windows } : limits;
}
