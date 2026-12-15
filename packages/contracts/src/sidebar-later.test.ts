import { describe, expect, it } from "vitest";
import { catalogRowSchema } from "./catalog";
import * as before from "./fixtures/sidebar-state-dc86d03db";
import {
  SIDEBAR_LATER,
  SIDEBAR_LATER_NOTE,
  applySidebarOp,
  laterNote,
  laterOf,
  sidebarFlagApplySchema,
  sidebarOpRefusal,
  sidebarOpSchema,
  canSaveLater,
  laterRefusalOf,
  sidebarStateOf,
  sidebarStateSchema,
  type SidebarOp,
  type SidebarState,
} from "./sidebar-state";

/**
 * «Per dopo» in the sidebar's document (docs/sidebar.md «Per dopo»): its ops, refusals and limits,
 * and the way back. The pages, the core and crates/sidebar apply the same reducer; crates/sidebar's
 * ops.rs mirrors these cases, and the shared fixtures (scripts/shell/sidebar-fixtures.ts) tie the two.
 */
const empty = () => sidebarStateSchema.parse({});
const apply = (s: SidebarState, ...ops: SidebarOp[]) => ops.reduce(applySidebarOp, s);
const AT = Date.UTC(2026, 11, 1, 9);
const HOUR = 3_600_000;

describe("saving a chat «Per dopo»", () => {
  it("saves first, keeps what a second save says, and takes it away", () => {
    let s = apply(empty(), { type: "chat.later", id: "a", later: true, at: AT }, { type: "chat.later", id: "b", later: true, at: AT + 1 });
    expect(s.later).toEqual([{ id: "b", at: AT + 1 }, { id: "a", at: AT }]);
    // A save travels as what it sets: two windows saving at once leave it saved, as first saved.
    expect(applySidebarOp(s, { type: "chat.later", id: "a", later: true, at: AT + 5 })).toBe(s);
    s = applySidebarOp(s, { type: "chat.later", id: "a", later: false, at: AT + 6 });
    expect(s.later).toEqual([{ id: "b", at: AT + 1 }]);
    expect(applySidebarOp(s, { type: "chat.later", id: "a", later: false, at: AT + 7 })).toBe(s);
  });

  it("«Ricordamelo» saves a chat not saved, moves the time of one saved, and null takes the time away", () => {
    let s = apply(empty(), { type: "chat.remind", id: "a", until: AT + HOUR, at: AT });
    expect(s.later).toEqual([{ id: "a", at: AT, until: AT + HOUR }]);
    s = apply(s, { type: "chat.later.note", id: "a", note: "perché" }, { type: "chat.remind", id: "a", until: AT + 2 * HOUR, at: AT + 9 });
    // The save keeps its moment and its note.
    expect(laterOf(s, "a")).toEqual({ id: "a", at: AT, until: AT + 2 * HOUR, note: "perché" });
    expect(applySidebarOp(s, { type: "chat.remind", id: "a", until: AT + 2 * HOUR, at: AT + 10 })).toBe(s);
    s = applySidebarOp(s, { type: "chat.remind", id: "a", until: null, at: AT + 11 });
    expect(laterOf(s, "a")).toEqual({ id: "a", at: AT, note: "perché" });
    expect(applySidebarOp(s, { type: "chat.remind", id: "a", until: null, at: AT + 12 })).toBe(s);
    // Null on a chat not saved saves it, without a time.
    expect(applySidebarOp(s, { type: "chat.remind", id: "b", until: null, at: AT }).later[0]).toEqual({ id: "b", at: AT });
  });

  it("a note is one line on a saved chat; empty takes it away; a chat not saved stays as it is", () => {
    const s = apply(empty(), { type: "chat.later", id: "a", later: true, at: AT });
    const noted = applySidebarOp(s, { type: "chat.later.note", id: "a", note: "  riprendere\n\tdal  piano  " });
    expect(laterOf(noted, "a")?.note).toBe("riprendere dal piano");
    expect(applySidebarOp(noted, { type: "chat.later.note", id: "a", note: "riprendere dal piano" })).toBe(noted);
    expect(laterOf(applySidebarOp(noted, { type: "chat.later.note", id: "a", note: " \n " }), "a")).toEqual({ id: "a", at: AT });
    expect(applySidebarOp(s, { type: "chat.later.note", id: "b", note: "x" })).toBe(s);
  });

  it("a reminder is taken once it has come; one put off meanwhile, or none, stays", () => {
    const s = apply(empty(), { type: "chat.remind", id: "a", until: AT + HOUR, at: AT }, { type: "chat.later", id: "b", later: true, at: AT });
    expect(applySidebarOp(s, { type: "chat.later.take", id: "a", at: AT + HOUR - 1 })).toBe(s);
    expect(applySidebarOp(s, { type: "chat.later.take", id: "a", at: AT + HOUR }).later.map((l) => l.id)).toEqual(["b"]);
    expect(applySidebarOp(s, { type: "chat.later.take", id: "b", at: AT + 10 * HOUR })).toBe(s);
    expect(applySidebarOp(s, { type: "chat.later.take", id: "c", at: AT })).toBe(s);
  });

  it("archiving drops the save as it drops the pin; restoring brings back neither; a pinned chat may be saved", () => {
    let s = apply(empty(), { type: "chat.pin", id: "a", pinned: true }, { type: "chat.remind", id: "a", until: AT, at: AT });
    expect([s.pinned, s.later.length]).toEqual([["a"], 1]);
    s = applySidebarOp(s, { type: "chat.archive", id: "a", archived: true });
    expect([s.pinned, s.later, s.archived]).toEqual([[], [], ["a"]]);
    s = applySidebarOp(s, { type: "chat.archive", id: "a", archived: false });
    expect([s.pinned, s.later, s.archived]).toEqual([[], [], []]);
  });
});

