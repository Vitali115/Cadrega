import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, workspacePanel } from "../../contracts/src/workspace-state";

// A chat ("starter") whose agent started another ("kid", docs/orchestra.md) that drives two
// pages: they are tabs of the kid's own panel. A card of the starter's deck opens one of them
// in the starter's panel (`page.show` with `take`), and the starter stays the chat in front.
const STARTER = "11111111-1111-4111-8111-111111111111",
  KID = "22222222-2222-4222-8222-222222222222";
const page = (id: string, title = id) => ({ id, conversationId: KID, url: `https://${id}.test/`, title, controlled: true });
const P1 = "aaaaaaaa-0000-4000-8000-000000000001",
  P2 = "aaaaaaaa-0000-4000-8000-000000000002",
  P3 = "aaaaaaaa-0000-4000-8000-000000000003";
const owners = (doc: ReturnType<typeof emptyWorkspace>) => Object.fromEntries(doc.tabs.map((t) => [t.browser?.tabId, t.owner]));

it("gives a started chat's page to the starter's panel, and a later sync leaves it there", () => {
  let doc = applyWorkspaceOp(emptyWorkspace(), { type: "browser.sync", scope: STARTER, first: false, pages: [page(P1), page(P2)] });
  expect(owners(doc)).toEqual({ [P1]: KID, [P2]: KID });
  expect(workspacePanel(doc, STARTER).tabs).toEqual([]);

  // Without `take` a page of another panel is not this panel's to show.
  expect(applyWorkspaceOp(doc, { type: "page.show", owner: STARTER, pageId: P1 })).toBe(doc);

  doc = applyWorkspaceOp(doc, { type: "page.show", owner: STARTER, pageId: P1, take: true });
  const panel = workspacePanel(doc, STARTER);
  expect(panel.open).toBe(true);
  expect(panel.tabs.map((t) => t.browser?.tabId)).toEqual([P1]);
  expect(panel.tabs.find((t) => t.id === panel.active)?.browser?.tabId).toBe(P1);
  // Only that page moved: the kid's other page stays in its own panel.
  expect(owners(doc)).toEqual({ [P1]: STARTER, [P2]: KID });
  expect(panel.tabs[0]!.browser?.conversationId).toBe(KID);

  // The helper's next sync (the page's title changed, a new page of the kid came): the moved
  // tab stays in the starter's panel, the new page goes to the kid's, not the starter's.
  doc = applyWorkspaceOp(doc, { type: "browser.sync", scope: STARTER, first: false, pages: [page(P1, "renamed"), page(P2), page(P3)] });
  expect(owners(doc)).toEqual({ [P1]: STARTER, [P2]: KID, [P3]: KID });
  expect(workspacePanel(doc, STARTER).tabs.map((t) => [t.browser?.tabId, t.title])).toEqual([[P1, "renamed"]]);
  expect(workspacePanel(doc, STARTER).active).toBe(panel.active);
});

// A new chat's tabs browse under the browser's own home (`browser.own`), and a new chat is no chat
// yet: "new" (⌘N) and "new:<n>" (the Panoramica's +). A card of the native deck pressed over one
// (apps/shell/src/pip `pip_open_request`, windows.rs `page_show_target`) opens its page in that new
// chat's own panel (`page.show` with `take`), never in a chat named by the page's profile.
const HOME = "33333333-3333-4333-8333-333333333333";
it("shows a page of the browser's home in a new chat's panel, the Panoramica's new chat taking it from another", () => {
  const tab = (id: string, owner: string, pageId: string) => ({ id, type: "browser" as const, title: id, owner, browser: { conversationId: HOME, tabId: pageId, url: "https://example.com/" } });
  let doc: ReturnType<typeof emptyWorkspace> = { ...emptyWorkspace(), browserHome: HOME, tabs: [tab("t1", "new", P1), tab("t2", "new", P2)] };
  // Over "new", its own page: its panel opens on it.
  doc = applyWorkspaceOp(doc, { type: "page.show", owner: "new", pageId: P1, take: true });
  let panel = workspacePanel(doc, "new");
  expect(panel.open).toBe(true);
  expect(panel.tabs.find((t) => t.id === panel.active)?.browser?.tabId).toBe(P1);
  expect(owners(doc)).toEqual({ [P1]: "new", [P2]: "new" });
  // Over "new:2" (the Panoramica's +), the same card: the page is given to that new chat's panel.
  doc = applyWorkspaceOp(doc, { type: "page.show", owner: "new:2", pageId: P1, take: true });
  panel = workspacePanel(doc, "new:2");
  expect(panel.open).toBe(true);
  expect(panel.tabs.find((t) => t.id === panel.active)?.browser?.tabId).toBe(P1);
  expect(owners(doc)).toEqual({ [P1]: "new:2", [P2]: "new" });
  // Its profile stays the browser's home: no chat was named or made for it.
  expect(panel.tabs[0]!.browser?.conversationId).toBe(HOME);
  expect(doc.layouts[HOME]).toBeUndefined();
});
