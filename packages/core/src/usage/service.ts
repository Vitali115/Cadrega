import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type {
  UsageAccount,
  UsageHistory,
  UsageLimitPoint,
  UsageLimits,
  UsageProvider,
  UsagePush,
  UsageReport,
  UsageReportFilter,
  UsageGroupBy,
  UsageMetric,
  UsageResolution,
  UsageSnapshot,
  UsageWindowKind,
} from "@cadrega/contracts";
import { afterRead, applyUpdate, settle, type LimitsUpdate } from "../../../providers/src/usage";
import type { UsageScanner } from "./scanner";
import type { Source, SpentFigures, SpentQuery } from "./ledger";
import { zonedMidnight, type Attribution } from "./report";

/**
 * Limits and tokens of every provider account, for the titlebar menu and the
 * picker (docs/usage.md). Limits come from the CLIs (a read through each
 * account's own CLI, and the notifications its turns send); tokens from the
 * CLIs' transcripts, read by the usage worker. Nothing polls: reads happen at
 * start, when someone looks (anything older than five minutes), after a turn
 * that sent no update, and on an explicit refresh.
 */

export interface UsageInstance {
  instanceId: string;
  provider: UsageProvider;
  /** Where the transcripts are: sessions/ (Codex, Grok) or projects/ (Claude);
   * Codex's archived_sessions/ too. */
  transcripts: string | string[];
  /** Read its limits (a disabled Codex account keeps only its history). */
  enabled: boolean;
}
type Read = (instanceId: string, provider: UsageProvider) => Promise<{ limits: UsageLimits; identity?: string }>;

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** A snapshot this old is read again when someone looks. */
const STALE = 5 * MINUTE;
/** Never two reads of one account closer than this, even on request. */
const FLOOR = 15_000;
/** After a failure: 1, 2, 5, then 15 minutes. */
const BACKOFF = [MINUTE, 2 * MINUTE, 5 * MINUTE, 15 * MINUTE];
/** Cadrega's own limit samples are kept this long; the transcripts' figures forever. */
const RETENTION = 400 * DAY;
/** What Orchestra's chats used is read for these harnesses' sessions (`spent`). */
const SPENT_PROVIDERS = new Set<string>(["claude", "codex", "grok", "antigravity", "demo"]);

export class UsageService {
  readonly listeners = new Set<(push: UsagePush) => void>();
  private limits = new Map<string, UsageLimits>();
  private identities = new Map<string, string>();
  private tokens: Record<string, { today: number; week: number }> = {};
  private reading = new Map<string, Promise<void>>();
  private lastRead = new Map<string, number>();
  private failures = new Map<string, number>();
  private lastLive = new Map<string, number>();
  private scannedAt: number | null = null;
  private scanning: Promise<void> | null = null;
  private timers = new Set<NodeJS.Timeout>();
  private pushTimer?: NodeJS.Timeout;
  private saveTimer?: NodeJS.Timeout;
  private closed = false;
  readonly timeZone: string;
  private readonly dir: string;

