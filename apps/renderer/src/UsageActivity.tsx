import { formatNumber, intlLocale, t, tPlural, useT } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type {
  UsageEnvironment,
  UsageFigures,
  UsageGroupBy,
  UsageMetric,
  UsagePoint,
  UsageReport,
  UsageReportFilter,
  UsageRow,
} from "@cadrega/contracts";
import { ProviderMark } from "./ModelPicker";
import type { ProviderEntry } from "./providers";
import { Icon } from "./ui";

/**
 * The usage menu's Screen Time panel (docs/usage.md). Narrow, as it opens: the
 * period with its arrows, the big figure, the week with its average and the
 * day's hours, the legend per account. Widened by its edge: T3 Code's totals,
 * accounts and history beside the charts, and below them the list, Screen
 * Time's "Show apps", of chats, projects, accounts, models, Bots or
 * environments; choosing a row draws the charts for it alone. Every figure is
 * a usage.report computed in the core's usage worker: the renderer only draws
 * boxes, so the chat keeps its 120 Hz.
 */

type Range = { kind: "day"; day: string } | { kind: "week"; week: string } | { kind: "30d" | "90d" | "all" };
const runCount = (n: number) => tPlural("activity.usageActivity.runCount", n, { count: formatNumber(n) });
const chatCount = (n: number) => tPlural("activity.usageActivity.chatCount", n, { count: formatNumber(n) });
const usageGroups = (): Array<[UsageGroupBy, string, string]> => [
  ["chat", t("activity.usageActivity.chats"), "Chat"],
  ["project", t("chat.shared.projects"), t("activity.usageActivity.project")],
  ["account", t("activity.usageActivity.accounts"), "Account"],
  ["model", t("chat.shared.models"), t("activity.usageActivity.model")],
  ["bot", "Bots", "Bot"],
  ["environment", t("activity.usageActivity.environments"), t("activity.usageActivity.environment")],
];
const ENVIRONMENTS: Record<UsageEnvironment, string> = {
  cadrega: "Cadrega",
  get "codex-app"() { return t("activity.usageActivity.codexApp"); },
  "codex-cli": "Codex CLI",
  get "codex-ide"() { return t("activity.usageActivity.codexInTheEditor"); },
  "codex-exec": "Codex exec",
  "claude-cli": "Claude Code CLI",
  "claude-desktop": "Claude Desktop",
  get "claude-ide"() { return t("activity.usageActivity.claudeCodeInTheEditor"); },
  "claude-sdk": "Claude SDK",
  "grok-cli": "Grok CLI",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  "vibe-cli": "Mistral Vibe CLI",
  get other() { return t("activity.usageActivity.other"); },
};
/** Bars in each account's colour: the picker's for Codex, the provider's own otherwise. */
const OWN: Record<string, [string, string]> = {
  claude: ["#c6785c", "#b0603f"],
  codex: ["#838aff", "#5d56d8"],
  grok: ["#e6e6e6", "#3a3a3a"],
  meta: ["#459cff", "#1f6fe0"],
  antigravity: ["#e2a543", "#a26a12"],
  // OpenCode's monolith: its frame's ink in each theme, as its mark wears it.
  opencode: ["#f1ecec", "#211e1e"],
  // Mistral Vibe's own orange (its preset's mark), the colour its «M» wears until the person chooses one.
  mistral: ["#ff8205", "#c94f00"],
};
const GREY: [string, string] = ["#8a8a8a", "#707070"];

/* ------------------------------------------------------------ formatting */

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
const localDay = (at = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(at));
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const mondayOf = (day: string) => plus(day, -((noon(day).getUTCDay() + 6) % 7));
const short = (day: string) => noon(day).toLocaleDateString(intlLocale(), { timeZone: "UTC", day: "numeric", month: "short" });
const weekday = (day: string, width: "short" | "narrow" = "short") =>
  noon(day).toLocaleDateString(intlLocale(), { timeZone: "UTC", weekday: width });

