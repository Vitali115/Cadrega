import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, type WorkspaceDoc } from "../../contracts/src/workspace-state";

/** Two chats: "tabs" with a files tab, "bare" with none. */
function two(): WorkspaceDoc {
  return {
    ...emptyWorkspace(),
    tabs: [{ id: "t", owner: "tabs", type: "files", title: "a" }],
    layouts: { tabs: { open: true, view: "side", active: "t" } },
  };
}

it("pins a chat's summary open for that chat alone, and closes it again", () => {
  const open = applyWorkspaceOp(two(), { type: "activity.set", owner: "tabs", open: true });
  expect(open.layouts.tabs?.activity).toBe(true);
  expect(open.layouts.bare?.activity).toBeUndefined();
  // The same choice twice changes nothing: the same document.
  expect(applyWorkspaceOp(open, { type: "activity.set", owner: "tabs", open: true })).toBe(open);
  const closed = applyWorkspaceOp(open, { type: "activity.set", owner: "tabs", open: false });
  expect(closed.layouts.tabs?.activity).toBeUndefined();
  expect(closed.layouts.tabs?.open).toBe(true);
});

it("keeps the summary of a chat without tabs, which the panels' tidying would drop", () => {
  const doc = applyWorkspaceOp(two(), { type: "activity.set", owner: "bare", open: true });
  expect(doc.layouts.bare).toEqual({ open: false, view: "side", active: null, activity: true });
  // Another chat's change tidies the layouts: the pinned summary stays.
  const later = applyWorkspaceOp(doc, { type: "tab.select", owner: "tabs", tabId: "t" });
  const after = applyWorkspaceOp(later, { type: "focus", owner: "tabs", at: 5 });
  expect(after.layouts.bare?.activity).toBe(true);
  // Closed again, the chat's empty layout goes.
  const closed = applyWorkspaceOp(after, { type: "activity.set", owner: "bare", open: false });
  const tidied = applyWorkspaceOp(closed, { type: "focus", owner: "tabs", at: 6 });
  expect(tidied.layouts.bare).toBeUndefined();
});

it("keeps the summary through the changes that write a chat's panel again", () => {
  let doc = applyWorkspaceOp(two(), { type: "activity.set", owner: "tabs", open: true });
  doc = applyWorkspaceOp(doc, { type: "tab.new", owner: "tabs", id: "n" });
  expect(doc.layouts.tabs?.activity).toBe(true);
  doc = applyWorkspaceOp(doc, { type: "tab.close", owner: "tabs", tabId: "n" });
  doc = applyWorkspaceOp(doc, { type: "focus", owner: "tabs", at: 9 });
  expect(doc.layouts.tabs?.activity).toBe(true);
  expect(doc.layouts.tabs?.used).toBe(9);
});
