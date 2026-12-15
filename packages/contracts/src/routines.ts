import { z } from "zod";

/**
 * Routine: a saved instruction that a chat or a Bot runs by itself when one of its triggers fires
 * (docs/routine.md). It belongs to ONE conversation and lives on that conversation's record, on the
 * Computer where the conversation lives: the run that a trigger admits and the turn it opens are
 * written in the same transaction. Agents create and change routines with the `cadrega_routines`
 * tools; the person reads them in the right panel, pauses, runs or deletes them, and asks the agent
 * for any other change («Modifica»), as Grok Bot does.
 */
export const ROUTINES_SERVER = "cadrega_routines";
/** The route of `cadrega_routines` on the Wallet's loopback proxy, as `cadrega_apps`'s `/apps`. */
export const ROUTINES_PATH = "/routines";

/** Kept per routine: the newest runs, oldest dropped (Grok Bot keeps 20). */
export const ROUTINE_RUNS_KEPT = 30;
/** Kept per routine: the revisions an «Annulla» can go back to. */
export const ROUTINE_REVISIONS_KEPT = 12;
/** Per conversation. */
export const ROUTINES_PER_CHAT = 50;
/** «Ogni N minuti» never closer than this. */
export const ROUTINE_MIN_EVERY_MINUTES = 5;
/** Default limits, changeable per routine. */
export const ROUTINE_DEFAULT_PER_HOUR = 6;
/** A recurring slot missed while the Mac slept or Cadrega was closed still runs within this many hours. */
export const ROUTINE_DEFAULT_CATCH_UP_HOURS = 2;
/** A one-off time runs late within this many hours, then it is «scaduta». */
export const ROUTINE_ONCE_CATCH_UP_HOURS = 24;
/** A run waiting for a busy chat gives up after this many minutes. */
export const ROUTINE_WAIT_MINUTES = 120;
/** How deep a chain of routines firing routines (through chat turns) may go. */
export const ROUTINE_MAX_DEPTH = 4;

const id = z.string().min(1).max(80);
/** A trigger's id: the agent may leave it out (the core makes one); keep it in a change to keep the trigger's place in time. */
const triggerId = z.string().max(80).default("");
const timeZone = z.string().min(1).max(64);

/**
 * Time, as cron: five fields in the routine's own time zone (minute hour day-of-month month
 * day-of-week; names and the shortcuts `@daily`, `@weekly`, `@monthly`, `@yearly`, `@hourly` too).
 * `window`: «verso le» (Grok Bot's flexible schedule): the run starts at a minute of its own,
 * stable for the routine and the day, within `window` minutes after the time; absent or 0 is «alle».
 */
export const routineScheduleSchema = z.object({
  id: triggerId,
  kind: z.literal("schedule"),
  cron: z.string().min(1).max(120),
  timeZone,
  window: z.number().int().min(0).max(120).optional(),
});
/** Every N minutes from when it was set (N ≥ 5). */
export const routineEverySchema = z.object({
  id: triggerId,
  kind: z.literal("every"),
  minutes: z.number().int().min(ROUTINE_MIN_EVERY_MINUTES).max(7 * 24 * 60),
  /** The first slot: when the trigger was set, if absent. */
  from: z.number().int().optional(),
});
/** Once, at a local time in a time zone: `2026-12-03T09:00`. */
export const routineOnceSchema = z.object({
  id: triggerId,
  kind: z.literal("once"),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  timeZone,
});
/**
 * When a turn of a chat of this Computer ends: this chat (no `conversationId`) or another one.
 * `by`: «person» (default) counts only the turns the person started, so a routine never wakes
 * itself through its own run; «any» counts every turn but this routine's own.
 */
export const routineChatTurnSchema = z.object({
  id: triggerId,
  kind: z.literal("chat-turn"),
  conversationId: z.string().min(1).max(80).optional(),
  outcome: z.enum(["any", "completed", "failed"]).optional(),
  by: z.enum(["person", "any"]).optional(),
});
export const routineTriggerSchema = z.discriminatedUnion("kind", [routineScheduleSchema, routineEverySchema, routineOnceSchema, routineChatTurnSchema]);
export type RoutineTrigger = z.infer<typeof routineTriggerSchema>;
export type RoutineTriggerKind = RoutineTrigger["kind"];
export const ROUTINE_TRIGGER_KINDS: RoutineTriggerKind[] = ["schedule", "every", "once", "chat-turn"];

/** What the agent may set: the rest (ids, revisions, runs) is the core's. */
export const routineDraftSchema = z.object({
  name: z.string().trim().min(1).max(80),
  instruction: z.string().trim().min(1).max(8_000),
  triggers: z.array(routineTriggerSchema).min(1).max(12),
  enabled: z.boolean().optional(),
  /** Hours within which a missed slot still runs; 0: never late. */
  catchUpHours: z.number().min(0).max(48).optional(),
  perHour: z.number().int().min(1).max(60).optional(),
});
export type RoutineDraft = z.infer<typeof routineDraftSchema>;
/** A change: any field of the draft; triggers are replaced as a list (their ids keep their cursors). */
export const routinePatchSchema = routineDraftSchema.partial();
export type RoutinePatch = z.infer<typeof routinePatchSchema>;

