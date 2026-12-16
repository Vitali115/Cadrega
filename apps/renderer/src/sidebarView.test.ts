import { describe, expect, it } from "vitest";
import {
  applySidebarOp,
  sidebarStateSchema,
  type Conversation,
  type PullRequestMap,
} from "@cadrega/contracts";
import {
  ACTIVITY_GIVE_WAY,
  PROJECTS_GIVE_WAY,
  activityEnds,
  activityTime,
  buildSidebarView,
  chatsAtWork,
  heldIds,
  heldWithFront,
  nothingHeld,
  isHiddenStarted,
  movesetActive,
  ownStatus,
  projectsEnd,
  rowStatus,
  SidebarHeld,
  unseenEnding,
  sidebarDate,
  sidebarDeck,
  sidebarOrchestras,
  sidebarStatus,
  sidebarWaiting,
  sortSidebarChats,
} from "./sidebarView";
import { NO_PROJECT } from "./projectless";

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id,
  title: id,
  cwd: "/workspace/app",
  provider: "codex",
  model: "",
  state: "completed",
  runId: null,
  updatedAt: 100,
  ...patch,
});
const state = (groupBy = "status", patch = {}) =>
  sidebarStateSchema.parse({ view: { groupBy, ...patch } });
const ids = (groups: ReturnType<typeof buildSidebarView>["groups"]) =>
  groups.map((g) => [g.label, g.chats.map((c) => c.id)]);
