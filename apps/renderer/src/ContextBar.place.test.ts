import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
// The bar's other modules touch the page on import; what is tested here is data and markup, not drawing.
const scene = vi.hoisted(() => ({ machineChip: false, otherWindow: false }));
vi.mock("./CxMenu", () => ({ CxMenu: () => null }));
vi.mock("./BranchDialog", async (original) => ({ ...(await original<typeof import("./BranchDialog")>()), BranchDialog: () => null }));
vi.mock("./ui", () => ({
  Icon: () => null,
  basename: (p: string) => p.split("/").pop(),
  useCell: (cell: { get: () => unknown } | null) => cell?.get() ?? null,
  useCellSelector: () => new Map(),
  sameEntries: () => true,
}));
vi.mock("./contextGlyphs", () => ({ ContextGlyph: () => null }));
vi.mock("./settings/computersScene", () => ({ computersBridge: () => null, computersSceneWants: () => ({}) }));
vi.mock("./settings/computersStore", () => ({ computersStore: () => null }));
vi.mock("./settings/settingsOpener", () => ({ settingsOpener: () => null }));
vi.mock("./settings/workWhere", () => ({ machineLabel: () => "Locale", openComputer: () => {}, remoteComputer: () => null, showMachineChip: () => scene.machineChip, whereRows: () => [] }));
vi.mock("./FolderBrowser", () => ({ FolderBrowser: () => null }));
vi.mock("./surfaces/arming", () => ({ armAnchor: () => ({}), armControl: {}, onArmRefused: () => () => {} }));
vi.mock("./inWindow", () => ({ inOtherWindow: () => scene.otherWindow }));
import type { Client } from "@cadrega/client";
import type { GitBranches } from "@cadrega/contracts";
import type { CxItem } from "./CxMenu";
import { branchNote, branchToCreate, ContextBar, launcherMenuItems, moreChipLabel, moreChipTip, placeAttrs, shownBranch } from "./ContextBar";
import { clearWorktreeDraft, setWorktreeDraft, worktreeCreateFields, worktreeDraftOf, worktreeDrafts, WORKTREE_OFF, type WorktreeDraft } from "./ContextBarWorktree";
import { wire4, worktreeFields, type WorktreeAttempt } from "./attemptWire";
import type { MessageQueue } from "./queue";
import { NO_PROJECT } from "./projectless";
import { toldPlace } from "./launcherPlace";

/**
 * Delivery 2, «Lavora in» says each Computer's readiness before the person starts (the shell's
 * `state`, `seen`, `selectable`): one not selectable is shown, said and asks nothing; a shell before
 * delivery 2 tells none of it and the rows are as before. The chip's marks for the readers.
 */
const MINI = "M".repeat(43),
  STUDIO = "S".repeat(43);
type Row = Extract<CxItem, { kind?: "item" }>;
const rows = (items: CxItem[]) => items.filter((i): i is Row => !i.kind || i.kind === "item");

describe("«Lavora in» with each Computer's readiness", () => {
  it("says it on each row; a Computer not selectable is disabled, said in its tip, and its row asks nothing", () => {
    const asked: (string | undefined)[] = [];
    let closed = 0;
    const now = Date.UTC(2026, 10, 24, 12);
    const items = launcherMenuItems({
      launcher: {
        here: "Portatile",
        hereState: "reachable",
        computers: [
          { id: MINI, name: "Mac mini", state: "unreachable", seen: now - 3_600_000, selectable: true },
          { id: STUDIO, name: "Studio", state: "version", selectable: false },
        ],
        on: MINI,
      },
      onLauncher: (computer) => asked.push(computer),
      close: () => closed++,
      now,
    });
    const [here, mini, studio] = rows(items);
    // Each row carries its Computer's key for the readers ("here" for this Mac).
    expect([here, mini, studio].map((r) => r!.attrs)).toEqual([{ "data-where-computer": "here" }, { "data-where-computer": MINI }, { "data-where-computer": STUDIO }]);
    expect(here).toMatchObject({ key: "here", label: "Portatile", tip: "Portatile: raggiungibile" });
    expect(mini).toMatchObject({ key: MINI, checked: true });
    expect(mini!.tip).toMatch(/^Mac mini: non raggiungibile · visto /);
    expect(mini!.disabled).toBeUndefined();
    expect(studio).toMatchObject({ key: STUDIO, disabled: true, tip: "Studio: un'altra versione: va aggiornato" });
    mini!.onSelect!();
    studio!.onSelect!();
    here!.onSelect!();
    expect(asked).toEqual([MINI, undefined]);
    expect(closed).toBe(3);
  });

  it("a shell before delivery 2: the rows as before, no words, none disabled, each asks", () => {
    const asked: (string | undefined)[] = [];
    const items = launcherMenuItems({ launcher: { here: "Portatile", computers: [{ id: MINI, name: "Mac mini" }], on: null }, onLauncher: (c) => asked.push(c), close: () => {} });
    expect(items[0]).toEqual({ kind: "heading", label: "Lavora in" });
    const [here, mini] = rows(items);
    for (const row of [here!, mini!]) {
      expect(row.tip).toBeUndefined();
      expect(row.trailing).toBeUndefined();
      expect(row.disabled).toBeUndefined();
    }
    expect(here!.checked).toBe(true);
    here!.onSelect!();
    mini!.onSelect!();
    expect(asked).toEqual([undefined, MINI]);
  });
});

