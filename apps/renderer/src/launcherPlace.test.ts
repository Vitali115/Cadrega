import { describe, expect, it } from "vitest";
import type { LauncherContext } from "@cadrega/contracts";
import { NO_PROJECT } from "./projectless";
import {
  ASK_MS,
  askState,
  chatNewRequest,
  chipLabel,
  chipRows,
  draftDirectory,
  folderLabels,
  placeHeld,
  placeLine,
  readinessSay,
  wayBack,
  wayBackRows,
  relationOf,
  toldPlace,
  type Ask,
  type ToldPlace,
} from "./launcherPlace";

/**
 * Delivery 2, the new chat's place the shell tells (launcherPlace.ts): the chip's list in that
 * Computer's order with its pins, the relation's three answers, a refusal that comes back, Return
 * held while a request waits or no folder is chosen, and this Mac's launcher exactly as before where
 * the shell tells no place.
 */
const MINI = "M".repeat(43);
const STUDIO = "S".repeat(43);
const told = (over: Partial<LauncherContext> = {}): ToldPlace =>
  toldPlace(
    {
      here: "Portatile",
      hereState: "reachable",
      computers: [{ id: MINI, name: "Mac mini", state: "reachable", selectable: true }],
      on: MINI,
      draft: "new",
      visit: 4,
      folder: { cwd: "/Users/mini/progetti/cadrega" },
      reason: null,
      projects: [],
      folders: true,
      ...over,
    },
    "new",
  )!;