describe("what is refused", () => {
  const others = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `other-${i}`, at: AT }));
  it("a save of an archived chat, «Per dopo» or «Ricordamelo», and nothing changes", () => {
    const s = sidebarStateSchema.parse({ archived: ["a"] });
    for (const op of [{ type: "chat.later", id: "a", later: true, at: AT }, { type: "chat.remind", id: "a", until: AT, at: AT }] as SidebarOp[]) {
      expect(sidebarOpRefusal(s, op), op.type).toBe("later_archived");
      expect(applySidebarOp(s, op), op.type).toBe(s);
    }
  });

  it("a save past 500, and nothing changes; a chat already saved, a time, a note or taking one away never", () => {
    const s = sidebarStateSchema.parse({ later: others(SIDEBAR_LATER) });
    expect(SIDEBAR_LATER).toBe(500);
    for (const op of [{ type: "chat.later", id: "a", later: true, at: AT }, { type: "chat.remind", id: "a", until: null, at: AT }] as SidebarOp[]) {
      expect(sidebarOpRefusal(s, op), op.type).toBe("later_full");
      expect(applySidebarOp(s, op), op.type).toBe(s);
    }
    for (const op of [
      { type: "chat.later", id: "other-1", later: true, at: AT },
      { type: "chat.remind", id: "other-1", until: AT + HOUR, at: AT },
      { type: "chat.later.note", id: "other-1", note: "x" },
      { type: "chat.later", id: "other-1", later: false, at: AT },
      { type: "chat.later.take", id: "other-1", at: AT },
    ] as SidebarOp[])
      expect(sidebarOpRefusal(s, op), op.type).toBeUndefined();
    // A file past the limit reads its first 500, the most recently saved; the rest of the document as it is.
    const read = sidebarStateSchema.parse({ pinned: ["p"], later: others(SIDEBAR_LATER + 1) });
    expect([read.pinned, read.later.length, read.later.at(-1)!.id]).toEqual([["p"], SIDEBAR_LATER, `other-${SIDEBAR_LATER - 1}`]);
  });
});

