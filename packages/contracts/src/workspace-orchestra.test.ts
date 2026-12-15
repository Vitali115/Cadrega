import { expect, it } from "vitest";
import { applyWorkspaceOp, emptyWorkspace, workspacePanel, type WorkspaceOp } from "./workspace-state";

it("keeps the list, each execution and the child chat addressable across view switches", () => {
  const owner = "parent";
  const show = (executionId: string | null, id: string): WorkspaceOp => ({ type: "agents.show", owner, executionId, id });
  let doc = emptyWorkspace();
  const apply = (...ops: WorkspaceOp[]) => {
    doc = ops.reduce(applyWorkspaceOp, doc);
    return workspacePanel(doc, owner);
  };
  const ids = ["list", "one", "two", "chat"];
  const tabs = apply(
    show(null, "list"), show("exec-1", "one"), show("exec-2", "two"),
    { type: "chat.open", owner, conversationId: "child", title: "Test", id: "chat" },
    { type: "view.set", owner, view: "full", id: "unused" },
  );
  expect(tabs.tabs.map(t => t.id)).toEqual(ids);
  expect(apply(show(null, "again"))).toMatchObject({ active: "list", view: "full" });
  const back = apply(show("exec-1", "again"));
  expect(back.active).toBe("one");
  expect(back.tabs.map(t => t.id)).toEqual(ids);
  expect(back.tabs.map(t => t.agents?.executionId ?? null)).toEqual([null, "exec-1", "exec-2", null]);
  expect(apply({ type: "tab.new", owner, id: "new" }).tabs.at(-1)).toMatchObject({ id: "new", virgin: true });
  apply({ type: "agents.show", owner: "other", executionId: "exec-1", id: "other-tab" });
  expect(workspacePanel(doc, "other").tabs.map(t => t.id)).toEqual(["other-tab"]);
});