  constructor(
    private options: {
      dataDir: string;
      instances: () => UsageInstance[];
      read: Read;
      scanner?: Pick<UsageScanner, "scan" | "totals" | "days" | "limits" | "report" | "close"> & Partial<Pick<UsageScanner, "spent">>;
      /** Cadrega's chats and turns, to attribute the transcripts (persistence). */
      attribution?: () => Promise<Attribution>;
      /** Harnesses with a history read from disk (Antigravity accounts, demo). */
      history?: Source[] | (() => Source[]);
      timeZone?: string;
      now?: () => number;
      /** Milliseconds before the first reads, off the start-up path. */
      startDelay?: number;
    },
  ) {
    this.timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    this.dir = join(options.dataDir, "usage");
  }
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private later(ms: number, fn: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) fn();
    }, ms);
    timer.unref?.();
    this.timers.add(timer);
  }

  /** Loads the last known values, then reads everything once the core is up. */
  async start() {
    // The JSON cache of the first version: the ledger replaces it.
    await rm(join(this.dir, "scan-cache.json"), { force: true }).catch(() => {});
    try {
      const saved = JSON.parse(await readFile(join(this.dir, "limits.json"), "utf8")) as {
        limits?: Record<string, UsageLimits>;
        identities?: Record<string, string>;
      };
      for (const [id, value] of Object.entries(saved.limits ?? {})) this.limits.set(id, value);
      for (const [id, value] of Object.entries(saved.identities ?? {})) this.identities.set(id, value);
    } catch {
      /* first start */
    }
    this.later(this.options.startDelay ?? 8_000, () => {
      void this.refresh();
    });
  }

  snapshot(): UsageSnapshot {
    const instances = this.options.instances();
    const now = this.now();
    const accounts: UsageAccount[] = instances.map((i) => {
      const identity = this.identities.get(i.instanceId);
      const shared = identity
        ? instances.filter((o) => o.instanceId !== i.instanceId && this.identities.get(o.instanceId) === identity).map((o) => o.instanceId)
        : [];
      return {
        instanceId: i.instanceId,
        provider: i.provider,
        limits: settle(this.limits.get(i.instanceId), now) ?? null,
        tokens: this.tokens[i.instanceId] ?? null,
        ...(shared.length ? { sharedWith: shared } : {}),
      };
    });
    return { accounts, scannedAt: this.scannedAt, scanning: !!this.scanning, timeZone: this.timeZone };
  }

  /**
   * Reads what is stale (or everything, with `force`), and the transcripts'
   * new lines. Returns at once: the values arrive as a push.
   */
  refresh(instanceId?: string, force = false) {
    const now = this.now();
    for (const i of this.options.instances()) {
      if (!i.enabled || (instanceId && i.instanceId !== instanceId)) continue;
      const last = this.lastRead.get(i.instanceId) ?? 0;
      const checked = this.limits.get(i.instanceId)?.checkedAt ?? 0;
      const failures = this.failures.get(i.instanceId) ?? 0;
      const wait = failures ? BACKOFF[Math.min(failures, BACKOFF.length) - 1]! : 0;
      if (now - last < FLOOR) continue;
      if (!force && (now - Math.max(checked, last) < STALE || now - last < wait)) continue;
      void this.read(i);
    }
    if (force || this.scannedAt === null || now - this.scannedAt > MINUTE) void this.scan();
    else void this.updateTokens();
    return this.snapshot();
  }

  /** Two accounts at a time: each read starts a CLI process of its own. */
  private queue: Array<() => void> = [];
  private active = 0;
  private slot<T>(task: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.queue.shift()?.();
          });
      };
      if (this.active < 2) run();
      else this.queue.push(run);
    });
  }
  private read(i: UsageInstance) {
    const running = this.reading.get(i.instanceId);
    if (running) return running;
    this.lastRead.set(i.instanceId, this.now());
    const task = this.slot(() => this.options.read(i.instanceId, i.provider))
      .then(({ limits, identity }) => {
        if (this.closed) return;
        // A read that answered "failed" (an expired token) backs off like a throw.
        if (limits.unavailable?.reason === "failed") this.failures.set(i.instanceId, (this.failures.get(i.instanceId) ?? 0) + 1);
        else this.failures.delete(i.instanceId);
        if (identity) this.identities.set(i.instanceId, identity);
        this.publish(i.instanceId, afterRead(this.limits.get(i.instanceId), limits), "probe");
      })
      .catch((error: unknown) => {
        if (this.closed) return;
        this.failures.set(i.instanceId, (this.failures.get(i.instanceId) ?? 0) + 1);
        const failed: UsageLimits = {
          checkedAt: this.now(),
          source: "probe",
          windows: [],
          unavailable: { reason: "failed", message: error instanceof Error ? error.message.slice(0, 200) : "The usage read failed." },
        };
        this.publish(i.instanceId, afterRead(this.limits.get(i.instanceId), failed), "probe");
      })
      .finally(() => this.reading.delete(i.instanceId));
    this.reading.set(i.instanceId, task);
    return task;
  }

  /** A turn's notification: sparse, merged by window id. */
  observe(instanceId: string, update: LimitsUpdate) {
    if (this.closed) return;
    this.lastLive.set(instanceId, this.now());
    const next = applyUpdate(this.limits.get(instanceId), update, "live", this.now());
    if (next && next !== this.limits.get(instanceId)) this.publish(instanceId, next, "live");
  }

  /** A turn ended: read the account if its turn said nothing, and the new transcript lines soon. */
  turnEnded(instanceId: string) {
    if (this.closed) return;
    const instance = this.options.instances().find((i) => i.instanceId === instanceId);
    if (!instance) return;
    if (this.now() - (this.lastLive.get(instanceId) ?? 0) > 10 * MINUTE)
      this.later(3_000, () => void this.read(instance));
    if (!this.scanTimer) {
      this.scanTimer = true;
      this.later(20_000, () => {
        this.scanTimer = false;
        void this.scan();
      });
    }
  }
  private scanTimer = false;

  private publish(instanceId: string, limits: UsageLimits, source: UsageLimitPoint["source"]) {
    const previous = this.limits.get(instanceId);
    this.limits.set(instanceId, limits);
    void this.sample(instanceId, previous, limits, source);
    this.scheduleSave();
    this.announce();
  }
  private announce() {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      if (this.closed) return;
      const push: UsagePush = { type: "usage", snapshot: this.snapshot() };
      for (const listener of this.listeners) {
        try {
          listener(push);
        } catch {
          /* one listener's failure must not silence the others */
        }
      }
    }, 500);
    this.pushTimer.unref?.();
  }

  private sources(): Source[] {
    return [
      ...this.options
        .instances()
        .flatMap((i) => (Array.isArray(i.transcripts) ? i.transcripts : [i.transcripts]).map((dir) => ({ instanceId: i.instanceId, provider: i.provider, dir }))),
      ...(typeof this.options.history === "function" ? this.options.history() : (this.options.history ?? [])),
    ];
  }
  /** The last week first (what the menu shows), then everything the harnesses kept. */
  scan() {
    const scanner = this.options.scanner;
    if (!scanner || this.closed) return Promise.resolve();
    if (this.scanning) return this.scanning;
    const sources = this.sources();
    const now = this.now();
    const first = this.scannedAt === null;
    this.scanning = (async () => {
      this.announce();
      try {
        if (first) {
          await scanner.scan(sources, now - 8 * DAY);
          await this.updateTokens();
        }
        await scanner.scan(sources, 0, true);
        this.scannedAt = this.now();
      } catch {
        /* the worker failed: the tokens stay as last known */
      } finally {
        this.scanning = null;
        await this.updateTokens();
      }
    })();
    return this.scanning;
  }
  private async updateTokens() {
    const scanner = this.options.scanner;
    if (!scanner || this.closed) return;
    try {
      this.tokens = await scanner.totals(this.sources(), this.timeZone, this.now());
    } catch {
      return;
    }
    this.announce();
  }

  /** Tokens per day, and the windows over time (Codex rollouts, then Cadrega's own readings). */
  async history(sinceDay: string, untilDay: string, timeZone = this.timeZone): Promise<UsageHistory> {
    const scanner = this.options.scanner;
    if (this.scannedAt === null) await this.scan();
    const days = scanner ? await scanner.days(this.sources(), timeZone, sinceDay, untilDay) : [];
    const since = Date.parse(`${sinceDay}T00:00:00Z`) - DAY,
      until = Date.parse(`${untilDay}T00:00:00Z`) + 2 * DAY;
    const kind = (minutes: number): UsageWindowKind =>
      minutes >= 43_200 ? "monthly" : minutes >= 10_080 ? "weekly" : minutes > 0 ? "session" : "other";
    const rollouts: UsageLimitPoint[] = scanner
      ? (await scanner.limits(this.sources(), since))
          .filter((p) => p.at < until)
          .map((p) => ({ instanceId: p.instanceId, windowId: p.windowId, kind: kind(p.windowMinutes), usedPercent: p.usedPercent, ...(p.resetsAt ? { resetsAt: p.resetsAt } : {}), at: p.at, source: "rollout" as const }))
      : [];
    const own = (await this.readSamples()).filter((p) => p.at >= since && p.at < until);
    return { sinceDay, untilDay, timeZone, days, limits: [...rollouts, ...own].sort((a, b) => a.at - b.at) };
  }

  /**
   * The usage window's figures for [sinceDay, untilDay] in a zone: per bucket,
   * per series and per row of a grouping (docs/usage.md). Answers with what the
   * ledger holds; a scan older than a minute is started for the next answer.
   */
  async report(params: {
    sinceDay: string;
    untilDay: string;
    timeZone?: string;
    resolution: UsageResolution;
    groupBy?: UsageGroupBy;
    metric?: UsageMetric;
    search?: string;
    limit?: number;
    filter?: UsageReportFilter;
  }): Promise<UsageReport> {
    const scanner = this.options.scanner;
    if (!scanner) throw new Error("Usage is not available.");
    const timeZone = params.timeZone ?? this.timeZone;
    const now = this.now();
    if (this.scannedAt === null || now - this.scannedAt > MINUTE) void this.scan();
    const until = new Date(Date.parse(`${params.untilDay}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
    const attribution = (await this.options.attribution?.().catch(() => null)) ?? { conversations: [], turns: [] };
    const report = await scanner.report(
      { ...params, timeZone, since: zonedMidnight(params.sinceDay, timeZone), until: zonedMidnight(until, timeZone), now },
      attribution,
    );
    return { ...report, scanning: report.scanning || !!this.scanning };
  }

  /**
   * What some chats' own native sessions have used since a moment each, for
   * Orchestra (docs/orchestra.md, "Priorità, consumi e budget"): only their
   * files are read, from where the last read stopped, in the worker. A chat
   * with a session of a harness Cadrega reads no transcripts of (Meta Code,
   * an account it has no folder for) is left out: what it used is not known,
   * which is not 0. One that has had no turn yet has used nothing.
   */
  async spent(queries: SpentQuery[]): Promise<Record<string, SpentFigures>> {
    const scanner = this.options.scanner;
    if (!scanner?.spent || this.closed || !queries.length) return {};
    const sources = this.sources();
    // The harnesses whose sessions the ledger finds by id (Meta Code and OpenCode have no transcript
    // folder; Mistral Vibe keeps only a running total per session, `LedgerProvider`).
    const read = (s: SpentQuery["sessions"][number]) =>
      SPENT_PROVIDERS.has(s.provider) && sources.some((source) => source.instanceId === s.instance && source.provider === s.provider);
    const known = queries.filter((q) => q.sessions.every(read));
    if (!known.length) return {};
    return scanner.spent(sources, known);
  }

  /* ------------------------------------------------------------ on disk */

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.save();
    }, 2_000);
    this.saveTimer.unref?.();
  }
  private async save() {
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const tmp = join(this.dir, `limits-${randomBytes(6).toString("hex")}.tmp`);
      await writeFile(
        tmp,
        JSON.stringify({ limits: Object.fromEntries(this.limits), identities: Object.fromEntries(this.identities) }),
        { mode: 0o600 },
      );
      await rename(tmp, join(this.dir, "limits.json"));
    } catch {
      /* a later change writes again */
    }
  }
  /** One line per window whose value changed: the history Cadrega saw itself. */
  private async sample(instanceId: string, before: UsageLimits | undefined, after: UsageLimits, source: UsageLimitPoint["source"]) {
    const lines: string[] = [];
    for (const w of after.windows) {
      const old = before?.windows.find((x) => x.id === w.id);
      if (old && old.usedPercent === w.usedPercent && old.resetsAt === w.resetsAt) continue;
      const point: UsageLimitPoint = { instanceId, windowId: w.id, kind: w.kind, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}), at: after.checkedAt, source };
      lines.push(JSON.stringify(point));
    }
    if (!lines.length) return;
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await appendFile(join(this.dir, "samples.jsonl"), lines.join("\n") + "\n", { mode: 0o600 });
    } catch {
      /* history is best effort */
    }
  }
  private async readSamples(): Promise<UsageLimitPoint[]> {
    let text = "";
    try {
      text = await readFile(join(this.dir, "samples.jsonl"), "utf8");
    } catch {
      return [];
    }
    const cutoff = this.now() - RETENTION;
    const points: UsageLimitPoint[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const p = JSON.parse(line) as UsageLimitPoint;
        if (p.at >= cutoff) points.push(p);
      } catch {
        /* a torn line */
      }
    }
    // Rewrite without what left the window, now and then.
    if (points.length && text.length > 2_000_000) {
      const tmp = join(this.dir, `samples-${randomBytes(6).toString("hex")}.tmp`);
      await writeFile(tmp, points.map((p) => JSON.stringify(p)).join("\n") + "\n", { mode: 0o600 })
        .then(() => rename(tmp, join(this.dir, "samples.jsonl")))
        .catch(() => {});
    }
    return points;
  }

  async close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    clearTimeout(this.pushTimer);
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      await this.save();
    }
    await this.options.scanner?.close();
  }
}