describe("sidebar views", () => {
  it("shows Recents only with a projectless chat, keeps a chosen empty folder, and recognises pinned active chats", () => {
    // «Nessun progetto» (a new chat's default) with no chat: no empty Recents, the view says «Nessun progetto».
    const empty = buildSidebarView(
      [],
      state("project"),
      NO_PROJECT,
      new Set(),
      {},
    );
    expect(empty.groups).toEqual([]);
    const loose = buildSidebarView(
      [chat("loose", { cwd: NO_PROJECT, projectless: true })],
      state("project"),
      NO_PROJECT,
      new Set(),
      {},
    );
    expect(ids(loose.groups)).toEqual([["Recents", ["loose"]]]);
    // A real folder just added from «+» stays in sight while empty, unless hidden.
    const chosen = buildSidebarView([], state("project"), "/workspace/new", new Set(), {});
    expect(ids(chosen.groups)).toEqual([["new", []]]);
    const hiding = sidebarStateSchema.parse({ view: { groupBy: "project" }, hiddenProjects: ["/workspace/new"] });
    expect(buildSidebarView([], hiding, "/workspace/new", new Set(), {}).groups).toEqual([]);
    const saved = { ...state(), pinned: ["work"] };
    const active = buildSidebarView(
      [chat("work", { runId: "r" }), chat("idle")],
      saved,
      "",
      new Set(),
      {},
    );
    expect(active.hasActive).toBe(true);
    expect(ids(active.groups)).toEqual([["Inattivo", ["idle"]]]);
  });
  it("migrates old arrangements without losing pins or project order", () => {
    const saved = sidebarStateSchema.parse({
      pinned: ["a"],
      projectOrder: ["/a"],
    });
    expect(saved.view).toEqual({
      groupBy: "project",
      sortBy: "updated",
      direction: "desc",
      filter: "all",
      metadata: true,
      emptyGroups: false,
    });
    expect(saved.pinned).toEqual(["a"]);
    expect(saved.collapsedGroups).toEqual([]);
    expect(saved.openFamilies).toEqual([]);
  });
  it("prioritises actual pending questions over a running conversation's state, across providers", () => {
    const chats = [
      chat("idle"),
      chat("work", { runId: "r", provider: "claude" }),
      chat("question", { runId: "q" }),
      chat("permission", { state: "approval" }),
      chat("stop", { state: "cancelling" }),
    ];
    expect(
      ids(
        buildSidebarView(chats, state(), "", new Set(["question"]), {}).groups,
      ),
    ).toEqual([
      ["Richiede input", ["permission", "question"]],
      ["In corso", ["stop", "work"]],
      ["Inattivo", ["idle"]],
    ]);
    const after = chats.map((c) =>
      c.id === "question"
        ? { ...c, runId: null, state: "completed" as const }
        : c,
    );
    expect(
      buildSidebarView(after, state(), "", new Set(), {})
        .groups.at(-1)!
        .chats.map((c) => c.id),
    ).toEqual(["idle", "question"]);
  });
  it("keeps a finished chat among Completate until it is read, and the open one until the person moves on", () => {
    const chats = [
      chat("old", { turnEndedAt: 50, readAt: 60 }),
      chat("never", { turnEndedAt: 40 }),
      chat("unseen", { turnEndedAt: 90, readAt: 80 }),
      chat("again", { turnEndedAt: 70, readAt: 80, runId: "r" }),
      chat("legacy"),
    ];
    expect(
      ids(buildSidebarView(chats, state(), "", new Set(), {}).groups),
    ).toEqual([
      ["In corso", ["again"]],
      // The most recent ending first.
      ["Completate", ["unseen", "never"]],
      ["Inattivo", ["legacy", "old"]],
    ]);
    const read = chats.map((c) =>
      c.id === "unseen" ? { ...c, readAt: 95 } : c,
    );
    const view = (held: string) =>
      buildSidebarView(read, state(), "", new Set(), {}, 0, heldIds(held ? [held] : [])).groups.find(
        (g) => g.id === "status:done",
      )!.chats;
    expect(view("unseen").map((c) => c.id)).toEqual(["unseen", "never"]);
    expect(view("").map((c) => c.id)).toEqual(["never"]);
    // Completate is not idle: a closed Inattivo still docks beneath it.
    expect(
      buildSidebarView([chat("never", { turnEndedAt: 40 })], state(), "", new Set(), {})
        .hasActive,
    ).toBe(true);
    expect(
      ids(
        buildSidebarView(chats, state("status", { filter: "done" }), "", new Set(), {})
          .groups,
      ),
    ).toEqual([["Completate", ["unseen", "never"]]]);
  });
  it("does not duplicate pins, or reveal archived, hidden or Bot chats when changing modes", () => {
    const saved = {
      ...state(),
      pinned: ["pin", "hidden", "archived"],
      archived: ["archived"],
      hiddenProjects: ["/hidden"],
    };
    const result = buildSidebarView(
      [
        chat("pin"),
        chat("hidden", { cwd: "/hidden" }),
        chat("archived"),
        chat("bot", { bot: {} as Conversation["bot"] }),
        chat("normal"),
      ],
      saved,
      "",
      new Set(),
      {},
    );
    expect(result.pinned.map((c) => c.id)).toEqual(["pin"]);
    expect(result.groups.flatMap((g) => g.chats.map((c) => c.id))).toEqual([
      "normal",
    ]);
  });
  it("keeps project pins and manual order, while projectless chats stay separate", () => {
    const saved = {
      ...state("project"),
      projectOrder: ["/b", "/a"],
      pinnedProjects: ["/a"],
    };
    expect(
      ids(
        buildSidebarView(
          [
            chat("b", { cwd: "/b" }),
            chat("a", { cwd: "/a" }),
            chat("recent", { projectless: true }),
          ],
          saved,
          "/new",
          new Set(),
          {},
        ).groups,
      ),
    ).toEqual([
      ["a", ["a"]],
      ["new", []],
      ["b", ["b"]],
      ["Recents", ["recent"]],
    ]);
  });
  it("filters pins and ordinary chats using the same status, and keeps empty groups opt-in", () => {
    const saved = {
      ...state("status", { filter: "running" }),
      pinned: ["idle"],
    };
    const chats = [chat("idle"), chat("work", { runId: "r" })];
    const result = buildSidebarView(chats, saved, "/new", new Set(), {});
    expect(result.pinned).toEqual([]);
    expect(ids(result.groups)).toEqual([["In corso", ["work"]]]);
    expect(
      buildSidebarView(
        chats,
        { ...saved, view: { ...saved.view, emptyGroups: true } },
        "",
        new Set(),
        {},
      ).groups,
    ).toHaveLength(4);
  });
  it("uses the original creation date and sorts names naturally in both directions without mutating input", () => {
    const chats = [
      chat("a", { title: "Chat 10", createdAt: 1, updatedAt: 900 }),
      chat("b", { title: "Chat 2", createdAt: 20, updatedAt: 100 }),
    ];
    expect(
      sortSidebarChats(chats, state("none", { sortBy: "created" }).view).map(
        (c) => c.id,
      ),
    ).toEqual(["b", "a"]);
    expect(
      sortSidebarChats(
        chats,
        state("none", { sortBy: "title", direction: "asc" }).view,
      ).map((c) => c.id),
    ).toEqual(["b", "a"]);
    expect(
      sortSidebarChats(
        chats,
        state("none", { sortBy: "title", direction: "desc" }).view,
      ).map((c) => c.id),
    ).toEqual(["a", "b"]);
    expect(chats.map((c) => c.id)).toEqual(["a", "b"]);
  });
  it("shows a fork family as its original's row, its forks under it, where its newest stands", () => {
    const chats = [
      chat("root", { updatedAt: 10, createdAt: 1 }),
      chat("other", { updatedAt: 50 }),
      chat("a", { updatedAt: 90, createdAt: 20, forkOf: "root", forkRoot: "root" }),
      chat("b", { updatedAt: 30, createdAt: 40, forkOf: "a", forkRoot: "root", cwd: "/data/worktrees/b" }),
    ];
    const view = buildSidebarView(chats, state("project"), "", new Set(), {});
    expect(ids(view.groups)).toEqual([["app", ["root", "other"]]]);
    expect(view.groups[0]!.forks).toEqual({ root: [chats[3], chats[2]] });
    // Its first chat archived, the oldest left stands for the family.
    const archived = buildSidebarView(chats, { ...state("project"), archived: ["root"] }, "", new Set(), {});
    expect(archived.groups[0]!.chats.map((c) => c.id)).toEqual(["a", "other"]);
    expect(archived.groups[0]!.forks).toEqual({ a: [chats[3]] });
    // A filter, or another grouping, shows each chat for itself.
    const running = buildSidebarView(chats, state("project", { filter: "inactive" }), "", new Set(), {});
    expect(running.groups.flatMap((g) => g.chats.map((c) => c.id))).toEqual(["a", "other", "root", "b"]);
    expect(running.groups.every((g) => !Object.keys(g.forks).length)).toBe(true);
  });
  it("buckets dates at local calendar boundaries", () => {
    const now = new Date(2026, 9, 25, 12).getTime();
    expect(sidebarDate(new Date(2026, 9, 25, 0).getTime(), now)).toBe("today");
    expect(sidebarDate(new Date(2026, 9, 24, 23, 59).getTime(), now)).toBe(
      "yesterday",
    );
    expect(sidebarDate(new Date(2026, 9, 18).getTime(), now)).toBe("week");
    expect(sidebarDate(new Date(2026, 8, 25).getTime(), now)).toBe("month");
    expect(sidebarDate(new Date(2026, 8, 24).getTime(), now)).toBe("older");
  });
  it("filters on the existing PR snapshot and preserves distinct provider groups", () => {
    const prs: PullRequestMap = {
      b: [
        {
          source: "agent",
          pullRequest: {
            url: "https://github.com/example/app/pull/1",
            host: "github.com",
            repository: "example/app",
            number: 1,
            title: "Fix",
            state: "merged",
            isDraft: false,
            headBranch: "fix",
            baseBranch: "main",
            additions: 1,
            deletions: 0,
            changedFiles: 1,
            author: null,
            createdAt: null,
            updatedAt: null,
            mergedAt: null,
            closedAt: null,
            syncedAt: 1,
          },
        },
      ],
    };
    const result = buildSidebarView(
      [chat("a"), chat("b", { provider: "claude" })],
      state("provider", { filter: "pull-request" }),
      "",
      new Set(),
      prs,
    );
    expect(ids(result.groups)).toEqual([["Claude", ["b"]]]);
  });
  it("reads «Per computer» and draws the same list: the web build lists no other Computer", () => {
    const chats = [chat("a", { cwd: "/w/a" }), chat("b", { cwd: "/w/b", runId: "r" })];
    for (const groupBy of ["project", "status"]) {
      const off = state(groupBy);
      expect(off.view.byComputer).toBeUndefined();
      const on = applySidebarOp(off, { type: "view.set", view: { byComputer: true } });
      expect(on.view.byComputer).toBe(true);
      expect(sidebarStateSchema.parse(on).view.byComputer).toBe(true);
      expect(buildSidebarView(chats, on, "", new Set(), {})).toEqual(buildSidebarView(chats, off, "", new Set(), {}));
      // «Ripristina» turns it off with the rest of the view.
      expect(applySidebarOp(on, { type: "view.reset" }).view.byComputer).toBeUndefined();
    }
  });
});

