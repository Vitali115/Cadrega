import { intlLocale, t, useLocale, useT } from "./i18n";
import { icons } from "./icons";
import { useEffect, useState, type Ref } from "react";
import { UsageActivity, useUsageWidth } from "./UsageActivity";
import type { Client } from "@cadrega/client";
import {
  headroomOf,
  isUltra,
  leftPercent,
  type UsageAccount,
  type UsageLimits,
  type UsageWindow,
} from "@cadrega/contracts";
import { Popover } from "./Popover";
import { ProviderMark } from "./ModelPicker";
import { useProviders } from "./providerState";
import { adapterLabel, providerPlan, type ProviderEntry } from "./providers";
import { modelStore } from "./models";
import { useCell } from "./ui";
import "./usage.css";

/**
 * The titlebar's usage button and its menu (docs/usage.md). The menu is Screen
 * Time's panel (UsageActivity): time, tokens and cost of a day, a week or the
 * whole history, per account, chat, project, model, Bot or environment. Its
 * Limits tab is the first menu: for every account in the picker's order, what
 * is left of its five hours and of its week and when each refills. It opens
 * narrow and short, and widens by its edge to T3 Code's detail. Values come from
 * the core; opening asks it to read what is older than five minutes.
 */

export function UsageGlyph() {
  return <svg className="usage-glyph" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.gauge }} />;
}

export function UsageButton({
  className,
  open,
  onToggle,
  tabIndex,
  buttonRef,
}: {
  className: string;
  open: boolean;
  onToggle: (anchor: HTMLElement) => void;
  tabIndex?: number;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const t = useT();
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`${className} cc-usage${open ? " is-open" : ""}`}
      aria-label={t("activity.usageMenu.usage")}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-tip={open ? undefined : t("activity.usageMenu.usage")}
      data-tip-keys={open ? undefined : "⇧⌘U"}
      tabIndex={tabIndex}
      onClick={(event) => onToggle(event.currentTarget)}
    >
      <UsageGlyph />
    </button>
  );
}

/** The visible usage button: the titlebar's, or the sidebar's own row. */
export function visibleUsageButton() {
  return [...document.querySelectorAll<HTMLElement>(".cc-usage")].find((el) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  dayNames = () => [t("chat.shared.sun"), t("chat.shared.mon"), t("chat.shared.tue"), t("chat.shared.wed"), t("chat.shared.thu"), t("chat.shared.fri"), t("chat.shared.sat")];
/** "17:12" today, "Thu 21:20" within the week, "4 Oct" later. */
export function resetLabel(at: number, now = Date.now(), days: readonly string[] = DAYS, locale = "en-GB") {
  const date = new Date(at),
    today = new Date(now);
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return time;
  if (at - now < 6 * 86_400_000) return `${days[date.getDay()]} ${time}`;
  return date.toLocaleDateString(locale, { day: "numeric", month: "short" });
}
/** 980, 12K, 4.2M, 664M, 5.2B. */
export function tokenLabel(n: number) {
  if (n < 1000) return String(Math.round(n));
  const [value, unit] = n >= 1e9 ? [n / 1e9, "B"] : n >= 1e6 ? [n / 1e6, "M"] : [n / 1e3, "K"];
  return `${value >= 100 ? Math.round(value) : value.toFixed(1).replace(/\.0$/, "")}${unit}`;
}
const ago = (at: number, now: number) => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
};
const fa = (at: number, now: number) => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return t("activity.usageMenu.justNow");
  if (minutes < 60) return t("activity.usageMenu.minAgo", { minutes });
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? t("activity.usageMenu.hAgo", { hours }) : t("activity.usageMenu.dAgo", { floor: Math.floor(hours / 24) });
};

/** Why an account has no gauge: the core's reason, or nothing read yet. */
export type LimitOff = "unsupported" | "signedOut" | "failed" | "unread";
/**
 * The words the limits are said in. The default preset preserves the English standalone card.
 * Usage and Settings both pass the locale-aware preset (historically LIMIT_WORDS_IT).
 */
