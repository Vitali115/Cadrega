import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, workspacePanel, type WorkspaceDoc } from "../../contracts/src/workspace-state";

/** A chat whose panel has three browser tabs that remember their address but not their page. */
function restored(): WorkspaceDoc {
  const doc = emptyWorkspace();
  const tab = (id: string, url: string) => ({ id, owner: "chat", type: "browser" as const, title: url, browser: { conversationId: "chat", url } });
  return {
    ...doc,
    tabs: [tab("a", "https://one.test/"), tab("b", "https://two.test/"), tab("c", "https://three.test/")],
    layouts: { chat: { open: true, view: "side", active: "b" } },
  };
}
const page = (id: string, url: string) => ({ id, conversationId: "chat", url, title: url });

it("gives the pages the shell opened under their tabs' ids to those tabs, all at once, and brings none forward", () => {
  const doc = applyWorkspaceOp(restored(), {
    type: "browser.sync",
    scope: "chat",
    first: false,
    pages: [page("a", "https://one.test/"), page("b", "https://two.test/"), page("c", "https://three.test/")],
  });
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId, t.browser?.url])).toEqual([
    ["a", "a", "https://one.test/"],
    ["b", "b", "https://two.test/"],
    ["c", "c", "https://three.test/"],
  ]);
  expect(workspacePanel(doc, "chat").active).toBe("b");
});

it("gives them their tabs one sync after the other too", () => {
  let doc = restored();
  const opened = [page("b", "https://two.test/"), page("a", "https://one.test/"), page("c", "https://three.test/")];
  for (let n = 1; n <= opened.length; n++) doc = applyWorkspaceOp(doc, { type: "browser.sync", scope: "chat", first: n === 1, pages: opened.slice(0, n) });
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId])).toEqual([
    ["a", "a"],
    ["b", "b"],
    ["c", "c"],
  ]);
  expect(workspacePanel(doc, "chat").active).toBe("b");
});

it("past the cap, never prunes the chat whose tab came last, even with no use noted", async () => {
  const { pruneWorkspace, WORKSPACE_MAX_TABS } = await import("../../contracts/src/workspace-state");
  const doc = emptyWorkspace();
  const tabs = Array.from({ length: WORKSPACE_MAX_TABS }, (_, i) => ({ id: `t${i}`, owner: `c${i % 50}`, type: "canvas" as const, title: "" }));
  const layouts = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, { open: false, view: "side" as const, active: null, used: 1000 + i }]));
  const pruned = pruneWorkspace({ ...doc, tabs: [...tabs, { id: "new", owner: "front", type: "canvas", title: "" }], layouts });
  expect(pruned.tabs.some((t) => t.owner === "front")).toBe(true);
  expect(pruned.tabs.length).toBeLessThanOrEqual(WORKSPACE_MAX_TABS * 0.9 + 1);
});

it("applies an op that makes a tab once, however often it comes", async () => {
  const { applyWorkspaceOp: apply } = await import("../../contracts/src/workspace-state");
  let doc = emptyWorkspace();
  for (const op of [
    { type: "tab.new" as const, owner: "chat", id: "n1" },
    { type: "tool.open" as const, owner: "chat", tool: "canvas" as const, id: "c1" },
  ]) {
    const once = apply(doc, op);
    expect(apply(once, op)).toBe(once);
    doc = once;
  }
  expect(doc.tabs.map((t) => t.id)).toEqual(["n1", "c1"]);
});

it("never gives a tab again to a page whose tab was closed while the browser still names it", () => {
  // A page playing (YouTube) tells the browser's state many times a second: a sync can come
  // after the core closed the tab and before the browser closed the page.
  let doc = applyWorkspaceOp(restored(), { type: "browser.sync", scope: "chat", first: false, pages: [page("a", "https://one.test/"), page("b", "https://two.test/"), page("c", "https://three.test/")] });
  doc = applyWorkspaceOp(doc, { type: "tab.close", owner: "chat", tabId: "b" });
  doc = applyWorkspaceOp(doc, { type: "browser.sync", scope: "chat", first: false, pages: [page("a", "https://one.test/"), page("b", "https://two.test/?t=2"), page("c", "https://three.test/")] });
  expect(doc.tabs.map((t) => t.id)).toEqual(["a", "c"]);
  expect(workspacePanel(doc, "chat").active).not.toBe("b");
  // The page gone from the browser, it is forgotten: a page of that id again is a page again.
  doc = applyWorkspaceOp(doc, { type: "browser.sync", scope: "chat", first: false, pages: [page("a", "https://one.test/"), page("c", "https://three.test/")] });
  expect(doc.closedPages ?? []).toEqual([]);
});

// Delivery 3: a tab opened from a window elsewhere («Apri» a server of the chat) is published `quiet`:
// it joins its chat's strip and this Computer's own panel does not come forward for it; the same page
// without the mark comes forward as a new page always did.
it("a quiet page joins its chat's strip without bringing this Computer's panel forward", () => {
  // The chat's panel shows its terminal; the server's page comes.
  const before: WorkspaceDoc = { ...emptyWorkspace(), tabs: [{ id: "term", owner: "chat", type: "terminal", title: "Terminale" }], layouts: { chat: { open: true, view: "side", active: "term" } } };
  const quiet = applyWorkspaceOp(before, { type: "browser.sync", scope: "chat", first: false, pages: [{ ...page("z", "http://localhost:5173/"), quiet: true }] });
  expect(quiet.tabs.some((t) => t.browser?.tabId === "z" && t.owner === "chat")).toBe(true);
  expect(workspacePanel(quiet, "chat").active).toBe("term");
  const loud = applyWorkspaceOp(before, { type: "browser.sync", scope: "chat", first: false, pages: [page("z", "http://localhost:5173/")] });
  expect(workspacePanel(loud, "chat").active).toBe("z");
});
