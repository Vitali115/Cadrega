import { describe, expect, it } from "vitest";
import { NO_PRESENCE, agentOn, presenceAfter, type AgentPresence, type PresenceEvent } from "./presence";

const free = { mode: "agent" } as const;
const through = (...events: PresenceEvent[]) => events.reduce<AgentPresence>(presenceAfter, NO_PRESENCE);
/** The pages, among these, that show the agent's mark. */
const marked = (presence: AgentPresence, pages = ["A", "B", "C"], hold: Record<string, "agent" | "held" | "taken"> = {}) =>
  pages.filter((p) => agentOn(p, presence, { mode: hold[p] ?? "agent" }));

describe("the agent's mark in the tab bar", () => {
  it("is on no page before the agent acts on one, even while its turn holds the chat's pages", () => {
    expect(marked(NO_PRESENCE)).toEqual([]);
    expect(agentOn("A", undefined, free)).toBe(false);
  });

  it("is only on the page the agent acts on, and moves with it", () => {
    expect(marked(through({ type: "acted", page: "A" }))).toEqual(["A"]);
    expect(marked(through({ type: "acted", page: "A" }, { type: "acted", page: "B" }))).toEqual(["B"]);
  });

  it("stays on the last page while the agent thinks, and goes when it starts another tool", () => {
    const thinking = through({ type: "acted", page: "B" });
    expect(marked(thinking)).toEqual(["B"]);
    const other = presenceAfter(thinking, { type: "tool" });
    expect(marked(other)).toEqual([]);
    // Browsing again brings it back, on the page it acts on.
    expect(marked(presenceAfter(other, { type: "acted", page: "C" }))).toEqual(["C"]);
  });

  it("goes when the turn ends, and nothing of a turn that ended brings it back", () => {
    const ended = through({ type: "acted", page: "A" }, { type: "ended" });
    expect(marked(ended)).toEqual([]);
    expect(marked(presenceAfter(ended, { type: "acted", page: "A" }))).toEqual([]);
  });

  it("goes while the person holds or takes the page, and comes back when it is handed back", () => {
    const on = through({ type: "acted", page: "A" });
    expect(marked(on, ["A"], { A: "held" })).toEqual([]);
    expect(marked(on, ["A"], { A: "taken" })).toEqual([]);
    expect(marked(on, ["A"], { A: "agent" })).toEqual(["A"]);
  });
});
