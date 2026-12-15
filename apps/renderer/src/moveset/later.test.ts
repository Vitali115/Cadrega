import { afterEach, describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { sidebarStore } from "../sidebarState";
import { movesetOrder } from "./activity";

const NOW = 10_000_000;
const chat = (id: string, patch: Partial<Conversation> = {}) => ({ id, title: id, cwd: "/tmp/p", provider: "codex", model: "m", state: "idle", runId: null, updatedAt: NOW - 1000, ...patch }) as Conversation;
/** A page's client whose core holds `view` and answers ops. */
function page(view: object) {
  const client = {
    transport: { clientId: "page" },
    request: async (r: { method: string }) => (r.method === "sidebar.get" ? { sidebar: { view, later: [{ id: "old", at: NOW - 5000 }] }, revision: 1 } : { revision: 2 }),
    pushes: new Set(),
    error: new Cell<string | null>(null),
    approvals: new Cell([]),
  } as never;
  return client;
}
/** The sidebar's rows as the page draws them now, in their order. */
function drawn(ids: string[]) {
  (globalThis as { document?: unknown }).document = {
    querySelectorAll: () => ids.map((id) => ({ dataset: { chat: id }, offsetParent: {} })),
  };
}
afterEach(() => void delete (globalThis as { document?: unknown }).document);

// Two chats at work (A, B) and one ended unread (C): Activity draws them C, B, A as the person
// arranged it; «Per dopo» draws its own rows: an old chat saved and A.
const chats = [chat("A", { state: "running", runId: "r-A" }), chat("B", { state: "running", runId: "r-B" }), chat("C", { turnEndedAt: NOW - 100, outcome: 1, seen: 0 }), chat("old")];

describe("the moveset under «Per dopo» walks what it walked before (decision 12)", () => {
  it("over Activity: not «Per dopo»'s rows, the active chats as from Projects", async () => {
    const shownActivity = page({ groupBy: "status" });
    await sidebarStore(shownActivity).load();
    drawn(["C", "B", "A"]);
    const activity = movesetOrder(shownActivity, chats, "C");
    // Activity itself: its rows as drawn.
    expect(activity).toEqual(["C", "B", "A"]);

    const overActivity = page({ groupBy: "status", later: true });
    await sidebarStore(overActivity).load();
    drawn(["old", "A"]);
    const fromProjects = page({ groupBy: "project" });
    await sidebarStore(fromProjects).load();
    expect(movesetOrder(overActivity, chats, "A")).toEqual(movesetOrder(fromProjects, chats, "A"));
    expect(movesetOrder(overActivity, chats, "A")).not.toContain("old");
  });

  it("over Projects: as Projects", async () => {
    const overProjects = page({ groupBy: "project", later: true });
    await sidebarStore(overProjects).load();
    drawn(["old", "A"]);
    const projects = page({ groupBy: "project" });
    await sidebarStore(projects).load();
    expect(movesetOrder(overProjects, chats, "B")).toEqual(movesetOrder(projects, chats, "B"));
  });
});