export type RoutineAuthor = {
  kind: "agent" | "person";
  /** The chat whose agent wrote it (on this Computer). */
  conversationId?: string;
  title?: string;
};

export type RoutineRunState =
  /** Admitted, waiting for the chat to be free (the person goes first). */
  | "waiting"
  | "running"
  /** It wrote to the chat. */
  | "delivered"
  /** It ended with nothing to say (`routine_finish` silent): in Activity only. */
  | "silent"
  | "failed"
  | "interrupted"
  /** A slot that passed while this Computer was off, asleep or Cadrega was closed, beyond the catch-up. */
  | "missed"
  /** Not run: a limit, a run already at work, the routine paused. */
  | "skipped"
  /** Waited too long for its chat. */
  | "expired";
export const ROUTINE_RUN_ENDED: RoutineRunState[] = ["delivered", "silent", "failed", "interrupted", "missed", "skipped", "expired"];

export type RoutineRun = {
  id: string;
  /** The routine's revision it ran with. */
  revision: number;
  /** What woke it: the trigger's id and kind, the slot for time triggers (ISO, UTC), a line in words. */
  trigger: { id: string; kind: RoutineTriggerKind | "manual"; slot?: string; label: string };
  state: RoutineRunState;
  /** The slot's nominal time, for time triggers. */
  dueAt?: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  turnId?: string;
  /** In words, for «Perché non è partita?» and for a failure. */
  reason?: string;
  /** What `routine_finish` reported, clipped. */
  report?: string;
  /** How many slots this run stands for (missed ones folded into one receipt). */
  count?: number;
  /** The chain this run belongs to: routines fired by other routines' runs (loop guard). */
  depth?: number;
};

export type RoutineRevision = {
  revision: number;
  at: number;
  by: RoutineAuthor;
  /** The fields as they were BEFORE this revision. */
  before: Pick<Routine, "name" | "instruction" | "triggers" | "enabled" | "catchUpHours" | "perHour">;
};

export type Routine = {
  id: string;
  name: string;
  instruction: string;
  triggers: RoutineTrigger[];
  enabled: boolean;
  catchUpHours?: number;
  perHour?: number;
  revision: number;
  createdAt: number;
  updatedAt: number;
  createdBy: RoutineAuthor;
  updatedBy?: RoutineAuthor;
  /** Per trigger: the last slot already handled (ISO, UTC), so a slot is admitted once. */
  cursors?: Record<string, string>;
  /** Set by the core whenever it arms: the next time a time trigger fires. */
  nextAt?: number;
  runs?: RoutineRun[];
  history?: RoutineRevision[];
  /** Deleted: no trigger fires, the panel hides it; `routines_restore` brings it back within 30 days. */
  deletedAt?: number;
};

/** Where an item came from, when a routine wrote it (its run's opening, its creation, a change). */
export type RoutineRef = {
  id: string;
  name: string;
  event: "run" | "created" | "updated" | "enabled" | "disabled" | "deleted" | "restored";
  runId?: string;
  revision?: number;
  /** For «updated»: the changes in words («verso le 9:00 → verso le 8:30»). */
  changes?: string[];
};

/** The person's own gestures from the panel: the rest goes through the agent («Modifica»). */
export const routineActionSchema = z.object({
  conversationId: z.string().min(1),
  routineId: id,
  action: z.enum(["enable", "disable", "run", "delete", "undo"]),
});
export type RoutineAction = z.infer<typeof routineActionSchema>;

const two = (n: number) => String(n).padStart(2, "0");
const DAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const plain = (field: string) => /^\d+$/.test(field);
const within = (field: string, min: number, max: number) => plain(field) && Number(field) >= min && Number(field) <= max;
/** «1°», «3»: a day of the month. */
const dayNumber = (day: number) => (day === 1 ? "1°" : String(day));
/** «Il 1°», «Il 3», «L'8», «L'11»: a day of the month with its article. */
const theDay = (day: number) => (day === 8 || day === 11 ? `L'${day}` : `Il ${dayNumber(day)}`);

/** «Giorni feriali verso le 9:00», «Ogni lunedì alle 8:30», «Ogni 30 minuti»: the trigger in Italian, as the panel lists it. */
export function routineTriggerWords(trigger: RoutineTrigger, ownTimeZone?: string): string {
  switch (trigger.kind) {
    case "every":
      return trigger.minutes % 60 === 0
        ? trigger.minutes === 60 ? "Ogni ora" : `Ogni ${trigger.minutes / 60} ore`
        : `Ogni ${trigger.minutes} minuti`;
    case "once": {
      const [date, time] = trigger.at.split("T") as [string, string];
      const [y, m, d] = date.split("-").map(Number) as [number, number, number];
      const month = MONTHS[m - 1];
      if (!month || d < 1 || d > 31) return `Una volta, «${trigger.at}»${zone(trigger.timeZone, ownTimeZone)}`;
      return `${theDay(d)} ${month} ${y} alle ${time.replace(/^0/, "")}${zone(trigger.timeZone, ownTimeZone)}`;
    }
    case "chat-turn": {
      const whose = trigger.conversationId ? "di un'altra chat" : "di questa chat";
      const how = trigger.outcome === "failed" ? "fallisce" : trigger.outcome === "completed" ? "si conclude bene" : "finisce";
      return `Quando un turno ${whose} ${how}${trigger.by === "any" ? "" : " (iniziato da te)"}`;
    }
    case "schedule":
      return cronWords(trigger.cron, trigger.window ?? 0) + zone(trigger.timeZone, ownTimeZone);
  }
}
const zone = (tz: string, own?: string) => (own && tz !== own ? ` (${tz})` : "");

