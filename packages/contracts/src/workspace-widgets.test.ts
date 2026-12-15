import { expect, it } from "vitest";
import { workspaceFromSaved, workspaceStateSchema, workspaceToSaved, type WorkspaceDoc } from "./workspace-state";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

it("writes the Widget tab as a new tab the earlier builds read, and reads it back as the Widget tab", () => {
  const doc = workspaceFromSaved(workspaceStateSchema.parse({ tabs: [{ id: id(1), owner: "new", type: "media", title: "Media" }] }));
  const withWidgets: WorkspaceDoc = { ...doc, tabs: [...doc.tabs, { id: id(2), owner: "new", type: "widgets", title: "Widget" }] };
  const saved = workspaceToSaved(withWidgets);
  // What workspace.json holds: no kind the builds before it reject.
  expect(saved.tabs.map((t) => t.type)).toEqual(["media", "launcher"]);
  expect(saved.tabs[1]).toMatchObject({ type: "launcher", tool: "widgets" });
  const again = workspaceFromSaved(workspaceStateSchema.parse(JSON.parse(JSON.stringify(saved))));
  expect(again.tabs.find((t) => t.id === id(2))).toMatchObject({ type: "widgets", title: "Widget", owner: "new" });
  expect(again.tabs.find((t) => t.id === id(2))).not.toHaveProperty("tool");
});

it("skips a tab of a kind it does not know (a newer build's) instead of refusing the whole file", () => {
  const state = workspaceStateSchema.parse({
    tabs: [
      { id: id(1), owner: "new", type: "media", title: "Media" },
      { id: id(2), owner: "new", type: "hologram", title: "Futuro" },
      { id: id(3), owner: "new", type: "terminal", title: "Terminale" },
    ],
  });
  expect(state.tabs.map((t) => t.id)).toEqual([id(1), id(3)]);
});
