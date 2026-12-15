import { expect, it } from "vitest";
import { z } from "zod";
import {
  WORKSPACE_TOOL_LABELS,
  applyWorkspaceOp,
  workspaceFromSaved,
  workspaceStateSchema,
  workspaceTabSchema,
  workspaceToSaved,
  type WorkspaceDoc,
} from "./workspace-state";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

/** The tab as ad4e9b7fa (Dispositivo, no Artefatti) parses it: its kinds, `tool` any word, `device` its own key. */
const deviceBuildTab = workspaceTabSchema.omit({ artifacts: true }).extend({
  type: z.enum(["launcher", "canvas", "browser", "agents", "media", "widgets", "device", "terminal", "review", "files", "chat", "page", "app"]),
});
/** The tab as 5ca12623 (Widget alone) parses it: `tool` takes "widgets" alone. */
const widgetBuildTab = workspaceTabSchema.omit({ device: true, artifacts: true }).extend({
  type: z.enum(["launcher", "canvas", "browser", "agents", "media", "widgets", "terminal", "review", "files", "chat", "page", "app"]),
  tool: z.literal("widgets").optional(),
});

it("writes the Artefatti tab as a new tab the earlier builds read, and reads it back as Artefatti", () => {
  const doc = workspaceFromSaved(workspaceStateSchema.parse({ tabs: [{ id: id(1), owner: "new", type: "media", title: "Media" }] }));
  const withArtifacts: WorkspaceDoc = {
    ...doc,
    tabs: [...doc.tabs, { id: id(2), owner: "c", type: "artifacts", title: "Artefatti", pinned: true }],
  };
  const saved = workspaceToSaved(withArtifacts);
  expect(saved.tabs.map((t) => t.type)).toEqual(["media", "launcher"]);
  expect(saved.tabs[1]).toMatchObject({ type: "launcher", artifacts: true });
  expect(saved.tabs[1]).not.toHaveProperty("tool");
  const bytes = JSON.parse(JSON.stringify(saved));
  // The builds before it read the file whole: the key they do not know is dropped, a new tab in its place.
  for (const older of [deviceBuildTab, widgetBuildTab]) {
    const read = z.array(older).safeParse(bytes.tabs);
    expect(read.success).toBe(true);
    expect(read.data?.[1]).not.toHaveProperty("artifacts");
  }
  // This build reads it back as the Artefatti tab, with its owner and pin, and no marker.
  const again = workspaceFromSaved(workspaceStateSchema.parse(bytes));
  const tab = again.tabs.find((t) => t.id === id(2));
  expect(tab).toMatchObject({ type: "artifacts", title: WORKSPACE_TOOL_LABELS.artifacts, owner: "c", pinned: true });
  expect(tab).not.toHaveProperty("artifacts");
  expect(tab).not.toHaveProperty("tool");
});

it("reads `tool: \"artifacts\"` as Artefatti too, and keeps Dispositivo and Widget as they were", () => {
  const doc = workspaceFromSaved(
    workspaceStateSchema.parse({
      tabs: [
        { id: id(1), owner: "new", type: "launcher", tool: "artifacts", title: "x" },
        { id: id(2), owner: "new", type: "launcher", device: true, title: "x" },
        { id: id(3), owner: "new", type: "launcher", tool: "widgets", title: "x" },
        { id: id(4), owner: "new", type: "launcher", tool: "hologram", title: "Futuro" },
      ],
    }),
  );
  expect(doc.tabs.map((t) => t.type)).toEqual(["artifacts", "device", "widgets", "browser"]);
});

it("the label and the kind are one, and the panel opens it as a tool", () => {
  expect(WORKSPACE_TOOL_LABELS.artifacts).toBe("Artefatti");
  expect(workspaceTabSchema.parse({ id: id(9), owner: "new", type: "artifacts", title: "Artefatti" }).type).toBe("artifacts");
  const opened = applyWorkspaceOp(workspaceFromSaved(null), { type: "tool.open", owner: "c", tool: "artifacts", id: id(5) });
  expect(opened.tabs.find((t) => t.id === id(5))).toMatchObject({ type: "artifacts", owner: "c", title: "Artefatti" });
});
