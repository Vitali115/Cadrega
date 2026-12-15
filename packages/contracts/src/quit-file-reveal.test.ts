import { expect, it } from "vitest";
import { applyWorkspaceOp, workspaceFromSaved, workspacePanel, workspaceStateSchema } from "./workspace-state";

it("opens the reported File tab and transfers only an ownerless draft tab", () => {
  const reported = "00000000-0000-4000-8000-000000000001";
  const sibling = "00000000-0000-4000-8000-000000000002";
  for (const owner of [undefined, "new:2", "local"]) {
    const doc = workspaceFromSaved(workspaceStateSchema.parse({ tabs: [
      { id: reported, owner, type: "files", file: { cwd: "/fixture", path: "draft" }, title: "Draft" },
      { id: sibling, owner, type: "files", title: "Sibling" },
    ] }));
    // Old saved File tabs with no owner are normalized into the new-chat panel.
    const original = owner ?? "new";
    expect(doc.tabs[0]?.owner).toBe(original);
    const target = original === "local" ? original : "recent";
    const shown = applyWorkspaceOp(doc, { type: "tab.show", tabId: reported, owner: target,
      view: "full", ...(target !== original ? { takeDraftFile: true } : {}) });
    expect(workspacePanel(shown, target)).toMatchObject({ open: true, active: reported, view: "full" });
    expect(shown.tabs.find(t => t.id === reported)).toEqual({ ...doc.tabs[0], owner: target });
    expect(shown.tabs.find(t => t.id === sibling)).toEqual(doc.tabs[1]);
    expect(shown.tabs).toHaveLength(2);
    // A different conversation cannot take a real owner's tab with a stale report.
    expect(applyWorkspaceOp(shown, { type: "tab.show", tabId: reported, owner: "other",
      view: "side", takeDraftFile: true })).toBe(shown);
  }
});
