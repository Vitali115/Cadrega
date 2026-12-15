import { ROUTINE_MIN_EVERY_MINUTES, type RoutineTrigger } from "@cadrega/contracts";

/**
 * When a routine's time triggers fall (docs/routine.md): cron in the routine's own time zone, «ogni N
 * minuti», «una volta». Pure functions over epoch milliseconds and `Intl`, no dependency.
 *
 * Slots are NOMINAL: the wall-clock times the trigger names, as instants. Across a change of the
 * clocks every wall-clock slot fires once: a time that does not exist (spring forward) is moved
 * forward by the gap, a time that happens twice (fall back) fires in its EARLIER instance only.
 * `fireAt` then adds the «verso le» window's minute of the routine and the day.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** No zone runs further ahead of UTC: every instant of a local day lies at or after the day's start (as UTC) minus this. */
const MAX_EAST_MS = 14 * 3_600_000;
/** How far `nextSlot` looks for a cron before it gives up. */
const HORIZON_MS = 5 * 366 * DAY_MS;

export type CronSpec = {
  /** Each list sorted, without repeats. */
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  /** 0 = Sunday … 6 = Saturday (a `7` in the expression is Sunday). */
  daysOfWeek: number[];
  /** The field was not `*`. With BOTH restricted a day matches when either matches. */
  domRestricted: boolean;
  dowRestricted: boolean;
};

export type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

// ── Cron ────────────────────────────────────────────────────────────────────────────────────────

const SHORTCUTS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};
const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

type Field = { label: string; min: number; max: number; names?: string[]; namesFrom?: number; accepts: string };
const FIELDS: Field[] = [
  { label: "dei minuti", min: 0, max: 59, accepts: "0–59" },
  { label: "delle ore", min: 0, max: 23, accepts: "0–23" },
  { label: "dei giorni del mese", min: 1, max: 31, accepts: "1–31" },
  { label: "dei mesi", min: 1, max: 12, names: MONTH_NAMES, namesFrom: 1, accepts: "1–12 o jan–dec" },
  { label: "dei giorni della settimana", min: 0, max: 7, names: DAY_NAMES, namesFrom: 0, accepts: "0–7 o sun–sat" },
];
const DOW = 4;

type Parsed = { ok: true; spec: CronSpec } | { ok: false; error: string };
const parsedCache = new Map<string, Parsed>();

/** Standard five-field cron (minute hour day-of-month month day-of-week), names and shortcuts; errors in Italian. */
export function parseCron(expr: string): Parsed {
  const cached = parsedCache.get(expr);
  if (cached) return cached;
  const result = parse(expr);
  if (parsedCache.size >= 500) parsedCache.clear();
  parsedCache.set(expr, result);
  return result;
}

function parse(expr: string): Parsed {
  const text = String(expr ?? "").trim();
  if (!text) return { ok: false, error: "La pianificazione è vuota: servono 5 campi (minuti ore giorno-del-mese mese giorno-della-settimana)" };
  let source = text;
  if (text.startsWith("@")) {
    const expanded = SHORTCUTS[text.toLowerCase()];
    if (!expanded) return { ok: false, error: `Scorciatoia sconosciuta "${text}": si accettano ${Object.keys(SHORTCUTS).join(", ")}` };
    source = expanded;
  }
  const parts = source.split(/\s+/);
  if (parts.length !== 5) {
    return { ok: false, error: `Servono 5 campi (minuti ore giorno-del-mese mese giorno-della-settimana), qui ce ne sono ${parts.length}: "${text}"` };
  }
  const lists: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const field = parseField(parts[i]!, FIELDS[i]!, i === DOW);
    if (typeof field === "string") return { ok: false, error: field };
    lists.push(field);
  }
  const [minutes, hours, daysOfMonth, months, daysOfWeek] = lists as [number[], number[], number[], number[], number[]];
  return {
    ok: true,
    spec: { minutes, hours, daysOfMonth, months, daysOfWeek, domRestricted: parts[2] !== "*", dowRestricted: parts[4] !== "*" },
  };
}

