import { describe, expect, it } from "vitest";
import type { RoutineTrigger } from "@cadrega/contracts";
import {
  checkTrigger,
  type CronSpec,
  fireAt,
  localParts,
  localToUtc,
  nextFire,
  nextSlot,
  parseCron,
  slotKey,
  slotsBetween,
  validTimeZone,
} from "./schedule";

const Z = (iso: string) => Date.parse(iso);
const isoList = (list: number[]) => list.map(slotKey);
const cron = (expr: string, timeZone = "Europe/Rome", window?: number): RoutineTrigger => ({
  id: "t1",
  kind: "schedule",
  cron: expr,
  timeZone,
  ...(window === undefined ? {} : { window }),
});
const spec = (expr: string): CronSpec => {
  const parsed = parseCron(expr);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.spec;
};
const errorOf = (expr: string): string => {
  const parsed = parseCron(expr);
  if (parsed.ok) throw new Error(`"${expr}" parsed`);
  return parsed.error;
};
const range = (a: number, b: number, step = 1) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);

describe("parseCron", () => {
  it("reads the five fields", () => {
    expect(spec("0 9 * * 1-5")).toEqual({
      minutes: [0],
      hours: [9],
      daysOfMonth: range(1, 31),
      months: range(1, 12),
      daysOfWeek: [1, 2, 3, 4, 5],
      domRestricted: false,
      dowRestricted: true,
    });
  });

  it("reads steps, ranges with steps, lists and a/n", () => {
    const s = spec("*/15 9-17/4 1,15,20-22 */3 *");
    expect(s.minutes).toEqual([0, 15, 30, 45]);
    expect(s.hours).toEqual([9, 13, 17]);
    expect(s.daysOfMonth).toEqual([1, 15, 20, 21, 22]);
    expect(s.months).toEqual([1, 4, 7, 10]);
    expect(spec("5/20 * * * *").minutes).toEqual([5, 25, 45]);
    expect(spec("0,30,0 * * * *").minutes).toEqual([0, 30]);
    expect(spec("*/1 * * * *").minutes).toEqual(range(0, 59));
  });

  it("reads month and day names in any case, 7 as Sunday, and week ranges that wrap", () => {
    expect(spec("0 9 * * mon-fri").daysOfWeek).toEqual([1, 2, 3, 4, 5]);
    expect(spec("0 9 * * MON,Wed,fri").daysOfWeek).toEqual([1, 3, 5]);
    expect(spec("0 0 1 jan *").months).toEqual([1]);
    expect(spec("0 0 1 Jun-AUG *").months).toEqual([6, 7, 8]);
    expect(spec("0 0 * * 7").daysOfWeek).toEqual([0]);
    expect(spec("0 0 * * 5-7").daysOfWeek).toEqual([0, 5, 6]);
    expect(spec("0 0 * * 0-7").daysOfWeek).toEqual(range(0, 6));
    expect(spec("0 0 * * sat-sun").daysOfWeek).toEqual([0, 6]);
    expect(spec("0 0 * * fri-mon").daysOfWeek).toEqual([0, 1, 5, 6]);
    expect(spec("0 0 * * */2").daysOfWeek).toEqual([0, 2, 4, 6]);
  });

  it("expands the shortcuts", () => {
    const same = (shortcut: string, expr: string) => expect(spec(shortcut)).toEqual(spec(expr));
    same("@hourly", "0 * * * *");
    same("@daily", "0 0 * * *");
    same("@midnight", "0 0 * * *");
    same("@weekly", "0 0 * * 0");
    same("@monthly", "0 0 1 * *");
    same("@yearly", "0 0 1 1 *");
    same("@annually", "0 0 1 1 *");
    same(" @DAILY ", "0 0 * * *");
  });

  it("marks a field restricted only when it is not *", () => {
    expect(spec("0 9 13 * 5")).toMatchObject({ domRestricted: true, dowRestricted: true });
    expect(spec("0 9 13 * *")).toMatchObject({ domRestricted: true, dowRestricted: false });
    expect(spec("0 9 * * *")).toMatchObject({ domRestricted: false, dowRestricted: false });
  });

  it("answers invalid expressions in plain Italian", () => {
    expect(errorOf("61 * * * *")).toBe('Il campo dei minuti accetta 0–59: "61"');
    expect(errorOf("0 24 * * *")).toBe('Il campo delle ore accetta 0–23: "24"');
    expect(errorOf("0 9 0 * *")).toBe('Il campo dei giorni del mese accetta 1–31: "0"');
    expect(errorOf("0 9 32 * *")).toBe('Il campo dei giorni del mese accetta 1–31: "32"');
    expect(errorOf("0 9 * 13 *")).toBe('Il campo dei mesi accetta 1–12 o jan–dec: "13"');
    expect(errorOf("0 9 * gen *")).toBe('Il campo dei mesi accetta 1–12 o jan–dec: "gen"');
    expect(errorOf("0 9 * * 8")).toBe('Il campo dei giorni della settimana accetta 0–7 o sun–sat: "8"');
    expect(errorOf("0 9 * * lun")).toBe('Il campo dei giorni della settimana accetta 0–7 o sun–sat: "lun"');
    expect(errorOf("0 9 * jan-dec/0 *")).toBe('Nel campo dei mesi il passo va da 1 a 12: "jan-dec/0"');
    expect(errorOf("*/90 * * * *")).toBe('Nel campo dei minuti il passo va da 1 a 60: "*/90"');
    expect(errorOf("*/x * * * *")).toBe('Nel campo dei minuti il passo va da 1 a 60: "*/x"');
    expect(errorOf("0 22-2 * * *")).toBe('Nel campo delle ore l\'intervallo va dal valore più piccolo al più grande: "22-2"');
    expect(errorOf("1,,2 * * * *")).toBe('Il campo dei minuti ha un elemento vuoto: "1,,2"');
    expect(errorOf("1-2-3 * * * *")).toBe('Il campo dei minuti accetta 0–59: "1-2-3"');
    expect(errorOf("*/2/3 * * * *")).toBe('Il campo dei minuti ha più di un passo: "*/2/3"');
    expect(errorOf("-5 * * * *")).toBe('Il campo dei minuti accetta 0–59: "-5"');
    expect(errorOf("? 9 * * *")).toBe('Il campo dei minuti accetta 0–59: "?"');
    expect(errorOf("0 9 * *")).toBe('Servono 5 campi (minuti ore giorno-del-mese mese giorno-della-settimana), qui ce ne sono 4: "0 9 * *"');
    expect(errorOf("0 0 9 * * *")).toMatch(/^Servono 5 campi .* ce ne sono 6/);
    expect(errorOf("   ")).toMatch(/^La pianificazione è vuota/);
    expect(errorOf("@reboot")).toMatch(/^Scorciatoia sconosciuta "@reboot": si accettano @hourly, @daily/);
  });
});