function cronWords(cron: string, window: number): string {
  const shortcut: Record<string, string> = { "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
  const fields = (shortcut[cron.trim().toLowerCase()] ?? cron).trim().split(/\s+/);
  if (fields.length !== 5) return `Pianificazione «${cron}»`;
  const [min, hour, dom, month, dow] = fields as [string, string, string, string, string];
  const at = window > 0 ? "verso le" : "alle";
  const hourly = hour === "*" && dom === "*" && month === "*" && dow === "*";
  if (hourly && within(min, 0, 59)) {
    const m = Number(min);
    return m === 0 ? "Ogni ora" : m === 1 ? "Ogni ora al minuto 1" : `Ogni ora ai ${m} minuti`;
  }
  const step = /^\*\/(\d+)$/.exec(min);
  if (hourly && step) {
    const n = Number(step[1]);
    return n === 1 ? "Ogni minuto" : n >= 2 && n <= 59 ? `Ogni ${n} minuti` : `Pianificazione «${cron}»`;
  }
  if (!within(min, 0, 59)) return `Pianificazione «${cron}»`;
  const hours = hour.split(",");
  if (!hours.every((h) => within(h, 0, 23))) return `Pianificazione «${cron}»`;
  const times = hours.map((h) => `${Number(h)}:${two(Number(min))}`);
  const when = times.length === 1 ? `${at} ${times[0]}` : `${at} ${times.slice(0, -1).join(", ")} e ${times.at(-1)}`;
  if (month === "*" && dom === "*") {
    const days = dowList(dow);
    if (!days) return `Pianificazione «${cron}»`;
    if (days.length === 7) return `Ogni giorno ${when}`;
    if (days.join() === "1,2,3,4,5") return `Giorni feriali ${when}`;
    if (days.join() === "0,6") return `Nel fine settimana ${when}`;
    if (days.length === 1) return `Ogni ${DAYS[days[0]!]} ${when}`;
    return `Di ${days.map((d) => DAYS[d]).join(", ").replace(/, ([^,]*)$/, " e $1")} ${when}`;
  }
  if (month === "*" && dow === "*" && within(dom, 1, 31)) return `${theDay(Number(dom))} di ogni mese ${when}`;
  if (within(month, 1, 12) && dow === "*" && within(dom, 1, 31)) return `Ogni ${dayNumber(Number(dom))} ${MONTHS[Number(month) - 1]} ${when}`;
  return `Pianificazione «${cron}»`;
}

const DOW_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function dowList(field: string): number[] | undefined {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set<number>();
  for (const part of field.toLowerCase().split(",")) {
    // Days 0–7 only: an 8 is not a Monday.
    const range = /^([a-z]{3}|[0-7])(?:-([a-z]{3}|[0-7]))?$/.exec(part);
    if (!range) return undefined;
    const value = (s: string) => (/^[0-7]$/.test(s) ? Number(s) % 7 : DOW_NAMES.indexOf(s));
    const a = value(range[1]!);
    const b = range[2] !== undefined ? value(range[2]) : a;
    if (a < 0 || b < 0) return undefined;
    // 1-7 means Monday to Sunday: 7 is Sunday (0).
    const end = range[2] === "7" ? 7 : b;
    for (let d = a; d <= (end < a ? end + 7 : end); d++) out.add(d % 7);
  }
  return [...out].sort((x, y) => x - y);
}

/** The panel's one-line summary of a routine's triggers: the first in words, then «+ N». */
export function routineSummary(routine: Pick<Routine, "triggers">, ownTimeZone?: string): string {
  const [first, ...rest] = routine.triggers;
  if (!first) return "Nessun innesco";
  return rest.length ? `${routineTriggerWords(first, ownTimeZone)} · +${rest.length}` : routineTriggerWords(first, ownTimeZone);
}

/** The run's outcome in Italian, as Activity lists it. */
export const ROUTINE_RUN_WORDS: Record<RoutineRunState, string> = {
  waiting: "In attesa della chat",
  running: "Al lavoro",
  delivered: "Consegnata",
  silent: "Silenziosa",
  failed: "Non riuscita",
  interrupted: "Interrotta",
  missed: "Non partita",
  skipped: "Saltata",
  expired: "Scaduta",
};
