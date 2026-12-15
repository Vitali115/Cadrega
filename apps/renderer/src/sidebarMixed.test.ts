import { describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import type { Conversation, Push } from "@cadrega/contracts";
// The arrangement's schema as the line had it before «Per dopo» (dc86d03db, never edited).
import { sidebarStateSchema as lineSchema } from "../../../packages/contracts/src/fixtures/sidebar-state-dc86d03db";
import { NotchDeriver } from "./notch/derive";
import { SidebarStore } from "./sidebarState";
import { laterCome, laterCount, laterGroups, sidebarStep, sidebarStop } from "./sidebarView";

const NOW = 10_000_000;
const chat = (id: string): Conversation => ({ id, title: id, cwd: "/tmp/p", provider: "codex", model: "m", state: "idle", runId: null, updatedAt: NOW - 1000 }) as Conversation;
/** A document exactly as the line's core sends it: no `later`, no `view.later`. */
const lineDocument = (patch: object = {}) => lineSchema.parse({ pinned: ["a"], view: { groupBy: "status" }, ...patch });

/** A page's client whose core is of the line before «Per dopo» (a paired Computer not updated). */
function lineCore(doc: object) {
  const pushes = new Set<(push: Push) => void>();
  const client = {
    transport: { clientId: "page" },
    request: async (r: { method: string }) => (r.method === "sidebar.get" ? { sidebar: doc, revision: 1 } : { revision: 2 }),
    pushes,
    error: new Cell<string | null>(null),
  } as never;
  return { client, push: (p: object) => pushes.forEach((fn) => fn(p as Push)) };
}

describe("a document from a core before «Per dopo» (mixed builds)", () => {
  it("is the line's own: no later, no view.later", () => {
    const doc = lineDocument();
    expect("later" in doc).toBe(false);
    expect("later" in doc.view).toBe(false);
  });

  it("read at the start: the page's arrangement has no chat saved, and every reading of «Per dopo» works on it", async () => {
    const core = lineCore(lineDocument());
    const store = new SidebarStore(core.client);
    await store.load();
    const state = store.state.get();
    expect(state.later).toEqual([]);
    expect(state.pinned).toEqual(["a"]);
    expect(state.view.groupBy).toBe("status");
    const chats = [chat("a"), chat("b")];
    expect(laterCount(chats, state, NOW)).toEqual({ saved: 0, due: 0, next: null });
    expect(laterGroups(chats, state, new Set(), {}, NOW)).toEqual([]);
    expect(laterCome(chats, state, NOW)).toEqual({ rows: [], next: null });
    expect(sidebarStop(state.view)).toBe("activity");
    expect(sidebarStep(state.view, 1)).toBe("later");
    // The island's feed, from the same document.
    const answer = new NotchDeriver().update({ now: NOW, front: "a", conversations: chats, approvals: [], usage: null, online: true, linked: true, reminders: laterCome(chats, state, NOW) });
    expect(answer.standing).toEqual([]);
  });

  it("pushed: the same, and what it says (a pin, the grouping) is kept", async () => {
    const core = lineCore(lineDocument());
    const store = new SidebarStore(core.client);
    await store.load();
    core.push({ type: "sidebar", sidebar: lineDocument({ pinned: ["a", "b"], view: { groupBy: "project" } }), revision: 5 });
    const state = store.state.get();
    expect(state.later).toEqual([]);
    expect(state.pinned).toEqual(["a", "b"]);
    expect(state.view.groupBy).toBe("project");
    expect(laterCount([chat("a")], state, NOW).saved).toBe(0);
  });
});