describe("the chip's marks for the readers", () => {
  it("the place's Computer and folder as ids, the visit, a request waiting", () => {
    const place = toldPlace({ here: "Portatile", computers: [{ id: MINI, name: "Mac mini" }], on: MINI, draft: "new", visit: 12, folder: { cwd: "/Users/mini/x" } }, "new")!;
    expect(placeAttrs({ place, asking: false, onFolder: () => {} })).toEqual({
      "data-place-chip": "new",
      "data-place-computer": MINI,
      "data-place-folder": "/Users/mini/x",
      "data-place-visit": "12",
    });
    expect(placeAttrs({ place: { ...place, on: null, folder: { projectless: true } }, asking: true, onFolder: () => {} })).toMatchObject({
      "data-place-computer": "",
      "data-place-folder": "projectless",
      "data-place-asking": "",
    });
    expect(placeAttrs({ place: { ...place, folder: null }, asking: false, onFolder: () => {} })["data-place-folder"]).toBe("");
  });
});

/**
 * Tray 3.5 (the native tray's reference frames, 08–14 s): «Locale», then the project with its hover
 * «×», then «•••» «Impostazioni aggiuntive» with the deferred «Nuovo worktree» and the branch list.
 */
const GIT: GitBranches = { current: "codex/founder-taxonomy-v7", branches: ["main", "codex/founder-taxonomy-v7", "feat/ren-rodini"], dirtyFiles: 228 };
const ON: WorktreeDraft = { enabled: true };

describe("«•••» Impostazioni aggiuntive: its words", () => {
  it("compact while off; the worktree's pill once armed, with its base when one is picked", () => {
    expect(moreChipLabel(WORKTREE_OFF)).toBe("");
    expect(moreChipLabel(ON)).toBe("Worktree");
    expect(moreChipLabel({ enabled: true, baseBranch: "main" })).toBe("Worktree · main");
    expect(moreChipTip(WORKTREE_OFF, undefined)).toBe("Impostazioni aggiuntive");
    expect(moreChipTip(WORKTREE_OFF, GIT)).toBe("Impostazioni aggiuntive · codex/founder-taxonomy-v7");
    expect(moreChipTip(ON, GIT)).toBe("Nuovo worktree da codex/founder-taxonomy-v7");
    expect(moreChipTip({ enabled: true, baseBranch: "main" }, GIT)).toBe("Nuovo worktree da main");
  });

  it("the Branch row says the checkout's branch, or the worktree's base once armed", () => {
    expect(shownBranch(WORKTREE_OFF, GIT)).toBe(GIT.current);
    expect(shownBranch(ON, GIT)).toBe(GIT.current);
    expect(shownBranch({ enabled: true, baseBranch: "main" }, GIT)).toBe("main");
  });

  it("the uncommitted files under the current branch only, and never for a worktree's base", () => {
    expect(branchNote(GIT.current, GIT, WORKTREE_OFF)).toBe("Non confermati: 228 file");
    expect(branchNote("main", GIT, WORKTREE_OFF)).toBeNull();
    expect(branchNote(GIT.current, GIT, ON)).toBeNull();
    expect(branchNote(GIT.current, { ...GIT, dirtyFiles: 0 }, WORKTREE_OFF)).toBeNull();
    const { dirtyFiles: _none, ...clean } = GIT;
    expect(branchNote(GIT.current, clean, WORKTREE_OFF)).toBeNull();
  });

  it("the footer makes the searched branch at once only when it is a new, valid name", () => {
    expect(branchToCreate("", GIT)).toBeNull();
    expect(branchToCreate("main", GIT)).toBeNull();
    expect(branchToCreate("feat/nuovo ramo", GIT)).toBeNull();
    expect(branchToCreate("feat/", GIT)).toBeNull();
    expect(branchToCreate("  feat/nuovo-ramo ", GIT)).toBe("feat/nuovo-ramo");
  });
});

