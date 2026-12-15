import { describe, expect, it } from "vitest";
import { routineSummary, routineTriggerWords, type RoutineTrigger } from "./routines";

const ROME = "Europe/Rome";
const cron = (expr: string, window?: number, timeZone = ROME): RoutineTrigger => ({
  id: "t",
  kind: "schedule",
  cron: expr,
  timeZone,
  ...(window === undefined ? {} : { window }),
});
const words = (expr: string, window?: number) => routineTriggerWords(cron(expr, window), ROME);
const once = (at: string, timeZone = ROME): RoutineTrigger => ({ id: "o", kind: "once", at, timeZone });
const every = (minutes: number): RoutineTrigger => ({ id: "e", kind: "every", minutes });

describe("routineTriggerWords", () => {
  it("weekdays, every day, one day, some days, the weekend", () => {
    expect(words("0 9 * * 1-5", 10)).toBe("Giorni feriali verso le 9:00");
    expect(words("0 9 * * 1-5")).toBe("Giorni feriali alle 9:00");
    expect(words("0 9 * * mon-fri")).toBe("Giorni feriali alle 9:00");
    expect(words("30 8 * * *")).toBe("Ogni giorno alle 8:30");
    expect(words("30 8 * * 0-6")).toBe("Ogni giorno alle 8:30");
    expect(words("30 8 * * 1-7")).toBe("Ogni giorno alle 8:30");
    expect(words("0 9 * * 1")).toBe("Ogni lunedì alle 9:00");
    expect(words("0 9 * * MON")).toBe("Ogni lunedì alle 9:00");
    expect(words("0 9 * * 7")).toBe("Ogni domenica alle 9:00");
    expect(words("0 18 * * 1,3,5")).toBe("Di lunedì, mercoledì e venerdì alle 18:00");
    expect(words("0 18 * * 2,4")).toBe("Di martedì e giovedì alle 18:00");
    expect(words("0 10 * * 0,6")).toBe("Nel fine settimana alle 10:00");
    expect(words("0 10 * * 6,0")).toBe("Nel fine settimana alle 10:00");
    expect(words("0 10 * * 6-7")).toBe("Nel fine settimana alle 10:00");
    expect(words("0 10 * * sat-sun")).toBe("Nel fine settimana alle 10:00");
    expect(words("0 10 * * fri-mon")).toBe("Di domenica, lunedì, venerdì e sabato alle 10:00");
  });

  it("several hours, minutes with a zero, «verso le»", () => {
    expect(words("0 9,18 * * *")).toBe("Ogni giorno alle 9:00 e 18:00");
    expect(words("5 8,12,18 * * 1-5", 15)).toBe("Giorni feriali verso le 8:05, 12:05 e 18:05");
    expect(words("05 09 * * *")).toBe("Ogni giorno alle 9:05");
    expect(words("0 0 * * *")).toBe("Ogni giorno alle 0:00");
    expect(words("0 9 * * *", 0)).toBe("Ogni giorno alle 9:00");
  });

  it("hourly and minute steps", () => {
    expect(words("0 * * * *")).toBe("Ogni ora");
    expect(words("30 * * * *")).toBe("Ogni ora ai 30 minuti");
    expect(words("05 * * * *")).toBe("Ogni ora ai 5 minuti");
    expect(words("1 * * * *")).toBe("Ogni ora al minuto 1");
    expect(words("*/15 * * * *")).toBe("Ogni 15 minuti");
    expect(words("*/1 * * * *")).toBe("Ogni minuto");
  });

  it("days of the month and of the year, with their Italian article", () => {
    expect(words("0 9 15 * *")).toBe("Il 15 di ogni mese alle 9:00");
    expect(words("0 9 1 * *")).toBe("Il 1° di ogni mese alle 9:00");
    expect(words("0 9 8 * *")).toBe("L'8 di ogni mese alle 9:00");
    expect(words("0 9 11 * *")).toBe("L'11 di ogni mese alle 9:00");
    expect(words("0 9 25 12 *")).toBe("Ogni 25 dicembre alle 9:00");
    expect(words("0 9 1 1 *")).toBe("Ogni 1° gennaio alle 9:00");
  });

  it("the shortcuts", () => {
    expect(words("@hourly")).toBe("Ogni ora");
    expect(words("@daily")).toBe("Ogni giorno alle 0:00");
    expect(words("@midnight")).toBe("Ogni giorno alle 0:00");
    expect(words("@weekly")).toBe("Ogni domenica alle 0:00");
    expect(words("@monthly")).toBe("Il 1° di ogni mese alle 0:00");
    expect(words("@yearly")).toBe("Ogni 1° gennaio alle 0:00");
    expect(words("@annually")).toBe("Ogni 1° gennaio alle 0:00");
    expect(words("@Daily")).toBe("Ogni giorno alle 0:00");
  });

  it("says the expression itself when it cannot word it, never a wrong time", () => {
    for (const expr of [
      "0 */2 * * *",
      "0 9 * * 1-5/2",
      "0 9 1 * 1",
      "0 9 * jan *",
      "0 9 * * 8",
      "0 9 * * lun",
      "0 9 1 13 *",
      "0 9 45 * *",
      "0 25 * * *",
      "61 9 * * *",
      "*/0 * * * *",
      "*/90 * * * *",
      "0 9 * *",
      "@reboot",
    ]) {
      expect(words(expr), expr).toBe(`Pianificazione «${expr}»`);
    }
  });

  it("every N minutes or hours", () => {
    expect(routineTriggerWords(every(30))).toBe("Ogni 30 minuti");
    expect(routineTriggerWords(every(5))).toBe("Ogni 5 minuti");
    expect(routineTriggerWords(every(90))).toBe("Ogni 90 minuti");
    expect(routineTriggerWords(every(60))).toBe("Ogni ora");
    expect(routineTriggerWords(every(120))).toBe("Ogni 2 ore");
    expect(routineTriggerWords(every(24 * 60))).toBe("Ogni 24 ore");
  });

  it("once, on a date", () => {
    expect(routineTriggerWords(once("2026-12-03T09:00"), ROME)).toBe("Il 3 dicembre 2026 alle 9:00");
    expect(routineTriggerWords(once("2026-12-03T18:45"), ROME)).toBe("Il 3 dicembre 2026 alle 18:45");
    expect(routineTriggerWords(once("2027-01-01T00:15"), ROME)).toBe("Il 1° gennaio 2027 alle 0:15");
    expect(routineTriggerWords(once("2026-12-08T09:00"), ROME)).toBe("L'8 dicembre 2026 alle 9:00");
    expect(routineTriggerWords(once("2026-12-11T09:00"), ROME)).toBe("L'11 dicembre 2026 alle 9:00");
    expect(routineTriggerWords(once("2026-13-01T09:00"), ROME)).toBe("Una volta, «2026-13-01T09:00»");
  });

  it("names the zone only when it is not the person's own", () => {
    expect(routineTriggerWords(cron("30 8 * * *", undefined, "America/New_York"), ROME)).toBe("Ogni giorno alle 8:30 (America/New_York)");
    expect(routineTriggerWords(cron("30 8 * * *", undefined, ROME), ROME)).toBe("Ogni giorno alle 8:30");
    expect(routineTriggerWords(cron("30 8 * * *", undefined, "America/New_York"))).toBe("Ogni giorno alle 8:30");
    expect(routineTriggerWords(once("2026-12-03T09:00", "Asia/Tokyo"), ROME)).toBe("Il 3 dicembre 2026 alle 9:00 (Asia/Tokyo)");
    expect(routineTriggerWords(once("2026-12-03T09:00", ROME), ROME)).toBe("Il 3 dicembre 2026 alle 9:00");
    // «Ogni N minuti» has no zone.
    expect(routineTriggerWords(every(30), "Asia/Tokyo")).toBe("Ogni 30 minuti");
  });

  it("a chat's turn", () => {
    expect(routineTriggerWords({ id: "c", kind: "chat-turn" })).toBe("Quando un turno di questa chat finisce (iniziato da te)");
    expect(routineTriggerWords({ id: "c", kind: "chat-turn", conversationId: "x", outcome: "failed", by: "any" })).toBe(
      "Quando un turno di un'altra chat fallisce",
    );
    expect(routineTriggerWords({ id: "c", kind: "chat-turn", outcome: "completed", by: "person" })).toBe(
      "Quando un turno di questa chat si conclude bene (iniziato da te)",
    );
  });
});

describe("routineSummary", () => {
  it("the first trigger in words, then how many more", () => {
    expect(routineSummary({ triggers: [] })).toBe("Nessun innesco");
    expect(routineSummary({ triggers: [cron("0 9 * * 1-5", 10)] }, ROME)).toBe("Giorni feriali verso le 9:00");
    expect(routineSummary({ triggers: [cron("0 9 * * 1-5", 10), every(30), once("2026-12-03T09:00")] }, ROME)).toBe(
      "Giorni feriali verso le 9:00 · +2",
    );
    expect(routineSummary({ triggers: [cron("0 9 * * *", undefined, "America/New_York"), every(30)] }, ROME)).toBe(
      "Ogni giorno alle 9:00 (America/New_York) · +1",
    );
  });
});
