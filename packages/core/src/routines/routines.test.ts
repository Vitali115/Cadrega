import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation, RoutineDraft, RoutineRef } from "@cadrega/contracts";
import { Routines, RoutineError, type RoutinesHost } from "./routines";

const TZ = "Europe/Rome";
/** Local time in Rome (winter, UTC+1) as an instant. */
const rome = (iso: string) => Date.parse(`${iso}:00+01:00`);

type Opened = { conversationId: string; title: string; text: string; providerText: string; routine: RoutineRef; turnId: string };

function harness(start: string) {
  let now = rome(start);
  const chats = new Map<string, Conversation>();
  const busy = new Set<string>();
  const opened: Opened[] = [];
  const notices: Array<{ conversationId: string; text: string; routine: RoutineRef }> = [];
  let turns = 0;
  let closing = false;
  const host: RoutinesHost = {
    get: (id) => chats.get(id),
    all: () => chats.values(),
    write: (c) => void chats.set(c.id, c),
    busy: (id) => busy.has(id),
    open: (c, input) => {
      if (busy.has(c.id)) return false;
      const turnId = `turn-${++turns}`;
      input.commit(turnId);
      busy.add(c.id);
      opened.push({ conversationId: c.id, title: input.title, text: input.text, providerText: input.providerText, routine: input.routine, turnId });
      return true;
    },
    notice: (conversationId, line) => void notices.push({ conversationId, text: line.text, routine: line.routine }),
    timeZone: () => TZ,
    computerName: () => "Mac mini",
    closing: () => closing,
    now: () => now,
  };
  const routines = new Routines(host);
  const chat = (id: string, extra: Partial<Conversation> = {}) => {
    chats.set(id, { id, title: id, provider: "claude", cwd: "/tmp", model: "", permissions: {} as never, createdAt: 0, updatedAt: 0, ...extra } as unknown as Conversation);
    return id;
  };
  return {
    routines,
    host,
    opened,
    notices,
    busy,
    chat,
    get: (id: string) => chats.get(id)!,
    at: (iso: string) => void (now = rome(iso)),
    /** The turn of a run ends: the chat is free again. */
    end: (o: Opened, state: "completed" | "failed" | "interrupted" = "completed") => {
      busy.delete(o.conversationId);
      routines.turnEnded(o.conversationId, o.turnId, state);
    },
    close: () => void (closing = true),
  };
}

const agent = { kind: "agent" as const, conversationId: "c1" };
const weekdays: RoutineDraft = {
  name: "Il filo di ieri",
  instruction: "Ricordami cosa avevo lasciato aperto ieri. Se è tutto chiuso, silenzio.",
  triggers: [{ id: "", kind: "schedule", cron: "0 9 * * 1-5", timeZone: TZ, window: 10 }],
};

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "queueMicrotask"] }));
afterEach(() => vi.useRealTimers());

