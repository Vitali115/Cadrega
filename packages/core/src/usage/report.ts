import type {
  TokenCounts,
  UsageEnvironment,
  UsageFigures,
  UsageGroupBy,
  UsageMetric,
  UsagePoint,
  UsageReport,
  UsageReportFilter,
  UsageResolution,
  UsageRow,
  UsageSeries,
  UsageSourceProvider,
} from "@cadrega/contracts";
import type { FileRow, SliceTurn, SliceUsage } from "./ledger";
import { lookup, price, type RateTable } from "./pricing";

/**
 * The usage window's figures (docs/usage.md): the ledger's tokens and turns of
 * a range, attributed to who and where.
 * - A transcript belongs to a Cadrega chat when its session is one of the
 *   chat's turns' native sessions (`turns.native.sessionId`); a sub-agent's
 *   file belongs to its parent's. Everything else is a session of its own,
 *   placed by its folder and its originator (Codex app, CLI, Claude Desktop…).
 * - Time comes from turns: Cadrega's own for its chats (Meta Code included,
 *   which writes no transcript Cadrega can read), the transcripts' for the rest.
 *   `agentMs` adds parallel turns up, `activeMs` is their union.
 * Pure: the worker hands it the slices, the core the attribution.
 */

export interface AttributionConversation {
  id: string;
  title: string;
  cwd: string;
  provider: string;
  instanceId?: string;
  bot?: { id: string; name: string };
  group?: boolean;
  projectless?: boolean;
  /** A fork: the chat it came from (its project is that chat's). */
  forkOf?: string;
  deleted?: boolean;
}
export interface AttributionTurn {
  conversationId: string;
  /** Native session or thread id; null on turns that never bound one. */
  session: string | null;
  instanceId: string;
  model: string;
  startedAt: number;
  endedAt: number | null;
  status: string;
  /** A fork's copy of its source's turn: the source counts it. */
  copy?: boolean;
}
export interface Attribution {
  conversations: AttributionConversation[];
  turns: AttributionTurn[];
  /** The person's home, for folders shown as ~/… */
  home?: string;
  /** Folders Bots work in, and where projectless chats live. */
  botsRoot?: string;
  chatsRoot?: string;
}
export interface ReportQuery {
  since: number;
  until: number;
  sinceDay: string;
  untilDay: string;
  timeZone: string;
  resolution: UsageResolution;
  groupBy?: UsageGroupBy;
  metric?: UsageMetric;
  search?: string;
  limit?: number;
  filter?: UsageReportFilter;
  now: number;
}

const QUARTER = 900_000;
const HOUR = 3_600_000;

export const zeroFigures = (): UsageFigures => ({
  tokens: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 },
  cost: 0,
  unpriced: 0,
  cacheSavings: 0,
  runs: 0,
  agentMs: 0,
  activeMs: 0,
  sessions: 0,
});
const total = (t: TokenCounts) => t.input + t.cachedInput + t.cacheWrite + t.output;

/** Where a native session ran, from its originator or entrypoint. */
export function environmentOf(provider: string, origin: string | null): UsageEnvironment {
  const o = (origin ?? "").toLowerCase();
  if (o.startsWith("cadrega")) return "cadrega";
  if (provider === "codex") {
    if (o === "codex desktop" || o === "codex_desktop") return "codex-app";
    if (o === "codex-tui" || o === "codex_cli_rs" || o === "codex-cli") return "codex-cli";
    if (o.includes("vscode") || o.includes("jetbrains") || o.includes("ide")) return "codex-ide";
    if (o.includes("exec") || o.includes("sdk")) return "codex-exec";
    return "other";
  }
  if (provider === "claude") {
    if (o === "cli") return "claude-cli";
    if (o === "claude-desktop") return "claude-desktop";
    if (o.includes("vscode") || o.includes("jetbrains") || o.includes("ide")) return "claude-ide";
    if (o.startsWith("sdk")) return "claude-sdk";
    return "other";
  }
  if (provider === "grok") return "grok-cli";
  if (provider === "antigravity") return "antigravity";
  if (provider === "opencode") return "opencode";
  // Mistral Vibe's own CLI (its ACP agent, vibe-acp, when Cadrega did not start it).
  if (provider === "mistral") return "vibe-cli";
  return "other";
}