describe("the place the shell tells", () => {
  it("is read only where the shell tells it for this draft: a shell before delivery 2, another draft, no folder field tell none", () => {
    const before = { here: "Portatile", computers: [{ id: MINI, name: "Mac mini" }], on: MINI };
    expect(toldPlace(before, "new")).toBeNull();
    expect(toldPlace(null, "new")).toBeNull();
    expect(toldPlace({ ...before, draft: "new", visit: 1, folder: null }, "new:2")).toBeNull();
    expect(toldPlace({ ...before, draft: "new", visit: 1 }, "new"), "no folder field: not told").toBeNull();
    expect(toldPlace({ ...before, draft: "new", visit: 1, folder: null }, "new")?.folder).toBeNull();
  });

  it("the chip's list: that Computer's order with its pinned projects first, each once, the names told apart by enough of the path", () => {
    const place = told({
      projects: [
        { cwd: "/Users/mini/a/cadrega", pinned: false, branch: "main" },
        { cwd: "/Users/mini/orto", pinned: true, branch: null },
        { cwd: "/Users/mini/b/cadrega", pinned: false, branch: "dev" },
        { cwd: "/Users/mini/zeta", pinned: true, branch: "main" },
      ],
    });
    const rows = chipRows(place);
    expect(rows.map((r) => [r.cwd, r.pinned])).toEqual([
      ["/Users/mini/orto", true],
      ["/Users/mini/zeta", true],
      ["/Users/mini/a/cadrega", false],
      ["/Users/mini/b/cadrega", false],
    ]);
    expect(rows.map((r) => [r.name, r.where])).toEqual([
      ["orto", ""],
      ["zeta", ""],
      ["cadrega", "a"],
      ["cadrega", "b"],
    ]);
    // A reorder or a pin made on that Computer comes in the next context: the list follows it.
    const after = chipRows(told({ projects: [{ cwd: "/Users/mini/zeta", pinned: false, branch: null }, { cwd: "/Users/mini/orto", pinned: false, branch: null }] }));
    expect(after.map((r) => r.cwd)).toEqual(["/Users/mini/zeta", "/Users/mini/orto"]);
  });

  it("names told apart by as many parent folders as it takes, and only where two share a name", () => {
    const labels = folderLabels(["/x/lavoro/app", "/y/lavoro/app", "/z/casa/app", "/solo"]);
    expect(labels.get("/x/lavoro/app")).toEqual({ name: "app", where: "x/lavoro" });
    expect(labels.get("/y/lavoro/app")).toEqual({ name: "app", where: "y/lavoro" });
    expect(labels.get("/z/casa/app")).toEqual({ name: "app", where: "z/casa" });
    expect(labels.get("/solo")).toEqual({ name: "solo", where: "" });
  });

  it("ONE related checkout: the chip shows it, its path and branch, «stesso repository»; the row comes first", () => {
    const place = told({
      folder: { cwd: "/Users/mini/w/cadrega" },
      projects: [{ cwd: "/Users/mini/altro", pinned: true, branch: null }, { cwd: "/Users/mini/w/cadrega", pinned: false, branch: "main" }],
      related: [{ computer: MINI, complete: true, checkouts: [{ cwd: "/Users/mini/w/cadrega", branch: "feature" }] }],
    });
    expect(relationOf(place)).toEqual({ kind: "one", cwd: "/Users/mini/w/cadrega", branch: "feature" });
    expect(chipLabel(place, true)).toBe("Mac mini · cadrega");
    expect(placeLine(place)).toEqual({ tone: "note", text: "Stesso repository su Mac mini: /Users/mini/w/cadrega · feature" });
    expect(chipRows(place).map((r) => [r.cwd, r.related])).toEqual([
      ["/Users/mini/w/cadrega", true],
      ["/Users/mini/altro", false],
    ]);
    // One checkout in an incomplete catalog is never unique: nothing picked.
    expect(relationOf(told({ related: [{ computer: MINI, complete: false, checkouts: [{ cwd: "/a", branch: null }] }] }))?.kind).toBe("several");
  });

  it("SEVERAL: nothing picked (no folder, Return held), the list opens with them first, each with path and branch", () => {
    const place = told({
      folder: null,
      projects: [{ cwd: "/Users/mini/p", pinned: true, branch: null }],
      related: [{ computer: MINI, complete: true, checkouts: [{ cwd: "/Users/mini/x/cadrega", branch: "main" }, { cwd: "/Users/mini/y/cadrega", branch: null }] }],
    });
    expect(relationOf(place)?.kind).toBe("several");
    expect(chipLabel(place, true)).toBe("Scegli cartella");
    expect(placeLine(place)?.text).toBe("Su Mac mini ci sono 2 copie dello stesso repository: scegline una.");
    expect(chipRows(place).map((r) => [r.cwd, r.related, r.branch, r.where])).toEqual([
      ["/Users/mini/x/cadrega", true, "main", "x"],
      ["/Users/mini/y/cadrega", true, null, "y"],
      ["/Users/mini/p", false, null, ""],
    ]);
    expect(placeHeld(place, null, 0)).toBe("placeNone");
  });

  it("NONE: that Computer's default, said; with no admitted default, «Scegli cartella» and Return held", () => {
    const none = [{ computer: MINI, complete: true, checkouts: [] }];
    const withDefault = told({ folder: { cwd: "/Users/mini/Cadrega projects" }, related: none });
    expect(relationOf(withDefault)).toEqual({ kind: "none" });
    expect(placeLine(withDefault)?.text).toBe("Su Mac mini non c'è lo stesso repository: la chat parte nella cartella predefinita, /Users/mini/Cadrega projects.");
    expect(placeHeld(withDefault, null, 0)).toBeNull();
    const noDefault = told({ folder: null, related: none });
    expect(chipLabel(noDefault, true)).toBe("Scegli cartella");
    expect(placeLine(noDefault)?.text).toBe("Su Mac mini non c'è lo stesso repository, né una cartella predefinita: scegli una cartella.");
    expect(placeHeld(noDefault, null, 0)).toBe("placeNone");
    // Only the entry of the Computer the place is on counts (this Mac's says nothing here).
    expect(relationOf(told({ related: [{ computer: null, complete: true, checkouts: [{ cwd: "/qui", branch: null }] }] }))).toBeNull();
  });

  it("no project, and no folder with no relation: said", () => {
    expect(chipLabel(told({ folder: { projectless: true } }), true)).toBe("Mac mini · senza progetto");
    expect(placeLine(told({ folder: null }))?.text).toBe("Scegli una cartella su Mac mini per la nuova chat.");
    expect(placeLine(told())).toBeNull();
  });
});

