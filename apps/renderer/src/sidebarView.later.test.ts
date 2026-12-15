import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySidebarOp, sidebarStateOf, sidebarStateSchema, type Conversation, type Later, type SidebarState } from "@cadrega/contracts";
import * as before from "../../../packages/contracts/src/fixtures/sidebar-state-dc86d03db";
import { fixtures } from "../../../scripts/shell/sidebar-fixtures";
import {
  HELD_REST,
  LATER_PUT_OFF,
  LaterHeld,
  SidebarHeld,
  activityEnds,
  heldIds,
  laterCome,
  laterCount,
  laterCustom,
  laterDue,
  laterGroups,
  laterPick,
  laterPresets,
  laterTime,
  projectsEnd,
  sidebarStep,
  sidebarStop,
  stopView,
} from "./sidebarView";

/**
 * «Per dopo»'s shared logic (docs/sidebar.md «Per dopo»), its rules said one by one; the shared
 * fixtures (scripts/shell/sidebar-fixtures.ts) hold the same answers for crates/sidebar. Days and
 * times are the person's calendar: the zone is Rome's here, whose two summer-time Sundays of 2026
 * are 29 March (23 hours) and 25 October (25 hours).
 */
let zone: string | undefined;
beforeAll(() => {
  zone = process.env.TZ;
  process.env.TZ = "Europe/Rome";
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
const local = (year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0) => new Date(year, month - 1, day, hours, minutes, seconds).getTime();
const MINUTE = 60_000,
  HOUR = 60 * MINUTE,
  DAY = 24 * HOUR;
const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id,
  title: id,
  cwd: "/w/app",
  provider: "codex",
  model: "",
  state: "completed",
  runId: null,
  updatedAt: 1,
  createdAt: 1,
  ...patch,
});
/** An arrangement as the core reads it, the fields given and the rest their defaults. */
const saved = (later: Later[], patch: Record<string, unknown> = {}) => sidebarStateSchema.parse({ later, ...patch });
const rows = (labels: ReturnType<typeof laterPresets>) => labels.map((r) => `${r.label} ${r.when}`);

describe("«Ricordamelo ›»'s presets", () => {
  it("are T3 Code's, soonest first, in Italian, with when they come", () => {
    // Monday 26 October 2026, 11:30.
    expect(rows(laterPresets(local(2026, 10, 26, 11, 30)))).toEqual(["Fra 1 ora 12:30", "Fra 3 ore 14:30", "Stasera 18:00", "Domani 9:00", "Lunedì prossimo 9:00"]);
  });

  it("advance by the calendar, never by 24 hours: the day after a 23-hour Sunday is still tomorrow", () => {
    const now = local(2026, 3, 28, 23, 30);
    const tomorrow = laterPresets(now).find((r) => r.label === "Domani")!;
    expect(tomorrow.until).toBe(local(2026, 3, 29, 9));
    // 24 hours later would have been the 30th at 0:30 and past it.
    expect(tomorrow.until - now).toBe(8.5 * HOUR);
    // A span keeps its length: one hour on is 0:30 the next day, said with the day.
    expect(rows(laterPresets(now))[0]).toBe("Fra 1 ora dom 0:30");
  });

  it("say the clock as it reads after a jump: one hour from 1:30 on 29 March is 3:30", () => {
    expect(rows(laterPresets(local(2026, 3, 29, 1, 30)))[0]).toBe("Fra 1 ora 3:30");
  });

  it("leave out a time already past, or the very minute", () => {
    expect(rows(laterPresets(local(2026, 10, 26, 18))).some((r) => r.startsWith("Stasera"))).toBe(false);
    expect(rows(laterPresets(local(2026, 10, 26, 17, 59, 30)))[0]).toBe("Stasera 18:00");
  });

  it("keep one row per wake minute, the first preset in the list keeping it", () => {
    // At 15:00, three hours on is 18:00: «Stasera» says the same minute.
    expect(rows(laterPresets(local(2026, 10, 26, 15)))).toEqual(["Fra 1 ora 16:00", "Fra 3 ore 18:00", "Domani 9:00", "Lunedì prossimo 9:00"]);
    // On a Sunday, Monday at 9:00 is tomorrow at 9:00: one row, «Domani».
    expect(rows(laterPresets(local(2026, 11, 1, 10)))).toEqual(["Fra 1 ora 11:00", "Fra 3 ore 13:00", "Stasera 18:00", "Domani 9:00"]);
  });

  it("are picked as T3 Code picks them: a span from the click, a set time as shown while still to come", () => {
    const shown = laterPresets(local(2026, 10, 26, 17, 50));
    const click = local(2026, 10, 26, 17, 58);
    expect(laterPick(shown, "after:60", click)).toBe(click + HOUR);
    expect(laterPick(shown, "at:today:18:00", click)).toBe(local(2026, 10, 26, 18));
    expect(laterPick(shown, "at:today:18:00", local(2026, 10, 26, 18, 1))).toBeNull();
    expect(laterPick(shown, "nothing", click)).toBeNull();
    // Only a row the menu showed: a span it did not offer is no pick.
    expect(laterPick([], "after:60", click)).toBeNull();
    expect(laterPick(shown.filter((r) => r.id !== "after:180"), "after:180", click)).toBeNull();
  });
});