/** The field's values, sorted; or the error in Italian. */
function parseField(text: string, field: Field, dow: boolean): number[] | string {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    if (!part) return `Il campo ${field.label} ha un elemento vuoto: "${text}"`;
    const pieces = part.split("/");
    if (pieces.length > 2) return `Il campo ${field.label} ha più di un passo: "${part}"`;
    const [range, stepText] = pieces as [string, string | undefined];
    const span = dow ? 7 : field.max - field.min + 1;
    let step = 1;
    if (stepText !== undefined) {
      step = /^\d+$/.test(stepText) ? Number(stepText) : NaN;
      if (!(step >= 1 && step <= span)) return `Nel campo ${field.label} il passo va da 1 a ${span}: "${part}"`;
    }
    let from: number;
    let to: number;
    if (range === "*") {
      from = field.min;
      to = dow ? 6 : field.max;
    } else {
      const bounds = range.split("-");
      if (bounds.length > 2 || bounds.some((b) => b === "")) return `Il campo ${field.label} accetta ${field.accepts}: "${part}"`;
      const values: number[] = [];
      for (const bound of bounds) {
        const value = fieldValue(bound, field);
        if (value === undefined) return `Il campo ${field.label} accetta ${field.accepts}: "${bound}"`;
        values.push(value);
      }
      from = values[0]!;
      // `a/n`: from a to the field's end, every n.
      to = values[1] ?? (stepText !== undefined ? (dow ? 6 : field.max) : from);
      if (to < from) {
        // Days of the week wrap around («sat-sun», «fri-mon»); other fields do not.
        if (!dow) return `Nel campo ${field.label} l'intervallo va dal valore più piccolo al più grande: "${part}"`;
        to += 7;
      }
    }
    for (let v = from; v <= to; v += step) out.add(dow ? v % 7 : v);
  }
  return [...out].sort((a, b) => a - b);
}

function fieldValue(text: string, field: Field): number | undefined {
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n >= field.min && n <= field.max ? n : undefined;
  }
  const index = field.names?.indexOf(text.toLowerCase()) ?? -1;
  return index >= 0 ? index + field.namesFrom! : undefined;
}

// ── Time zones ──────────────────────────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatter(timeZone: string): Intl.DateTimeFormat | null {
  let f = formatters.get(timeZone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
    } catch {
      f = null;
    }
    if (formatters.size >= 1000) formatters.clear();
    formatters.set(timeZone, f);
  }
  return f;
}

export function validTimeZone(tz: string): boolean {
  return typeof tz === "string" && tz.length > 0 && formatter(tz) !== null;
}

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  const f = formatter(timeZone);
  if (!f) throw new RangeError(`Fuso orario sconosciuto: "${timeZone}"`);
  return f;
}

/** The wall-clock reading of an instant, to the second, as if it were UTC. */
function wallMs(ms: number, timeZone: string): number {
  let year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0;
  for (const part of zoneFormatter(timeZone).formatToParts(ms)) {
    switch (part.type) {
      case "year": year = Number(part.value); break;
      case "month": month = Number(part.value); break;
      case "day": day = Number(part.value); break;
      case "hour": hour = Number(part.value); break;
      case "minute": minute = Number(part.value); break;
      case "second": second = Number(part.value); break;
    }
  }
  return utc(year, month, day, hour, minute, second);
}

/** The zone's offset (wall clock minus UTC) at an instant, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  return wallMs(ms, timeZone) - Math.floor(ms / 1000) * 1000;
}

/** `Date.UTC` with month 1–12 and years 0–99 taken literally. */
function utc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  if (year >= 0 && year < 100) {
    const date = new Date(ms);
    date.setUTCFullYear(year);
    return date.getTime();
  }
  return ms;
}

/** The local calendar day (days since 1970-01-01) of a wall reading. */
const dayOf = (wall: number) => Math.floor(wall / DAY_MS);
const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7;

export function localParts(ms: number, timeZone: string): LocalParts {
  const wall = wallMs(ms, timeZone);
  const date = new Date(wall);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    weekday: weekdayOf(dayOf(wall)),
  };
}

/**
 * From wall-clock readings (as UTC ms) to instants, valid for readings within the window
 * [lo, hi] around which the zone changes its offset at most once (every zone, in practice: the
 * changes are weeks apart). A reading in a gap keeps the offset in force before the gap (02:30 on a
 * 02:00→03:00 night is 03:30); a reading that happens twice is its earlier instant.
 */
function wallToInstant(timeZone: string, lo: number, hi: number): (wall: number) => number {
  const before = offsetAt(lo, timeZone);
  const after = offsetAt(hi, timeZone);
  if (before === after) return (wall) => wall - before;
  // The first millisecond with the new offset.
  let a = lo;
  let b = hi;
  while (b - a > 1) {
    const mid = Math.floor((a + b) / 2);
    if (offsetAt(mid, timeZone) === before) a = mid;
    else b = mid;
  }
  const change = b;
  return (wall) => {
    const early = wall - before;
    const late = wall - after;
    const earlyValid = early < change;
    const lateValid = late >= change;
    if (earlyValid && lateValid) return Math.min(early, late);
    if (lateValid) return late;
    return early;
  };
}