describe("a request and its answer", () => {
  const ask = (over: Partial<Ask> = {}): Ask => ({ draft: "new", visit: 4, at: 1000, folder: { cwd: "/Users/mini/b" }, ...over });

  it("Return is held from the request at visit V until the shell publishes another visit, ASK_MS at most", () => {
    const place = told();
    expect(askState(ask(), place, 1000)).toBe("waiting");
    expect(placeHeld(place, ask(), 1000 + ASK_MS - 1)).toBe("placeWaiting");
    expect(askState(ask(), place, 1000 + ASK_MS)).toBe("late");
    expect(placeHeld(place, ask(), 1000 + ASK_MS), "late: the chip shows what the shell confirmed, and Return goes there").toBeNull();
    // Accepted: a new visit and the folder asked.
    const accepted = told({ visit: 5, folder: { cwd: "/Users/mini/b" } });
    expect(askState(ask(), accepted, 1001)).toBe("none");
    expect(placeHeld(accepted, ask(), 1001)).toBeNull();
  });

  it("a refusal that comes back: a new visit, the kept folder and the shell's reason said in place; Return goes where the chip says", () => {
    const refused = told({ visit: 5, folder: { cwd: "/Users/mini/progetti/cadrega" }, reason: "«Mac mini» non permette questa cartella." });
    expect(askState(ask(), refused, 1001)).toBe("none");
    expect(placeLine(refused)).toEqual({ tone: "refused", text: "«Mac mini» non permette questa cartella." });
    expect(chipLabel(refused, true)).toBe("Mac mini · cadrega");
    expect(placeHeld(refused, ask(), 1001)).toBeNull();
    // Refused with no folder at all: still held, for the folder.
    expect(placeHeld(told({ visit: 5, folder: null, reason: "No." }), ask(), 1001)).toBe("placeNone");
  });

  it("no place told: nothing held, whatever was asked", () => {
    expect(placeHeld(null, ask(), 1000)).toBeNull();
  });
});

describe("«Lavora in» says each Computer's readiness", () => {
  it("reachable, connecting, not reachable and when it was seen, another version, access withdrawn; nothing for unknown", () => {
    const now = Date.UTC(2026, 10, 24, 12, 0);
    expect(readinessSay("reachable", null, now)).toBe("raggiungibile");
    expect(readinessSay("connecting", null, now)).toBe("si collega…");
    expect(readinessSay("unreachable", now - 5 * 60_000, now)).toMatch(/^non raggiungibile · visto /);
    expect(readinessSay("unreachable", null, now)).toBe("non raggiungibile · mai visto");
    expect(readinessSay("version", null, now)).toBe("un'altra versione: va aggiornato");
    expect(readinessSay("withdrawn", null, now)).toBe("accesso ritirato");
    expect(readinessSay("unknown", null, now)).toBeNull();
    expect(readinessSay(undefined, null, now)).toBeNull();
  });
});

/**
 * THIS MAC'S LAUNCHER EXACTLY AS BEFORE where the shell tells no place: the folder of each draft and
 * the «Lavora in» request, against the formula of the page before delivery 2 (ComposerSurface.tsx at
 * 451d4e79), for the cases the shell's contract names (⌘N from a chat with a project or without one,
 * the generic button: the shell's `directory`; a choice made in the chip; the "+" drafts `new:<n>`).
 */