describe("«Scegli…»", () => {
  const now = local(2026, 10, 26, 11, 30);
  it("reads a day and a time, the year this one's or the next once the day has gone by", () => {
    expect(laterCustom("27/10", "9:00", now)).toEqual({ until: local(2026, 10, 27, 9) });
    expect(laterCustom("25/10", "10:00", now)).toEqual({ until: local(2027, 10, 25, 10) });
    expect(laterCustom("2026-12-25", "18.30", now)).toEqual({ until: local(2026, 12, 25, 18, 30) });
    expect(laterCustom(" 27/10/26 ", " 9:00 ", now)).toEqual({ until: local(2026, 10, 27, 9) });
  });

  it("refuses beside the field what is not a day or a time, a day the month lacks, the past", () => {
    expect(laterCustom("27-10", "9:00", now)).toEqual({ field: "day", error: "Scrivi il giorno come gg/mm" });
    expect(laterCustom("31/02", "9:00", now)).toEqual({ field: "day", error: "Questo giorno non esiste" });
    expect(laterCustom("25/10/2026", "9:00", now)).toEqual({ field: "day", error: "Questo giorno è già passato" });
    expect(laterCustom("27/10", "25:00", now)).toEqual({ field: "time", error: "Scrivi l'ora come hh:mm" });
    expect(laterCustom("26/10", "11:30", now)).toEqual({ field: "time", error: "Quest'ora è già passata" });
  });

  it("refuses an hour the clock skips, and takes the first of an hour it says twice", () => {
    expect(laterCustom("28/03/2027", "2:30", now)).toEqual({ field: "time", error: "Quest'ora non c'è quel giorno: cambia l'ora legale" });
    const twice = laterCustom("31/10/2027", "2:30", now) as { until: number };
    // 2:30 in summer time, an hour before 2:30 in winter time.
    expect(new Date(twice.until).getUTCHours()).toBe(0);
  });
});

describe("a row's time in the third view", () => {
  const now = local(2026, 10, 26, 11, 30);
  it("says how long ago a chat was saved", () => {
    expect(laterTime({ id: "a", at: now - 20_000 }, now)).toEqual({ text: "saved just now", amber: false, next: now + 40_000 });
    expect(laterTime({ id: "a", at: now - 5 * DAY }, now)).toMatchObject({ text: "saved 5d", amber: false });
  });

  it("says when a reminder comes, changing at the midnight its words become others", () => {
    const at = now - HOUR;
    expect(laterTime({ id: "a", at, until: local(2026, 10, 26, 18) }, now)).toEqual({ text: "today 18:00", amber: false, next: local(2026, 10, 26, 18) });
    expect(laterTime({ id: "a", at, until: local(2026, 10, 27, 9) }, now)).toEqual({ text: "tomorrow 9:00", amber: false, next: local(2026, 10, 27) });
    // Friday's words stay until Thursday, when it becomes tomorrow.
    expect(laterTime({ id: "a", at, until: local(2026, 10, 30, 9) }, now)).toEqual({ text: "Fri 9:00", amber: false, next: local(2026, 10, 29) });
    expect(laterTime({ id: "a", at, until: local(2026, 12, 12, 9) }, now)).toEqual({ text: "12 Dec 9:00", amber: false, next: local(2026, 12, 6) });
    // A year or more ahead says its year, until the day after the same date a year before.
    expect(laterTime({ id: "a", at, until: local(2027, 10, 26, 9) }, now)).toEqual({ text: "26 Oct 2027 9:00", amber: false, next: local(2026, 10, 27) });
  });

  it("says a reminder come in amber, «now» then since when; a taken row as it was, still", () => {
    const until = now - 30_000;
    expect(laterTime({ id: "a", at: now - DAY, until }, now)).toEqual({ text: "now", amber: true, next: until + MINUTE });
    expect(laterTime({ id: "a", at: now - DAY, until: now - 12 * MINUTE }, now)).toMatchObject({ text: "12m ago", amber: true });
    expect(laterTime({ id: "a", at: now - DAY, until }, now + DAY, now)).toEqual({ text: "now", amber: false, next: null });
  });
});