describe("Activity's times, order, row ends and the deck", () => {
  const T0 = 1_800_000_000_000;
  it("says each group's time in its words, and when they change", () => {
    const working = chat("w", { runId: "r", state: "running", updatedAt: T0 - 3_600_000, turnStartedAt: T0 });
    expect(activityTime(working, "running", undefined, T0 + 252_400)).toEqual({ text: "4m 12s", short: "4m 12s", amber: false, next: T0 + 253_000 });
    expect(activityTime(working, "running", undefined, T0 + 3_725_000).text).toBe("1h 02m 05s");
    // A core before turnStartedAt: from the last update.
    expect(activityTime(chat("o", { runId: "r", updatedAt: T0 }), "running", undefined, T0 + 49_000).text).toBe("49s");
    const asking = chat("a", { state: "approval", runId: "r", updatedAt: T0 - 3_600_000 });
    expect(activityTime(asking, "attention", { since: T0, permission: true }, T0 + 40_000)).toEqual({ text: "waiting for approval · 40s", short: "approval · 40s", amber: true, next: T0 + 41_000 });
    expect(activityTime(asking, "attention", { since: T0, permission: false }, T0 + 185_000)).toEqual({ text: "waiting for you · 3m", short: "you · 3m", amber: true, next: T0 + 240_000 });
    // No date on its approval: since its last update.
    expect(activityTime(asking, "attention", { permission: true }, T0).text).toBe("waiting for approval · 1h");
    const tree = chat("t", { orchestraAsks: [{ chat: "k", at: T0, kind: "question" }, { chat: "j", at: T0 + 1, kind: "permission" }] });
    expect(sidebarWaiting(tree, undefined)).toEqual({ what: "answers", count: 2, since: T0 });
    expect(activityTime(tree, "attention", undefined, T0 + 720_000).text).toBe("2 answers needed · 12m");
    // Without its framing words, Activity's last step of giving way.
    expect(activityTime(tree, "attention", undefined, T0 + 720_000).short).toBe("2 answers · 12m");
    const ended = (state: Conversation["state"]) => chat("e", { state, turnEndedAt: T0, updatedAt: T0 - 86_400_000 });
    expect(activityTime(ended("completed"), "done", undefined, T0 + 59_000)).toEqual({ text: "ended just now", short: "ended just now", amber: false, next: T0 + 60_000 });
    expect(activityTime(ended("failed"), "done", undefined, T0 + 3_600_000).text).toBe("failed 1h ago");
    expect(activityTime(ended("interrupted"), "done", undefined, T0 + 7_300_000).text).toBe("stopped 2h ago");
    // Inattivo: the age from the last update, whatever the ending.
    expect(activityTime(ended("failed"), "inactive", undefined, T0 - 86_400_000 + 18 * 3_600_000).text).toBe("18h ago");
    expect(activityTime(ended("failed"), "inactive", undefined, T0 - 86_400_000 + 10_000)).toEqual({ text: "just now", short: "just now", amber: false, next: T0 - 86_400_000 + 60_000 });
  });

  it("orders each Activity group by its own moment when the view goes by last update, and keeps another sort", () => {
    const chats = [
      chat("late-start", { runId: "r1", state: "running", updatedAt: 900, turnStartedAt: 800 }),
      chat("early-start", { runId: "r2", state: "running", updatedAt: 950, turnStartedAt: 100 }),
      chat("asked-now", { state: "approval", runId: "r3", updatedAt: 10 }),
      chat("asked-before", { state: "approval", runId: "r4", updatedAt: 990 }),
      chat("ended-now", { turnEndedAt: 700, updatedAt: 20 }),
      chat("ended-before", { turnEndedAt: 300, updatedAt: 999 }),
    ];
    const asked = new Map([
      ["asked-now", { since: 600, permission: true }],
      ["asked-before", { since: 200, permission: true }],
    ]);
    expect(ids(buildSidebarView(chats, state(), "", new Set(), {}, 0, nothingHeld, asked).groups)).toEqual([
      ["Richiede input", ["asked-now", "asked-before"]],
      ["In corso", ["late-start", "early-start"]],
      ["Completate", ["ended-now", "ended-before"]],
    ]);
    // Oldest first, when asked.
    expect(ids(buildSidebarView(chats, state("status", { direction: "asc" }), "", new Set(), {}, 0, nothingHeld, asked).groups)[1]).toEqual(["In corso", ["early-start", "late-start"]]);
    // By name, the person's sort holds.
    expect(ids(buildSidebarView(chats, state("status", { sortBy: "title", direction: "asc" }), "", new Set(), {}, 0, nothingHeld, asked).groups)[1]).toEqual(["In corso", ["early-start", "late-start"]]);
    expect(ids(buildSidebarView(chats, state("status", { sortBy: "title", direction: "desc" }), "", new Set(), {}, 0, nothingHeld, asked).groups)[0]).toEqual(["Richiede input", ["asked-now", "asked-before"]]);
  });

  it("puts the row ends in their order, under the pointer too, the Computer on Activity's first line", () => {
    const all = { pullRequest: true, computer: true, orchestra: true, tail: true };
    expect(projectsEnd(all, false)).toEqual(["pull-request", "computer", "orchestra", "tail"]);
    // Under the pointer only the pull request gives way, to the menu button; the Computer stays.
    expect(projectsEnd(all, true)).toEqual(["actions", "computer", "orchestra", "tail"]);
    expect(projectsEnd({ ...all, computer: false }, true)).toEqual(["actions", "orchestra", "tail"]);
    expect(activityEnds(all, false)).toEqual({ first: ["computer"], second: ["pull-request", "orchestra"] });
    expect(activityEnds(all, true)).toEqual({ first: ["actions", "computer"], second: ["pull-request", "orchestra"] });
    expect(activityEnds({ ...all, computer: false }, false)).toEqual({ first: [], second: ["pull-request", "orchestra"] });
  });

  it("keeps every fork in a closed deck and passes its most urgent signal to the top card", () => {
    const head = chat("h");
    const forks = [
      chat("front", { forkRoot: "h" }),
      chat("works", { forkRoot: "h", runId: "r", state: "running" }),
      chat("asks", { forkRoot: "h" }),
      chat("failed", { forkRoot: "h", state: "failed" }),
      chat("unread", { forkRoot: "h", turnEndedAt: 50, readAt: 10 }),
      ...["a", "b", "c", "d"].map((id) => chat(id, { forkRoot: "h" })),
    ];
    expect(sidebarDeck(head, forks, false, "front", new Set(["asks"]))).toEqual({
      out: [],
      hidden: 9,
      edges: 3,
      underFork: false,
      plus: 9,
      lends: "asks",
    });
    expect(sidebarDeck(head, forks, false, "works", new Set())).toMatchObject({ out: [], plus: 9, lends: "works" });
    expect(sidebarDeck(head, forks.slice(3), false, "failed", new Set())).toMatchObject({ out: [], plus: 6, lends: "failed" });
    const stopped = chat("stopped", { forkRoot: "h", state: "interrupted" });
    expect(sidebarDeck(head, [stopped], false, stopped.id, new Set())).toMatchObject({ out: [], edges: 1, plus: 1, lends: "stopped" });
    expect(sidebarDeck(head, forks, true, "front", new Set(["asks"]))).toMatchObject({ hidden: 0, edges: 0, plus: null, lends: null });
    expect(sidebarDeck(head, forks.slice(5), false, "", new Set())).toEqual({ out: [], hidden: 4, edges: 3, underFork: false, plus: 4, lends: null });
  });
});