/** A folder's project: its repository, not the worktree it ran in. */
export function projectOf(cwd: string, roots: string[], att: Attribution): string {
  let path = cwd.replace(/\/+$/, "");
  if (!path) return "";
  if (att.botsRoot && (path === att.botsRoot || path.startsWith(att.botsRoot + "/"))) return "bots";
  if (att.chatsRoot && (path === att.chatsRoot || path.startsWith(att.chatsRoot + "/"))) return "chats";
  // Scratch folders: the system's temporary ones and Claude Desktop's.
  if (/^\/(private\/)?(var\/folders|tmp)\//.test(path) || path.includes("/Library/Application Support/Claude/")) return "temp";
  // Cadrega's fork worktrees and sibling worktree folders belong to their repository.
  const fork = path.indexOf("/.cadrega/worktrees/");
  if (fork > 0) path = path.slice(0, fork);
  const sibling = path.match(/^(.*?)\.worktrees\/[^/]+/);
  if (sibling) path = sibling[1]!;
  // Codex app worktrees: ~/.codex/worktrees/<id>/<repository name>/…
  const codex = path.match(/\/\.codex\/worktrees\/[^/]+\/([^/]+)/);
  if (codex) {
    const name = codex[1]!;
    const root = roots.find((r) => r.slice(r.lastIndexOf("/") + 1) === name);
    if (root) return root;
  }
  let best = "";
  for (const root of roots) if ((path === root || path.startsWith(root + "/")) && root.length > best.length) best = root;
  return best || path;
}

/** Local calendar parts of an instant in a zone. */
function partsFormatter(timeZone: string) {
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  } catch {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  }
  const cache = new Map<number, { day: string; hour: number }>();
  return (at: number) => {
    const q = Math.floor(at / QUARTER);
    let v = cache.get(q);
    if (!v) {
      const p = Object.fromEntries(f.formatToParts(new Date(q * QUARTER)).map((x) => [x.type, x.value]));
      v = { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
      cache.set(q, v);
    }
    return v;
  };
}
/** Epoch ms of a local day's midnight in a zone. */
export function zonedMidnight(day: string, timeZone: string) {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (at: number) => {
    try {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
          .formatToParts(new Date(at))
          .map((x) => [x.type, x.value]),
      );
      return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - at;
    } catch {
      return 0;
    }
  };
  let at = guess - offset(guess);
  at = guess - offset(at);
  return at;
}
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const mondayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
};

/** Merged, sorted intervals. */
function union(spans: Array<[number, number]>) {
  spans.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of spans) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}
const length = (spans: Array<[number, number]>) => spans.reduce((n, [s, e]) => n + (e - s), 0);

interface Owner {
  conversation?: AttributionConversation;
  /** The session a row stands for: the chat, or the native root session. */
  key: string;
  provider: UsageSourceProvider;
  series: string;
  instanceId?: string;
  environment: UsageEnvironment;
  project: string;
  title: string | null;
  bot?: { id: string; name: string };
}