describe("the third view", () => {
  const now = local(2026, 10, 26, 11, 30);
  const chats = ["due-old", "due-new", "saved-old", "saved-new", "soon", "later", "bot", "archived", "hidden", "running"].map((id) =>
    chat(id, id === "bot" ? { bot: { name: "B", label: "", description: "", shape: "blob", color: "original", photo: "", display: "final" } } : id === "hidden" ? { cwd: "/old" } : id === "running" ? { runId: "r", state: "running" } : {}),
  );
  const state = saved(
    [
      { id: "due-old", at: now - DAY, until: now - 2 * HOUR },
      { id: "due-new", at: now - DAY, until: now - MINUTE, note: "perché" },
      { id: "saved-old", at: now - 3 * DAY },
      { id: "saved-new", at: now - HOUR },
      { id: "soon", at: now - DAY, until: now + HOUR },
      { id: "later", at: now - DAY, until: now + 3 * DAY },
      { id: "bot", at: now },
      { id: "archived", at: now },
      { id: "hidden", at: now },
      { id: "running", at: now - 2 * DAY },
      { id: "gone", at: now },
    ],
    { archived: ["archived"], hiddenProjects: ["/old"], view: { groupBy: "status", later: true } },
  );
  const ids = (s: SidebarState, at = now, kept: Parameters<typeof laterGroups>[6] = []) =>
    laterGroups(chats, s, new Set(), {}, at, heldIds([]), kept).map((g) => [g.label, ...g.rows.map((r) => r.chat.id)]);

  it("lists «Ora», «Per dopo», «In arrivo», each in its own order: a removed project's chat too, never a Bot, an archived chat or one not there", () => {
    expect(ids(state)).toEqual([
      ["Ora", "due-new", "due-old"],
      ["Per dopo", "hidden", "saved-new", "running", "saved-old"],
      ["In arrivo", "soon", "later"],
    ]);
    // A reminder that comes moves its chat to «Ora».
    expect(ids(state, now + HOUR)[0]).toEqual(["Ora", "soon", "due-new", "due-old"]);
  });

  it("applies the sidebar's filter, shows no empty group, and is whole", () => {
    expect(ids(applySidebarOp(state, { type: "view.set", view: { filter: "running" } }))).toEqual([["Per dopo", "running"]]);
    expect(ids(saved([], { view: { later: true } }))).toEqual([]);
  });

  it("shows a chat taken while in front where it stood then, until the view lets it go", () => {
    const taken = applySidebarOp(state, { type: "chat.later.take", id: "due-new", at: now });
    const rows = laterGroups(chats, taken, new Set(), {}, now, heldIds([]), [{ id: "due-new", at: now - DAY, until: now - MINUTE, taken: now }]);
    expect(rows[0]!.rows.map((r) => [r.chat.id, r.taken])).toEqual([["due-new", now], ["due-old", null]]);
  });

  it("counts for the switch and says to the island the reminders come, the filter aside", () => {
    const filtered = applySidebarOp(state, { type: "view.set", view: { filter: "running" } });
    expect(laterCount(chats, filtered, now)).toEqual({ saved: 8, due: 2, next: now + HOUR });
    const come = laterCome(chats, filtered, now);
    expect([come.rows.map((r) => r.chat.id), come.next]).toEqual([["due-new", "due-old"], now + HOUR]);
    expect(laterDue(state.later[0]!, now)).toBe(true);
    expect(LATER_PUT_OFF).toBe(HOUR);
  });
});

