import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, type WorkspaceDoc } from "../../contracts/src/workspace-state";

// From Astra's review (outputs/review-post-porting-666115e1/model-review.ts): a tab closed
// before any sync named its page has that page under its own id, and a late sync must not
// give it a tab again.
it("never gives a tab again to the page of a tab closed before its first sync", () => {
  let doc: WorkspaceDoc = {
    ...emptyWorkspace(),
    tabs: [{ id: "b", owner: "chat", type: "browser" as const, title: "B", browser: { conversationId: "chat", url: "https://example.test/" } }],
    layouts: { chat: { open: true, view: "full" as const, active: "b" } },
  };
  doc = applyWorkspaceOp(doc, { type: "tab.close", owner: "chat", tabId: "b" });
  doc = applyWorkspaceOp(doc, { type: "browser.sync", scope: "chat", first: false, pages: [{ id: "b", conversationId: "chat", url: "https://example.test/", title: "B" }] });
  expect(doc.tabs).toEqual([]);
});