describe("Routines", () => {
  it("creates a routine with its first start, says so in the chat, and opens a turn at the slot", () => {
    const h = harness("2026-11-30T08:00"); // Monday
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, weekdays, agent);
    expect(r.revision).toBe(1);
    expect(r.triggers[0]!.id).toMatch(/^t1_/);
    expect(r.nextAt).toBeGreaterThanOrEqual(rome("2026-11-30T09:00"));
    expect(r.nextAt).toBeLessThanOrEqual(rome("2026-11-30T09:10"));
    expect(h.notices.at(-1)).toMatchObject({ text: "Creazione della routine", routine: { event: "created", name: "Il filo di ieri" } });

    h.at("2026-11-30T09:11");
    h.routines.tick();
    expect(h.opened).toHaveLength(1);
    const o = h.opened[0]!;
    expect(o.title).toBe("Routine «Il filo di ieri»");
    expect(o.text).toContain("Giorni feriali verso le 9:00");
    expect(o.providerText).toContain("Ti ha svegliato: Giorni feriali verso le 9:00");
    expect(o.providerText).toContain("Ricordami cosa avevo lasciato aperto ieri");
    expect(o.providerText).toContain("routine_finish");
    const run = h.get(c).routines![0]!.runs!.at(-1)!;
    expect(run).toMatchObject({ state: "running", turnId: o.turnId });
    // The same slot is never admitted twice.
    h.routines.tick();
    expect(h.opened).toHaveLength(1);
  });

  it("ends a run as delivered, silent or failed, as its turn and routine_finish say", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, { ...weekdays, triggers: [{ id: "", kind: "every", minutes: 30 }] }, agent);
    h.at("2026-11-30T08:31");
    h.routines.tick();
    h.routines.finish(c, h.opened[0]!.turnId, "silent", "Niente di aperto.");
    h.end(h.opened[0]!);
    expect(h.get(c).routines![0]!.runs!.at(-1)).toMatchObject({ state: "silent", report: "Niente di aperto." });
    h.at("2026-11-30T09:01");
    h.routines.tick();
    h.end(h.opened[1]!);
    expect(h.get(c).routines![0]!.runs!.at(-1)!.state).toBe("delivered");
    h.at("2026-11-30T09:31");
    h.routines.tick();
    h.end(h.opened[2]!, "failed");
    expect(h.get(c).routines![0]!.runs!.at(-1)!.state).toBe("failed");
    expect(() => h.routines.finish(c, "not-a-run", "report")).toThrow(RoutineError);
    expect(r.id).toMatch(/^rt_/);
  });

  it("keeps a slot passed while Cadrega was closed as «Non partita», with the reason, beyond the catch-up", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    const r = h.routines.create(c, weekdays, agent);
    // Closed until noon: the 9:00 slot is more than two hours old at the start.
    h.at("2026-11-30T12:00");
    h.routines.init();
    expect(h.opened).toHaveLength(0);
    const missed = h.get(c).routines![0]!.runs!.at(-1)!;
    expect(missed.state).toBe("missed");
    expect(missed.reason).toMatch(/era chiusa, o il Mac spento/);
    expect(missed.reason).toMatch(/più di 2 ore/);
    // Tomorrow it runs as usual.
    h.at("2026-12-01T09:11");
    h.routines.tick();
    expect(h.opened).toHaveLength(1);
    expect(r.name).toBe("Il filo di ieri");
  });

  it("runs late within the catch-up, and says it was late", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.create(c, weekdays, agent);
    h.at("2026-11-30T10:30");
    h.routines.init();
    expect(h.opened).toHaveLength(1);
    expect(h.get(c).routines![0]!.runs!.at(-1)!.reason).toMatch(/ritardo/);
  });

  it("knows a sleep from the gap between two ticks", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    h.routines.create(c, weekdays, agent);
    h.at("2026-11-30T08:58");
    h.routines.tick();
    h.at("2026-11-30T13:00");
    h.routines.tick();
    expect(h.get(c).routines![0]!.runs!.at(-1)).toMatchObject({ state: "missed" });
    expect(h.get(c).routines![0]!.runs!.at(-1)!.reason).toMatch(/Il Mac dormiva dalle 08:58 alle 13:00/);
  });

  it("waits while the person's turn runs, then starts; one run at work per routine; a limit per hour", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    h.routines.create(c, { ...weekdays, triggers: [{ id: "", kind: "every", minutes: 5 }], perHour: 2 }, agent);
    h.busy.add(c);
    h.at("2026-11-30T08:06");
    h.routines.tick();
    expect(h.opened).toHaveLength(0);
    expect(h.get(c).routines![0]!.runs!.at(-1)!.state).toBe("waiting");
    // Another slot while it waits folds into the same run.
    h.at("2026-11-30T08:11");
    h.routines.tick();
    expect(h.get(c).routines![0]!.runs!.filter((r) => r.state === "waiting")).toHaveLength(1);
    expect(h.get(c).routines![0]!.runs!.at(-1)!.count).toBe(2);
    // The person's turn ends: the run starts.
    h.busy.delete(c);
    h.routines.turnEnded(c, "person-turn", "completed");
    vi.runOnlyPendingTimers();
    expect(h.opened).toHaveLength(1);
    // While it works a new slot is skipped, with the reason.
    h.at("2026-11-30T08:16");
    h.routines.tick();
    expect(h.get(c).routines![0]!.runs!.at(-1)).toMatchObject({ state: "skipped", reason: "Un giro di questa routine era già al lavoro." });
    h.end(h.opened[0]!);
    h.at("2026-11-30T08:21");
    h.routines.tick();
    h.end(h.opened[1]!);
    h.at("2026-11-30T08:26");
    h.routines.tick();
    expect(h.get(c).routines![0]!.runs!.at(-1)).toMatchObject({ state: "skipped", reason: "Raggiunto il limite di 2 giri all'ora." });
  });

  it("fires on a person's turn ending, never on its own run, and stops a chain of routines", () => {
    const h = harness("2026-11-30T08:00");
    const a = h.chat("a");
    const b = h.chat("b");
    h.routines.init();
    h.routines.create(a, { name: "Dopo ogni turno", instruction: "Riassumi.", triggers: [{ id: "", kind: "chat-turn", by: "any" }] }, agent);
    h.routines.create(b, { name: "Eco di a", instruction: "Guarda a.", triggers: [{ id: "", kind: "chat-turn", conversationId: a, by: "any" }] }, agent);
    h.routines.turnStarted("p1", true);
    h.routines.turnEnded(a, "p1", "completed");
    vi.runOnlyPendingTimers();
    expect(h.opened.map((o) => o.conversationId).sort()).toEqual(["a", "b"]);
    // a's own run ends: it does not wake a again, but b hears it (by: any).
    const runA = h.opened.find((o) => o.conversationId === a)!;
    const runB = h.opened.find((o) => o.conversationId === b)!;
    h.end(runB);
    h.end(runA);
    vi.runOnlyPendingTimers();
    expect(h.opened.filter((o) => o.conversationId === a)).toHaveLength(1);
    expect(h.opened.filter((o) => o.conversationId === b)).toHaveLength(2);
  });

  it("by: person (default) ignores turns the person did not start", () => {
    const h = harness("2026-11-30T08:00");
    const a = h.chat("a");
    h.routines.init();
    h.routines.create(a, { name: "Dopo i miei turni", instruction: "x", triggers: [{ id: "", kind: "chat-turn" }] }, agent);
    h.routines.turnEnded(a, "bot-turn", "completed");
    vi.runOnlyPendingTimers();
    expect(h.opened).toHaveLength(0);
    h.routines.turnStarted("mine", true);
    h.routines.turnEnded(a, "mine", "completed");
    vi.runOnlyPendingTimers();
    expect(h.opened).toHaveLength(1);
  });

  it("changes need the revision read; a change says what changed; undo goes back", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, weekdays, agent);
    expect(() => h.routines.update(c, r.id, 7, { name: "x" }, agent)).toThrow(/revisione 1, non 7/);
    const { routine, changes } = h.routines.update(c, r.id, 1, { triggers: [{ id: r.triggers[0]!.id, kind: "schedule", cron: "30 8 * * 1-5", timeZone: TZ, window: 10 }] }, agent);
    expect(routine.revision).toBe(2);
    expect(routine.triggers[0]!.id).toBe(r.triggers[0]!.id);
    expect(changes).toEqual(["Giorni feriali verso le 9:00 → Giorni feriali verso le 8:30"]);
    expect(h.notices.at(-1)!.routine).toMatchObject({ event: "updated", changes });
    const back = h.routines.restore(c, r.id, undefined, { kind: "person" });
    expect(back.revision).toBe(3);
    expect((back.triggers[0] as { cron: string }).cron).toBe("0 9 * * 1-5");
  });

  it("pausing drops what waited; resuming starts from now, without a backlog", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, { ...weekdays, triggers: [{ id: "", kind: "every", minutes: 30 }] }, agent);
    h.busy.add(c);
    h.at("2026-11-30T08:31");
    h.routines.tick();
    h.routines.setEnabled(c, r.id, false, { kind: "person" });
    expect(h.get(c).routines![0]!.runs!.at(-1)).toMatchObject({ state: "skipped", reason: "Routine sospesa prima che partisse." });
    h.busy.delete(c);
    h.at("2026-11-30T14:00");
    h.routines.tick();
    expect(h.opened).toHaveLength(0);
    h.routines.setEnabled(c, r.id, true, { kind: "person" });
    h.routines.tick();
    expect(h.opened).toHaveLength(0);
    h.at("2026-11-30T14:31");
    h.routines.tick();
    expect(h.opened).toHaveLength(1);
  });

  it("deletes softly and restores paused; a one-off time pauses the routine once it fired", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, { name: "Una volta", instruction: "Ricordami la call.", triggers: [{ id: "", kind: "once", at: "2026-11-30T10:00", timeZone: TZ }] }, agent);
    h.at("2026-11-30T10:01");
    h.routines.tick();
    expect(h.opened).toHaveLength(1);
    expect(h.get(c).routines![0]!.enabled).toBe(false);
    h.routines.remove(c, r.id, agent);
    expect(h.routines.list(c)).toHaveLength(0);
    expect(h.routines.list(c, true)).toHaveLength(1);
    const back = h.routines.restore(c, r.id, undefined, agent);
    expect(back.deletedAt).toBeUndefined();
    expect(back.enabled).toBe(false);
  });

  it("«Esegui ora» runs a paused routine once and leaves it paused", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    h.routines.init();
    const r = h.routines.create(c, { ...weekdays, enabled: false }, agent);
    h.routines.runNow(c, r.id, { kind: "person" });
    vi.runAllTicks();
    h.routines.startWaiting(c);
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]!.providerText).toContain("Eseguita a mano");
    expect(h.get(c).routines![0]!.enabled).toBe(false);
  });

  it("refuses an invalid trigger with Italian words", () => {
    const h = harness("2026-11-30T08:00");
    const c = h.chat("c1");
    expect(() => h.routines.create(c, { ...weekdays, triggers: [{ id: "", kind: "schedule", cron: "61 9 * * *", timeZone: TZ }] }, agent)).toThrow(/minuti/);
    expect(() => h.routines.create(c, { ...weekdays, triggers: [{ id: "", kind: "schedule", cron: "0 9 * * *", timeZone: "Marte/Olimpo" }] }, agent)).toThrow(RoutineError);
  });
});