describe("a chat taken from «Per dopo» while in front", () => {
  const chats = [chat("a"), chat("b")];
  const a = { id: "a", at: 1, until: 5 };
  it("keeps its row while in front, and goes once the opening of chats rests, as Completate's", () => {
    const held = new LaterHeld();
    expect(held.step(saved([a]), chats, "a", 0)).toBeNull();
    // Taken: the document no longer has it; the view keeps it, as it was, from now.
    held.step(saved([]), chats, "a", 50);
    expect(held.kept()).toEqual([{ ...a, taken: 50 }]);
    expect(held.step(saved([]), chats, "b", 100)).toBe(100 + HELD_REST);
    expect(held.step(saved([]), chats, "b", 100 + HELD_REST - 1)).toBe(100 + HELD_REST);
    expect(held.kept()).toEqual([{ ...a, taken: 50 }]);
    expect(held.step(saved([]), chats, "b", 100 + HELD_REST)).toBeNull();
    expect(held.kept()).toEqual([]);
  });

  it("is kept when its core took it as it arrived, and not when it was taken long before", () => {
    const held = new LaterHeld();
    held.step(saved([a]), chats, "", 0);
    held.step(saved([]), chats, "a", 10);
    expect(held.kept()).toEqual([{ ...a, taken: 10 }]);
    const later = new LaterHeld();
    later.step(saved([]), chats, "a", 99_000);
    expect(later.kept()).toEqual([]);
  });

  it("is held by nothing once archived: restored while still in front, it does not come back", () => {
    const held = new LaterHeld();
    held.step(saved([a]), chats, "a", 0);
    // Archived in another window: the archive drops the save; the chat stays in front here.
    held.step(saved([], { archived: ["a"] }), chats, "a", 10);
    expect([held.holds("a"), held.kept()]).toEqual([false, []]);
    held.step(saved([]), chats, "a", 20);
    expect([held.holds("a"), held.kept()]).toEqual([false, []]);
    expect(laterGroups(chats, saved([]), new Set(), {}, 20, heldIds([]), held.kept())).toEqual([]);
  });

  it("is the one rule SidebarHeld keeps for Completate", () => {
    // The same rest, the same wake: two machines on one rule.
    const read = new SidebarHeld();
    read.step([chat("a", { outcome: 1, seen: 0 }), chat("b")], "a", 0);
    expect(read.step([chat("a", { outcome: 1, seen: 1 }), chat("b")], "b", 100)).toBe(100 + HELD_REST);
  });
});

describe("a document of an older Computer's core, taken raw", () => {
  // As dc86d03db's core answers sidebar.get and pushes it: no `later`, no `view.later`.
  const raw = () => JSON.parse(JSON.stringify(before.sidebarStateSchema.parse({ pinned: ["a"], archived: ["x"], view: { groupBy: "status" } }))) as SidebarState;
  const chats = [chat("a"), chat("b")];
  it("is read with no save and no third view: the switch, the island, the view and the held rows say nothing", () => {
    // Taken raw, as a replica held it before the normaliser, and read through it (`sidebarStateOf`).
    for (const state of [raw(), sidebarStateOf(raw())]) {
      expect(laterCount(chats, state, 1)).toEqual({ saved: 0, due: 0, next: null });
      expect(laterCome(chats, state, 1)).toEqual({ rows: [], next: null });
      expect(laterGroups(chats, state, new Set(), {}, 1)).toEqual([]);
      const held = new LaterHeld();
      expect(held.step(state, chats, "a", 1)).toBeNull();
      expect(held.kept()).toEqual([]);
    }
    expect(sidebarStateOf(raw()).later).toEqual([]);
  });
});

describe("a saved chat of a removed project", () => {
  it("stays in «Per dopo», its count and its reminders: «Rimuovi progetto» takes no save away", () => {
    const chats = [chat("a", { cwd: "/w/hidden" })];
    const state = saved([{ id: "a", at: 1, until: 20 }], { hiddenProjects: ["/w/hidden"] });
    expect(laterCount(chats, state, 10)).toEqual({ saved: 1, due: 0, next: 20 });
    expect(laterCome(chats, state, 20).rows.map((r) => r.chat.id)).toEqual(["a"]);
    expect(laterGroups(chats, state, new Set(), {}, 20).map((g) => [g.id, g.rows.length])).toEqual([["later:due", 1]]);
  });
});