/** The instant of a wall-clock time in a zone (month 1–12); see `wallToInstant` for gaps and repeats. */
export function localToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wall = utc(year, month, day, hour, minute);
  return wallToInstant(timeZone, wall - DAY_MS, wall + DAY_MS)(wall);
}

// ── Slots ───────────────────────────────────────────────────────────────────────────────────────

type DayMasks = { dom: boolean[]; month: boolean[]; dow: boolean[] };
const masks = (spec: CronSpec): DayMasks => {
  const mask = (values: number[], size: number) => {
    const m = new Array<boolean>(size).fill(false);
    for (const v of values) m[v] = true;
    return m;
  };
  return { dom: mask(spec.daysOfMonth, 32), month: mask(spec.months, 13), dow: mask(spec.daysOfWeek, 7) };
};

function dayMatches(spec: CronSpec, m: DayMasks, day: number): boolean {
  const date = new Date(day * DAY_MS);
  if (!m.month[date.getUTCMonth() + 1]) return false;
  const dom = m.dom[date.getUTCDate()]!;
  const dow = m.dow[weekdayOf(day)]!;
  return spec.domRestricted && spec.dowRestricted ? dom || dow : dom && dow;
}

/** The slots of one local day, as instants (not sorted when the clocks change that day). */
function daySlots(spec: CronSpec, timeZone: string, day: number): number[] {
  const start = day * DAY_MS;
  const toInstant = wallToInstant(timeZone, start - DAY_MS, start + 2 * DAY_MS);
  const out: number[] = [];
  for (const hour of spec.hours) for (const minute of spec.minutes) out.push(toInstant(start + hour * 3_600_000 + minute * MINUTE_MS));
  return out;
}

/** A cron's slots after `afterMs`, ascending and each once, while they can still be ≤ `untilMs`. */
function* cronSlots(spec: CronSpec, timeZone: string, afterMs: number, untilMs: number): Generator<number> {
  const m = masks(spec);
  // From the day before: a slot of that day moved forward by a gap may still lie ahead.
  const first = dayOf(wallMs(afterMs, timeZone)) - 1;
  let pending: number[] = [];
  let last = -Infinity;
  for (let day = first; day * DAY_MS - MAX_EAST_MS <= untilMs; day++) {
    if (dayMatches(spec, m, day)) {
      for (const t of daySlots(spec, timeZone, day)) if (t > afterMs) pending.push(t);
      pending.sort((a, b) => a - b);
    }
    // Every slot of a later day lies at or after this bound.
    const bound = (day + 1) * DAY_MS - MAX_EAST_MS;
    let i = 0;
    for (; i < pending.length && pending[i]! < bound; i++) {
      if (pending[i] !== last) yield (last = pending[i]!);
    }
    if (i) pending = pending.slice(i);
  }
  for (const t of pending) if (t !== last) yield (last = t);
}

function parseOnce(at: string): { year: number; month: number; day: number; hour: number; minute: number } | string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(at);
  if (!match) return `La data "${at}" non è nel formato AAAA-MM-GGTHH:MM`;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(utc(year, month, day));
  if (month < 1 || month > 12 || day < 1 || date.getUTCDate() !== day) return `La data "${at}" non esiste`;
  if (hour > 23 || minute > 59) return `L'ora "${at.slice(11)}" non esiste`;
  return { year, month, day, hour, minute };
}

function onceInstant(trigger: Extract<RoutineTrigger, { kind: "once" }>): number | undefined {
  const at = parseOnce(trigger.at);
  if (typeof at === "string" || !validTimeZone(trigger.timeZone)) return undefined;
  return localToUtc(at.year, at.month, at.day, at.hour, at.minute, trigger.timeZone);
}