export interface LimitWords {
  /** The block's name, and what it is to someone who does not see it. */
  title: string;
  label: string;
  /** The legend's two arcs. */
  hours: string;
  week: string;
  /** The gauge that holds the accounts with nothing to show, closed and open. */
  others: string;
  show: string;
  hide: string;
  /** «back Thu 21:20», an empty window; «resets Thu 21:20», any other; «29% left». */
  back: string;
  resets: string;
  left: string;
  /** A verified Ultra account, first in its tooltip. */
  noHours: string;
  /** After the name of an Ultra account's five hours, while it still has them. */
  temporary: string;
  window: (w: UsageWindow) => string;
  when: (at: number, now: number) => string;
  /** How old the values are, last in the tooltip. */
  read: (checkedAt: number, now: number, stale: boolean) => string;
  /** An account with nothing to show: its figure, and its tooltip when the core's own words are not the ones to say. */
  off: (entry: ProviderEntry, reason: LimitOff, plan: string) => { word: string; tip?: string };
  /** Ends the name of a gauge that is pressed (`onOpen`), for someone who does not see it. */
  open: string;
}
export const LIMIT_WORDS: LimitWords = {
  title: "Limits",
  label: "Limits per account",
  hours: "5-hour",
  week: "Week",
  others: "Others",
  show: "Show",
  hide: "Hide",
  back: "back",
  resets: "resets",
  left: "left",
  noHours: "No 5-hour limit",
  temporary: " (temporary: Anthropic removes it once the account is verified)",
  // Mistral Vibe's one window is its plan's budget for the month (`budget`, from its `_account/read`).
  window: (w) => (w.model ? `Weekly · ${w.model}` : w.id === "budget" ? "Monthly budget" : w.kind === "session" ? "5-hour" : w.kind === "weekly" ? "Weekly" : w.kind === "monthly" ? "Monthly" : "Credits"),
  when: (at, now) => resetLabel(at, now),
  read: (checkedAt, now, stale) => (stale ? `last read failed, values from ${ago(checkedAt, now)}` : `read ${ago(checkedAt, now)}`),
  off: (entry, reason, plan) => ({
    word:
      entry.provider === "meta" || entry.provider === "opencode"
        ? t("chat.shared.notReported")
        : reason === "signedOut"
          ? "Signed out"
          : reason === "unsupported"
            ? plan === "API key"
              ? "API billing"
              : t("chat.shared.notReported")
            : "Not read",
    tip: entry.provider === "meta" ? "Muse Code does not report its limits." : entry.provider === "opencode" ? "OpenCode does not report its providers' limits." : undefined,
  }),
  open: "Open its settings",
};
/**
 * The same in Italian, and more exact about the accounts with nothing to show: one that is signed
 * out says whose the sign-in is (Cadrega's: «Da collegare»; its CLI's: «Non connesso») before what
 * its provider reports, a key and OpenCode are billed by use, and the rest tells a provider that
 * declares no limits from limits Cadrega has not read.
 */