describe("what started chats ask, and the moveset's order", () => {
  it("puts a chat whose started chats ask in Richiede input, while its row leads with its own state", () => {
    const tree = chat("t", { orchestraAsks: [{ chat: "k", at: 5, kind: "question" }] });
    expect(sidebarStatus(tree, new Set())).toBe("attention");
    expect(ownStatus(tree, new Set())).toBe("inactive");
    expect(sidebarStatus(chat("w", { runId: "r", orchestraAsks: [{ chat: "k", at: 5, kind: "question" }] }), new Set())).toBe("attention");
    expect(ids(buildSidebarView([tree], state(), "", new Set(), {}).groups)).toEqual([["Richiede input", ["t"]]]);
    expect(buildSidebarView([tree], state("status", { filter: "attention" }), "", new Set(), {}).groups[0]!.chats.map((c) => c.id)).toEqual(["t"]);
  });

  it("walks the active chats in the order Activity shows them", () => {
    const chats = [
      chat("late-start", { runId: "r1", state: "running", updatedAt: 900, turnStartedAt: 800 }),
      chat("early-start", { runId: "r2", state: "running", updatedAt: 950, turnStartedAt: 100 }),
      chat("tree", { updatedAt: 999, orchestraAsks: [{ chat: "k", at: 50, kind: "question" }] }),
      chat("asked", { state: "approval", runId: "r3", updatedAt: 10 }),
      chat("ended", { turnEndedAt: 700, updatedAt: 20 }),
      chat("archived", { runId: "r4", state: "running" }),
      chat("idle"),
      chat("bot-idle", { bot: { name: "B" } as Conversation["bot"], turnEndedAt: 900 }),
      chat("hidden", { runId: "r5", state: "running", orchestra: { parent: "tree" } as Conversation["orchestra"] }),
    ];
    const arranged = { ...state(), archived: ["archived"] };
    const asked = new Map([["asked", { since: 600, permission: true }]]);
    expect(movesetActive(chats, arranged, new Set(), asked).map((c) => c.id)).toEqual(["asked", "tree", "late-start", "early-start", "ended"]);
    // By name, the person's sort, in each group.
    expect(movesetActive(chats, { ...arranged, view: { ...arranged.view, sortBy: "title", direction: "asc" } }, new Set(), asked).map((c) => c.id)).toEqual(["asked", "tree", "early-start", "late-start", "ended"]);
  });
});