/** The first nominal slot strictly after `afterMs`; undefined for none (or a cron with none in 5 years). */
export function nextSlot(trigger: RoutineTrigger, afterMs: number): number | undefined {
  switch (trigger.kind) {
    case "schedule": {
      const parsed = parseCron(trigger.cron);
      if (!parsed.ok || !validTimeZone(trigger.timeZone)) return undefined;
      const next = cronSlots(parsed.spec, trigger.timeZone, afterMs, afterMs + HORIZON_MS).next();
      return next.done || next.value > afterMs + HORIZON_MS ? undefined : next.value;
    }
    case "every": {
      const step = trigger.minutes * MINUTE_MS;
      if (!(step > 0)) return undefined;
      const from = trigger.from ?? afterMs;
      if (afterMs < from) return from;
      return from + (Math.floor((afterMs - from) / step) + 1) * step;
    }
    case "once": {
      const at = onceInstant(trigger);
      return at !== undefined && at > afterMs ? at : undefined;
    }
    case "chat-turn":
      return undefined;
  }
}

/** The nominal slots in (fromExclusive, toInclusive], ascending, at most `max`. */
export function slotsBetween(trigger: RoutineTrigger, fromExclusive: number, toInclusive: number, max = 500): number[] {
  const out: number[] = [];
  if (max <= 0 || toInclusive <= fromExclusive) return out;
  if (trigger.kind === "schedule") {
    const parsed = parseCron(trigger.cron);
    if (!parsed.ok || !validTimeZone(trigger.timeZone)) return out;
    for (const t of cronSlots(parsed.spec, trigger.timeZone, fromExclusive, toInclusive)) {
      if (t > toInclusive) break;
      out.push(t);
      if (out.length >= max) break;
    }
    return out;
  }
  for (let t = nextSlot(trigger, fromExclusive); t !== undefined && t <= toInclusive && out.length < max; t = nextSlot(trigger, t)) {
    out.push(t);
  }
  return out;
}

/** A slot's key in a routine's cursors and runs: its ISO string (UTC). */
export function slotKey(ms: number): string {
  return new Date(ms).toISOString();
}

/** 32-bit FNV-1a, mixed (murmur3's finaliser) so that the low bits vary too. */
function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * When a slot's run starts. «Verso le» (`window` > 0): a whole minute in [0, window] after the slot,
 * the routine's own for that slot (stable across restarts, another one on another day).
 */
export function fireAt(trigger: RoutineTrigger, slotMs: number, routineId: string): number {
  if (trigger.kind !== "schedule") return slotMs;
  const window = Math.floor(trigger.window ?? 0);
  if (!(window > 0)) return slotMs;
  const start = slotMs + (hash32(`${routineId}|${slotKey(slotMs)}`) % (window + 1)) * MINUTE_MS;
  // A start never passes the next slot's time: starts keep the slots' order, so the clock never
  // has to choose between two (a window wider than the gap between slots is cut to the gap).
  const next = nextSlot(trigger, slotMs);
  if (next !== undefined && start >= next) return Math.max(slotMs, next - MINUTE_MS);
  return start;
}

/** `fireAt` of the next slot. */
export function nextFire(trigger: RoutineTrigger, afterMs: number, routineId: string): number | undefined {
  const slot = nextSlot(trigger, afterMs);
  return slot === undefined ? undefined : fireAt(trigger, slot, routineId);
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** What is wrong with a time trigger, in Italian; undefined when it is fine (and for `chat-turn`). */
export function checkTrigger(trigger: RoutineTrigger): string | undefined {
  switch (trigger.kind) {
    case "schedule": {
      const parsed = parseCron(trigger.cron);
      if (!parsed.ok) return parsed.error;
      if (!validTimeZone(trigger.timeZone)) return `Fuso orario sconosciuto: "${trigger.timeZone}"`;
      const { spec } = parsed;
      if (spec.domRestricted && !spec.dowRestricted && !spec.months.some((m) => spec.daysOfMonth.some((d) => d <= MONTH_DAYS[m - 1]!))) {
        return `La pianificazione "${trigger.cron}" non scatta mai: nessuno dei mesi scelti ha quei giorni`;
      }
      return undefined;
    }
    case "every":
      return Number.isFinite(trigger.minutes) && trigger.minutes >= ROUTINE_MIN_EVERY_MINUTES
        ? undefined
        : `L'intervallo deve essere di almeno ${ROUTINE_MIN_EVERY_MINUTES} minuti: ${trigger.minutes}`;
    case "once": {
      const at = parseOnce(trigger.at);
      if (typeof at === "string") return at;
      if (!validTimeZone(trigger.timeZone)) return `Fuso orario sconosciuto: "${trigger.timeZone}"`;
      return undefined;
    }
    case "chat-turn":
      return undefined;
  }
}