export const LIMIT_WORDS_IT: LimitWords = {
  get title() { return t("activity.usageMenu.limits"); },
  get label() { return t("activity.usageMenu.limitsPerAccount"); },
  get hours() { return t("chat.shared.5Hours"); },
  get week() { return t("chat.shared.week"); },
  get others() { return t("chat.shared.more"); },
  get show() { return t("chat.shared.show"); },
  get hide() { return t("chat.shared.hide"); },
  get back() { return t("activity.usageMenu.back"); },
  get resets() { return t("activity.usageMenu.resets"); },
  get left() { return t("activity.usageMenu.left"); },
  get noHours() { return t("activity.usageMenu.no5HourLimit"); },
  get temporary() { return t("activity.usageMenu.temporaryAnthropicRemovesItOnceTheAccount"); },
  window: (w) => (w.model ? t("activity.usageMenu.weekly", { model: w.model }) : w.id === "budget" ? t("activity.usageMenu.monthlyBudget") : w.kind === "session" ? t("chat.shared.5Hours") : w.kind === "weekly" ? t("chat.shared.week") : w.kind === "monthly" ? t("chat.shared.month") : t("chat.shared.credits")),
  when: (at, now) => resetLabel(at, now, dayNames(), intlLocale()),
  read: (checkedAt, now, stale) => (stale ? t("activity.usageMenu.lastReadFailedValuesFrom", { fa: fa(checkedAt, now) }) : t("activity.usageMenu.read", { fa: fa(checkedAt, now) })),
  off: (entry, reason, plan) => {
    const label = adapterLabel(entry.provider);
    if (reason === "signedOut" || entry.account?.state === "signedOut")
      return entry.account?.managed
        ? { word: t("activity.usageMenu.connectAccount"), tip: t("activity.usageMenu.limitsAreAvailableAfterSignIn") }
        : { word: t("activity.usageMenu.signedOut"), tip: t("activity.usageMenu.signInFromTheCLI", { label }) };
    if (entry.provider === "opencode") return { word: t("activity.usageMenu.payAsYouGo"), tip: t("activity.usageMenu.openCodeDoesNotReportItsProvidersLimits") };
    if (plan === "API key") return { word: t("activity.usageMenu.payAsYouGo"), tip: t("activity.usageMenu.anAPIKeyHasNoUsageWindows") };
    if (entry.provider === "meta" || reason === "unsupported") return { word: t("activity.usageMenu.notReported"), tip: t("activity.usageMenu.doesNotReportItsLimits", { label }) };
    return reason === "failed"
      ? { word: t("activity.usageMenu.notRead"), tip: t("activity.usageMenu.theLastAttemptToReadItsLimits") }
      : { word: t("activity.usageMenu.notRead"), tip: t("activity.usageMenu.cadregaHasntReadItsLimitsYet") };
  },
  get open() { return t("activity.usageMenu.openItsSettings"); },
};
/** The five hours, and the longer window (a week; a month on Free and Go). */
function columns(limits: UsageLimits | null | undefined) {
  const own = (limits?.windows ?? []).filter((w) => !w.model);
  return {
    short: own.find((w) => w.kind === "session"),
    long: own.find((w) => w.kind === "weekly") ?? own.find((w) => w.kind === "monthly") ?? own.find((w) => w.kind === "other"),
  };
}
/** Every window of the account in words, for the row's tooltip. */
function describe(account: UsageAccount | undefined, now: number, words: LimitWords) {
  const limits = account?.limits;
  if (!limits) return undefined;
  if (limits.unavailable && !limits.windows.length) return limits.unavailable.message;
  const ultra = isUltra(account?.limits?.plan);
  const parts = limits.windows.map((w) => {
    const left = leftPercent(w);
    const when = w.resetsAt ? `, ${left === 0 ? words.back : words.resets} ${words.when(w.resetsAt, now)}` : "";
    const temporary = ultra && w.kind === "session" ? words.temporary : "";
    return `${words.window(w)}${temporary} ${left}% ${words.left}${when}`;
  });
  if (ultra && limits.windows.length && !columns(limits).short) parts.unshift(words.noHours);
  return [...parts, words.read(limits.checkedAt, now, !!limits.stale)].join(" · ");
}

/** Codex's banked resets: a ticket and how many (the bundle's glyph, at the menu's size). */
function Ticket() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5V10a2 2 0 0 0 0 4v2.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5V14a2 2 0 0 0 0-4Z" />
      <path d="M14 6v12" strokeDasharray="2 2" />
    </svg>
  );
}

/* ------------------------------------------------------------------ gauges */

/** A point of the gauge's circle, `deg` from the top, clockwise. */
const at = (c: number, r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return `${(c + r * Math.sin(a)).toFixed(2)} ${(c - r * Math.cos(a)).toFixed(2)}`;
};
const arc = (c: number, r: number, from: number, to: number, clockwise: boolean) =>
  `M ${at(c, r, from)} A ${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${clockwise ? 1 : 0} ${at(c, r, to)}`;
/** The five hours' arc spans ±TOP round the top; GAP between it and the week's. */
const TOP = 42,
  GAP = 24,
  SIZE = 40,
  C = SIZE / 2,
  R = C - 2;
const WEEK_ARC = arc(C, R, 360 - TOP - GAP, TOP + GAP, false);
const HOURS_ARC = arc(C, R, -TOP, TOP, true);
/** A window alone (a week, a month) takes the whole circle but a gap at the top. */
const WHOLE_ARC = arc(C, R, 360 - GAP / 2 - 0.01, GAP / 2, false);

/** An arc and, over it, the part of it that is left. */
function Arc({ d, window: w }: { d: string; window: UsageWindow }) {
  const left = leftPercent(w);
  return (
    <>
      <path d={d} pathLength={100} className="is-track" />
      {left > 0 && <path d={d} pathLength={100} className={`is-${headroomOf(left)}`} strokeDasharray={`${left} 100`} />}
    </>
  );
}