describe("this Mac's launcher where the shell tells no place", () => {
  const before = (draft: string, chosen: Record<string, string>, drafts: Record<string, string> | undefined, directory: string | undefined, defaultCwd: string | undefined) =>
    chosen[draft] ?? (draft === "new" ? undefined : drafts?.[draft]) ?? directory ?? defaultCwd ?? "";
  const launchers: (LauncherContext | null | undefined)[] = [
    undefined,
    null,
    { here: "Portatile", computers: [{ id: MINI, name: "Mac mini" }], on: null },
    // A delivery-2 shell telling Here's place for another draft than the one asked.
    { here: "Portatile", computers: [], on: null, draft: "new:9", visit: 3, folder: { cwd: "/altrove" } },
  ];
  const chosens: Record<string, string>[] = [{}, { new: "/scelta" }, { "new:1": "/scelta-1" }, { new: NO_PROJECT }];
  const draftsMaps: (Record<string, string> | undefined)[] = [undefined, {}, { "new:1": "/fatta-qui" }];
  const directories = [undefined, "", "/dalla-barra", NO_PROJECT];
  const defaults = [undefined, "/workspace"];

  it("each draft's folder is today's, for every combination", () => {
    let cases = 0;
    for (const launcher of launchers)
      for (const chosen of chosens)
        for (const drafts of draftsMaps)
          for (const directory of directories)
            for (const defaultCwd of defaults)
              for (const draft of ["new", "new:1"]) {
                expect(draftDirectory(draft, { chosen, launcher, drafts, directory, defaultCwd })).toBe(before(draft, chosen, drafts, directory, defaultCwd));
                cases++;
              }
    expect(cases).toBe(4 * 4 * 3 * 4 * 2 * 2);
  });

  it("«Lavora in» asks exactly as before: `chat.new` with only the Computer", () => {
    for (const launcher of launchers) {
      expect(chatNewRequest("new", launcher)).toEqual({ action: "chat.new" });
      expect(chatNewRequest("new", launcher, STUDIO)).toEqual({ action: "chat.new", computer: STUDIO });
    }
  });

  it("where the shell tells the place for the draft: the folder is the shell's, the request carries the draft and the visit", () => {
    const launcher = { here: "Portatile", computers: [{ id: MINI, name: "Mac mini" }], on: MINI, draft: "new", visit: 8, folder: null };
    expect(draftDirectory("new", { chosen: { new: "/scelta-prima" }, launcher, directory: "/barra", defaultCwd: "/w" }), "no copy of the page's choice").toBe("");
    expect(draftDirectory("new", { chosen: {}, launcher: { ...launcher, folder: { projectless: true } } })).toBe(NO_PROJECT);
    expect(draftDirectory("new", { chosen: {}, launcher: { ...launcher, folder: { cwd: "/m/x" } } })).toBe("/m/x");
    expect(chatNewRequest("new", launcher, STUDIO)).toEqual({ action: "chat.new", computer: STUDIO, draft: "new", visit: 8 });
    expect(chatNewRequest("new", launcher)).toEqual({ action: "chat.new", draft: "new", visit: 8 });
  });
});

/**
 * `reason` is for refusals only (decided with the shell's owner): the explanation of a successful
 * choice (one, several, none, the default) is said from `related` and `folder`, in the neutral tone;
 * the refusal's tone only when `reason` is there.
 */
describe("the line's tone", () => {
  const several = [{ computer: MINI, complete: true, checkouts: [{ cwd: "/Users/mini/a/cadrega", branch: "main" }, { cwd: "/Users/mini/b/cadrega", branch: "dev" }] }];
  it("a successful choice is explained in the neutral tone; a refusal in its own, in the shell's words", () => {
    expect(placeLine(told({ folder: null, related: several }))?.tone).toBe("note");
    expect(placeLine(told({ folder: null, related: several, reason: "«Mac mini» non risponde." }))).toEqual({ tone: "refused", text: "«Mac mini» non risponde." });
  });
  it("one of several picked: «stesso repository» with its path and branch", () => {
    expect(placeLine(told({ folder: { cwd: "/Users/mini/b/cadrega" }, related: several }))).toEqual({ tone: "note", text: "Stesso repository su Mac mini: /Users/mini/b/cadrega · dev" });
    // A folder that is none of them: nothing to say.
    expect(placeLine(told({ folder: { cwd: "/Users/mini/altro" }, related: several }))).toBeNull();
  });
});

/**
 * THE WAY BACK: «Lavora in» from the mini to THIS Mac with a project chosen there. This Mac's page
 * says the same explanation and offers the same choice of checkouts as another Computer's, only when
 * the shell's context names the relation for this Mac (`related` with `{computer: null}`); a direct ⌘N,
 * the generic button or a local heading carries no such entry, and the launcher is as before.
 */
