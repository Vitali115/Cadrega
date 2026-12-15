/**
 * Line parsers for the CLIs' own transcripts, so turns run outside Cadrega
 * count too (the approach of ccusage and T3 Code), and so every response, turn
 * and folder can be attributed later (docs/usage.md):
 * - Claude Code: `<CLAUDE_CONFIG_DIR>/projects/**\/*.jsonl`, `message.usage` of
 *   assistant records, repeated once per content block: keep the first per
 *   message and request id. A turn runs from a prompt to the last record
 *   before the next one; `cwd`, `entrypoint` and `customTitle` describe it.
 * - Codex: `<CODEX_HOME>/sessions/**\/*.jsonl[.zst]`, `token_count` events; the
 *   model comes from the last `turn_context`, `last_token_usage` is the delta,
 *   `input_tokens` includes the cached part, and `rate_limits` rides along.
 *   `task_started` / `task_complete` bound a turn; `session_meta` gives the
 *   folder, the originator and, for a sub-agent, the parent thread.
 * - Grok: `<GROK_HOME>/sessions/**\/updates.jsonl`, `turn_completed` updates,
 *   per model when `modelUsage` is present, with their cost and duration.
 * Pure: the scanner feeds lines, nothing here touches the disk. Every state is
 * plain JSON, kept with the file so a grown file resumes where it stopped.
 */

export type TranscriptProvider = "codex" | "claude" | "grok";

export interface Tokens {
  input: number;
  cachedInput: number;
  /** All cache writes; `cacheWrite1h` is the part kept an hour (priced higher). */
  cacheWrite: number;
  output: number;
  reasoning: number;
  cacheWrite1h?: number;
}
/** Pricing tier of a response: standard, Codex's priority ("fast") or flex. */
export type Tier = "" | "priority" | "flex";
export interface UsageRecord {
  at: number;
  model: string;
  tokens: Tokens;
  /** For cross-file de-duplication; null when the record is unique by nature. */
  key: string | null;
  tier?: Tier;
  /** What the harness itself said the response cost, in dollars. */
  cost?: number;
  /** A fork's copy of its source's history: counted only if the source is not. */
  copy?: boolean;
}
/** A change of a Codex main-allowance window, read from a rollout. */
export interface LimitSample {
  at: number;
  windowId: "primary" | "secondary";
  usedPercent: number;
  resetsAt: number;
  windowMinutes: number;
}
/** A turn of the session: from the prompt to its last record. */
export interface TurnSpan {
  start: number;
  end: number;
  /** The model that answered last in the turn. */
  model?: string;
}
/** What a file says about its session, kept in its state. */
export interface Facts {
  session: string;
  /** Codex sub-agent or fork: the thread it came from. */
  parent?: string;
  cwd?: string;
  /** Codex `originator`, Claude `entrypoint`. */
  origin?: string;
  title?: string;
  branch?: string;
  /** A sub-agent's file: its tokens count, its turns are inside the parent's. */
  subagent?: boolean;
  /** Timestamp of the first record. */
  firstAt?: number;
  lastAt?: number;
}
export interface Parsed {
  records?: UsageRecord[];
  limits?: LimitSample[];
  turn?: TurnSpan;
}

const int = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
const time = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};
const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
const text = (value: unknown, max = 160) => {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/\s+/g, " ").trim();
  return line ? (line.length > max ? `${line.slice(0, max - 1)}…` : line) : undefined;
};
export const tokenSum = (t: Tokens) => t.input + t.cachedInput + t.cacheWrite + t.output;
const parse = (line: string) => {
  try {
    return object(JSON.parse(line));
  } catch {
    return null;
  }
};
const seen = (facts: Facts, at: number | null) => {
  if (at === null) return;
  if (!facts.firstAt || at < facts.firstAt) facts.firstAt = at;
  if (!facts.lastAt || at > facts.lastAt) facts.lastAt = at;
};