type Gauge = {
  entry: ProviderEntry;
  short?: UsageWindow;
  long?: UsageWindow;
  /** A verified Ultra account: no five hours at all. */
  unlimited: boolean;
  /** Nothing to show, and why. */
  off?: string;
  tickets: number;
  tip?: string;
};
function gaugeOf(entry: ProviderEntry, account: UsageAccount | undefined, now: number, words: LimitWords): Gauge {
  const limits = account?.limits;
  const plan = providerPlan(entry, limits?.plan);
  const { short, long } = columns(limits);
  const reason: LimitOff | null = limits?.unavailable && !limits.windows.length ? limits.unavailable.reason : !limits || (!short && !long) ? "unread" : null;
  const off = reason ? words.off(entry, reason, plan) : undefined;
  const name = `${entry.name}${plan ? ` · ${plan}` : ""}`;
  const said = describe(account, now, words);
  return {
    entry,
    short,
    long,
    unlimited: !short && isUltra(limits?.plan) && !!limits?.windows.length,
    off: off?.word,
    tickets: limits?.resetCredits ?? 0,
    // Every window in words, Fable's week among them: the gauge draws only the account's own.
    tip: off ? `${name}: ${off.tip ?? said ?? off.word}` : said ? `${name} · ${said}` : name,
  };
}
/** What runs out first, as the gauge's figure: what is left of it, or when it comes back. */
function Figure({ g, now, words }: { g: Gauge; now: number; words: LimitWords }) {
  if (g.off) return <span className="ul-fig is-muted">{g.off}</span>;
  const first = [g.short, g.long].filter((w): w is UsageWindow => !!w).reduce((a, b) => (leftPercent(b) < leftPercent(a) ? b : a));
  const left = leftPercent(first),
    state = headroomOf(left);
  return (
    <span className={`ul-fig is-${state}`}>{state === "exhausted" && first.resetsAt ? `${words.back} ${words.when(first.resetsAt, now)}` : `${left}%`}</span>
  );
}
function GaugeTile({ g, now, words, onOpen }: { g: Gauge; now: number; words: LimitWords; onOpen?: (id: string) => void }) {
  const face = <GaugeFace g={g} now={now} words={words} />;
  // Pressed, it opens its account: a button, reached with Tab, that says what its gauge shows.
  // Its tooltip has no side of its own: the row gives it one as it is pointed at (`tipSide`).
  if (onOpen)
    return (
      <button
        type="button"
        className={`ul-tile${g.off ? " is-off" : ""}`}
        data-account={g.entry.id}
        data-tip={g.tip}
        aria-label={`${(g.tip ?? g.entry.name).replace(/\.$/, "")}. ${words.open}.`}
        onClick={() => onOpen(g.entry.id)}
      >
        {face}
      </button>
    );
  return (
    <div className={`ul-tile${g.off ? " is-off" : ""}`} role="listitem" data-tip={g.tip} data-tip-place="above">
      {face}
    </div>
  );
}
function GaugeFace({ g, now, words }: { g: Gauge; now: number; words: LimitWords }) {
  return (
    <>
      <span className="ul-gauge">
        <svg className="ul-ring" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          {g.off ? (
            <circle cx={C} cy={C} r={R + 0.5} className="is-off" />
          ) : g.short || g.unlimited ? (
            <>
              {g.long ? <Arc d={WEEK_ARC} window={g.long} /> : <path d={WEEK_ARC} className="is-none" />}
              {g.short ? <Arc d={HOURS_ARC} window={g.short} /> : <path d={HOURS_ARC} className="is-none" />}
            </>
          ) : (
            <Arc d={WHOLE_ARC} window={g.long!} />
          )}
        </svg>
        <ProviderMark provider={g.entry.provider} tint={g.entry.preset} />
        {g.tickets > 0 && (
          <span className="ul-ticket">
            <Ticket />
            {g.tickets}
          </span>
        )}
      </span>
      <span className="ul-name">{g.entry.name}</span>
      <Figure g={g} now={now} words={words} />
    </>
  );
}
/**
 * Which side a pressed gauge's tooltip takes, said as the gauge is pointed at or focused, before
 * the tooltip reads it (Tooltip.tsx hears the same event further up, at the document): over the
 * gauge, as in the Usage panel, but under it in the grid's first row, where what is over it is the
 * head of the card the limits are in.
 */
