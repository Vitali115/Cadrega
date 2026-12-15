import { describe, expect, it } from "vitest";
import {
  NEW_TAB_TITLE,
  WORKSPACE_CHAT_TAB,
  applyWorkspaceOp,
  isVirginTab,
  workspaceFromSaved,
  workspacePanel,
  workspaceStateSchema,
  workspaceToSaved,
  type WorkspaceDoc,
  type WorkspaceOp,
} from "./workspace-state";

// The tab engine's rules for a chat of this Mac (PR 2): «+» makes a virgin tab, anything that
// gives it content makes it real, one hide discards the chat's virgin tabs and brings back the
// last real one. The same answers are held for a paired chat's panel in the shell
// (apps/shell/src/tab_engine.rs and remote_tab/layout.rs), scenario for scenario.

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const run = (doc: WorkspaceDoc, ...ops: WorkspaceOp[]) => ops.reduce(applyWorkspaceOp, doc);
const ids = (doc: WorkspaceDoc, owner = A) => workspacePanel(doc, owner).tabs.map((t) => t.id);
const front = (doc: WorkspaceDoc, owner = A) => workspacePanel(doc, owner).active;
const tab = (doc: WorkspaceDoc, tabId: string) => doc.tabs.find((t) => t.id === tabId)!;
const empty = (): WorkspaceDoc => workspaceFromSaved(null);

/** A chat with two real tabs (a terminal and a file) and the file in front. */
function twoReal() {
  return run(
    empty(),
    { type: "tool.open", owner: A, tool: "terminal", id: id(1) },
    { type: "file.open", owner: A, path: "src/a.ts", preview: false, id: id(2) },
  );
}

describe("a virgin tab", () => {
  it("is what «+» makes, at the end and in front, and it shows the «+» until it serves", () => {
    const doc = run(twoReal(), { type: "tab.new", owner: A, id: id(3) });
    expect(ids(doc)).toEqual([id(1), id(2), id(3)]);
    expect(front(doc)).toBe(id(3));
    expect(tab(doc, id(3))).toMatchObject({ type: "browser", title: NEW_TAB_TITLE, virgin: true });
    expect(isVirginTab(tab(doc, id(3)))).toBe(true);
    // The real tab that was in front is the one to come back to.
    expect(doc.layouts[A]!.lastReal).toBe(id(2));
  });

  it("keeps its key and becomes real once it opens something: a page, a tool, a file", () => {
    const base = run(twoReal(), { type: "tab.new", owner: A, id: id(3) });
    const page = run(base, {
      type: "browser.sync",
      scope: A,
      first: false,
      pages: [{ id: id(3), conversationId: A, url: "https://example.com/", title: "Example" }],
    });
    const tool = run(base, { type: "tool.open", owner: A, tool: "terminal", id: id(9), tabId: id(3) });
    const file = run(base, { type: "file.open", owner: A, path: "README.md", preview: true, id: id(9), tabId: id(3) });
    for (const doc of [page, tool, file]) {
      expect(ids(doc)).toEqual([id(1), id(2), id(3)]);
      expect(tab(doc, id(3)).virgin).toBeUndefined();
      expect(isVirginTab(tab(doc, id(3)))).toBe(false);
      // A real tab in front: nothing else kept to come back to.
      expect(doc.layouts[A]!.lastReal).toBeUndefined();
    }
  });

  it("navigated, survives a hide and a reopen, in front", () => {
    const doc = run(
      twoReal(),
      { type: "tab.new", owner: A, id: id(3) },
      { type: "browser.own", tabId: id(3), conversationId: A, home: false },
      { type: "tabs.hide", owner: A },
      { type: "tabs.show", owner: A, id: id(50) },
    );
    expect(ids(doc)).toEqual([id(1), id(2), id(3)]);
    expect(front(doc)).toBe(id(3));
  });

  it("pinned or renamed is real", () => {
    const base = run(twoReal(), { type: "tab.new", owner: A, id: id(3) });
    expect(tab(run(base, { type: "tab.pin", tabId: id(3), pinned: true }), id(3)).virgin).toBeUndefined();
    expect(tab(run(base, { type: "tab.rename", tabId: id(3), title: "Mia" }), id(3)).virgin).toBeUndefined();
  });
});