describe("the third view's flag", () => {
  it("is set beside the grouping; a grouping given alone leaves it; off, the document says nothing of it", () => {
    let s = apply(empty(), { type: "view.set", view: { groupBy: "status" } }, { type: "view.set", view: { later: true } });
    expect([s.view.groupBy, s.view.later]).toEqual(["status", true]);
    expect(applySidebarOp(s, { type: "view.set", view: { later: true } })).toBe(s);
    // A filter or a sort keeps the third view.
    expect(applySidebarOp(s, { type: "view.set", view: { filter: "running" } }).view.later).toBe(true);
    // Projects or Activity, from the switch, the swipe or the menu.
    for (const groupBy of ["project", "status", "date"] as const) {
      const left = applySidebarOp(s, { type: "view.set", view: { groupBy } });
      expect([left.view.groupBy, "later" in left.view], groupBy).toEqual([groupBy, false]);
    }
    // Both given: as given.
    expect(applySidebarOp(s, { type: "view.set", view: { groupBy: "project", later: true } }).view).toMatchObject({ groupBy: "project", later: true });
    s = applySidebarOp(s, { type: "view.set", view: { later: false } });
    expect("later" in s.view).toBe(false);
    expect(applySidebarOp(s, { type: "view.set", view: { later: false } })).toBe(s);
    // The view as it starts.
    expect("later" in apply(empty(), { type: "view.set", view: { later: true } }, { type: "view.reset" }).view).toBe(false);
  });
});

describe("a note", () => {
  it("is one line: breaks, tabs, spaces of every kind and control characters are one space, trimmed", () => {
    expect(laterNote("a\r\nb c d\te f　g﻿h\u0007i\u0085j")).toBe("a b c d e f g h i j");
    expect(laterNote("  \n  ")).toBe("");
  });
  it("is well formed: a lone half of a pair reads as U+FFFD, a pair stays", () => {
    expect(laterNote("x\ud83dy 🚀")).toBe("x�y 🚀");
  });
  it("is at most 200 UTF-16 units, cut between characters, never in a pair, trimmed again", () => {
    expect(SIDEBAR_LATER_NOTE).toBe(200);
    expect(laterNote("a".repeat(250))).toBe("a".repeat(200));
    expect(laterNote(`${"a".repeat(199)}🚀`)).toBe("a".repeat(199));
    expect(laterNote(`${"a".repeat(199)} b`)).toBe("a".repeat(199));
    // What an op may carry before it is cut, and what the document keeps.
    expect(sidebarOpSchema.safeParse({ type: "chat.later.note", id: "a", note: "x".repeat(1000) }).success).toBe(true);
    expect(sidebarOpSchema.safeParse({ type: "chat.later.note", id: "a", note: "x".repeat(1001) }).success).toBe(false);
    // A longer note in the file: that entry does not read, the others do.
    expect(sidebarStateSchema.parse({ later: [{ id: "a", at: AT, note: "x".repeat(201) }, { id: "b", at: AT }] }).later).toEqual([{ id: "b", at: AT }]);
  });
});

/**
 * Decision 2, the way back: a document the new build writes is read by the line as it was at
 * dc86d03db without losing anything that build knows. `fixtures/sidebar-state-dc86d03db.ts` is that
 * file (its head says where it comes from).
 */