/** "2 h 17 min", "46 min", "<1 min"; past a hundred hours, hours only. */
export function durationLabel(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "<1 min" : "0 min";
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  if (h >= 100) return `${h.toLocaleString(intlLocale())} h`;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${minutes} min`;
}
/** 980, 12K, 4.2M, 1.02B. */
export function countLabel(n: number) {
  if (n < 1000) return String(Math.round(n));
  const [value, unit] = n >= 1e9 ? [n / 1e9, "B"] : n >= 1e6 ? [n / 1e6, "M"] : [n / 1e3, "K"];
  const digits = unit === "B" && value < 10 ? 2 : 1;
  return `${value >= 100 ? Math.round(value) : value.toFixed(digits).replace(/\.0+$/, "")}${unit}`;
}
/** "$96.47"; from ten thousand, whole dollars. */
export function dollarLabel(n: number) {
  // Orchestra and usage share the same USD notation, including the decimal point.
  return n >= 10_000 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
const tokensOf = (f: UsageFigures) => f.tokens.input + f.tokens.cachedInput + f.tokens.cacheWrite + f.tokens.output;
const valueOf = (f: UsageFigures, m: UsageMetric) => (m === "cost" ? f.cost : m === "tokens" ? tokensOf(f) : f.activeMs);
const partOf = (p: { tokens: number; cost: number; activeMs: number }, m: UsageMetric) => (m === "cost" ? p.cost : m === "tokens" ? p.tokens : p.activeMs);
const labelOf = (v: number, m: UsageMetric) => (m === "cost" ? dollarLabel(v) : m === "tokens" ? countLabel(v) : durationLabel(v));
/** A round top for an axis: whole hours for time, 1/2/2.5/5 × 10ⁿ otherwise. */
function niceMax(v: number, m: UsageMetric) {
  if (m === "time") {
    const steps = [15, 30, 60, 120, 180, 240, 360, 480, 720, 960, 1440, 2880, 5760, 11_520, 23_040].map((x) => x * 60_000);
    return steps.find((s) => s >= v) ?? Math.ceil(v / 86_400_000) * 86_400_000;
  }
  if (v <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * e).find((s) => s >= v) ?? 10 * e;
}
const axisLabel = (v: number, m: UsageMetric) =>
  m === "time" ? (v >= 3_600_000 ? `${Math.round(v / 3_600_000)} h` : `${Math.round(v / 60_000)} min`) : m === "cost" ? (v >= 1000 ? `$${Math.round(v / 1000)}K` : `$${Math.round(v)}`) : countLabel(v);
const projectName = (p?: string) =>
  !p || p === "none" ? t("activity.usageActivity.noFolder") : p === "bots" ? "Bots" : p === "chats" ? t("activity.usageActivity.chats") : p === "temp" ? t("activity.usageActivity.scratchFolders") : p.slice(p.lastIndexOf("/") + 1);
const home = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

/* ----------------------------------------------------------------- width */

const WIDTH_KEY = "cadrega.usage.width";
const NARROW = 540,
  WIDE = 980;
/** The menu opens narrow; its right edge drags it wider, past 980 into the wide layout. */
export function useUsageWidth() {
  const [value, setValue] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return saved >= NARROW ? saved : NARROW;
  });
  const save = (w: number) => localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
  const fit = (w: number) => Math.max(NARROW, Math.min(w, innerWidth - 16));
  const toggle = useCallback(() => {
    setValue((w) => {
      const next = w >= WIDE ? NARROW : fit(Math.max(1180, w));
      save(next);
      return next;
    });
  }, []);
  const drag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX,
      start = target.parentElement?.getBoundingClientRect().width ?? NARROW;
    let last = start;
    const move = (e: PointerEvent) => setValue((last = fit(start + e.clientX - startX)));
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      save(last);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }, []);
  return { value: fit(value), wide: fit(value) >= WIDE, toggle, drag };
}

/* ------------------------------------------------------------ the queries */

function spanOf(range: Range, oldest: string | null) {
  const today = localDay();
  if (range.kind === "day") return { sinceDay: range.day, untilDay: range.day, resolution: "hour" as const };
  if (range.kind === "week") return { sinceDay: range.week, untilDay: plus(range.week, 6), resolution: "day" as const };
  if (range.kind === "30d") return { sinceDay: plus(today, -29), untilDay: today, resolution: "day" as const };
  if (range.kind === "90d") return { sinceDay: plus(today, -89), untilDay: today, resolution: "day" as const };
  const since = oldest && oldest < today ? oldest : plus(today, -364);
  const days = (Date.parse(today) - Date.parse(since)) / 86_400_000;
  return { sinceDay: since, untilDay: today, resolution: days > 120 ? ("week" as const) : ("day" as const) };
}
function filterOf(group: UsageGroupBy, row: UsageRow | null): UsageReportFilter {
  if (!row) return {};
  if (group === "chat") return { conversationId: row.id };
  if (group === "project") return { cwd: row.id };
  if (group === "account") return { series: row.id };
  if (group === "model") return { model: row.id };
  if (group === "bot") return row.bot ? { conversationId: row.bot.id } : {};
  return { environment: row.id as UsageEnvironment };
}

interface Reports {
  list: UsageReport;
  chart: UsageReport;
  week?: UsageReport;
}

/**
 * The page's last answers, per view: the panel opened again shows them at once while the core
 * is asked again, and the figures change in place when its answer comes.
 */
const answered = new WeakMap<Client, Map<string, Reports>>();
const ANSWERS = 16;
function answersOf(client: Client) {
  let map = answered.get(client);
  if (!map) answered.set(client, (map = new Map()));
  return map;
}
function remember(map: Map<string, Reports>, view: string, reports: Reports) {
  map.delete(view);
  map.set(view, reports);
  for (const oldest of map.keys()) {
    if (map.size <= ANSWERS) break;
    map.delete(oldest);
  }
}
/** A view not answered yet dims what shows only when its answer is this slow. */
const SLOW = 250;

export function UsageActivity({
  client,
  metric,
  entries,
  scannedAt,
  wide,
  width,
  limits,
}: {
  client: Client;
  metric: UsageMetric;
  entries: ProviderEntry[];
  scannedAt: number;
  wide: boolean;
  /** The panel's width: past 1300 px the list shows every column. */
  width: number;
  /** The accounts' limits, first in the panel (UsageMenu's card). */
  limits?: ReactNode;
}) {
  const t = useT();
  const [range, setRange] = useState<Range>(() => ({ kind: "day", day: localDay() }));
  const [group, setGroup] = useState<UsageGroupBy>("chat");
  const [selected, setSelected] = useState<UsageRow | null>(null);
  const [environment, setEnvironment] = useState<UsageEnvironment | null>(null);
  const [search, setSearch] = useState("");
  const [needle, setNeedle] = useState("");
  const answers = answersOf(client);
  // What the figures are of: a new view's question changes it, the core's new records do not.
  const view = JSON.stringify([range, group, selected?.id ?? null, environment, metric, needle, wide]);
  const [reports, setReports] = useState<Reports | null>(() => answers.get(view) ?? null);
  // The view the figures shown answer, and whether a new one's answer is slow to come.
  const [shown, setShown] = useState<string | null>(() => (answers.has(view) ? view : null));
  const [slow, setSlow] = useState(false);
  const [menu, setMenu] = useState<{ id: "range" | "group" | "env"; left: number; top: number } | null>(null);
  const oldest = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const asked = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setNeedle(search), 200);
    return () => clearTimeout(t);
  }, [search]);

  // One question per view, answered in the worker; the latest answer wins.
  useEffect(() => {
    const id = ++asked.current;
    const span = spanOf(range, oldest.current);
    const base = { method: "usage.report" as const, ...span, timeZone: zone };
    const env: UsageReportFilter = environment ? { environment } : {};
    const sel = { ...env, ...filterOf(group, selected) };
    const ask = (q: Record<string, unknown>) => client.request(q as never) as Promise<UsageReport>;
    // A view answered before shows at once; one never answered keeps the figures shown, dimmed
    // only if its answer is slow. The same view asked again (the core read new records)
    // changes in place: no dimming, no flash.
    const known = answers.get(view);
    if (known) {
      setReports(known);
      setShown(view);
      setSlow(false);
    }
    const timer = known ? undefined : setTimeout(() => id === asked.current && setSlow(true), SLOW);
    // Narrow, the list is not shown: the charts' figures are the only question.
    const list = wide ? ask({ ...base, groupBy: group, metric, search: needle || undefined, limit: 80, filter: env }) : ask({ ...base, metric, filter: env });
    const chart = wide && selected ? ask({ ...base, metric, filter: sel }) : list;
    const week = range.kind === "day" ? ask({ ...base, sinceDay: mondayOf(range.day), untilDay: plus(mondayOf(range.day), 6), resolution: "day", metric, filter: sel }) : undefined;
    void Promise.all([list, chart, week])
      .then(([l, c, w]) => {
        if (id !== asked.current) return;
        const since = l.coverage.reduce<number | null>((m, x) => (x.since && (!m || x.since < m) ? x.since : m), null);
        if (since) oldest.current = localDay(since);
        const next = { list: l, chart: c, ...(w ? { week: w } : {}) };
        remember(answers, view, next);
        setReports(next);
        setShown(view);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        if (id === asked.current) setSlow(false);
      });
    return () => clearTimeout(timer);
  }, [client, answers, view, range, group, selected, environment, metric, needle, wide, scannedAt]);

  // Escape closes an open list first, then the menu.
  useEffect(() => {
    if (!menu) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      setMenu(null);
    };
    const down = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".uw-menu, .uw-pick")) setMenu(null);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", down, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", down, true);
    };
  }, [menu]);

  const series = useMemo(() => {
    const byId = new Map(entries.map((e) => [e.id, e] as const));
    return (key: string) => {
      const entry = byId.get(key);
      const provider = entry?.provider ?? key.slice(0, key.indexOf(":"));
      const colors: [string, string] = entry?.preset ? [entry.preset.mark, entry.preset.light.mark] : (OWN[provider] ?? GREY);
      const name = entry?.name ?? (provider === "antigravity" ? "Antigravity" : provider === "opencode" ? "OpenCode" : provider === "mistral" ? "Mistral Vibe" : provider === "codex" ? t("activity.usageActivity.codexRemoved") : provider);
      return { name, provider, colors, preset: entry?.preset };
    };
  }, [t, entries]);

  const open = (id: "range" | "group" | "env") => (event: { currentTarget: HTMLElement }) => {
    if (menu?.id === id) return setMenu(null);
    const r = event.currentTarget.getBoundingClientRect(),
      box = root.current!.getBoundingClientRect();
    setMenu({ id, left: Math.min(r.left - box.left, box.width - 250), top: r.bottom - box.top + 6 });
  };
  const choose = (next: UsageGroupBy) => {
    setGroup(next);
    setSelected(null);
    setMenu(null);
  };
  const today = localDay();
  const step = (n: number) => {
    if (range.kind === "day") {
      const d = plus(range.day, n);
      if (d <= today) setRange({ kind: "day", day: d });
    } else if (range.kind === "week") {
      const w = plus(range.week, 7 * n);
      if (w <= mondayOf(today)) setRange({ kind: "week", week: w });
    }
  };
  const canNext = range.kind === "day" ? range.day < today : range.kind === "week" ? range.week < mondayOf(today) : false;
  const canBack = range.kind === "day" || range.kind === "week";
  const rangeName =
    range.kind === "day"
      ? `${range.day === today ? t("chat.shared.today") : range.day === plus(today, -1) ? t("chat.shared.yesterday") : weekday(range.day)}, ${short(range.day)}`
      : range.kind === "week"
        ? range.week === mondayOf(today)
          ? t("activity.usageActivity.thisWeek")
          : range.week === plus(mondayOf(today), -7)
            ? t("activity.usageActivity.lastWeek")
            : t("activity.usageActivity.weekOf", { short: short(range.week) })
        : range.kind === "30d"
          ? t("activity.usageActivity.last30Days")
          : range.kind === "90d"
            ? t("activity.usageActivity.last90Days")
            : t("activity.usageActivity.allTime");

  const chart = reports?.chart;
  const total = chart?.total;
  const big = !total
    ? { value: "–", sub: " " }
    : metric === "time"
      ? { value: durationLabel(total.activeMs), sub: t("activity.usageActivity.ofAgentWork", { duration: durationLabel(total.agentMs), runs: runCount(total.runs), chats: chatCount(total.sessions) }) }
      : metric === "tokens"
        ? { value: countLabel(tokensOf(total)), sub: t("activity.usageActivity.cachedUncachedOutput", { countLabel: countLabel(total.tokens.cachedInput), countLabel2: countLabel(total.tokens.input), countLabel3: countLabel(total.tokens.output) }) }
        : { value: dollarLabel(total.cost), sub: t("activity.usageActivity.aPIEstimateTheCacheSaved", { dollarLabel: dollarLabel(total.cacheSavings), detail: total.unpriced ? t("activity.usageActivity.tokensUnpriced", { countLabel: countLabel(total.unpriced) }) : "" }) };

  const top = range.kind === "day" ? reports?.week : chart;
  const keys = useMemo(() => {
    const order = entries.map((e) => e.id);
    const all = new Set<string>();
    for (const r of [top, chart]) for (const s of r?.series ?? []) all.add(s.key);
    return [...all].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  }, [entries, top, chart]);
  const legend = useMemo(() => {
    const per = new Map<string, number>();
    for (const p of chart?.points ?? []) for (const [k, x] of Object.entries(p.parts)) per.set(k, (per.get(k) ?? 0) + partOf(x, metric));
    return [...per].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  }, [chart, metric]);

  const pick = (label: string, id: "range" | "group" | "env") => (
    <button type="button" className={`uw-pick${menu?.id === id ? " is-open" : ""}`} onClick={open(id)} aria-haspopup="menu" aria-expanded={menu?.id === id}>
      {label}
      <span className="uw-stepper">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 4.5 6 2l2.5 2.5M3.5 7.5 6 10l2.5-2.5" />
        </svg>
      </span>
    </button>
  );

  const main = (
    <section className="uw-card uw-main">
      <div className="uw-row">
        <span className="uw-label">{wide && selected ? <span className="uw-selected">{rowName(group, selected, series).title}</span> : environment ? ENVIRONMENTS[environment] : t("activity.usageActivity.allUsage")}</span>
        {pick(rangeName, "range")}
        <span className="uw-nav">
          <button type="button" aria-label={t("chat.shared.previous")} disabled={!canBack} onClick={() => step(-1)}>
            <Icon name="left" />
          </button>
          <button type="button" disabled={range.kind === "day" && range.day === today} onClick={() => setRange({ kind: "day", day: today })}>
            {t("chat.shared.today")}
          </button>
          <button type="button" aria-label={t("chat.shared.next")} disabled={!canNext} onClick={() => step(1)}>
            <Icon name="right" />
          </button>
        </span>
      </div>
      <div className="uw-sum">
        <div className="uw-big">{big.value}</div>
        <div className="uw-sub">{big.sub}</div>
      </div>
      {top && (
        <Chart
          className="uw-week"
          points={top.points}
          keys={keys}
          metric={metric}
          colors={(k) => series(k).colors}
          height={wide ? 120 : 66}
          lines={top.resolution === "day" && top.points.length <= 7}
          dim={range.kind === "day" ? top.points.findIndex((p) => p.day === range.day) : undefined}
          average
          today={today}
          label={(p) => (top.points.length <= 7 ? weekday(p.day, "narrow") : short(p.day))}
          tip={(p, v) => `${weekday(p.day)} ${short(p.day)} · ${labelOf(v, metric)}`}
          onPick={top.points.length <= 7 ? (p) => p.day <= today && setRange({ kind: "day", day: p.day }) : undefined}
        />
      )}
      {range.kind === "day" && chart && (
        <Chart
          className="uw-hours"
          points={chart.points}
          keys={keys}
          metric={metric}
          colors={(k) => series(k).colors}
          height={wide ? 80 : 42}
          lines
          marks={[0, 6, 12, 18]}
          label={(p) => (p.hour === 0 || p.hour === 6 || p.hour === 12 || p.hour === 18 ? String(p.hour) : "")}
          tip={(p, v) => `${p.hour}:00 · ${labelOf(v, metric)}`}
        />
      )}
      <div className="uw-legend">
        {legend.slice(0, wide ? 6 : 4).map(([k, v]) => {
          const s = series(k);
          return (
            <div key={k}>
              <b>
                <i style={{ "--c": s.colors[0], "--cl": s.colors[1] } as CSSProperties} />
                {s.name}
              </b>
              <span>{labelOf(v, metric)}</span>
            </div>
          );
        })}
        {!legend.length && shown === view && <span className="uw-empty">{t("activity.usageActivity.nothingInThisPeriod")}</span>}
      </div>
    </section>
  );

  const list = reports?.list;
  const head = usageGroups().find((g) => g[0] === group)!;
  const rows = list?.rows ?? [];
  const pair: UsageMetric[] = metric === "tokens" ? ["tokens", "cost"] : metric === "cost" ? ["cost", "time"] : ["time", "cost"];
  const NAMES = { time: t("chat.shared.timeLabel"), tokens: "Tokens", cost: t("chat.shared.cost") };
  const full = width >= 1300;
  const where = full && group === "chat";
  const maxValue = Math.max(1, ...rows.map((r) => valueOf(r.figures, metric)));
  const cells = (f: UsageFigures, share: number, colors: [string, string], whereLabel: string) => {
    if (!wide) return pair.map((m) => <span key={m} className="uw-num">{labelOf(valueOf(f, m), m)}</span>);
    const input = f.tokens.cachedInput + f.tokens.input + f.tokens.cacheWrite;
    return (
      <>
        {where && <span className="uw-where">{whereLabel}</span>}
        <span className="uw-num">{f.runs.toLocaleString(intlLocale())}</span>
        <span className="uw-num">{durationLabel(f.activeMs)}</span>
        {full && <span className="uw-num">{durationLabel(f.agentMs)}</span>}
        <span className="uw-num">{countLabel(tokensOf(f))}</span>
        {full && <span className="uw-num">{input ? `${Math.round((f.tokens.cachedInput / input) * 100)}%` : "–"}</span>}
        <span className="uw-num">{dollarLabel(f.cost)}</span>
        <span className="uw-share">
          <i style={{ width: `${Math.min(100, share * 100)}%`, "--c": colors[0], "--cl": colors[1] } as CSSProperties} />
        </span>
      </>
    );
  };
  const columns = wide ? (full ? `minmax(0,1fr) ${where ? "130px " : ""}52px 88px 88px 64px 64px 86px 80px` : "minmax(0,1fr) 44px 84px 60px 80px 64px") : "minmax(0,1fr) 96px 86px";
  const table = (
    <section className="uw-card uw-list">
      <div className="uw-listhead">
        {pick(t("activity.usageActivity.show", { value: head[1].toLowerCase() }), "group")}
        {pick(environment ? ENVIRONMENTS[environment] : t("activity.usageActivity.allEnvironments"), "env")}
        <label className="uw-search">
          <Icon name="search" />
          <input value={search} placeholder={t("chat.shared.search")} spellCheck={false} onChange={(e) => setSearch(e.target.value)} aria-label={t("activity.usageActivity.search", { value: head[1].toLowerCase() })} />
        </label>
      </div>
      <div className="uw-table" style={{ "--cols": columns } as CSSProperties} role="table">
        <div className="uw-tr is-head" role="row">
          <span role="columnheader">{head[2]}</span>
          {wide ? (
            <>
              {where && <span role="columnheader">{t("activity.usageActivity.where")}</span>}
              <span role="columnheader" className="uw-num">{t("activity.usageActivity.runs")}</span>
              <span role="columnheader" className={`uw-num${metric === "time" ? " is-sorted" : ""}`}>{t("chat.shared.timeLabel")}</span>
              {full && <span role="columnheader" className="uw-num">{t("activity.usageActivity.agentWork")}</span>}
              <span role="columnheader" className={`uw-num${metric === "tokens" ? " is-sorted" : ""}`}>Tokens</span>
              {full && <span role="columnheader" className="uw-num">{t("activity.usageActivity.cacheHit")}</span>}
              <span role="columnheader" className={`uw-num${metric === "cost" ? " is-sorted" : ""}`}>{t("chat.shared.cost")}</span>
              <span role="columnheader">{t("activity.usageActivity.share")}</span>
            </>
          ) : (
            pair.map((m) => (
              <span key={m} role="columnheader" className={`uw-num${m === metric ? " is-sorted" : ""}`}>
                {NAMES[m]}
              </span>
            ))
          )}
        </div>
        {list && (
          <div className={`uw-tr${!selected ? " is-on" : ""}`} role="row" onClick={() => setSelected(null)}>
            <span className="uw-name">
              <span className="uw-glyph">
                <Icon name="layers" />
              </span>
              <span className="uw-text">
                <b>{t("activity.usageActivity.allUsage")}</b>
                <small>{chatCount(list.total.sessions)} · {runCount(list.total.runs)}</small>
              </span>
            </span>
            {cells(list.total, 1, GREY, t("activity.usageActivity.everywhere"))}
          </div>
        )}
        {rows.map((row) => {
          const name = rowName(group, row, series);
          return (
            <div
              key={row.id}
              className={`uw-tr${selected?.id === row.id ? " is-on" : ""}`}
              role="row"
              onClick={() => setSelected(selected?.id === row.id ? null : row)}
              data-tip={row.cwd && group === "chat" ? home(row.cwd) : undefined}
              data-tip-place="left"
            >
              <span className="uw-name">
                <span className="uw-glyph">{glyphOf(group, row, series)}</span>
                <span className="uw-text">
                  <b>{name.title}</b>
                  <small>{name.detail}</small>
                </span>
              </span>
              {cells(row.figures, valueOf(row.figures, metric) / maxValue, row.instanceId ? series(row.instanceId).colors : group === "account" ? series(row.id).colors : GREY, row.environment ? ENVIRONMENTS[row.environment] : "")}
            </div>
          );
        })}
        {list && !rows.length && <div className="uw-none">{needle ? t("activity.usageActivity.nothingMatches", { needle }) : t("activity.usageActivity.noInThisPeriod", { value: head[1].toLowerCase() })}</div>}
      </div>
      {list && list.rowCount > rows.length && <div className="uw-more">{list.rowCount - rows.length} {t("activity.usageActivity.moreSearchToFindThem")}</div>}
      {wide && chart && (
        <div className="uw-coverage">
          {[...chart.coverage]
            .filter((c) => c.since)
            .sort((a, b) => a.since! - b.since!)
            .map((c, i) => (
              <span key={`${c.provider}-${c.instanceId}`}>
                {i ? " · " : ""}
                <b>{series(c.instanceId ?? c.provider).name}</b> {t("activity.usageActivity.since")} {short(localDay(c.since!))}
              </span>
            ))}
          {t("activity.usageActivity.transcriptsKeptWhenACLIDeletesThem", { reduce: chart.coverage.reduce((n, c) => n + c.files, 0).toLocaleString(intlLocale()), detail: chart.pricing.fetchedAt ? `, ${short(localDay(chart.pricing.fetchedAt))}` : "" })}
        </div>
      )}
    </section>
  );

  const totals = wide && chart && (
    <section className="uw-card uw-totals">
      <Stat label={t("activity.usageActivity.activeTime")} value={durationLabel(chart.total.activeMs)} />
      <Stat label={t("activity.usageActivity.agentWork")} value={durationLabel(chart.total.agentMs)} />
      <Stat label={t("activity.usageActivity.runs")} value={chart.total.runs.toLocaleString(intlLocale())} />
      <Stat label={t("activity.usageActivity.chats")} value={chart.total.sessions.toLocaleString(intlLocale())} />
      <Stat label={t("activity.usageActivity.costAPIEstimate")} value={dollarLabel(chart.total.cost)} />
      <Stat label={t("activity.usageActivity.cacheSavings")} value={dollarLabel(chart.total.cacheSavings)} />
      <Stat label={t("activity.usageActivity.processedTokens")} value={countLabel(tokensOf(chart.total))} />
      <Stat label={t("activity.usageActivity.cachedInput")} value={countLabel(chart.total.tokens.cachedInput)} />
      <Stat label={t("activity.usageActivity.uncachedInput")} value={countLabel(chart.total.tokens.input)} />
      <Stat label="Output" value={countLabel(chart.total.tokens.output)} />
    </section>
  );

  const menuItems: ReactNode =
    menu?.id === "range" ? (
      <>
        {[...Array(7)]
          .map((_, i) => plus(mondayOf(today), i))
          .filter((d) => d <= today)
          .reverse()
          .map((d) => (
            <MenuItem key={d} on={range.kind === "day" && range.day === d} detail={short(d)} onSelect={() => (setRange({ kind: "day", day: d }), setMenu(null))}>
              {d === today ? t("chat.shared.today") : d === plus(today, -1) ? t("chat.shared.yesterday") : weekday(d)}
            </MenuItem>
          ))}
        <hr />
        <MenuItem on={range.kind === "week" && range.week === mondayOf(today)} onSelect={() => (setRange({ kind: "week", week: mondayOf(today) }), setMenu(null))}>
          {t("activity.usageActivity.thisWeek")}
        </MenuItem>
        <MenuItem on={range.kind === "week" && range.week === plus(mondayOf(today), -7)} onSelect={() => (setRange({ kind: "week", week: plus(mondayOf(today), -7) }), setMenu(null))}>
          {t("activity.usageActivity.lastWeek")}
        </MenuItem>
        <hr />
        <MenuItem on={range.kind === "30d"} onSelect={() => (setRange({ kind: "30d" }), setMenu(null))}>
          {t("activity.usageActivity.last30Days")}
        </MenuItem>
        <MenuItem on={range.kind === "90d"} onSelect={() => (setRange({ kind: "90d" }), setMenu(null))}>
          {t("activity.usageActivity.last90Days")}
        </MenuItem>
        <MenuItem on={range.kind === "all"} detail={oldest.current ? t("activity.usageActivity.sinceWithValue", { short: short(oldest.current) }) : undefined} onSelect={() => (setRange({ kind: "all" }), setMenu(null))}>
          {t("activity.usageActivity.allTime")}
        </MenuItem>
      </>
    ) : menu?.id === "group" ? (
      usageGroups().map(([key, label]) => (
        <MenuItem key={key} on={group === key} onSelect={() => choose(key)}>
          {label}
        </MenuItem>
      ))
    ) : menu?.id === "env" ? (
      <>
        <MenuItem on={!environment} onSelect={() => (setEnvironment(null), setSelected(null), setMenu(null))}>
          {t("activity.usageActivity.allEnvironments")}
        </MenuItem>
        <hr />
        {(Object.keys(ENVIRONMENTS) as UsageEnvironment[]).map((e) => (
          <MenuItem key={e} on={environment === e} onSelect={() => (setEnvironment(e), setSelected(null), setMenu(null))}>
            {ENVIRONMENTS[e]}
          </MenuItem>
        ))}
      </>
    ) : null;

  return (
    <div ref={root} className={`uw${wide ? " is-wide" : ""}${slow && reports ? " is-loading" : ""}`}>
      {wide ? (
        // Wide: what Screen Time shows on the left, the list on the right at full height.
        <div className="uw-body">
          <div className="uw-column">
            {main}
            {limits}
          </div>
          <div className="uw-column uw-right">
            {totals}
            {table}
          </div>
        </div>
      ) : (
        <div className="uw-scroll">
          <div className="uw-body">
            {main}
            {limits}
          </div>
        </div>
      )}
      {menu && (
        <div className="uw-menu" role="menu" style={{ left: menu.left, top: menu.top }}>
          {menuItems}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <small>{label}</small>
      <b>{value}</b>
    </div>
  );
}
function MenuItem({ on, detail, onSelect, children }: { on?: boolean; detail?: string; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={!!on} className={on ? "is-on" : ""} onClick={onSelect}>
      <svg className="uw-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
      {children}
      {detail && <small>{detail}</small>}
    </button>
  );
}
type SeriesOf = (key: string) => { name: string; provider: string; colors: [string, string]; preset?: ProviderEntry["preset"] };
function rowName(group: UsageGroupBy, row: UsageRow, series: SeriesOf) {
  const f = row.figures;
  const runs = runCount(f.runs);
  if (group === "chat")
    return { title: row.label, detail: [row.bot ? "Bot" : projectName(row.cwd), row.environment ? ENVIRONMENTS[row.environment] : "", runs].filter(Boolean).join(" · ") };
  const chats = chatCount(f.sessions);
  if (group === "project") return { title: projectName(row.id), detail: row.id.startsWith("/") ? home(row.id) : `${chats} · ${runs}` };
  if (group === "account") return { title: series(row.id).name, detail: `${chats} · ${runs}` };
  if (group === "model") return { title: row.label, detail: `${row.provider ? series(`${row.provider}:default`).name : ""} · ${runs}` };
  if (group === "bot") return { title: row.label, detail: runs };
  return { title: ENVIRONMENTS[row.id as UsageEnvironment] ?? row.label, detail: t("activity.usageActivity.sessions", { toLocaleString: f.sessions.toLocaleString(intlLocale()), runs }) };
}
function glyphOf(group: UsageGroupBy, row: UsageRow, series: SeriesOf) {
  if (group === "project") return <Icon name={row.id === "bots" ? "cube" : row.id === "temp" ? "clock" : row.id === "chats" ? "chatBubble" : "folder"} />;
  if (group === "environment") {
    const e = row.id;
    if (e === "cadrega") return <Icon name="layers" />;
    if (e === "antigravity" || e === "opencode") return <ProviderMark provider={e} />;
    const provider = e.startsWith("codex") ? "codex" : e.startsWith("claude") ? "claude" : e.startsWith("grok") ? "grok" : e === "vibe-cli" ? "mistral" : null;
    return provider ? <ProviderMark provider={provider} /> : <Icon name="terminal" />;
  }
  const key = row.instanceId ?? (group === "account" ? row.id : row.provider ? `${row.provider}:default` : "");
  const s = series(key);
  return <ProviderMark provider={s.provider || row.provider || "claude"} tint={s.preset} />;
}

/** Stacked bars as boxes, labels under them and the scale on the right, as Screen Time draws them. */
function Chart({
  className,
  points,
  keys,
  metric,
  colors,
  height,
  lines,
  marks,
  dim,
  average,
  today,
  label,
  tip,
  onPick,
}: {
  className: string;
  points: UsagePoint[];
  keys: string[];
  metric: UsageMetric;
  colors: (key: string) => [string, string];
  height: number;
  lines?: boolean;
  marks?: number[];
  dim?: number;
  average?: boolean;
  today?: string;
  label: (p: UsagePoint) => string;
  tip: (p: UsagePoint, value: number) => string;
  onPick?: (p: UsagePoint) => void;
}) {
  const t = useT();
  const sums = points.map((p) => keys.reduce((n, k) => n + (p.parts[k] ? partOf(p.parts[k]!, metric) : 0), 0));
  const max = niceMax(Math.max(1, ...sums), metric);
  const past = today ? points.map((p, i) => [p, sums[i]!] as const).filter(([p]) => p.day <= today) : [];
  const avg = average && past.length ? past.reduce((n, [, v]) => n + v, 0) / past.length : 0;
  const n = points.length;
  const ticks = marks ?? (lines ? points.map((_, i) => i) : []);
  return (
    <div className={`uw-chart ${className}`}>
      <div className="uw-plot" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, height }}>
        <div className="uw-grid" style={{ top: 0 }}>
          <span>{axisLabel(max, metric)}</span>
        </div>
        <div className="uw-grid" style={{ top: "50%" }} />
        <div className="uw-grid" style={{ top: "100%" }}>
          <span>0</span>
        </div>
        {ticks.map((i) => (
          <div key={i} className="uw-vline" style={{ left: `${(i / n) * 100}%` }} />
        ))}
        {points.map((p, i) => (
          <div
            key={`${p.day}-${p.hour ?? ""}`}
            className={`uw-col${dim !== undefined && dim >= 0 && i !== dim ? " is-dim" : ""}${onPick ? " is-pickable" : ""}`}
            data-tip={sums[i] ? tip(p, sums[i]!) : undefined}
            onClick={onPick ? () => onPick(p) : undefined}
          >
            {keys.map((k) => {
              const v = p.parts[k] ? partOf(p.parts[k]!, metric) : 0;
              if (v <= 0) return null;
              const [c, cl] = colors(k);
              return <i key={k} style={{ height: `${(v / max) * 100}%`, "--c": c, "--cl": cl } as CSSProperties} />;
            })}
          </div>
        ))}
        {avg > 0 && (
          <div className="uw-avg" style={{ top: `${(1 - Math.min(1, avg / max)) * 100}%` }}>
            <span>{t("activity.usageActivity.avg")}</span>
          </div>
        )}
      </div>
      <div className="uw-x">
        {points.map((p, i) => {
          // Marked hours show their own labels; a long range shows its ends and middle.
          const text = marks ? (marks.includes(i) ? label(p) : "") : n > 10 ? (i === 0 || i === Math.floor(n / 2) || i === n - 1 ? label(p) : "") : label(p);
          if (!text) return null;
          return (
            <span key={i} style={i === n - 1 && n > 10 ? { right: 0 } : { left: `${(i / n) * 100}%` }}>
              {text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