function tipSide(event: { target: EventTarget }) {
  const tile = (event.target as Element).closest?.<HTMLElement>(".ul-tile"),
    first = tile?.parentElement?.firstElementChild as HTMLElement | null | undefined;
  if (!tile || !first) return;
  if (tile.offsetTop > first.offsetTop) tile.dataset.tipPlace = "above";
  else delete tile.dataset.tipPlace;
}
const OTHERS_KEY = "cadrega.usage.others";
const remembered = () => {
  try {
    return localStorage.getItem(OTHERS_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * The limits, under the usage in the panel, narrow or wide: one gauge per account in the
 * picker's order, those with something to show first. The accounts without (an API key,
 * signed out, not read) are one gauge at the end, which opens them in the same grid; the
 * panel grows with them. A model's own week (Claude's Fable) is in the tooltip only.
 */
export function LimitsCard({
  rows,
  accounts,
  now,
  onOpen,
  plain = false,
  title,
  words = LIMIT_WORDS,
  collapseEmpty = false,
}: {
  rows: ProviderEntry[];
  accounts: Map<string, UsageAccount>;
  now: number;
  /** A gauge pressed opens its account: each is a button then, and its tooltip keeps clear of what is over the grid. */
  onOpen?: (id: string) => void;
  /** Inside a card that is someone else's: no ground of its own, wider columns (a name reads whole). */
  plain?: boolean;
  /** The block's name, if not the words' own. */
  title?: string;
  /** The words it is said in: English if not passed. */
  words?: LimitWords;
  /** Nothing drawn at all while no account has limits to show (Settings › Provider): elsewhere the «+N Altri» tile stands for them. */
  collapseEmpty?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(remembered);
  const gauges = rows.map((entry) => gaugeOf(entry, accounts.get(entry.id), now, words));
  const shown = gauges.filter((g) => !g.off),
    off = gauges.filter((g) => g.off);
  if (collapseEmpty && shown.length === 0) return null;
  const toggle = () =>
    setOpen((was) => {
      try {
        localStorage.setItem(OTHERS_KEY, was ? "0" : "1");
      } catch {
        // Kept for this page only.
      }
      return !was;
    });
  return (
    <section className={plain ? "uw-limits is-plain" : "uw-card uw-limits"} aria-label={words.label}>
      <div className="ul-head">
        <span>{title ?? words.title}</span>
        <span className="ul-legend" aria-hidden="true">
          <svg viewBox="0 0 16 16">
            <path d={arc(8, 6, -TOP, TOP, true)} className="is-on" />
            <path d={arc(8, 6, 360 - TOP - GAP, TOP + GAP, false)} />
          </svg>
          {words.hours}
          <svg viewBox="0 0 16 16">
            <path d={arc(8, 6, -TOP, TOP, true)} />
            <path d={arc(8, 6, 360 - TOP - GAP, TOP + GAP, false)} className="is-on" />
          </svg>
          {words.week}
        </span>
      </div>
      {/* Gauges that are pressed are buttons, not the items of a list: each says its own name. */}
      <div className="ul-row" {...(onOpen ? { onPointerOverCapture: tipSide, onFocusCapture: tipSide } : { role: "list" })}>
        {shown.map((g) => (
          <GaugeTile key={g.entry.id} g={g} now={now} words={words} onOpen={onOpen} />
        ))}
        {open && off.map((g) => <GaugeTile key={g.entry.id} g={g} now={now} words={words} onOpen={onOpen} />)}
        {off.length > 0 && (
          <button
            type="button"
            className="ul-tile is-more"
            aria-expanded={open}
            data-tip={open ? undefined : off.map((g) => `${g.entry.name}: ${g.off}`).join(" · ")}
            {...(onOpen ? {} : { "data-tip-place": "above" })}
            onClick={toggle}
          >
            <span className="ul-gauge">
              <svg className="ul-ring" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
                <circle cx={C} cy={C} r={R + 0.5} className="is-more" />
              </svg>
              <span className="ul-more">{open ? "−" : `+${off.length}`}</span>
            </span>
            <span className="ul-name">{words.others}</span>
            <span className="ul-fig is-muted">{open ? words.hide : words.show}</span>
          </button>
        )}
      </div>
    </section>
  );
}

type Tab = "time" | "tokens" | "cost";
const usageTabs = (): Array<[Tab, string]> => [
  ["time", t("chat.shared.timeLabel")],
  ["tokens", "Tokens"],
  ["cost", t("chat.shared.cost")],
];
const TAB_KEY = "cadrega.usage.tab";

export function UsageMenu({
  client,
  anchor,
  onClose,
}: {
  client: Client;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const t = useT();
  const snapshot = useCell(client.usage);
  const store = modelStore(client);
  const { entries } = useProviders(client);
  const [now, setNow] = useState(() => Date.now());
  const [asked, setAsked] = useState(false);
  const [tab, setTab] = useState<Tab>(() => (usageTabs().find(([k]) => k === localStorage.getItem(TAB_KEY))?.[0] ?? "time"));
  const width = useUsageWidth();
  useEffect(() => {
    // Opening is looking: the core reads what is older than five minutes. The accounts show as
    // this page has them and are read again from the core's catalog, never asked of the
    // providers (seconds, and every list of models in the app read again): «Read again» does.
    void client.request({ method: "usage.refresh" }).catch(() => {});
    void store.reread();
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [client, store]);
  useEffect(() => setNow(Date.now()), [snapshot]);
  const rows = entries.filter((e) => !e.hidden && !e.disabled && e.provider !== "demo");
  const accounts = new Map((snapshot?.accounts ?? []).map((a) => [a.instanceId, a] as const));
  const checked = Math.max(0, ...rows.map((e) => accounts.get(e.id)?.limits?.checkedAt ?? 0));
  const scanned = snapshot?.scannedAt ?? 0;
  const status = snapshot?.scanning && !snapshot.scannedAt ? t("activity.usageMenu.readingTranscripts") : checked || scanned ? t("activity.usageMenu.updated", { ago: fa(Math.max(scanned, checked), now) }) : t("activity.usageMenu.reading");
  // The Popover keeps one width, so dragging the edge never re-runs its effects
  // (focus, listeners): the panel's own width and left edge are set here.
  const w = Math.min(width.value, innerWidth - 16);
  const left = Math.max(8, Math.min(anchor.getBoundingClientRect().left, innerWidth - w - 8));
  const choose = (next: Tab) => {
    setTab(next);
    localStorage.setItem(TAB_KEY, next);
  };
  return (
    <Popover
      anchor={anchor}
      onClose={onClose}
      label={t("activity.usageMenu.usage")}
      className={`usage-menu${width.wide ? " is-wide" : ""}`}
      width={484}
      style={{ width: w, left }}
      placement="below"
      align="start"
    >
      <div className="um-head">
        <span className="um-title">{t("activity.usageMenu.usage")}</span>
        <span className="uw-seg" role="tablist" aria-label={t("activity.usageMenu.measure")}>
          {usageTabs().map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "is-on" : ""} onClick={() => choose(key)}>
              {label}
            </button>
          ))}
        </span>
        <span className="um-status">{status}</span>
        <button
          type="button"
          className={`um-refresh${asked ? " is-busy" : ""}`}
          aria-label={t("activity.usageMenu.readAgain")}
          data-tip={t("activity.usageMenu.readAgain")}
          onClick={() => {
            setAsked(true);
            void Promise.allSettled([
              client.request({ method: "usage.refresh", force: true }),
              store.load(true),
            ])
              .finally(() => setTimeout(() => setAsked(false), 1200));
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2.3 5.7" />
            <path d="M20 4v7h-7" />
          </svg>
        </button>
        <button
          type="button"
          className="um-refresh"
          aria-label={width.wide ? t("activity.usageMenu.narrow") : t("activity.usageMenu.widen")}
          data-tip={width.wide ? t("activity.usageMenu.narrow") : t("activity.usageMenu.widen")}
          onClick={width.toggle}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {width.wide ? <path d="M4 12h6m0 0-3-3m3 3-3 3M20 12h-6m0 0 3-3m-3 3 3 3" /> : <path d="M10 12H3m0 0 3-3m-3 3 3 3M14 12h7m0 0-3-3m3 3-3 3" />}
          </svg>
        </button>
      </div>
      <UsageActivity
        client={client}
        metric={tab}
        entries={entries}
        scannedAt={scanned}
        wide={width.wide}
        width={w}
        limits={<LimitsCard words={LIMIT_WORDS_IT} rows={rows} accounts={accounts} now={now} />}
      />
      <span className="uw-resize" aria-hidden="true" onPointerDown={width.drag} />
    </Popover>
  );
}