describe("a chat saved twice in the file", () => {
  it("is one entry, the first (the most recently saved): one row, counted once, its note and its take by id", () => {
    const state = sidebarStateSchema.parse({ later: [{ id: "a", at: 5, until: 6, note: "nuova" }, { id: "a", at: 1, until: 2 }, { id: "b", at: 3 }] });
    expect(state.later).toEqual([{ id: "a", at: 5, until: 6, note: "nuova" }, { id: "b", at: 3 }]);
    const chats = [chat("a"), chat("b")];
    expect(laterCount(chats, state, 10)).toEqual({ saved: 2, due: 1, next: null });
    expect(laterCome(chats, state, 10).rows.map((r) => r.later)).toEqual([{ id: "a", at: 5, until: 6, note: "nuova" }]);
    expect(laterGroups(chats, state, new Set(), {}, 10).flatMap((g) => g.rows.map((r) => r.chat.id))).toEqual(["a", "b"]);
    expect(applySidebarOp(state, { type: "chat.later.take", id: "a", at: 10 }).later.map((l) => l.id)).toEqual(["b"]);
  });
});

describe("a clock set back across midnight", () => {
  let zoneBefore: string | undefined;
  beforeAll(() => {
    zoneBefore = process.env.TZ;
    // St. John's, 1 November 2009: at 0:01 the clocks went back to 23:01 of the day before.
    process.env.TZ = "America/St_Johns";
  });
  afterAll(() => {
    process.env.TZ = zoneBefore;
  });
  it("says a moment still to come «today», and wakes at it, never before now", () => {
    const now = Date.UTC(2009, 10, 1, 2, 30, 30),
      until = Date.UTC(2009, 10, 1, 2, 32);
    expect([new Date(now).getDate(), new Date(until).getDate()]).toEqual([1, 31]);
    expect(laterTime({ id: "a", at: now - HOUR, until }, now)).toEqual({ text: "today 23:02", amber: false, next: until });
  });
});

describe("the shared fixtures' phrases", () => {
  it("never say a next at or before their now", () => {
    const times = (fixtures() as unknown as { later: { times: Array<{ now: number; next: number | null }> } }).later.times;
    expect(times.length).toBeGreaterThan(300);
    for (const t of times) if (t.next !== null) expect(t.next, `${t.now}`).toBeGreaterThan(t.now);
  });
});

describe("the switch's stops", () => {
  const view = (groupBy: SidebarState["view"]["groupBy"], later = false) => sidebarStateSchema.parse({ view: { groupBy, ...(later ? { later } : {}) } }).view;
  it("are Projects, Activity, «Per dopo», one stop a step, no wrap", () => {
    expect([sidebarStop(view("project")), sidebarStep(view("project"), 1), sidebarStep(view("project"), -1)]).toEqual(["projects", "activity", null]);
    expect([sidebarStop(view("status")), sidebarStep(view("status"), 1), sidebarStep(view("status"), -1)]).toEqual(["activity", "later", "projects"]);
    expect([sidebarStop(view("date", true)), sidebarStep(view("date", true), 1), sidebarStep(view("date", true), -1)]).toEqual(["later", null, "activity"]);
  });

  it("from the menu's other groupings, are what they were for two", () => {
    for (const groupBy of ["date", "provider", "none"] as const) expect([sidebarStop(view(groupBy)), sidebarStep(view(groupBy), 1), sidebarStep(view(groupBy), -1)]).toEqual([null, "activity", "projects"]);
  });

  it("show a stop with one view.set: a grouping leaves «Per dopo», the flag keeps the grouping under it", () => {
    const s = sidebarStateSchema.parse({ view: { groupBy: "date" } });
    const there = applySidebarOp(s, { type: "view.set", view: stopView("later") });
    expect([sidebarStop(there.view), there.view.groupBy]).toEqual(["later", "date"]);
    const back = applySidebarOp(there, { type: "view.set", view: stopView("activity") });
    expect([sidebarStop(back.view), "later" in back.view]).toEqual(["activity", false]);
  });
});

describe("the bookmark at a row's end", () => {
  const has = { pullRequest: true, computer: true, orchestra: true, tail: true };
  it("is the first sign, stays under the pointer, and leads Activity's second line", () => {
    expect(projectsEnd({ ...has, later: true }, false)).toEqual(["later", "pull-request", "computer", "orchestra", "tail"]);
    expect(projectsEnd({ ...has, later: true }, true)).toEqual(["later", "actions", "computer", "orchestra", "tail"]);
    expect(projectsEnd(has, false)).toEqual(["pull-request", "computer", "orchestra", "tail"]);
    expect(activityEnds({ ...has, later: true }, true)).toEqual({ first: ["actions", "computer"], second: ["later", "pull-request", "orchestra"] });
  });
});