describe("one hide", () => {
  it("discards the chat's virgin tabs and brings back the last real tab when the tabs show again", () => {
    const doc = run(
      twoReal(),
      { type: "tab.select", owner: A, tabId: id(1) },
      { type: "tab.new", owner: A, id: id(3) },
      { type: "tab.new", owner: A, id: id(4) },
      { type: "tabs.hide", owner: A },
    );
    expect(ids(doc)).toEqual([id(1), id(2)]);
    expect(workspacePanel(doc, A).open).toBe(false);
    expect(front(doc)).toBe(id(1));
    const shown = run(doc, { type: "tabs.show", owner: A, id: id(60) });
    expect(ids(shown)).toEqual([id(1), id(2)]);
    expect(front(shown)).toBe(id(1));
    // Its pages are remembered as closed: a late sync naming one does not bring the tab back.
    expect(doc.closedPages).toEqual(expect.arrayContaining([id(3), id(4)]));
    const late = run(doc, {
      type: "browser.sync",
      scope: A,
      first: false,
      pages: [{ id: id(4), conversationId: A, url: "about:blank", title: "" }],
    });
    expect(ids(late)).toEqual([id(1), id(2)]);
  });

  it("with only virgin tabs closes the panel as the last tab closing does", () => {
    const doc = run(empty(), { type: "tab.new", owner: A, id: id(3) }, { type: "tabs.hide", owner: A });
    expect(ids(doc)).toEqual([]);
    expect(workspacePanel(doc, A)).toMatchObject({ open: false, active: null });
    // Shown again: a new virgin tab, as with none.
    const again = run(doc, { type: "tabs.show", owner: A, id: id(4) });
    expect(ids(again)).toEqual([id(4)]);
    expect(isVirginTab(tab(again, id(4)))).toBe(true);
  });

  it("keeps a virgin tab the window is still opening something in (`keep`)", () => {
    const doc = run(
      twoReal(),
      { type: "tab.new", owner: A, id: id(3) },
      { type: "tabs.hide", owner: A, keep: [id(3)] },
    );
    expect(ids(doc)).toEqual([id(1), id(2), id(3)]);
    expect(front(doc)).toBe(id(3));
  });

  it("never deletes a saved address, a pinned tab, a file, a tool, an offline page or a legacy new tab", () => {
    // As workspace.json keeps them: a saved address has no browser.tabId (`workspaceFromSaved`
    // drops it) and a legacy new tab has no mark.
    const saved = workspaceStateSchema.parse({
      layouts: { [A]: { open: true, view: "side", active: id(6) } },
      tabs: [
        { id: id(1), owner: A, type: "browser", title: "Docs", browser: { conversationId: A, url: "https://example.com/" } },
        { id: id(2), owner: A, type: "browser", title: "Offline", browser: { tabId: id(20), conversationId: A } },
        { id: id(3), owner: A, type: "browser", title: NEW_TAB_TITLE, pinned: true },
        { id: id(4), owner: A, type: "files", title: "a.ts", file: { path: "a.ts" } },
        { id: id(5), owner: A, type: "terminal", title: "Terminale" },
        { id: id(6), owner: A, type: "browser", title: NEW_TAB_TITLE },
        { id: id(7), owner: A, type: "launcher", title: NEW_TAB_TITLE },
      ],
    });
    const doc = workspaceFromSaved(saved);
    expect(doc.tabs.every((t) => !isVirginTab(t))).toBe(true);
    const hidden = run(doc, { type: "tabs.hide", owner: A });
    expect(ids(hidden)).toEqual([id(3), id(1), id(2), id(4), id(5), id(6), id(7)]);
    expect(front(hidden)).toBe(id(6));
  });

  it("never discards another chat's tab, nor a virgin tab of another chat", () => {
    const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const doc = run(
      twoReal(),
      { type: "tab.new", owner: B, id: id(8) },
      { type: "tab.new", owner: A, id: id(3) },
      { type: "tabs.hide", owner: A },
    );
    expect(ids(doc, B)).toEqual([id(8)]);
    expect(isVirginTab(tab(doc, id(8)))).toBe(true);
  });

  it("a virgin mark survives a save, an older save's tabs never gain one", () => {
    const doc = run(twoReal(), { type: "tab.new", owner: A, id: id(3) });
    const back = workspaceFromSaved(workspaceStateSchema.parse(JSON.parse(JSON.stringify(workspaceToSaved(doc)))));
    expect(isVirginTab(tab(back, id(3)))).toBe(true);
    expect(back.layouts[A]!.lastReal).toBe(id(2));
  });
});

describe("lastReal", () => {
  it("split from the full view keeps the last real tab even with the chat in front", () => {
    const doc = run(
      twoReal(),
      { type: "tab.select", owner: A, tabId: id(1) },
      { type: "view.set", owner: A, view: "full", id: id(70) },
      { type: "tab.select", owner: A, tabId: WORKSPACE_CHAT_TAB },
    );
    expect(front(doc)).toBe(WORKSPACE_CHAT_TAB);
    expect(doc.layouts[A]!.lastReal).toBe(id(1));
    const side = run(doc, { type: "tabs.show", owner: A, id: id(71) });
    expect(workspacePanel(side, A)).toMatchObject({ view: "side", active: id(1) });
    // The same by «Esci dalla visualizzazione completa» (view.set side) and by a hide.
    expect(front(run(doc, { type: "view.set", owner: A, view: "side", id: id(72) }))).toBe(id(1));
    expect(front(run(doc, { type: "tabs.hide", owner: A }))).toBe(id(1));
  });

  it("closing the tab in front brings the one before it; the last one closed gives the chat back", () => {
    let doc = run(twoReal(), { type: "tab.new", owner: A, id: id(3) });
    doc = run(doc, { type: "tab.close", owner: A, tabId: id(3) });
    expect(front(doc)).toBe(id(2));
    doc = run(doc, { type: "tab.close", owner: A, tabId: id(2) }, { type: "tab.close", owner: A, tabId: id(1) });
    expect(workspacePanel(doc, A)).toMatchObject({ open: false, active: null, tabs: [] });
  });

  it("a closed last real tab is not brought back", () => {
    const doc = run(
      twoReal(),
      { type: "view.set", owner: A, view: "full", id: id(70) },
      { type: "tab.select", owner: A, tabId: WORKSPACE_CHAT_TAB },
      { type: "tab.close", owner: A, tabId: id(2) },
      { type: "tabs.show", owner: A, id: id(71) },
    );
    expect(front(doc)).toBe(id(1));
  });
});
