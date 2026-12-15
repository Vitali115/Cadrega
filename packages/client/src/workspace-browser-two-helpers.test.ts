import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, type WorkspaceDoc } from "../../contracts/src/workspace-state";

/**
 * `browser.sync` is one browser's word on ALL the pages there are: the tabs whose page it does not
 * name go, and each page it names without a tab gets one (workspace-state.ts `syncBrowser`). On
 * 2026-11-21 there were two publishers for one core: the Mac mini's own helper, and the helper of
 * the window the MacBook had open on the mini, which published the MacBook's pages to the mini's
 * core (apps/desktop/shell-host.ts did not ask whose core it was). The document was left with two
 * tabs of one id, and the window closed and opened a page twice a frame.
 *
 * These tests say what the reducer does, AS IT IS: it is not changed here. What holds beside it:
 * - the helper of a window on another Computer publishes nothing (browser-sync-computer.test.ts);
 * - the native shell decides a tab's surface from one row an id (apps/shell/src/shell.rs
 *   `surface_row`), and its test (`tab_tests`) uses the very document made here.
 * Two tabs of one id need no second publisher (GPT-6.2 Astra's reading, the third test), and one
 * `tab.close` takes both: known, and left to the work on the browser tabs' identity
 * (docs/connect.md, «Non ancora»). When the reducer is changed, the KNOWN tests turn around.
 */
const CHAT = "chat";
const GOOGLE = "00000000-0000-4000-8000-000000000002";
const TAB = "00000000-0000-4000-8000-000000000004";
const page = (id: string, url: string) => ({ id, conversationId: CHAT, url, title: url });
const start = (): WorkspaceDoc => ({ ...emptyWorkspace(), layouts: { [CHAT]: { open: true, view: "side", active: null } } });
const sync = (doc: WorkspaceDoc, pages: ReturnType<typeof page>[], first = false) => applyWorkspaceOp(doc, { type: "browser.sync", scope: CHAT, first, pages });

it("KNOWN: two helpers publishing to one core leave two tabs of one id", () => {
  // The mini's agent opens Google: its helper publishes the page, which gets a tab.
  let doc = sync(start(), [page(GOOGLE, "https://www.google.com/")], true);
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId])).toEqual([[GOOGLE, GOOGLE]]);
  // The window on the mini opens on the MacBook: its helper publishes the MacBook's pages (none).
  // Every tab of the mini whose page the MacBook's browser does not hold is gone.
  doc = sync(doc, [], true);
  expect(doc.tabs).toEqual([]);
  // A new tab, and an address typed in its row: its page opens under the tab's own id.
  doc = applyWorkspaceOp(doc, { type: "tab.new", owner: CHAT, id: TAB });
  // The mini's helper says its pages again, as it does whenever they change: Google, which lost
  // its tab, takes the empty one; then the tab's own page finds no tab without a page, and a
  // second tab is made under its id.
  doc = sync(doc, [page(GOOGLE, "https://www.google.com/"), page(TAB, "https://typed.test/")]);
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId, t.browser?.url])).toEqual([
    [TAB, GOOGLE, "https://www.google.com/"],
    [TAB, TAB, "https://typed.test/"],
  ]);
});

it("the other helper's word takes away every tab whose page it does not hold, and gives its own pages tabs", () => {
  let doc = sync(start(), [page(GOOGLE, "https://www.google.com/")], true);
  const other = "00000000-0000-4000-8000-000000000009";
  doc = sync(doc, [page(other, "https://only-on-the-other-mac.test/")], true);
  expect(doc.tabs.map((t) => t.browser?.tabId)).toEqual([other]);
  // And back, at each change of either's pages: neither document lasts.
  doc = sync(doc, [page(GOOGLE, "https://www.google.com/")]);
  expect(doc.tabs.map((t) => t.browser?.tabId)).toEqual([GOOGLE]);
});

it("KNOWN: one publisher is enough: a sync that comes while a tab's own page is opening leaves two tabs of its id, and one close takes both", () => {
  // A new tab, and an address typed in its row: its page is opening under the tab's own id.
  let doc = applyWorkspaceOp(start(), { type: "tab.new", owner: CHAT, id: TAB });
  // An agent opens Google meanwhile, and the browser says its pages before the tab's own is one
  // of them: Google takes the tab, empty as far as the document knows.
  doc = sync(doc, [page(GOOGLE, "https://www.google.com/")], true);
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId])).toEqual([[TAB, GOOGLE]]);
  // Then the tab's own page: no tab without a page is left for it, and a second tab is made
  // under its id.
  doc = sync(doc, [page(GOOGLE, "https://www.google.com/"), page(TAB, "https://typed.test/")]);
  expect(doc.tabs.map((t) => [t.id, t.browser?.tabId])).toEqual([
    [TAB, GOOGLE],
    [TAB, TAB],
  ]);
  // One close takes both tabs, and names one page as closed: the other is left with none.
  const closed = applyWorkspaceOp(doc, { type: "tab.close", owner: CHAT, tabId: TAB });
  expect(closed.tabs).toEqual([]);
  expect(closed.closedPages).toEqual([GOOGLE]);
});

it("KNOWN: one Computer, one window: a new tab that becomes a tool while its page is opening gets a second tab of its id", () => {
  // GPT-6.2 Astra's reading of 71982a73, on the reducer as it is. A new tab, and an address
  // given in its row: the shell opens its page under the tab's own id.
  let doc = applyWorkspaceOp(start(), { type: "tab.new", owner: CHAT, id: TAB });
  // Before the browser says that page, a tool is opened in the tab's place: the row changes its
  // type where it is and keeps its id (`openTool`).
  doc = applyWorkspaceOp(doc, { type: "tool.open", owner: CHAT, tool: "terminal", id: "00000000-0000-4000-8000-000000000009", tabId: TAB });
  expect(doc.tabs.map((t) => [t.id, t.type])).toEqual([[TAB, "terminal"]]);
  // Then the browser says its pages: the tab of that id is no browser tab any more, and no
  // empty one is left, so a second row is made under the page's id, which is the tab's.
  doc = sync(doc, [page(TAB, "https://typed.test/")], true);
  expect(doc.tabs.map((t) => [t.id, t.type, t.browser?.tabId])).toEqual([
    [TAB, "terminal", undefined],
    [TAB, "browser", TAB],
  ]);
});