describe("the way back to this Mac", () => {
  const here = (over: Partial<LauncherContext> = {}) =>
    toldPlace({ here: "Portatile", hereState: "reachable", computers: [{ id: MINI, name: "Mac mini", state: "reachable", selectable: true }], on: null, draft: "new", visit: 2, folder: { cwd: "/qui/progetto" }, ...over }, "new")!;
  const worktrees = Array.from({ length: 12 }, (_, i) => ({ cwd: `/Users/qui/worktrees/w${i}/cadrega`, branch: i === 0 ? "main" : `ramo-${i}` }));

  it("only the entry for this Mac makes it: none, another Computer's entry, or another destination do not", () => {
    expect(wayBack(here({ related: [{ computer: null, complete: true, checkouts: [] }] }))).toBe(true);
    expect(wayBack(here())).toBe(false);
    expect(wayBack(here({ related: [] }))).toBe(false);
    expect(wayBack(here({ related: [{ computer: MINI, complete: true, checkouts: [{ cwd: "/m", branch: null }] }] }))).toBe(false);
    expect(wayBack(told({ related: [{ computer: null, complete: true, checkouts: [] }] })), "the destination is the mini").toBe(false);
    expect(wayBack(null)).toBe(false);
  });

  it("ONE: «stesso repository» with this Mac's path and branch", () => {
    const place = here({ folder: { cwd: "/Users/qui/cadrega" }, related: [{ computer: null, complete: true, checkouts: [{ cwd: "/Users/qui/cadrega", branch: "main" }] }] });
    expect(placeLine(place)).toEqual({ tone: "note", text: "Stesso repository su Portatile: /Users/qui/cadrega · main" });
    expect(placeHeld(place, null, 0)).toBeNull();
  });

  it("SEVERAL (a dozen worktrees of one repository): nothing picked, Return held, the list opens with them first, each with path and branch", () => {
    const place = here({ folder: null, related: [{ computer: null, complete: true, checkouts: worktrees }] });
    expect(relationOf(place)?.kind).toBe("several");
    expect(placeLine(place)).toEqual({ tone: "note", text: "Su Portatile ci sono 12 copie dello stesso repository: scegline una." });
    expect(placeHeld(place, null, 0)).toBe("placeNone");
    const rows = wayBackRows(place, ["/Users/qui/worktrees/w3/cadrega", "/Users/qui/orto", ""]);
    expect(rows.slice(0, 12).map((r) => [r.cwd, r.related, r.branch])).toEqual(worktrees.map((w) => [w.cwd, true, w.branch]));
    expect(rows.slice(12).map((r) => [r.cwd, r.related])).toEqual([["/Users/qui/orto", false]]);
    expect(rows[0]).toMatchObject({ name: "cadrega", where: "w0" });
    expect(new Set(rows.slice(0, 12).map((r) => r.where)).size, "each worktree told apart").toBe(12);
  });

  it("NONE: this Mac's default named; with none admitted, «scegli una cartella» and Return held", () => {
    const none = [{ computer: null, complete: true, checkouts: [] }];
    expect(placeLine(here({ folder: { cwd: "/Users/qui/Cadrega" }, related: none }))?.text).toBe("Su Portatile non c'è lo stesso repository: la chat parte nella cartella predefinita, /Users/qui/Cadrega.");
    const nothing = here({ folder: null, related: none });
    expect(placeLine(nothing)?.text).toBe("Su Portatile non c'è lo stesso repository, né una cartella predefinita: scegli una cartella.");
    expect(placeHeld(nothing, null, 0)).toBe("placeNone");
  });

  it("this Mac's launcher keeps today's presentation for every context without the entry, and its folder for every untold one", () => {
    // The told contexts a direct ⌘N, the generic button or a local heading give (no entry for this Mac).
    const without = [here(), here({ related: [] }), here({ related: [{ computer: MINI, complete: true, checkouts: [{ cwd: "/m/x", branch: null }] }] }), here({ folder: { projectless: true } }), here({ reason: "No." })];
    for (const place of without) expect(wayBack(place)).toBe(false);
    // With the entry: the shell's folder, and the way back's presentation.
    const withEntry = here({ folder: null, related: [{ computer: null, complete: true, checkouts: worktrees }] });
    expect(wayBack(withEntry)).toBe(true);
    expect(draftDirectory("new", { chosen: { new: "/scelta" }, launcher: withEntry, directory: "/barra", defaultCwd: "/w" })).toBe("");
    expect(draftDirectory("new", { chosen: {}, launcher: { ...withEntry, folder: { cwd: worktrees[4]!.cwd } } })).toBe(worktrees[4]!.cwd);
    // A "+" draft of this Mac keeps the local road even with the entry for "new".
    expect(draftDirectory("new:1", { chosen: {}, launcher: withEntry, drafts: { "new:1": "/fatta-qui" } })).toBe("/fatta-qui");
  });
});