/** Byte markers a line must contain before it is worth a JSON.parse. */
export const MARKERS: Record<TranscriptProvider, string[]> = {
  claude: ['"usage"', '"type":"user"', '"custom-title"', '"type":"summary"'],
  codex: [
    '"token_count"',
    '"turn_context"',
    '"session_meta"',
    '"task_started"',
    '"task_complete"',
    '"turn_aborted"',
    '"thread_settings_applied"',
    '"user_message"',
  ],
  grok: ['"turn_completed"', '"user_message_chunk"'],
};
/** Codex writes `type` within the first bytes of a line: only they are searched,
 * so a megabyte of tool output that quotes a marker is not parsed. */
export const MARKER_WINDOW: Record<TranscriptProvider, number> = { codex: 200, claude: Infinity, grok: Infinity };

/** The ISO timestamp of a line without parsing it, for turn ends. */
export function lineTime(line: Buffer): number | null {
  const at = line.indexOf('"timestamp":"');
  if (at === -1) return null;
  const value = line.toString("latin1", at + 13, at + 13 + 40);
  const end = value.indexOf('"');
  if (end < 10) return null;
  const parsed = Date.parse(value.slice(0, end));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Cadrega's own instructions open its prompts: not a title. */
const promptTitle = (value: unknown) => {
  const line = text(value, 400);
  if (!line || line.startsWith("Cadrega runtime instructions") || line.startsWith("<")) return undefined;
  return text(line);
};

/* ------------------------------------------------------------ Claude Code */

export interface ClaudeState {
  facts: Facts;
  /** The open turn's prompt, and the last record seen after it. */
  turnStart: number;
  lastAt: number;
  model?: string;
}
export const claudeState = (subagent = false): ClaudeState => ({
  facts: { session: "", ...(subagent ? { subagent: true } : {}) },
  turnStart: 0,
  lastAt: 0,
});

/** A prompt opens a turn; tool results and the CLI's own notes do not. */
function claudePrompt(r: Record<string, unknown>) {
  if (r.isMeta === true || r.isSidechain === true || "toolUseResult" in r) return false;
  const content = object(r.message)?.content;
  if (typeof content === "string") return true;
  return Array.isArray(content) && content.some((c) => object(c)?.type === "text" || object(c)?.type === "image") &&
    !content.some((c) => object(c)?.type === "tool_result");
}

export function parseClaudeLine(line: string, state: ClaudeState = claudeState(), at: number | null = null): Parsed | null {
  const facts = state.facts;
  // The last record before this line: where an open turn ends if this is a prompt.
  const before = state.lastAt;
  if (at !== null && at > state.lastAt) state.lastAt = at;
  seen(facts, at);
  if (!line.includes('"usage"') && !line.includes('"type":"user"') && !line.includes('"custom-title"') && !line.includes('"type":"summary"'))
    return null;
  const r = parse(line);
  if (!r) return null;
  if (typeof r.sessionId === "string" && r.sessionId && !facts.session) facts.session = r.sessionId;
  if (r.type === "custom-title") {
    facts.title = text(r.customTitle) ?? facts.title;
    return null;
  }
  if (r.type === "summary") {
    facts.title ??= text(r.summary);
    return null;
  }
  if (typeof r.cwd === "string" && r.cwd) facts.cwd = r.cwd;
  if (typeof r.entrypoint === "string" && r.entrypoint) facts.origin = r.entrypoint;
  if (typeof r.gitBranch === "string" && r.gitBranch && r.gitBranch !== "HEAD") facts.branch = r.gitBranch;
  if (r.isSidechain === true) facts.subagent = true;
  const when = time(r.timestamp);
  // A fork opens with its source's history, each record marked `forkedFrom`:
  // those turns were the source's, and their tokens count for it first.
  const copy = !!object(r.forkedFrom);
  if (r.type === "user") {
    if (copy) return null;
    if (when === null || !claudePrompt(r)) return null;
    const content = object(r.message)?.content;
    facts.title ??= promptTitle(typeof content === "string" ? content : Array.isArray(content) ? object(content.find((c) => object(c)?.type === "text"))?.text : undefined);
    if (facts.subagent) return null;
    const open = state.turnStart;
    state.turnStart = when;
    state.lastAt = Math.max(state.lastAt, when);
    // The turn before this prompt ended at its last record.
    return open ? { turn: { start: open, end: Math.min(when, Math.max(open, before)), ...(state.model ? { model: state.model } : {}) } } : null;
  }
  if (r.type !== "assistant") return null;
  const message = object(r.message);
  const usage = object(message?.usage);
  if (!message || !usage) return null;
  const model = typeof message.model === "string" ? message.model : "";
  // "<synthetic>" marks the CLI's own notices: no model ran.
  if (when === null || !model || model === "<synthetic>") return null;
  const write = int(usage.cache_creation_input_tokens);
  const write1h = Math.min(write, int(object(usage.cache_creation)?.ephemeral_1h_input_tokens));
  const tokens: Tokens = {
    input: int(usage.input_tokens),
    cachedInput: int(usage.cache_read_input_tokens),
    cacheWrite: write,
    output: int(usage.output_tokens),
    // Anthropic folds thinking into output and does not break it out.
    reasoning: 0,
    ...(write1h ? { cacheWrite1h: write1h } : {}),
  };
  if (!tokenSum(tokens)) return null;
  const id = typeof message.id === "string" ? message.id : "";
  const request = typeof r.requestId === "string" ? r.requestId : "";
  const cost = typeof r.costUSD === "number" && r.costUSD > 0 ? r.costUSD : undefined;
  if (!copy) state.model = model;
  return {
    records: [{ at: when, model, tokens, key: id || request ? `${id}:${request}` : null, ...(usage.speed === "fast" ? { tier: "priority" as const } : {}), ...(cost ? { cost } : {}), ...(copy ? { copy } : {}) }],
  };
}
/** The turn still open at the end of what was read, if any. */
export const claudeOpenTurn = (state: ClaudeState): TurnSpan | null =>
  state.turnStart && !state.facts.subagent
    ? { start: state.turnStart, end: Math.max(state.turnStart, state.lastAt), ...(state.model ? { model: state.model } : {}) }
    : null;

/* ------------------------------------------------------------------ Codex */

/** Rolling state of one rollout, kept with the file so a grown file resumes. */
export interface CodexState {
  model: string;
  session: string;
  last: string | null;
  sawMeta: boolean;
  /** A fork or sub-agent rollout opens with the parent's history re-stamped in one burst. */
  forkCopies: boolean;
  forkAnchor: number;
  /** Last value per window, to keep only the changes. */
  limits: Record<string, string>;
  facts?: Facts;
  tier?: Tier;
  turnStart?: number;
  lastAt?: number;
}
export const codexState = (): CodexState => ({
  model: "",
  session: "",
  last: null,
  sawMeta: false,
  forkCopies: false,
  forkAnchor: 0,
  limits: {},
  facts: { session: "" },
  tier: "",
  turnStart: 0,
  lastAt: 0,
});
/** The copies land within milliseconds; a real turn takes seconds (ccusage uses 1 s too). */
const FORK_COPY_GAP = 1000;
const parentOf = (payload: Record<string, unknown>) => {
  if (typeof payload.forked_from_id === "string") return { id: payload.forked_from_id, subagent: false };
  const spawn = object(object(object(payload.source)?.subagent)?.thread_spawn);
  return typeof spawn?.parent_thread_id === "string" ? { id: spawn.parent_thread_id, subagent: true } : null;
};
const tierOf = (value: unknown): Tier => (value === "priority" || value === "fast" ? "priority" : value === "flex" ? "flex" : "");

export function parseCodexLine(line: string, state: CodexState, at: number | null = null): Parsed | null {
  const facts = (state.facts ??= { session: state.session });
  if (at !== null && at > (state.lastAt ?? 0)) state.lastAt = at;
  seen(facts, at);
  const r = parse(line);
  const payload = object(r?.payload);
  if (!r || !payload) return null;
  if (r.type === "session_meta") {
    // Only the first meta is this file's; a fork repeats its ancestors' after it.
    if (state.sawMeta) return null;
    state.sawMeta = true;
    const id = payload.id ?? payload.session_id;
    if (typeof id === "string") state.session = facts.session = id;
    if (typeof payload.cwd === "string") facts.cwd = payload.cwd;
    if (typeof payload.originator === "string") facts.origin = payload.originator;
    const branch = object(payload.git)?.branch;
    if (typeof branch === "string" && branch) facts.branch = branch;
    const when = time(r.timestamp);
    const parent = parentOf(payload);
    if (parent) {
      facts.parent = parent.id;
      if (parent.subagent) facts.subagent = true;
      if (when !== null) {
        state.forkCopies = true;
        state.forkAnchor = when;
      }
    }
    return null;
  }
  if (r.type === "turn_context") {
    if (typeof payload.model === "string") state.model = payload.model;
    if ("service_tier" in payload) state.tier = tierOf(payload.service_tier);
    if (typeof payload.cwd === "string" && !facts.cwd) facts.cwd = payload.cwd;
    return null;
  }
  const kind = payload.type;
  const when = time(r.timestamp);
  if (when === null) return null;
  // A fork's copied history (tokens, limits and turns alike) was counted in the
  // parent's rollout; the first event after a real pause ends the burst.
  if (state.forkCopies) {
    if (when - state.forkAnchor < FORK_COPY_GAP) {
      state.forkAnchor = when;
      return null;
    }
    state.forkCopies = false;
  }
  if (kind === "thread_settings_applied") {
    const settings = object(payload.thread_settings);
    if (settings && "service_tier" in settings) state.tier = tierOf(settings.service_tier);
    return null;
  }
  if (kind === "user_message") {
    facts.title ??= promptTitle(payload.message);
    return null;
  }
  if (kind === "task_started") {
    state.turnStart = time(payload.started_at) ?? when;
    return null;
  }
  if (kind === "task_complete" || kind === "turn_aborted") {
    const start = time(payload.started_at) ?? (state.turnStart || null);
    const end = time(payload.completed_at) ?? when;
    state.turnStart = 0;
    if (start === null || facts.subagent) return null;
    const duration = int(payload.duration_ms);
    return { turn: { start, end: duration ? Math.max(end, start + duration) : Math.max(end, start), ...(state.model ? { model: state.model } : {}) } };
  }
  if (kind !== "token_count") return null;
  const out: Parsed = {};
  // Limits ride on every token_count: keep the changes of the main allowance.
  const rate = object(payload.rate_limits);
  const limitId = rate?.limit_id ?? rate?.limitId;
  if (rate && (!limitId || limitId === "codex")) {
    for (const windowId of ["primary", "secondary"] as const) {
      const w = object(rate[windowId]);
      const used = w?.used_percent ?? w?.usedPercent;
      if (!w || typeof used !== "number") continue;
      const resets = time(w.resets_at ?? w.resetsAt) ?? 0;
      const minutes = int(w.window_minutes ?? w.windowDurationMins);
      const signature = `${used}|${resets}`;
      if (state.limits[windowId] === signature) continue;
      state.limits[windowId] = signature;
      (out.limits ??= []).push({ at: when, windowId, usedPercent: used, resetsAt: resets, windowMinutes: minutes });
    }
  }
  const last = object(object(payload.info)?.last_token_usage);
  // Before its turn_context the model is unknown: skip without consuming the
  // duplicate signature, or the copy sent once the model is known would be lost.
  if (!last || !state.model) return out.limits ? out : null;
  // Codex repeats an unchanged token_count at some stream boundaries.
  const signature = JSON.stringify(last);
  if (signature === state.last) return out.limits ? out : null;
  state.last = signature;
  const input = int(last.input_tokens),
    cachedInput = int(last.cached_input_tokens),
    cacheWrite = int(last.cache_write_input_tokens),
    output = int(last.output_tokens);
  const tokens: Tokens = {
    input: Math.max(0, input - cachedInput - cacheWrite),
    cachedInput,
    cacheWrite,
    output,
    reasoning: Math.min(output, int(last.reasoning_output_tokens)),
  };
  if (tokenSum(tokens)) out.records = [{ at: when, model: state.model, tokens, key: null, ...(state.tier ? { tier: state.tier } : {}) }];
  return out.records || out.limits ? out : null;
}
export const codexOpenTurn = (state: CodexState): TurnSpan | null =>
  state.turnStart && !state.facts?.subagent
    ? { start: state.turnStart, end: Math.max(state.turnStart, state.lastAt ?? 0), ...(state.model ? { model: state.model } : {}) }
    : null;

/* ------------------------------------------------------------------- Grok */

export interface GrokState {
  facts: Facts;
}
export const grokState = (cwd?: string): GrokState => ({ facts: { session: "", ...(cwd ? { cwd } : {}) } });
/** Grok bills in ticks: 10^10 per dollar. */
const TICKS = 1e10;
const grokTokens = (value: unknown): Tokens | null => {
  const u = object(value);
  if (!u) return null;
  const cachedInput = int(u.cachedReadTokens),
    cacheWrite = int(u.cacheCreationTokens),
    output = int(u.outputTokens);
  return {
    // Grok's inputTokens include the cached part, like Codex.
    input: Math.max(0, int(u.inputTokens) - cachedInput - cacheWrite),
    cachedInput,
    cacheWrite,
    output,
    reasoning: Math.min(output, int(u.reasoningTokens)),
  };
};
export function parseGrokLine(line: string, state: GrokState = grokState()): Parsed | null {
  const r = parse(line);
  const params = object(r?.params);
  const update = object(params?.update);
  if (!params || !update) return null;
  const facts = state.facts;
  if (typeof params.sessionId === "string" && !facts.session) facts.session = params.sessionId;
  if (update.sessionUpdate === "user_message_chunk") {
    facts.title ??= promptTitle(object(update.content)?.text);
    return null;
  }
  if (update.sessionUpdate !== "turn_completed") return null;
  const usage = object(update.usage);
  const meta = object(params._meta);
  const at = time(meta?.agentTimestampMs) ?? time(r?.timestamp);
  if (at === null) return null;
  seen(facts, at);
  const session = facts.session;
  const elapsed = int(update.elapsed_ms);
  const out: Parsed = elapsed ? { turn: { start: at - elapsed, end: at } } : {};
  if (!usage) return out.turn ? out : null;
  const prompt = typeof update.prompt_id === "string" ? update.prompt_id : null;
  const records: UsageRecord[] = [];
  const cost = (value: Record<string, unknown> | null) => {
    const ticks = int(value?.costUsdTicks);
    return ticks ? { cost: ticks / TICKS } : {};
  };
  const perModel = object(usage.modelUsage);
  for (const [model, value] of Object.entries(perModel ?? {})) {
    const tokens = grokTokens(value);
    if (model && tokens && tokenSum(tokens))
      records.push({ at, model, tokens, key: prompt ? `${session}:${prompt}:${model}` : null, ...cost(object(value)) });
  }
  if (!records.length) {
    const tokens = grokTokens(usage);
    if (tokens && tokenSum(tokens))
      records.push({ at, model: "grok", tokens, key: prompt ? `${session}:${prompt}:grok` : null, ...cost(usage) });
  }
  if (records.length) out.records = records;
  if (out.turn && records[0]) out.turn.model = records[0].model;
  return out.records || out.turn ? out : null;
}
