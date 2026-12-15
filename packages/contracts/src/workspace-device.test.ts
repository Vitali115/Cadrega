import { expect, it } from "vitest";
import { z } from "zod";
import {
  WORKSPACE_TOOL_LABELS,
  workspaceFromSaved,
  workspaceStateSchema,
  workspaceTabSchema,
  workspaceToSaved,
  type WorkspaceDoc,
} from "./workspace-state";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

/** The tab as 5ca12623 (Widget, no Dispositivo) parses it: `tool` takes "widgets" alone. */
const widgetBuildTab = workspaceTabSchema.omit({ device: true }).extend({
  type: z.enum(["launcher", "canvas", "browser", "agents", "media", "widgets", "terminal", "review", "files", "chat", "page", "app"]),
  tool: z.literal("widgets").optional(),
});

it("writes the Dispositivo tab as a new tab the earlier builds read, and reads it back as Dispositivo", () => {
  const doc = workspaceFromSaved(workspaceStateSchema.parse({ tabs: [{ id: id(1), owner: "new", type: "media", title: "Media" }] }));
  const withDevice: WorkspaceDoc = {
    ...doc,
    tabs: [...doc.tabs, { id: id(2), owner: "c", type: "device", title: "Dispositivo", pinned: true }],
  };
  const saved = workspaceToSaved(withDevice);
  // What workspace.json holds: no kind, and no `tool`, that the builds before it reject.
  expect(saved.tabs.map((t) => t.type)).toEqual(["media", "launcher"]);
  expect(saved.tabs[1]).toMatchObject({ type: "launcher", device: true });
  expect(saved.tabs[1]).not.toHaveProperty("tool");
  const bytes = JSON.parse(JSON.stringify(saved));
  // 5ca12623 reads the file whole: the key it does not know is dropped, a new tab in its place.
  const older = z.array(widgetBuildTab).safeParse(bytes.tabs);
  expect(older.success).toBe(true);
  expect(older.data?.[1]).not.toHaveProperty("device");
  // This build reads it back as the Dispositivo tab, with its owner and pin.
  const again = workspaceFromSaved(workspaceStateSchema.parse(bytes));
  const tab = again.tabs.find((t) => t.id === id(2));
  expect(tab).toMatchObject({ type: "device", title: WORKSPACE_TOOL_LABELS.device, owner: "c", pinned: true });
  expect(tab).not.toHaveProperty("device");
  expect(tab).not.toHaveProperty("tool");
});

it("reads `tool: \"device\"` as Dispositivo too, and a tool it does not know (a newer build's) as a new tab", () => {
  const doc = workspaceFromSaved(
    workspaceStateSchema.parse({
      tabs: [
        { id: id(1), owner: "new", type: "launcher", tool: "device", title: "x" },
        { id: id(2), owner: "new", type: "launcher", tool: "hologram", title: "Futuro" },
        { id: id(3), owner: "new", type: "launcher", tool: "widgets", title: "x" },
      ],
    }),
  );
  expect(doc.tabs.map((t) => t.type)).toEqual(["device", "browser", "widgets"]);
  expect(doc.tabs[1]).not.toHaveProperty("tool");
  expect(doc.tabs[1]!.title).toBe("Nuova scheda");
});

it("the label and the kind are one: the tab parses with its own type", () => {
  expect(WORKSPACE_TOOL_LABELS.device).toBe("Dispositivo");
  expect(workspaceTabSchema.parse({ id: id(9), owner: "new", type: "device", title: "Dispositivo" }).type).toBe("device");
});