describe("Orchestra's mark at a starter's row end", () => {
  const started = (id: string, parent: string, more: Record<string, unknown>, patch: Partial<Conversation> = {}) =>
    chat(id, { ...patch, orchestra: { parent, root: "p", depth: 1, key: id, context: "prompt", ...more } as unknown as Conversation["orchestra"] });
  it("counts the tree, says whether it works, and turns amber with what waits for the person", () => {
    const chats = [
      chat("p", { orchestraAsks: [{ chat: "asks", at: 5, kind: "question" }] }),
      started("works", "p", { live: { runId: "r" } }, { runId: "r", state: "running" }),
      started("asks", "p", { live: { runId: "r2" } }, { runId: "r2", state: "approval" }),
      started("done", "p", { report: { status: "completed", at: 1, read: true } }),
      started("failed", "p", { report: { status: "failed", at: 1 } }),
    ];
    expect(sidebarOrchestras(chats).get("p")).toEqual({ count: 4, working: true, active: 2, forYou: 1, full: false, asks: 1, over: false, wants: true, number: 1 });
    // All over: no amber, how many there were.
    const over = [chat("q"), started("q1", "q", { report: { status: "completed", at: 1, read: true } })];
    expect(sidebarOrchestras(over).get("q")).toMatchObject({ working: false, wants: false, number: 1, active: 0 });
    // A full tree waits for the person; a chat that started nothing has no mark.
    expect(sidebarOrchestras([...over.slice(1), chat("q", { orchestraFull: { at: 1 } })]).get("q")).toMatchObject({ full: true, wants: true, forYou: 1, number: 1 });
    expect(sidebarOrchestras(chats).has("works")).toBe(false);
  });
});

