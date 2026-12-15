import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutionSummary } from "@cadrega/contracts";
import lanes from "../../../packages/contracts/src/fixtures/computer-agents/lanes.json";

/**
 * The Subagenti page of a chat of another Computer, as ONE page drawing every Subagenti tab its
 * chat has in this window (the list's, and one per subagent): which lane it shows as the shell
 * says it and holds it, which lanes it keeps as they were left so that going from one tab to
 * another reads nothing again, and what it shows before its chat's list is read (no word that
 * would be taken back a moment later).
 */
const page = vi.hoisted(() => ({ sent: [] as unknown[], refs: [] as { current: unknown }[], n: 0 }));
// A hook's refs kept from one draw to the next, as a mounted page keeps them (`draw`).
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (initial: unknown) => (page.refs[page.n++] ??= { current: initial }),
  useContext: () => null,
}));
vi.mock("./ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get(), Icon: () => null }));
vi.mock("./surfaces/bridge", () => ({ shell: { request: async (r: unknown) => void page.sent.push(r) } }));

const { surfaceContext } = await import("./surfaces/context");
const { panelSaid } = await import("./remoteWindow");
const { useComputerLane, heldLane, keptLanes, laneView, opensAsProcess, startedUnder, KEPT_LANES } = await import("./agentsWindow");

/** The page drawn again: the same refs, in the same order. */
function draw<T>(hook: () => T): T {
  page.n = 0;
  return hook();
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const shown = (exposure: number, executionId: string | null) =>
  surfaceContext.set({ remotePanel: { owner: "m1", exposure, executionId } } as never);
const unshown = () => surfaceContext.set({ visible: false, remotePanel: null } as never);

beforeEach(() => {
  page.sent.length = 0;
  page.refs.length = 0;
  panelSaid.set(null);
});
afterEach(() => surfaceContext.set({}));

describe("the lane the one Subagenti page shows", () => {
  it("is the one its panel says, each time the shell says another (another tab in front)", () => {
    for (const [exposure, lane] of [[3, "e1"], [4, "e2"], [5, "c1@e9"], [6, null], [7, "e1"]] as const) {
      shown(exposure, lane);
      expect(draw(useComputerLane).selected).toBe(lane);
    }
  });

  it("is held while the page is shown for no panel: the Panoramica or a layer passing over it changes no lane", () => {
    shown(3, "e1");
    expect(draw(useComputerLane).selected).toBe("e1");
    unshown();
    expect(draw(useComputerLane).selected).toBe("e1");
    surfaceContext.set({} as never);
    expect(draw(useComputerLane).selected).toBe("e1");
    // Back, on the lane it was told then: the same, or another tab's.
    shown(4, "e1");
    expect(draw(useComputerLane).selected).toBe("e1");
    unshown();
    shown(5, "e2");
    expect(draw(useComputerLane).selected).toBe("e2");
    // The list said by a panel is the list: only the absence of a panel holds.
    shown(6, null);
    expect(draw(useComputerLane).selected).toBeNull();
    unshown();
    expect(draw(useComputerLane).selected).toBeNull();
  });

  it("held, it can ask nothing: a press on a page shown for no panel is not sent", async () => {
    shown(3, "e1");
    draw(useComputerLane);
    unshown();
    const lane = draw(useComputerLane);
    lane.open("e2");
    lane.back();
    await settle();
    expect(page.sent).toEqual([]);
    // Shown again, a row asks for its own tab and «back» for the list's, with the panel as drawn.
    shown(4, "e1");
    const again = draw(useComputerLane);
    again.open("e2");
    again.back();
    await settle();
    expect(page.sent).toEqual([
      { action: "remote.panel", owner: "m1", exposure: 4, op: "agents", executionId: "e2" },
      { action: "remote.panel", owner: "m1", exposure: 4, op: "agents", executionId: null },
    ]);
  });

  it("knows whose page it is from its panel, and holds that too while it is shown for none", () => {
    expect(draw(useComputerLane).owner).toBeNull();
    shown(3, "c1@e9");
    expect(draw(useComputerLane).owner).toBe("m1");
    unshown();
    expect(draw(useComputerLane)).toMatchObject({ owner: "m1", selected: "c1@e9" });
  });

  it("a page never shown for a panel is on its list", () => {
    expect(draw(useComputerLane).selected).toBeNull();
    expect(heldLane(null, null)).toBeNull();
    expect(heldLane(null, "e1")).toBe("e1");
    expect(heldLane({ owner: "m1", exposure: 1, executionId: null }, "e1")).toBeNull();
    expect(heldLane({ owner: "m1", exposure: 1, executionId: "e2" }, "e1")).toBe("e2");
  });
});

describe("the lanes the page keeps as they were left", () => {
  it("three subagents' tabs gone through in turn are three lanes kept: none is let go, so none is read again", () => {
    let kept: readonly string[] = [];
    const seen: string[][] = [];
    for (const lane of ["e1", "e2", "e3", "e1", "e2", "e3", "e2"]) {
      kept = keptLanes(kept, lane);
      seen.push([...kept].sort());
    }
    // From the third on, every one of them is kept at every change.
    expect(seen.slice(2)).toEqual(Array(5).fill(["e1", "e2", "e3"]));
    expect(kept).toEqual(["e2", "e3", "e1"]);
  });

  it("the list is no lane: showing it (its tab, or «back») keeps them all, and so does being shown for no panel", () => {
    const kept = keptLanes(keptLanes([], "e1"), "e2");
    expect(keptLanes(kept, null)).toBe(kept);
    expect(keptLanes(keptLanes(kept, null), "e1")).toEqual(["e1", "e2"]);
  });

  it("nothing changes while the lane in front stays: the same list, so the page draws nothing again for it", () => {
    const kept = keptLanes([], "e1");
    expect(keptLanes(kept, "e1")).toBe(kept);
    expect(keptLanes([], null)).toEqual([]);
  });

  it("is bounded: past the limit the lane shown longest ago is let go, and only that one", () => {
    expect(KEPT_LANES).toBeGreaterThanOrEqual(3);
    let kept: readonly string[] = [];
    const lanes = Array.from({ length: KEPT_LANES + 3 }, (_, i) => `e${i}`);
    for (const lane of lanes) {
      kept = keptLanes(kept, lane);
      expect(kept.length).toBeLessThanOrEqual(KEPT_LANES);
      expect(kept[0]).toBe(lane);
    }
    expect(kept).toEqual(lanes.slice(-KEPT_LANES).reverse());
    // One shown again comes to the front and stays; no lane is kept twice.
    kept = keptLanes(kept, lanes.at(-2)!);
    expect(kept).toEqual([lanes.at(-2), lanes.at(-1), ...lanes.slice(-KEPT_LANES, -2).reverse()]);
    expect(new Set(kept).size).toBe(kept.length);
    expect(keptLanes(["a", "b", "c"], "d", 2)).toEqual(["d", "a"]);
    expect(keptLanes(["a"], "b", 0)).toEqual(["b"]);
  });
});

const execution = (over: Partial<ExecutionSummary>): ExecutionSummary =>
  ({ id: "e1", conversationId: "m1", kind: "agent", status: "running", activations: [{ id: "a1" }], items: 1, ...over }) as ExecutionSummary;

describe("what a Subagenti tab shows for its lane", () => {
  const view = (over: Partial<Parameters<typeof laneView>[0]>) =>
    laneView({ selected: "e1", nested: false, execution: undefined, listed: true, remote: true, ...over });

  it("before its chat's list is read: the lane's frame and no word, neither the list nor «gone»", () => {
    expect(view({ listed: false })).toBe("wait");
    expect(view({ listed: false, remote: false })).toBe("wait");
    // The list read, the lane it holds; one it does not hold is the list.
    expect(view({ execution: execution({}) })).toBe("lane");
    expect(view({ execution: undefined })).toBe("list");
  });

  it("no lane is the list, read or not (the list itself says nothing of «none» before it is read)", () => {
    expect(view({ selected: null })).toBe("list");
    expect(view({ selected: null, listed: false })).toBe("list");
  });

  it("a subagent of a chat its mother started is that chat's lane, whatever this chat's list holds", () => {
    expect(view({ selected: "c1@e9", nested: true })).toBe("nested");
    expect(view({ selected: "c1@e9", nested: true, listed: false })).toBe("nested");
  });

  it("a chat its agent started opens beside its mother, never here", () => {
    expect(view({ execution: execution({ chat: { id: "c1" } as never }) })).toBe("list");
  });

  it("a background process opens on this Mac and is read there on another Computer; a workflow whose agents ran inside it keeps its lane", () => {
    const process = execution({ kind: "background-command" as never, items: 0 });
    expect(view({ execution: process, remote: false })).toBe("process");
    expect(view({ execution: process, remote: true })).toBe("list");
    const workflow = execution({ kind: "agent", taskType: "local_workflow", items: 3 } as never);
    expect(view({ execution: workflow, remote: true })).toBe("lane");
    expect(view({ execution: workflow, remote: false })).toBe("lane");
    // The same workflow with no agent's record inside it is a process like the others.
    expect(view({ execution: { ...workflow, items: 0 }, remote: false })).toBe("process");
    expect(view({ execution: { ...workflow, items: 0 }, remote: true })).toBe("list");
  });
});

describe("a lane of a chat the mother started is hers only while that chat still is", () => {
  const chats = [
    { id: "m1" },
    { id: "c1", orchestra: { parent: "m1" } },
    { id: "g1", orchestra: { parent: "c1" } },
    { id: "other" },
    { id: "theirs", orchestra: { parent: "other" } },
  ];
  /** «Scollega» on `id`: its link is gone, as the core publishes it. */
  const letGo = (id: string) => chats.map((chat) => (chat.id === id ? { id } : chat));

  it("at any depth, as the chats' links say now; a chat let go takes what it started with it", () => {
    expect(startedUnder(chats, "m1", "c1")).toBe("under");
    expect(startedUnder(chats, "m1", "g1")).toBe("under");
    expect(startedUnder(letGo("c1"), "m1", "c1")).toBe("not");
    expect(startedUnder(letGo("c1"), "m1", "g1")).toBe("not");
    // The grandchild let go alone: the child is still hers.
    expect(startedUnder(letGo("g1"), "m1", "c1")).toBe("under");
    expect(startedUnder(letGo("g1"), "m1", "g1")).toBe("not");
  });

  it("never another tree's chat, an unknown one, the mother herself, or through a link that loops", () => {
    for (const child of ["theirs", "other", "nobody", "m1", ""]) expect(startedUnder(chats, "m1", child), child).toBe("not");
    const loop = [{ id: "m1" }, { id: "a", orchestra: { parent: "b" } }, { id: "b", orchestra: { parent: "a" } }];
    expect(startedUnder(loop, "m1", "a")).toBe("not");
    expect(startedUnder([{ id: "c1", orchestra: null }], "m1", "c1")).toBe("not");
  });

  it("is not known before the chats are read or before a panel has said whose page this is: nothing is followed on a guess", () => {
    expect(startedUnder(null, "m1", "c1")).toBe("unknown");
    expect(startedUnder(chats, null, "c1")).toBe("unknown");
    // No chat read is a list read with none: known, and not hers.
    expect(startedUnder([], "m1", "c1")).toBe("not");
  });

  const view = (under: "under" | "not" | "unknown" | undefined) =>
    laneView({ selected: "c1@e9", nested: true, execution: undefined, listed: true, remote: true, under });

  it("in front: her child's lane; let go, the list; not known yet, the lane's frame with no word and no connection", () => {
    expect(view("under")).toBe("nested");
    expect(view("not")).toBe("list");
    expect(view("unknown")).toBe("wait");
    // A Subagenti tab of this Mac's workspace asks nothing of the kind.
    expect(view(undefined)).toBe("nested");
    // Only a nested lane is asked.
    expect(laneView({ selected: "e1", nested: false, execution: execution({}), listed: true, remote: true, under: "not" })).toBe("lane");
  });

  it("kept out of sight and let go: the lane is let go at once, the others stay as they were", () => {
    const hers = (links: typeof chats) => (id: string) => {
      const at = id.indexOf("@");
      return at < 0 || startedUnder(links, "m1", id.slice(0, at)) !== "not";
    };
    let kept: readonly string[] = [];
    for (const lane of ["c1@e9", "e1", "g1@e2", "e2"]) kept = keptLanes(kept, lane, KEPT_LANES, hers(chats));
    expect(kept).toEqual(["e2", "g1@e2", "e1", "c1@e9"]);
    // Nothing let go: the same list, whatever is in front (nothing is drawn again for it).
    expect(keptLanes(kept, "e2", KEPT_LANES, hers(chats))).toBe(kept);
    expect(keptLanes(kept, null, KEPT_LANES, hers(chats))).toBe(kept);
    // The child let go while another lane is in front, or the list, or no panel at all: both of its lanes go.
    for (const front of ["e2", null]) expect(keptLanes(kept, front, KEPT_LANES, hers(letGo("c1")))).toEqual(["e2", "e1"]);
    // Let go while its own lane is in front: it is not kept either (the page shows its list).
    expect(keptLanes(kept, "c1@e9", KEPT_LANES, hers(letGo("c1")))).toEqual(["e2", "e1"]);
    // Asked for after it was let go (a tab read back from a file by an older window): never kept,
    // and the list kept is the SAME one (the page holds it in its state: a new, equal list at
    // every draw would draw it again without end, as it did before this was held).
    const one: readonly string[] = ["e1"];
    expect(keptLanes(one, "c1@e9", KEPT_LANES, hers(letGo("c1")))).toBe(one);
    const none: readonly string[] = [];
    expect(keptLanes(none, "c1@e9", KEPT_LANES, hers(letGo("c1")))).toBe(none);
    // Before the chats are read nothing is let go: the lane waits in its frame.
    const unread = (id: string) => id.indexOf("@") < 0 || startedUnder(null, "m1", "c1") !== "not";
    expect(keptLanes(kept, "c1@e9", KEPT_LANES, unread)).toEqual(["c1@e9", "e2", "g1@e2", "e1"]);
  });
});

describe("the page and the window agree on what opens as a process (one list of cases for both)", () => {
  // The window's half: apps/shell/src/computer_helpers.rs `the_window_and_the_page_agree_on_what_opens_as_a_process`.
  const cases = lanes.cases as unknown as Array<{ about: string; execution: ExecutionSummary; process: boolean }>;

  it("has the case of the reading: a workflow as an agent's record, empty and with agents inside", () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
    const workflow = (items: number) => cases.find((c) => c.execution.kind === "agent" && c.execution.taskType === "local_workflow" && c.execution.items === items);
    expect(workflow(0)?.process).toBe(true);
    expect(workflow(2)?.process).toBe(false);
  });

  it.each(cases.map((c) => [c.about, c] as const))("%s", (_about, { execution: e, process }) => {
    expect(opensAsProcess(e)).toBe(process);
    // What the tab draws for it: on another Computer a process is the list (the window opens no
    // tab named after it), on this Mac its command and output; anything else its lane.
    const view = (remote: boolean) => laneView({ selected: e.id, nested: false, execution: e, listed: true, remote });
    expect(view(true)).toBe(process ? "list" : "lane");
    expect(view(false)).toBe(process ? "process" : "lane");
  });
});