describe("the way back to the line before «Per dopo»", () => {
  const written = (): SidebarState =>
    sidebarStateSchema.parse({
      pinned: ["p1", "p2"],
      projectOrder: ["/w/b", "/w/a"],
      collapsed: ["/w/a"],
      archived: ["x1"],
      bots: "sidebar",
      pinnedProjects: ["/w/b"],
      hiddenProjects: ["/old"],
      view: { groupBy: "status", sortBy: "title", direction: "asc", filter: "running", metadata: false, emptyGroups: true, byComputer: true, later: true },
      collapsedGroups: ["status:inactive", "later:coming"],
      width: 312,
      hidden: true,
      openFamilies: ["f1"],
      later: [
        { id: "p1", at: AT, until: AT + HOUR, note: "una «nota» 🚀" },
        { id: "c2", at: AT - HOUR },
      ],
    });

  it("reads the new document, as its core reads sidebar.json, keeping every field it knows", () => {
    const doc = written();
    const read = before.sidebarStateSchema.parse(JSON.parse(JSON.stringify(doc)));
    const { later: _later, view, ...kept } = doc;
    const { later: _flag, ...oldView } = view;
    expect(read).toEqual({ ...kept, view: oldView });
    // It shows the grouping kept under the flag.
    expect(read.view.groupBy).toBe("status");
    // And writes it back without the saves: going forward again reads that file as a document of before.
    expect(sidebarStateSchema.parse(JSON.parse(JSON.stringify(read)))).toEqual({ ...kept, view: oldView, later: [] });
  });

  it("applies its own ops to the document a push gives its pages, which hold it unparsed, and keeps the rest", () => {
    const raw = JSON.parse(JSON.stringify(written())) as before.SidebarState;
    for (const op of [
      { type: "chat.pin", id: "c2", pinned: true },
      { type: "chat.archive", id: "p2", archived: true },
      { type: "view.set", view: { filter: "all" } },
      { type: "width.set", width: 300 },
    ] as before.SidebarOp[]) {
      const next = before.applySidebarOp(raw, op) as before.SidebarState & { later?: unknown };
      expect(next.later, op.type).toEqual((raw as unknown as { later: unknown }).later);
      expect((next.view as { later?: boolean }).later, op.type).toBe(true);
    }
  });

  it("a document of before reads here unchanged, with no saves and no third view", () => {
    const old = before.sidebarStateSchema.parse({ pinned: ["a"], archived: ["b"], view: { groupBy: "date" }, width: 400 });
    const read = sidebarStateSchema.parse(JSON.parse(JSON.stringify(old)));
    expect(read).toEqual({ ...old, later: [] });
    expect("later" in read.view).toBe(false);
  });
});

describe("another Mac on the present wire", () => {
  it("can send none of the new ops: a window elsewhere sends one pin or one archive, nothing else", () => {
    for (const op of [
      { type: "chat.later", id: "a", later: true, at: AT },
      { type: "chat.remind", id: "a", until: AT, at: AT },
      { type: "chat.later.note", id: "a", note: "x" },
      { type: "chat.later.take", id: "a", at: AT },
      { type: "view.set", view: { later: true } },
    ])
      expect(sidebarFlagApplySchema.safeParse({ method: "sidebar.apply", ops: [op] }).success, op.type).toBe(false);
    expect(sidebarFlagApplySchema.safeParse({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: "a", pinned: true }] }).success).toBe(true);
  });

  it("finds no save in a catalog row: the arrangement never crosses whole, and a row is cut to its list", () => {
    const row = catalogRowSchema.parse({ id: "a", title: "t", cwd: "/w", provider: "codex", state: "idle", updatedAt: 1, waiting: false, pinned: true, later: { at: AT } });
    expect("later" in row).toBe(false);
  });
});

describe("an older Computer's document, as its core sends it", () => {
  // As dc86d03db's core answers sidebar.get and pushes it to a page: no `later`, no `view.later`.
  const raw = () => JSON.parse(JSON.stringify(before.sidebarStateSchema.parse({ pinned: ["a"], archived: ["x"], view: { groupBy: "status" } }))) as SidebarState;
  it("is read by the normaliser both ingress roads call, with no save and no third view", () => {
    const read = sidebarStateOf(raw());
    expect(read).toEqual({ ...raw(), later: [] });
    expect("later" in read.view).toBe(false);
    expect(sidebarStateOf(undefined)).toEqual(sidebarStateSchema.parse({}));
    // The key may be absent: a first launch, and every document of before.
    expect([sidebarStateSchema.parse({}).later, sidebarStateSchema.parse({ pinned: ["a"] }).later]).toEqual([[], []]);
  });
  it("taken raw, the reducer still applies every op to it without a save list", () => {
    for (const op of [
      { type: "chat.archive", id: "a", archived: true },
      { type: "chat.later", id: "b", later: true, at: AT },
      { type: "chat.later", id: "b", later: false, at: AT },
      { type: "chat.remind", id: "b", until: AT, at: AT },
      { type: "chat.later.note", id: "b", note: "x" },
      { type: "chat.later.take", id: "b", at: AT },
    ] as SidebarOp[])
      expect(() => applySidebarOp(raw(), op), op.type).not.toThrow();
    expect(applySidebarOp(raw(), { type: "chat.later", id: "b", later: true, at: AT }).later).toEqual([{ id: "b", at: AT }]);
  });
  it("one this build cannot read whole keeps what it holds as it came, its saves read as they can", () => {
    const odd = { ...raw(), width: 9999, later: [{ id: "a", at: AT }, "?"] };
    expect(sidebarStateOf(odd)).toMatchObject({ pinned: ["a"], width: 9999, later: [{ id: "a", at: AT }] });
  });
});