export function buildReport(
  query: ReportQuery,
  slices: { files: FileRow[]; usage: SliceUsage[]; turns: SliceTurn[] },
  att: Attribution,
  rates: RateTable,
  coverage: UsageReport["coverage"],
  status: { scannedAt: number | null; scanning: boolean },
): UsageReport {
  const { since, until, now } = query;
  const filter = query.filter ?? {};
  const byId = new Map(att.conversations.map((c) => [c.id, c] as const));
  // A session is the chat's that ran it; forks repeat their source's turns as copies.
  const sessionChat = new Map<string, string>();
  for (const t of att.turns) if (t.session && t.copy) sessionChat.set(t.session, t.conversationId);
  for (const t of att.turns) if (t.session && !t.copy) sessionChat.set(t.session, t.conversationId);
  const roots = [...new Set(att.conversations.filter((c) => !c.bot && !c.projectless && !c.group && !c.forkOf && c.cwd).map((c) => c.cwd.replace(/\/+$/, "")))];
  const filesById = new Map(slices.files.map((f) => [f.id, f] as const));
  const filesBySession = new Map<string, FileRow>();
  for (const f of slices.files) if (f.session && !f.subagent) filesBySession.set(f.session, f);

  const projectOfChat = (c: AttributionConversation): string => {
    if (c.bot) return "bots";
    if (c.projectless) return "chats";
    const source = c.forkOf ? byId.get(c.forkOf) : undefined;
    return projectOf(source && !source.forkOf ? source.cwd : c.cwd, roots, att);
  };
  const chatOwner = (c: AttributionConversation, provider: string, instanceId?: string): Owner => {
    const instance = instanceId ?? c.instanceId ?? `${c.provider}:default`;
    return {
      conversation: c,
      key: c.id,
      provider: provider as UsageSourceProvider,
      series: instance,
      instanceId: instance,
      environment: "cadrega",
      project: projectOfChat(c),
      // Titles are a chat's first words: one line.
      title: c.title.replace(/\s+/g, " ").trim(),
      ...(c.bot ? { bot: c.bot } : {}),
    };
  };
  const fileOwners = new Map<number, Owner>();
  const ownerOfFile = (f: FileRow): Owner => {
    let owner = fileOwners.get(f.id);
    if (owner) return owner;
    // A sub-agent counts for its parent's session, a few levels up at most.
    let root = f;
    for (let i = 0; i < 4 && root.subagent && root.parent; i++) {
      const parent = filesBySession.get(root.parent);
      if (!parent) {
        root = { ...root, session: root.parent, subagent: false };
        break;
      }
      root = parent;
    }
    const chatId = sessionChat.get(root.session) ?? sessionChat.get(f.session);
    const chat = chatId ? byId.get(chatId) : undefined;
    const provider = f.provider as UsageSourceProvider;
    owner = chat
      ? chatOwner(chat, provider, f.instance)
      : {
          key: `session:${provider}:${root.session || f.id}`,
          provider,
          series: f.instance,
          instanceId: f.instance,
          environment: environmentOf(provider, root.origin ?? f.origin),
          project: projectOf(root.cwd ?? f.cwd ?? "", roots, att),
          title: root.title ?? f.title,
        };
    fileOwners.set(f.id, owner);
    return owner;
  };
  const passes = (o: Owner) =>
    (!filter.environment || o.environment === filter.environment) &&
    (!filter.series || o.series === filter.series) &&
    (!filter.cwd || o.project === filter.cwd) &&
    (!filter.conversationId || o.key === filter.conversationId);

  // ---- buckets
  const parts = partsFormatter(query.timeZone);
  const bucketOf = (at: number) => {
    const p = parts(at);
    if (query.resolution === "hour") return `${p.day}|${p.hour}`;
    if (query.resolution === "day") return p.day;
    if (query.resolution === "week") return mondayOf(p.day);
    return `${p.day.slice(0, 7)}-01`;
  };
  const points = new Map<string, UsagePoint>();
  {
    // Every bucket of the range, empty ones included, in order.
    let day = query.sinceDay;
    while (day <= query.untilDay) {
      if (query.resolution === "hour") {
        const start = zonedMidnight(day, query.timeZone);
        for (let h = 0; h < 24; h++) points.set(`${day}|${h}`, { start: start + h * HOUR, day, hour: h, parts: {}, activeMs: 0 });
      } else {
        const key = query.resolution === "day" ? day : query.resolution === "week" ? mondayOf(day) : `${day.slice(0, 7)}-01`;
        if (!points.has(key)) points.set(key, { start: zonedMidnight(key < query.sinceDay ? query.sinceDay : key, query.timeZone), day: key, parts: {}, activeMs: 0 });
      }
      day = nextDay(day);
    }
  }
  const seriesKeys = new Map<string, UsageSeries>();
  const part = (point: UsagePoint, series: string) => (point.parts[series] ??= { tokens: 0, cost: 0, activeMs: 0 });

  // ---- rows
  const groupBy = query.groupBy;
  const rows = new Map<string, UsageRow & { _sessions: Set<string>; _spans: Array<[number, number]>; _models: Set<string> }>();
  const rowKeys = (o: Owner, model?: string): Array<{ id: string; make: () => Omit<UsageRow, "figures" | "models" | "lastAt"> }> => {
    if (!groupBy) return [];
    switch (groupBy) {
      case "chat":
        return [{ id: o.key, make: () => ({ id: o.key, label: o.title || (o.conversation ? "Untitled chat" : "Untitled session"), provider: o.provider, ...(o.instanceId ? { instanceId: o.instanceId } : {}), ...(o.conversation ? { conversationId: o.conversation.id } : {}), ...(o.bot ? { bot: o.bot } : {}), environment: o.environment, cwd: o.project }) }];
      case "project":
        return [{ id: o.project || "none", make: () => ({ id: o.project || "none", label: o.project, cwd: o.project }) }];
      case "account":
        return [{ id: o.series, make: () => ({ id: o.series, label: o.series, provider: o.provider, ...(o.instanceId ? { instanceId: o.instanceId } : {}) }) }];
      case "model":
        return model ? [{ id: model, make: () => ({ id: model, label: model, provider: o.provider }) }] : [];
      case "bot":
        return o.bot ? [{ id: o.bot.id, make: () => ({ id: o.bot!.id, label: o.bot!.name, bot: o.bot, provider: o.provider }) }] : [];
      case "environment":
        return [{ id: o.environment, make: () => ({ id: o.environment, label: o.environment, environment: o.environment }) }];
    }
  };
  const rowFor = (id: string, make: () => Omit<UsageRow, "figures" | "models" | "lastAt">) => {
    let row = rows.get(id);
    if (!row) rows.set(id, (row = { ...make(), models: [], lastAt: 0, figures: zeroFigures(), _sessions: new Set(), _spans: [], _models: new Set() }));
    return row;
  };
  const totals = zeroFigures();
  const allSessions = new Set<string>();
  const unpricedModels = new Set<string>();
  const addTokens = (f: UsageFigures, counts: SliceUsage["counts"], cost: number, unpriced: number, savings: number) => {
    f.tokens.input += counts[0];
    f.tokens.cachedInput += counts[1];
    f.tokens.cacheWrite += counts[2];
    f.tokens.output += counts[4];
    f.tokens.reasoning += counts[5];
    f.cost += cost;
    f.unpriced += unpriced;
    f.cacheSavings += savings;
  };

  for (const u of slices.usage) {
    const at = u.q * QUARTER;
    if (at < since || at >= until) continue;
    const f = filesById.get(u.file);
    if (!f) continue;
    const o = ownerOfFile(f);
    if (!passes(o) || (filter.model && u.model !== filter.model)) continue;
    const tokens = { input: u.counts[0], cachedInput: u.counts[1], cacheWrite: u.counts[2], cacheWrite1h: u.counts[3], output: u.counts[4], reasoning: u.counts[5] };
    const priced = price(lookup(rates, u.model), u.tier, tokens);
    // What the harness reported (Grok) wins over the list price.
    const cost = u.cost > 0 ? u.cost : (priced?.cost ?? 0);
    const unpriced = u.cost > 0 || priced ? 0 : total(tokens);
    if (unpriced) unpricedModels.add(u.model);
    const savings = priced?.savings ?? 0;
    addTokens(totals, u.counts, cost, unpriced, savings);
    allSessions.add(o.key);
    seriesKeys.set(o.series, { key: o.series, provider: o.provider, ...(o.instanceId ? { instanceId: o.instanceId } : {}) });
    const point = points.get(bucketOf(at));
    if (point) {
      const p = part(point, o.series);
      p.tokens += total(tokens);
      p.cost += cost;
    }
    for (const { id, make } of rowKeys(o, u.model)) {
      const row = rowFor(id, make);
      addTokens(row.figures, u.counts, cost, unpriced, savings);
      row._sessions.add(o.key);
      row._models.add(u.model);
      row.lastAt = Math.max(row.lastAt, at + QUARTER);
    }
  }

  // ---- time: Cadrega's turns for its chats, the transcripts' for everything else
  interface Span {
    owner: Owner;
    model?: string;
    start: number;
    end: number;
  }
  // A Cadrega turn names the model it chose ("grok-4.7"); its transcript, the one
  // that answered ("grok-4.7-build"): the model rows use the transcript's name.
  const sessionModels = new Map<string, Set<string>>();
  for (const u of slices.usage) {
    const f = filesById.get(u.file);
    if (!f?.session) continue;
    const set = sessionModels.get(f.session) ?? new Set<string>();
    set.add(u.model);
    sessionModels.set(f.session, set);
  }
  const answered = (model: string, session: string | null) => {
    const models = session ? sessionModels.get(session) : undefined;
    if (!models || !model || models.has(model)) return model;
    const base = model.replace(/\[.*$/, "");
    return [...models].find((m) => m.startsWith(base) || base.startsWith(m)) ?? model;
  };
  const spans: Span[] = [];
  for (const t of att.turns) {
    if (!t.startedAt || t.copy) continue; // legacy turns kept no start; copies are the source's
    const end = t.endedAt ?? (t.status === "running" ? now : null);
    if (end === null || end < since || t.startedAt >= until) continue;
    const c = byId.get(t.conversationId);
    if (!c || c.group) continue;
    const provider = t.instanceId.slice(0, t.instanceId.indexOf(":")) || c.provider;
    const owner = chatOwner(c, provider, t.instanceId);
    spans.push({ owner, model: answered(t.model, t.session), start: t.startedAt, end: Math.max(end, t.startedAt) });
  }
  for (const t of slices.turns) {
    const f = filesById.get(t.file);
    if (!f || f.subagent) continue;
    const owner = ownerOfFile(f);
    if (owner.conversation) continue; // Cadrega's own turns already count it
    spans.push({ owner, ...(t.model ? { model: t.model } : {}), start: t.start, end: t.end });
  }
  const bySeries = new Map<string, Array<[number, number]>>();
  const every: Array<[number, number]> = [];
  for (const s of spans) {
    if (!passes(s.owner) || (filter.model && s.model && s.model !== filter.model)) continue;
    const start = Math.max(s.start, since),
      end = Math.min(s.end, until, now);
    if (end <= start) continue;
    const startsHere = s.start >= since;
    totals.agentMs += end - start;
    if (startsHere) totals.runs++;
    allSessions.add(s.owner.key);
    every.push([start, end]);
    seriesKeys.set(s.owner.series, { key: s.owner.series, provider: s.owner.provider, ...(s.owner.instanceId ? { instanceId: s.owner.instanceId } : {}) });
    const list = bySeries.get(s.owner.series) ?? [];
    list.push([start, end]);
    bySeries.set(s.owner.series, list);
    for (const { id, make } of rowKeys(s.owner, s.model)) {
      const row = rowFor(id, make);
      row.figures.agentMs += end - start;
      if (startsHere) row.figures.runs++;
      row._sessions.add(s.owner.key);
      row._spans.push([start, end]);
      if (s.model) row._models.add(s.model);
      row.lastAt = Math.max(row.lastAt, end);
    }
  }
  const merged = union(every);
  totals.activeMs = length(merged);
  totals.sessions = allSessions.size;
  // Each bucket's active time, per series and in all.
  const ordered = [...points.values()].sort((a, b) => a.start - b.start);
  const distribute = (spansOf: Array<[number, number]>, put: (point: UsagePoint, ms: number) => void) => {
    let i = 0;
    for (const [s, e] of spansOf) {
      while (i < ordered.length - 1 && ordered[i + 1]!.start <= s) i++;
      for (let j = i; j < ordered.length; j++) {
        const p = ordered[j]!;
        const next = j + 1 < ordered.length ? ordered[j + 1]!.start : until;
        if (p.start >= e) break;
        const ms = Math.min(e, next) - Math.max(s, p.start);
        if (ms > 0) put(p, ms);
      }
    }
  };
  distribute(merged, (p, ms) => (p.activeMs += ms));
  for (const [series, list] of bySeries) distribute(union(list), (p, ms) => (part(p, series).activeMs += ms));

  // ---- rows out
  const metric = query.metric ?? "time";
  const value = (f: UsageFigures) => (metric === "cost" ? f.cost : metric === "tokens" ? total(f.tokens) : f.activeMs);
  const needle = query.search?.trim().toLowerCase();
  let out: UsageRow[] = [...rows.values()].map(({ _sessions, _spans, _models, ...row }) => {
    row.figures.sessions = _sessions.size;
    row.figures.activeMs = length(union(_spans));
    row.models = [..._models];
    return row;
  });
  if (needle) out = out.filter((r) => `${r.label} ${r.detail ?? ""} ${r.cwd ?? ""} ${r.models.join(" ")}`.toLowerCase().includes(needle));
  out.sort((a, b) => value(b.figures) - value(a.figures) || total(b.figures.tokens) - total(a.figures.tokens) || b.lastAt - a.lastAt);
  const rowCount = out.length;
  out = out.slice(0, query.limit ?? 100);

  const series = [...seriesKeys.values()].sort((a, b) => a.key.localeCompare(b.key));
  return {
    sinceDay: query.sinceDay,
    untilDay: query.untilDay,
    timeZone: query.timeZone,
    resolution: query.resolution,
    total: totals,
    series,
    points: ordered,
    rows: out,
    rowCount,
    coverage,
    pricing: { source: rates.source, fetchedAt: rates.fetchedAt, unpricedModels: [...unpricedModels].sort() },
    scannedAt: status.scannedAt,
    scanning: status.scanning,
  };
}