describe("chats an agent started", () => {
  it("are rows only once shown; a fork the person made of one is theirs", () => {
    const link = (more: Record<string, unknown> = {}) => ({ parent: "p", root: "p", depth: 1, key: "k", context: "prompt", ...more }) as unknown as Conversation["orchestra"];
    const chats = [
      chat("p"),
      chat("hidden", { orchestra: link(), runId: "r", state: "running" }),
      chat("shown", { orchestra: link({ shown: true }) }),
      chat("fork", { forkOf: "hidden", forkRoot: "hidden", orchestraWas: { parent: "p", key: "k", at: 1 } as unknown as Conversation["orchestraWas"] }),
    ];
    const listed = (groupBy: string) => buildSidebarView(chats, state(groupBy), "", new Set(), {}).groups.flatMap((g) => [...g.chats, ...Object.values(g.forks).flat()].map((c) => c.id)).sort();
    expect(listed("project")).toEqual(["fork", "p", "shown"]);
    expect(listed("status")).toEqual(["fork", "p", "shown"]);
    expect(chats.map(isHiddenStarted)).toEqual([false, true, false, false]);
    // Not a row, it makes nothing active either.
    expect(buildSidebarView([chats[0]!, chats[1]!], state(), "", new Set(), {}).hasActive).toBe(false);
  });
});