describe("a save list this build cannot read whole", () => {
  it("costs only the entries that do not read: the rest of the document reads as it is", () => {
    const read = sidebarStateSchema.parse({
      pinned: ["p"],
      archived: ["x"],
      projectOrder: ["/w"],
      later: [{ id: "a", at: AT }, { id: "", at: AT }, { id: "b", at: -1 }, { id: "c", at: AT, until: null }, { id: "d", at: AT, note: 7 }, "e", { id: "f", at: AT, shape: "a later build's" }],
    });
    expect(read).toMatchObject({ pinned: ["p"], archived: ["x"], projectOrder: ["/w"] });
    expect(read.later).toEqual([{ id: "a", at: AT }, { id: "f", at: AT }]);
    for (const later of [null, "x", { a: 1 }, 7]) expect(sidebarStateSchema.parse({ pinned: ["p"], later }).later, String(later)).toEqual([]);
  });
  it("keeps one entry a chat, the first (the most recently saved), and the ops take it away by id", () => {
    const read = sidebarStateSchema.parse({ later: [{ id: "a", at: 5, until: 6, note: "nuova" }, { id: "a", at: 1, until: 2 }, { id: "b", at: 3 }, { id: "b", at: 9 }] });
    expect(read.later).toEqual([{ id: "a", at: 5, until: 6, note: "nuova" }, { id: "b", at: 3 }]);
    // Taken raw with twins (a page that bypassed the normaliser): every op goes by the id.
    const twins = { ...read, later: [{ id: "a", at: 5, until: 6 }, { id: "a", at: 1, until: 2 }] };
    expect(applySidebarOp(twins, { type: "chat.later.take", id: "a", at: 10 }).later).toEqual([]);
    expect(applySidebarOp(twins, { type: "chat.later", id: "a", later: false, at: 10 }).later).toEqual([]);
    expect(applySidebarOp(twins, { type: "chat.later.note", id: "a", note: "n" }).later.map((l) => l.note)).toEqual(["n", "n"]);
  });
});

describe("which chats can be saved for later", () => {
  it("every chat «Per dopo» lists, whatever its project's hiding; never a Bot, a group, a hidden started chat; an archived one once restored", () => {
    const s = sidebarStateSchema.parse({ archived: ["x"], hiddenProjects: ["/old"] });
    const chat = (id: string, more: object = {}) => ({ id, bot: undefined, group: undefined, orchestra: undefined, ...more }) as Parameters<typeof canSaveLater>[0];
    const started = { parent: "p", root: "p", depth: 1, key: "k", context: "prompt" };
    for (const [c, why] of [
      [chat("a"), undefined],
      [chat("x"), "later_archived"],
      [chat("b", { bot: { name: "B" } }), "later_unsaveable"],
      [chat("g", { group: { members: [] } }), "later_unsaveable"],
      [chat("k", { orchestra: started }), "later_unsaveable"],
      [chat("s", { orchestra: { ...started, shown: true } }), undefined],
    ] as const) {
      expect(laterRefusalOf(c, s), c.id).toBe(why);
      expect(canSaveLater(c, s), c.id).toBe(why === undefined);
    }
  });
});