describe("the deferred worktree, by folder", () => {
  it("armed and cleared per project; never for no project", () => {
    worktreeDrafts.set({});
    setWorktreeDraft("/p/a", ON);
    setWorktreeDraft("/p/b", { enabled: true, baseBranch: "main" });
    setWorktreeDraft(NO_PROJECT, ON);
    expect(worktreeDraftOf("/p/a")).toEqual(ON);
    expect(worktreeDraftOf("/p/b")).toEqual({ enabled: true, baseBranch: "main" });
    expect(worktreeDraftOf(NO_PROJECT)).toBe(WORKTREE_OFF);
    expect(worktreeDraftOf("")).toBe(WORKTREE_OFF);
    const before = worktreeDrafts.get();
    setWorktreeDraft("/p/a", { enabled: true });
    expect(worktreeDrafts.get()).toBe(before);
    clearWorktreeDraft("/p/a");
    expect(worktreeDraftOf("/p/a")).toBe(WORKTREE_OFF);
    expect(Object.keys(worktreeDrafts.get())).toEqual(["/p/b"]);
    worktreeDrafts.set({});
  });

  it("what conversation.create adds: the worktree and the message as its name, only when armed on this Mac", () => {
    expect(worktreeCreateFields("/p/a", "Fix login modal", ON)).toEqual({ worktree: {}, nameHint: "Fix login modal" });
    expect(worktreeCreateFields("/p/a", "Fix", { enabled: true, baseBranch: "main" })).toEqual({ worktree: { baseBranch: "main" }, nameHint: "Fix" });
    expect(worktreeCreateFields("/p/a", "Fix", WORKTREE_OFF)).toEqual({});
    expect(worktreeCreateFields("/p/a", "Fix", { enabled: false, baseBranch: "main" })).toEqual({});
    expect(worktreeCreateFields(NO_PROJECT, "Fix", ON)).toEqual({});
    expect(worktreeCreateFields("/p/a", "Fix", ON, true)).toEqual({});
    expect((worktreeCreateFields("/p/a", "x".repeat(5000), ON) as { nameHint: string }).nameHint).toHaveLength(4000);
  });

  it("the attempt's wire carries the same fields on conversation.create, and nothing more without them", async () => {
    const asked: Record<string, unknown>[] = [];
    const client = { request: async (body: Record<string, unknown>) => (asked.push(body), { id: "c1" }) } as unknown as Client;
    const wire = wire4(client, {} as MessageQueue);
    const base: WorktreeAttempt = { id: "m1", launchId: "l1", cwd: "/p/a", text: "Fix login modal", attachments: [], selection: { provider: "codex" } as WorktreeAttempt["selection"], mode: "next_turn", computer: "Mac" };
    await wire.create({ ...base, worktree: { baseBranch: "main" } } as WorktreeAttempt);
    await wire.create({ ...base, worktree: {} } as WorktreeAttempt);
    await wire.create(base);
    expect(asked[0]).toMatchObject({ method: "conversation.create", launchId: "l1", cwd: "/p/a", worktree: { baseBranch: "main" }, nameHint: "Fix login modal" });
    expect(asked[1]).toMatchObject({ worktree: {}, nameHint: "Fix login modal" });
    expect(asked[2]).not.toHaveProperty("worktree");
    expect(asked[2]).not.toHaveProperty("nameHint");
    expect(worktreeFields({ ...base, projectless: true, worktree: {} })).toEqual({});
  });
});

describe("the tray's chips", () => {
  const client = { conversations: null, request: async () => null } as unknown as Client;
  const draw = (props: Partial<Parameters<typeof ContextBar>[0]> = {}) =>
    renderToStaticMarkup(createElement(ContextBar, { client, variant: "page", directory: "/Users/me/Renteq", projects: ["/Users/me/Renteq"], onDirectory: () => {}, onNewProject: () => {}, ...props }));

  it("«Locale» first, the project second with its «×», «•••» third, the stash's end last", () => {
    scene.machineChip = true;
    const html = draw();
    scene.machineChip = false;
    const at = (needle: string) => html.indexOf(needle);
    expect(at(">Locale<")).toBeGreaterThan(-1);
    expect(at(">Locale<")).toBeLessThan(at(">Renteq<"));
    expect(at(">Renteq<")).toBeLessThan(at('class="cb-chip-clear"'));
    expect(at('class="cb-chip-clear"')).toBeLessThan(at("data-more-chip"));
    expect(at("data-more-chip")).toBeLessThan(at('class="fc-tray-end"'));
    expect(html).toContain('aria-label="Lavora senza progetto" title="Lavora senza progetto"');
    expect(html).toContain('aria-label="Impostazioni aggiuntive"');
    // The old branch chip is gone: the branch lives in «•••».
    expect(html).not.toContain("Crea il nuovo ramo");
  });

  it("no project: «Senza progetto» muted, said, no «×» and no «•••»", () => {
    const html = draw({ directory: NO_PROJECT });
    expect(html).toContain('class="cb-chip is-muted"');
    expect(html).toContain('data-tip="Seleziona un progetto in cui eseguire la chat"');
    expect(html).toContain(">Senza progetto<");
    expect(draw({ directory: "" })).toContain(">Scegli progetto<");
    expect(html).not.toContain("cb-chip-clear");
    expect(html).not.toContain("data-more-chip");
  });

  it("an armed worktree is a lit pill before the Return", () => {
    const html = draw({ worktree: { enabled: true, baseBranch: "main" }, onWorktree: () => {} });
    expect(html).toContain('class="cb-chip cb-more is-armed"');
    expect(html).toContain('data-more-chip="worktree"');
    expect(html).toContain(">Worktree · main<");
  });

  it("another Computer's page in this window: no «•••»", () => {
    scene.otherWindow = true;
    const html = draw();
    scene.otherWindow = false;
    expect(html).not.toContain("data-more-chip");
    expect(html).toContain("cb-chip-clear");
  });
});