describe("what a row leads with, and when a chat is unread", () => {
  it("reads «letta» from wire 4's pair, not from the dates", () => {
    expect(unseenEnding(chat("marked", { turnEndedAt: 10, readAt: 50, outcome: 2, seen: 1 }))).toBe(true);
    expect(unseenEnding(chat("elsewhere", { turnEndedAt: 90, readAt: 10, outcome: 1, seen: 1 }))).toBe(false);
    // A record of before wire 4 reads as the migration says.
    expect(unseenEnding(chat("old", { turnEndedAt: 90, readAt: 10 }))).toBe(true);
    // A Bot's words alone are its tile's.
    expect(unseenEnding(chat("bot", { bot: { name: "B" } as Conversation["bot"], outcome: 1, seen: 0 }))).toBe(false);
  });

  it("puts a chat whose started chats work In corso, once it has nothing of its own to say", () => {
    const chats = [chat("p", { turnEndedAt: 5, readAt: 9 }), chat("k", { orchestra: { parent: "p", pending: { text: "", at: 1 } } as unknown as Conversation["orchestra"] })];
    const atWork = chatsAtWork(chats);
    expect([...atWork]).toEqual(["p"]);
    expect(ownStatus(chats[0]!, new Set(), nothingHeld, atWork)).toBe("running");
    expect(ownStatus(chats[0]!, new Set())).toBe("inactive");
    // Its row leads with nothing of its own: the Orchestra mark says it.
    expect(rowStatus(chats[0]!, "running")).toBeNull();
  });

  it("keeps the X of a failure and the square of a stop in Inattivo, and nothing for an ending that went well", () => {
    expect(rowStatus(chat("ok", { state: "completed" }), "inactive")).toBeNull();
    expect(rowStatus(chat("bad", { state: "failed" }), "inactive")).toMatchObject({ tone: "red", still: "failed" });
    expect(rowStatus(chat("stop", { state: "interrupted" }), "inactive")).toMatchObject({ tone: "muted", still: "stopped" });
    expect(rowStatus(chat("ok", { state: "completed" }), "done")).toMatchObject({ still: "done" });
    expect(rowStatus(chat("w", { runId: "r", state: "running", silent: true }), "running")).toMatchObject({ runId: "r", resting: true });
    expect(rowStatus(chat("q", { runId: "r", state: "approval" }), "attention")).toEqual({ label: "Richiede input", tone: "amber", resting: false });
  });
});