describe("time zones", () => {
  it("knows the IANA zones", () => {
    expect(validTimeZone("Europe/Rome")).toBe(true);
    expect(validTimeZone("America/New_York")).toBe(true);
    expect(validTimeZone("UTC")).toBe(true);
    expect(validTimeZone("Europe/Roma")).toBe(false);
    expect(validTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(validTimeZone("")).toBe(false);
  });

  it("reads an instant's local parts, midnight as hour 0", () => {
    expect(localParts(Z("2026-11-29T23:00:00Z"), "Europe/Rome")).toEqual({ year: 2026, month: 11, day: 30, hour: 0, minute: 0, weekday: 1 });
    expect(localParts(Z("2026-11-30T04:59:00Z"), "America/New_York")).toEqual({ year: 2026, month: 11, day: 29, hour: 23, minute: 59, weekday: 0 });
    expect(localParts(Z("2026-07-01T12:34:56Z"), "Europe/Rome")).toEqual({ year: 2026, month: 7, day: 1, hour: 14, minute: 34, weekday: 3 });
  });

  it("finds the instant of a wall-clock time and reads it back", () => {
    expect(localToUtc(2026, 11, 30, 9, 0, "Europe/Rome")).toBe(Z("2026-11-30T08:00:00Z"));
    expect(localToUtc(2026, 7, 1, 9, 0, "Europe/Rome")).toBe(Z("2026-07-01T07:00:00Z"));
    expect(localToUtc(2026, 11, 30, 9, 0, "America/New_York")).toBe(Z("2026-11-30T14:00:00Z"));
    expect(localToUtc(2026, 7, 1, 9, 0, "America/New_York")).toBe(Z("2026-07-01T13:00:00Z"));
    for (let t = Z("2026-01-01T00:00:00Z"); t < Z("2027-01-01T00:00:00Z"); t += 7_919 * 60_000) {
      for (const tz of ["Europe/Rome", "America/New_York", "Asia/Kolkata", "Australia/Lord_Howe"]) {
        const p = localParts(t, tz);
        const back = localToUtc(p.year, p.month, p.day, p.hour, p.minute, tz);
        // A repeated hour reads back as its earlier instant; otherwise exactly the same minute.
        expect(localParts(back, tz)).toEqual(p);
        expect(back <= t - (t % 60_000)).toBe(true);
      }
    }
  });

  it("moves a time that does not exist forward by the gap (offset before it)", () => {
    // Europe/Rome, 29 Mar 2026: 02:00 → 03:00.
    const rome = localToUtc(2026, 3, 29, 2, 30, "Europe/Rome");
    expect(slotKey(rome)).toBe("2026-03-29T01:30:00.000Z");
    expect(localParts(rome, "Europe/Rome")).toMatchObject({ day: 29, hour: 3, minute: 30 });
    expect(slotKey(localToUtc(2026, 3, 29, 2, 0, "Europe/Rome"))).toBe("2026-03-29T01:00:00.000Z");
    // America/New_York, 8 Mar 2026: 02:00 → 03:00.
    expect(slotKey(localToUtc(2026, 3, 8, 2, 30, "America/New_York"))).toBe("2026-03-08T07:30:00.000Z");
    // Australia/Lord_Howe, 4 Oct 2026: 02:00 → 02:30 (a half-hour change).
    const howe = localToUtc(2026, 10, 4, 2, 15, "Australia/Lord_Howe");
    expect(localParts(howe, "Australia/Lord_Howe")).toMatchObject({ day: 4, hour: 2, minute: 45 });
    // America/Santiago, 6 Sep 2026: midnight → 01:00.
    const santiago = localToUtc(2026, 9, 6, 0, 30, "America/Santiago");
    expect(localParts(santiago, "America/Santiago")).toMatchObject({ day: 6, hour: 1, minute: 30 });
  });

  it("takes the earlier instant of a time that happens twice", () => {
    // Europe/Rome, 25 Oct 2026: 03:00 → 02:00; 02:30 is first at 00:30Z (CEST), then at 01:30Z (CET).
    expect(slotKey(localToUtc(2026, 10, 25, 2, 30, "Europe/Rome"))).toBe("2026-10-25T00:30:00.000Z");
    expect(slotKey(localToUtc(2026, 10, 25, 3, 0, "Europe/Rome"))).toBe("2026-10-25T02:00:00.000Z");
    // America/New_York, 1 Nov 2026: 02:00 → 01:00.
    expect(slotKey(localToUtc(2026, 11, 1, 1, 30, "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("nextSlot and slotsBetween for cron", () => {
  it("weekdays at 9 in Rome across a full week", () => {
    const trigger = cron("0 9 * * 1-5");
    // Monday 30 Nov 2026 00:00 Rome → Sunday 6 Dec 23:59 Rome.
    const slots = slotsBetween(trigger, Z("2026-11-29T23:00:00Z"), Z("2026-12-06T22:59:00Z"));
    expect(isoList(slots)).toEqual([
      "2026-11-30T08:00:00.000Z",
      "2026-12-01T08:00:00.000Z",
      "2026-12-02T08:00:00.000Z",
      "2026-12-03T08:00:00.000Z",
      "2026-12-04T08:00:00.000Z",
    ]);
    expect(slots.map((t) => localParts(t, "Europe/Rome").weekday)).toEqual([1, 2, 3, 4, 5]);
    // Friday after 9 → Monday.
    expect(slotKey(nextSlot(trigger, Z("2026-12-04T08:00:00Z"))!)).toBe("2026-12-07T08:00:00.000Z");
    // Saturday → Monday.
    expect(slotKey(nextSlot(trigger, Z("2026-12-05T10:00:00Z"))!)).toBe("2026-12-07T08:00:00.000Z");
  });

  it("every day at 8:30, strictly after", () => {
    const trigger = cron("30 8 * * *");
    expect(slotKey(nextSlot(trigger, Z("2026-11-30T07:00:00Z"))!)).toBe("2026-11-30T07:30:00.000Z");
    expect(slotKey(nextSlot(trigger, Z("2026-11-30T07:29:59.999Z"))!)).toBe("2026-11-30T07:30:00.000Z");
    expect(slotKey(nextSlot(trigger, Z("2026-11-30T07:30:00Z"))!)).toBe("2026-12-01T07:30:00.000Z");
    // Summer: 8:30 CEST.
    expect(slotKey(nextSlot(trigger, Z("2026-07-01T00:00:00Z"))!)).toBe("2026-07-01T06:30:00.000Z");
  });

  it("steps and lists", () => {
    expect(isoList(slotsBetween(cron("*/20 9-10 * * *", "UTC"), Z("2026-11-30T00:00:00Z"), Z("2026-11-30T23:59:00Z")))).toEqual([
      "2026-11-30T09:00:00.000Z",
      "2026-11-30T09:20:00.000Z",
      "2026-11-30T09:40:00.000Z",
      "2026-11-30T10:00:00.000Z",
      "2026-11-30T10:20:00.000Z",
      "2026-11-30T10:40:00.000Z",
    ]);
    expect(isoList(slotsBetween(cron("15,45 8,18 1,15 * *", "UTC"), Z("2026-11-30T00:00:00Z"), Z("2026-12-15T23:59:00Z")))).toEqual([
      "2026-12-01T08:15:00.000Z",
      "2026-12-01T08:45:00.000Z",
      "2026-12-01T18:15:00.000Z",
      "2026-12-01T18:45:00.000Z",
      "2026-12-15T08:15:00.000Z",
      "2026-12-15T08:45:00.000Z",
      "2026-12-15T18:15:00.000Z",
      "2026-12-15T18:45:00.000Z",
    ]);
  });

  it("names: mon-fri as 1-5, 1 January", () => {
    const after = Z("2026-11-29T23:00:00Z");
    const until = Z("2026-12-20T00:00:00Z");
    expect(slotsBetween(cron("0 9 * * mon-fri"), after, until)).toEqual(slotsBetween(cron("0 9 * * 1-5"), after, until));
    expect(slotKey(nextSlot(cron("0 0 1 jan *"), Z("2026-11-30T00:00:00Z"))!)).toBe("2026-12-31T23:00:00.000Z");
  });

  it("day of month OR day of week when both are restricted", () => {
    const after = Z("2026-11-01T00:00:00Z");
    const until = Z("2026-12-15T23:59:00Z");
    // Fridays, and the 13th (13 Nov is a Friday, 13 Dec a Sunday).
    expect(isoList(slotsBetween(cron("0 9 13 * 5", "UTC"), after, until))).toEqual([
      "2026-11-06T09:00:00.000Z",
      "2026-11-13T09:00:00.000Z",
      "2026-11-20T09:00:00.000Z",
      "2026-11-27T09:00:00.000Z",
      "2026-12-04T09:00:00.000Z",
      "2026-12-11T09:00:00.000Z",
      "2026-12-13T09:00:00.000Z",
    ]);
    expect(isoList(slotsBetween(cron("0 9 13 * *", "UTC"), after, until))).toEqual(["2026-11-13T09:00:00.000Z", "2026-12-13T09:00:00.000Z"]);
    expect(slotsBetween(cron("0 9 * * 5", "UTC"), after, until)).toHaveLength(6);
    // A restricted month still applies to both.
    expect(isoList(slotsBetween(cron("0 9 13 dec 5", "UTC"), after, until))).toEqual([
      "2026-12-04T09:00:00.000Z",
      "2026-12-11T09:00:00.000Z",
      "2026-12-13T09:00:00.000Z",
    ]);
  });

  it("shortcuts", () => {
    const after = Z("2026-11-30T10:20:00Z"); // Monday, 11:20 in Rome
    expect(slotKey(nextSlot(cron("@hourly"), after)!)).toBe("2026-11-30T11:00:00.000Z");
    expect(slotKey(nextSlot(cron("@daily"), after)!)).toBe("2026-11-30T23:00:00.000Z");
    expect(slotKey(nextSlot(cron("@midnight"), after)!)).toBe("2026-11-30T23:00:00.000Z");
    expect(slotKey(nextSlot(cron("@weekly"), after)!)).toBe("2026-12-05T23:00:00.000Z"); // Sunday 6 Dec 00:00
    expect(slotKey(nextSlot(cron("@monthly"), after)!)).toBe("2026-11-30T23:00:00.000Z"); // 1 Dec 00:00
    expect(slotKey(nextSlot(cron("@yearly"), after)!)).toBe("2026-12-31T23:00:00.000Z");
    expect(slotKey(nextSlot(cron("@annually"), after)!)).toBe("2026-12-31T23:00:00.000Z");
  });

  it("Rome, spring forward on 29 Mar 2026: 02:30 runs at 03:30, once", () => {
    const after = Z("2026-03-27T12:00:00Z");
    expect(isoList(slotsBetween(cron("30 2 * * *"), after, Z("2026-03-31T00:00:00Z")))).toEqual([
      "2026-03-28T01:30:00.000Z",
      "2026-03-29T01:30:00.000Z", // 03:30 CEST
      "2026-03-30T00:30:00.000Z",
    ]);
    // 02:00 does not exist and lands on 03:00: the two fire once.
    expect(isoList(slotsBetween(cron("0 2,3 * * *"), after, Z("2026-03-30T23:00:00Z")))).toEqual([
      "2026-03-28T01:00:00.000Z",
      "2026-03-28T02:00:00.000Z",
      "2026-03-29T01:00:00.000Z",
      "2026-03-30T00:00:00.000Z",
      "2026-03-30T01:00:00.000Z",
    ]);
    // Every half hour through the gap: ascending, each instant once.
    expect(isoList(slotsBetween(cron("*/30 * * * *"), Z("2026-03-29T00:00:00Z"), Z("2026-03-29T02:00:00Z")))).toEqual([
      "2026-03-29T00:30:00.000Z",
      "2026-03-29T01:00:00.000Z",
      "2026-03-29T01:30:00.000Z",
      "2026-03-29T02:00:00.000Z",
    ]);
  });

  it("Rome, fall back on 25 Oct 2026: 02:30 fires once, at the earlier instant", () => {
    expect(isoList(slotsBetween(cron("30 2 * * *"), Z("2026-10-23T12:00:00Z"), Z("2026-10-27T00:00:00Z")))).toEqual([
      "2026-10-24T00:30:00.000Z",
      "2026-10-25T00:30:00.000Z", // 02:30 CEST, not 01:30Z (02:30 CET)
      "2026-10-26T01:30:00.000Z",
    ]);
    // Right after the first 02:30: the second one is not a slot.
    expect(slotKey(nextSlot(cron("30 2 * * *"), Z("2026-10-25T00:30:00Z"))!)).toBe("2026-10-26T01:30:00.000Z");
    // Hourly: the repeated 02:00 fires once.
    expect(isoList(slotsBetween(cron("0 * * * *"), Z("2026-10-24T21:30:00Z"), Z("2026-10-25T03:00:00Z")))).toEqual([
      "2026-10-24T22:00:00.000Z",
      "2026-10-24T23:00:00.000Z",
      "2026-10-25T00:00:00.000Z",
      "2026-10-25T02:00:00.000Z",
      "2026-10-25T03:00:00.000Z",
    ]);
  });

  it("America/New_York, in winter and summer and across its changes", () => {
    const trigger = cron("0 9 * * *", "America/New_York");
    expect(slotKey(nextSlot(trigger, Z("2026-11-30T12:00:00Z"))!)).toBe("2026-11-30T14:00:00.000Z");
    expect(slotKey(nextSlot(trigger, Z("2026-07-01T00:00:00Z"))!)).toBe("2026-07-01T13:00:00.000Z");
    expect(isoList(slotsBetween(cron("30 2 * * *", "America/New_York"), Z("2026-03-07T00:00:00Z"), Z("2026-03-09T23:00:00Z")))).toEqual([
      "2026-03-07T07:30:00.000Z",
      "2026-03-08T07:30:00.000Z", // 03:30 EDT
      "2026-03-09T06:30:00.000Z",
    ]);
    expect(isoList(slotsBetween(cron("30 1 * * *", "America/New_York"), Z("2026-10-31T00:00:00Z"), Z("2026-11-02T23:00:00Z")))).toEqual([
      "2026-10-31T05:30:00.000Z",
      "2026-11-01T05:30:00.000Z", // the first 01:30 (EDT)
      "2026-11-02T06:30:00.000Z",
    ]);
  });

  it("agrees with a minute-by-minute reading of the clock", () => {
    const parts = (t: number, tz: string) => localParts(t, tz);
    const brute = (expr: string, tz: string, from: number, to: number) => {
      const s = spec(expr);
      const seen = new Set<string>();
      const out: number[] = [];
      for (let t = from - (from % 60_000) + 60_000; t <= to; t += 60_000) {
        const p = parts(t, tz);
        const key = `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
        if (seen.has(key)) continue; // a repeated wall-clock minute: its earlier instant only
        seen.add(key);
        if (!s.minutes.includes(p.minute) || !s.hours.includes(p.hour) || !s.months.includes(p.month)) continue;
        const dom = s.daysOfMonth.includes(p.day);
        const dow = s.daysOfWeek.includes(p.weekday);
        if (s.domRestricted && s.dowRestricted ? dom || dow : dom && dow) out.push(t);
      }
      return out;
    };
    const cases: [string, string, string, string][] = [
      // No slot falls in a gap here, so the clock's own minutes are all the slots.
      ["*/7 3-5 * * *", "Europe/Rome", "2026-03-27T00:00:00Z", "2026-03-31T00:00:00Z"],
      ["15,45 */6 * * sat-sun", "Europe/Rome", "2026-03-26T00:00:00Z", "2026-03-31T00:00:00Z"],
      ["*/20 1-3 * * *", "Europe/Rome", "2026-10-23T00:00:00Z", "2026-10-27T00:00:00Z"],
      ["0 9 13 * 5", "Europe/Rome", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z"],
      ["5 0 1-3,28-31 * *", "America/New_York", "2026-10-27T00:00:00Z", "2026-11-04T00:00:00Z"],
      ["*/15 0-2 * * *", "America/New_York", "2026-10-30T00:00:00Z", "2026-11-03T00:00:00Z"],
      ["30 23 * * *", "America/Santiago", "2026-04-02T00:00:00Z", "2026-04-07T00:00:00Z"],
    ];
    for (const [expr, tz, from, to] of cases) {
      expect(isoList(slotsBetween(cron(expr, tz), Z(from), Z(to), 100_000)), `${expr} ${tz}`).toEqual(isoList(brute(expr, tz, Z(from), Z(to))));
    }
  });

  it("a gap at midnight (America/Santiago)", () => {
    // 6 Sep 2026: midnight → 01:00. 00:30 runs at 01:30; the days stay one slot each, ascending.
    const slots = slotsBetween(cron("30 0 * * *", "America/Santiago"), Z("2026-09-04T00:00:00Z"), Z("2026-09-09T00:00:00Z"));
    expect(slots.map((t) => localParts(t, "America/Santiago")).map((p) => `${p.day} ${p.hour}:${p.minute}`)).toEqual([
      "4 0:30",
      "5 0:30",
      "6 1:30",
      "7 0:30",
      "8 0:30",
    ]);
  });

  it("nextSlot and slotsBetween agree", () => {
    for (const expr of ["*/7 * * * *", "0 9 * * 1-5", "30 2 * * *", "0 0 29 2 *"]) {
      const trigger = cron(expr);
      const from = Z("2026-03-20T00:00:00Z");
      const listed = slotsBetween(trigger, from, Z("2026-04-05T00:00:00Z"), 200);
      let cursor = from;
      for (const slot of listed) {
        expect(nextSlot(trigger, cursor)).toBe(slot);
        cursor = slot;
      }
    }
  });

  it("slotsBetween stops at max and at the end of the range", () => {
    const trigger = cron("* * * * *", "UTC");
    const from = Z("2026-11-30T00:00:00Z");
    const ten = slotsBetween(trigger, from, Z("2026-12-07T00:00:00Z"), 10);
    expect(ten).toEqual(range(1, 10).map((i) => from + i * 60_000));
    expect(slotsBetween(trigger, from, Z("2026-12-07T00:00:00Z"))).toHaveLength(500);
    expect(slotsBetween(trigger, from, from + 3 * 60_000)).toEqual([from + 60_000, from + 120_000, from + 180_000]);
    expect(slotsBetween(trigger, from, from)).toEqual([]);
    expect(slotsBetween(trigger, from, from + 3_600_000, 0)).toEqual([]);
    expect(slotsBetween(cron("0 0 1 1 *"), from, Z("2036-12-31T00:00:00Z"))).toHaveLength(10);
  });

  it("is quick for sparse crons and gives up after five years", () => {
    const time = (f: () => unknown) => {
      const start = performance.now();
      f();
      return performance.now() - start;
    };
    nextSlot(cron("0 0 1 1 *"), Z("2026-01-01T12:00:00Z")); // warm-up
    expect(slotKey(nextSlot(cron("0 0 1 1 *"), Z("2026-01-01T12:00:00Z"))!)).toBe("2026-12-31T23:00:00.000Z");
    expect(slotKey(nextSlot(cron("0 0 29 2 *"), Z("2026-03-01T00:00:00Z"))!)).toBe("2028-02-28T23:00:00.000Z");
    const yearly = time(() => nextSlot(cron("0 0 1 1 *"), Z("2026-01-01T12:00:00Z")));
    const leap = time(() => nextSlot(cron("0 0 29 2 *"), Z("2026-03-01T00:00:00Z")));
    const never = time(() => expect(nextSlot(cron("0 0 30 2 *"), Z("2026-03-01T00:00:00Z"))).toBeUndefined());
    const minute = time(() => nextSlot(cron("* * * * *"), Z("2026-03-01T00:00:00Z")));
    expect(yearly).toBeLessThan(25);
    expect(leap).toBeLessThan(25);
    expect(never).toBeLessThan(50);
    expect(minute).toBeLessThan(25);
  });

  it("an invalid cron or zone has no slot", () => {
    expect(nextSlot(cron("61 * * * *"), 0)).toBeUndefined();
    expect(nextSlot(cron("0 9 * * *", "Europe/Roma"), 0)).toBeUndefined();
    expect(slotsBetween(cron("0 9 * * *", "Europe/Roma"), 0, Z("2026-01-01T00:00:00Z"))).toEqual([]);
    expect(nextSlot({ id: "c", kind: "chat-turn" }, 0)).toBeUndefined();
  });
});

describe("every", () => {
  const from = Z("2026-11-30T10:07:00Z");
  it("counts from its anchor", () => {
    const trigger: RoutineTrigger = { id: "e", kind: "every", minutes: 30, from };
    expect(nextSlot(trigger, from - 1)).toBe(from);
    expect(nextSlot(trigger, Z("2026-11-29T00:00:00Z"))).toBe(from);
    expect(nextSlot(trigger, from)).toBe(from + 30 * 60_000);
    expect(nextSlot(trigger, from + 45 * 60_000)).toBe(from + 60 * 60_000);
    expect(nextSlot(trigger, from + 60 * 60_000)).toBe(from + 90 * 60_000);
    expect(slotsBetween(trigger, from - 1, from + 2 * 3_600_000)).toEqual(range(0, 4).map((k) => from + k * 30 * 60_000));
    // Not bent by the clocks' change: instants every 30 minutes through 25 Oct in Rome.
    const fall: RoutineTrigger = { id: "e", kind: "every", minutes: 30, from: Z("2026-10-24T23:00:00Z") };
    expect(slotsBetween(fall, Z("2026-10-24T23:00:00Z"), Z("2026-10-25T03:00:00Z"))).toHaveLength(8);
  });

  it("without an anchor the first slot is one interval after", () => {
    const trigger: RoutineTrigger = { id: "e", kind: "every", minutes: 30 };
    expect(nextSlot(trigger, from)).toBe(from + 30 * 60_000);
    expect(slotsBetween(trigger, from, from + 90 * 60_000)).toEqual([from + 30 * 60_000, from + 60 * 60_000, from + 90 * 60_000]);
    expect(nextSlot({ id: "e", kind: "every", minutes: 120 }, from)).toBe(from + 120 * 60_000);
  });
});

describe("once", () => {
  const once = (at: string, timeZone = "Europe/Rome"): RoutineTrigger => ({ id: "o", kind: "once", at, timeZone });
  it("fires at its local time, only if still ahead", () => {
    const at = Z("2026-12-03T08:00:00Z");
    expect(nextSlot(once("2026-12-03T09:00"), Z("2026-11-30T12:00:00Z"))).toBe(at);
    expect(nextSlot(once("2026-12-03T09:00"), at - 1)).toBe(at);
    expect(nextSlot(once("2026-12-03T09:00"), at)).toBeUndefined();
    expect(nextSlot(once("2026-12-03T09:00"), Z("2026-12-04T00:00:00Z"))).toBeUndefined();
    expect(nextSlot(once("2026-12-03T09:00", "America/New_York"), 0)).toBe(Z("2026-12-03T14:00:00Z"));
    expect(slotsBetween(once("2026-12-03T09:00"), 0, Z("2027-01-01T00:00:00Z"))).toEqual([at]);
    // In the spring-forward gap: 03:30 CEST.
    expect(slotKey(nextSlot(once("2026-03-29T02:30"), 0)!)).toBe("2026-03-29T01:30:00.000Z");
  });

  it("an impossible date has no slot and says why", () => {
    expect(nextSlot(once("2026-02-30T09:00"), 0)).toBeUndefined();
    expect(checkTrigger(once("2026-02-30T09:00"))).toBe('La data "2026-02-30T09:00" non esiste');
    expect(checkTrigger(once("2026-13-01T09:00"))).toBe('La data "2026-13-01T09:00" non esiste');
    expect(checkTrigger(once("2026-04-31T09:00"))).toBe('La data "2026-04-31T09:00" non esiste');
    expect(checkTrigger(once("2027-02-29T09:00"))).toBe('La data "2027-02-29T09:00" non esiste');
    expect(checkTrigger(once("2028-02-29T09:00"))).toBeUndefined();
    expect(checkTrigger(once("2026-12-03T24:00"))).toBe('L\'ora "24:00" non esiste');
    expect(checkTrigger(once("2026-12-03T09:60"))).toBe('L\'ora "09:60" non esiste');
    expect(checkTrigger(once("3 dicembre"))).toBe('La data "3 dicembre" non è nel formato AAAA-MM-GGTHH:MM');
    expect(checkTrigger(once("2026-12-03T09:00", "Europa/Roma"))).toBe('Fuso orario sconosciuto: "Europa/Roma"');
  });
});

describe("fireAt", () => {
  const verso = cron("0 9 * * *", "Europe/Rome", 10);
  const slots = slotsBetween(verso, Z("2026-01-01T00:00:00Z"), Z("2027-01-01T00:00:00Z"));

  it("is the slot itself without a window", () => {
    const slot = Z("2026-11-30T08:00:00Z");
    expect(fireAt(cron("0 9 * * *"), slot, "r1")).toBe(slot);
    expect(fireAt(cron("0 9 * * *", "Europe/Rome", 0), slot, "r1")).toBe(slot);
    expect(fireAt({ id: "e", kind: "every", minutes: 30 }, slot, "r1")).toBe(slot);
    expect(fireAt({ id: "o", kind: "once", at: "2026-11-30T09:00", timeZone: "Europe/Rome" }, slot, "r1")).toBe(slot);
  });

  it("is a whole minute within the window, the same for the same routine and slot", () => {
    expect(slots).toHaveLength(365);
    for (const slot of slots) {
      const at = fireAt(verso, slot, "r1");
      expect(at).toBe(fireAt(verso, slot, "r1"));
      expect(at).toBe(fireAt({ ...verso }, slot, "r1"));
      expect(at - slot).toBeGreaterThanOrEqual(0);
      expect(at - slot).toBeLessThanOrEqual(10 * 60_000);
      expect((at - slot) % 60_000).toBe(0);
    }
  });

  it("varies across days and routines, over the whole window", () => {
    const jitters = slots.map((slot) => (fireAt(verso, slot, "r1") - slot) / 60_000);
    expect(new Set(jitters.slice(0, 7)).size).toBeGreaterThan(1);
    expect(new Set(jitters)).toEqual(new Set(range(0, 10)));
    const other = slots.map((slot) => (fireAt(verso, slot, "r2") - slot) / 60_000);
    expect(other).not.toEqual(jitters);
  });

  it("nextFire is fireAt of nextSlot", () => {
    const after = Z("2026-11-30T12:00:00Z");
    const slot = nextSlot(verso, after)!;
    expect(slotKey(slot)).toBe("2026-12-01T08:00:00.000Z");
    expect(nextFire(verso, after, "r1")).toBe(fireAt(verso, slot, "r1"));
    expect(nextFire({ id: "o", kind: "once", at: "2026-11-30T09:00", timeZone: "Europe/Rome" }, after, "r1")).toBeUndefined();
  });
});

describe("checkTrigger", () => {
  it("passes good time triggers and chat turns", () => {
    expect(checkTrigger(cron("0 9 * * 1-5"))).toBeUndefined();
    expect(checkTrigger(cron("@weekly", "America/New_York", 30))).toBeUndefined();
    expect(checkTrigger(cron("0 0 29 2 *"))).toBeUndefined();
    expect(checkTrigger(cron("0 0 30 2 5"))).toBeUndefined(); // Fridays, too
    expect(checkTrigger({ id: "e", kind: "every", minutes: 30 })).toBeUndefined();
    expect(checkTrigger({ id: "o", kind: "once", at: "2026-12-03T09:00", timeZone: "Europe/Rome" })).toBeUndefined();
    expect(checkTrigger({ id: "c", kind: "chat-turn" })).toBeUndefined();
  });

  it("says what is wrong, in Italian", () => {
    expect(checkTrigger(cron("0 25 * * *"))).toBe('Il campo delle ore accetta 0–23: "25"');
    expect(checkTrigger(cron("0 9 * * *", "Europe/Roma"))).toBe('Fuso orario sconosciuto: "Europe/Roma"');
    expect(checkTrigger(cron("0 0 30 2 *"))).toBe('La pianificazione "0 0 30 2 *" non scatta mai: nessuno dei mesi scelti ha quei giorni');
    expect(checkTrigger(cron("0 0 31 4,6,9,11 *"))).toMatch(/non scatta mai/);
    expect(checkTrigger({ id: "e", kind: "every", minutes: 2 })).toBe("L'intervallo deve essere di almeno 5 minuti: 2");
  });
});