describe("the chats held among Completate", () => {
  const ended = (id: string, outcome: number, seen: number) => chat(id, { outcome, seen });
  it("keeps the chat one comes back to within the rest, and the open one past it", () => {
    const h = new SidebarHeld();
    expect(h.step([ended("a", 1, 0), ended("b", 0, 0)], "a", 0)).toBeNull();
    h.step([ended("a", 1, 1), ended("b", 0, 0)], "a", 50);
    expect(h.step([ended("a", 1, 1), ended("b", 0, 0)], "b", 100)).toBe(450);
    expect(h.step([ended("a", 1, 1), ended("b", 0, 0)], "a", 300)).toBeNull();
    expect(h.step([ended("a", 1, 1), ended("b", 0, 0)], "a", 5000)).toBeNull();
    expect(h.holds("a")).toBe(true);
    // Held, it is among Completate though read.
    expect(ownStatus(ended("a", 1, 1), new Set(), h)).toBe("done");
    expect(ownStatus(ended("a", 1, 1), new Set())).toBe("inactive");
  });

  it("lets the chats left go down together, once, when the opening has rested from its last change", () => {
    const h = new SidebarHeld();
    const list = (b: number, c: number) => [ended("a", 0, 0), ended("b", 1, b), ended("c", 1, c)];
    h.step(list(0, 0), "b", 0);
    h.step(list(1, 0), "b", 10);
    expect(h.step(list(1, 0), "c", 100)).toBe(450);
    h.step(list(1, 1), "c", 120);
    expect(h.step(list(1, 1), "a", 300)).toBe(650);
    expect(h.step(list(1, 1), "a", 649)).toBe(650);
    expect(h.ids()).toEqual(["b", "c"]);
    expect(h.step(list(1, 1), "a", 650)).toBeNull();
    expect(h.ids()).toEqual([]);
  });

  it("holds a chat read as it arrives, nothing with nothing in front, the same for the same step, and drops a chat gone", () => {
    const h = new SidebarHeld();
    h.step([ended("a", 1, 0)], "", 0);
    h.step([ended("a", 1, 1)], "a", 10);
    expect(h.holds("a")).toBe(true);
    expect(h.step([ended("a", 1, 1)], "", 20)).toBe(370);
    expect(h.step([ended("a", 1, 1)], "", 370)).toBeNull();
    const g = new SidebarHeld();
    g.step([ended("a", 1, 0), ended("b", 0, 0)], "a", 0);
    expect(g.step([ended("a", 1, 0), ended("b", 0, 0)], "b", 100)).toBe(450);
    expect(g.step([ended("a", 1, 0), ended("b", 0, 0)], "b", 100)).toBe(450);
    expect(g.ids()).toEqual(["a"]);
    expect(g.step([ended("b", 0, 0)], "b", 110)).toBeNull();
    expect(g.ids()).toEqual([]);
  });
});

describe("what holds nothing, and the chat in front with the set", () => {
  it("names them as crates/sidebar does", () => {
    expect(nothingHeld.holds("a") || nothingHeld.holds("")).toBe(false);
    const h = new SidebarHeld();
    h.step([chat("a", { outcome: 1, seen: 0 }), chat("b")], "a", 0);
    h.step([chat("a", { outcome: 1, seen: 0 }), chat("b")], "b", 10);
    const withFront = heldWithFront(h, "b");
    expect([withFront.holds("a"), withFront.holds("b"), withFront.holds("c")]).toEqual([true, true, false]);
    expect(heldWithFront(nothingHeld, "").holds("")).toBe(false);
    expect(heldIds(["a", "b"]).holds("b")).toBe(true);
  });
});

describe("giving way", () => {
  it("is one order in both views, the bookmark first, down to the whole pull request; Activity last shortens its time", () => {
    const order = ["later", "pull-request-number", "orchestra-number", "pull-request"];
    expect([...PROJECTS_GIVE_WAY]).toEqual([...order, "goal-time", "goal"]);
    expect([...ACTIVITY_GIVE_WAY]).toEqual([...order, "time-words", "goal-time", "goal"]);
  });
});
