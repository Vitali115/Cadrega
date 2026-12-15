import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ExecutionSummary } from "@cadrega/contracts";

/**
 * The pages of a chat of another Computer inside this window (contract T1), where they act: every
 * request carries what its control was drawn with (the panel's mother and exposure, the child, the
 * lane, the stop's subject), a gesture drawn for a panel that is gone is never sent elsewhere, and
 * «pinned» is this window's, never read from that Computer's layout.
 */
const page = vi.hoisted(() => ({ other: true, sent: [] as unknown[], stores: 0 }));
vi.mock("../inWindow", () => ({ inOtherWindow: () => page.other, otherComputer: () => "Studio" }));
vi.mock("./bridge", () => ({ shell: { request: async (r: unknown) => void page.sent.push(r) } }));
vi.mock("../ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get(), Icon: () => null }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../OrchestraMark", () => ({ OrchestraMark: () => null }));
vi.mock("../Popover", () => ({ Popover: () => null }));
vi.mock("../models", () => ({ catalogModelLabel: () => "", modelStore: () => ({ catalog: { get: () => ({ models: [] }) } }) }));
const local = vi.hoisted(() => ({ opened: [] as unknown[], pinned: new Set<string>(["l1"]) }));
vi.mock("../workspaceState", async () => {
  const { Cell } = await import("@cadrega/client");
  return {
    workspaceStore: () => {
      page.stores++;
      if (page.other) throw new Error("a page of another Computer opens no workspace of that Computer");
      return { openChat: (...a: unknown[]) => local.opened.push(a), activity: new Cell(local.pinned), setActivity: () => {} };
    },
  };
});

const { surfaceContext } = await import("./context");
const { panelSaid, PANEL_STALE, RemoteWindowProvider } = await import("../remoteWindow");
const { useOpenSide, stopStartedChat, setChatOpener, STOP_ALREADY, STOP_GONE } = await import("../orchestraChats");
const { useComputerLane, agentStopCommand, agentStopWords, opensAsProcess } = await import("../agentsWindow");
const { useActivityOpen, toggleActivityPanel } = await import("../activityWindow");

/** Runs a hook in a real render and hands back what it returned. */
function capture<T>(hook: () => T, wrap?: (child: ReturnType<typeof createElement>) => ReturnType<typeof createElement>): T {
  let out!: T;
  const Probe = () => ((out = hook()), null);
  renderToStaticMarkup(wrap ? wrap(createElement(Probe)) : createElement(Probe));
  return out;
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const shown = (exposure: number, executionId: string | null = null) =>
  surfaceContext.set({ remotePanel: { owner: "m1", exposure, executionId } } as never);

beforeEach(() => {
  page.other = true;
  page.sent.length = 0;
  page.stores = 0;
  local.opened.length = 0;
  panelSaid.set(null);
});
afterEach(() => surfaceContext.set({}));

describe("a chat its mother started, opened beside her on another Computer's page", () => {
  it("asks the shell with the panel as drawn: the mother in front and its exposure, never the row's own parent; ⌘ changes nothing there", async () => {
    shown(3);
    const open = capture(() => useOpenSide({} as never));
    open("grand-parent", "c1", "Figlia", true);
    await settle();
    expect(page.sent).toEqual([{ action: "remote.panel", owner: "m1", exposure: 3, op: "child", child: "c1" }]);
  });

  it("drawn for a panel the page knows is gone (another exposure, A→B→A included): nothing sent, and the page says so", async () => {
    shown(3);
    const open = capture(() => useOpenSide({} as never));
    shown(4);
    open("m1", "c1", "Figlia");
    await settle();
    expect(page.sent).toEqual([]);
    expect(panelSaid.get()).toBe(PANEL_STALE);
    // A gesture drawn now goes, and the word goes with it.
    capture(() => useOpenSide({} as never))("m1", "c2", "Altra");
    await settle();
    expect(page.sent).toEqual([{ action: "remote.panel", owner: "m1", exposure: 4, op: "child", child: "c2" }]);
    expect(panelSaid.get()).toBeNull();
  });

  it("this Mac's rows: beside the starter in this Mac's workspace, ⌘ in front, as before; nothing asked of the shell", async () => {
    page.other = false;
    const fronted: string[] = [];
    setChatOpener((id) => fronted.push(id));
    const open = capture(() => useOpenSide({} as never));
    open("p1", "c1", "Figlia");
    open("p1", "c2", "Altra", true);
    await settle();
    expect(local.opened).toEqual([["c1", "Figlia", undefined, "p1"]]);
    expect(fronted).toEqual(["c2"]);
    expect(page.sent).toEqual([]);
  });
});

describe("the Subagenti tab's lane on another Computer's page", () => {
  it("is the window's (remotePanel.executionId), changed by asking the shell with the panel as drawn", async () => {
    shown(5, "e7");
    const lane = capture(() => useComputerLane());
    expect(lane.selected).toBe("e7");
    lane.open("e8");
    lane.back();
    await settle();
    expect(page.sent).toEqual([
      { action: "remote.panel", owner: "m1", exposure: 5, op: "agents", executionId: "e8" },
      { action: "remote.panel", owner: "m1", exposure: 5, op: "agents", executionId: null },
    ]);
    expect(page.stores).toBe(0);
  });

  it("a subagent of a chat its mother started opens as its lane `<child chat>@<execution>`, which the shell takes (it checks the descent)", async () => {
    shown(6);
    capture(() => useComputerLane()).open("c1@e9");
    await settle();
    expect(page.sent).toEqual([{ action: "remote.panel", owner: "m1", exposure: 6, op: "agents", executionId: "c1@e9" }]);
  });

  it("with no panel shown, the list, and nothing can be asked", async () => {
    const lane = capture(() => useComputerLane());
    expect(lane.selected).toBeNull();
    lane.open("e8");
    await settle();
    expect(page.sent).toEqual([]);
  });
});

const execution = (over: Partial<ExecutionSummary>): ExecutionSummary =>
  ({ id: "e1", conversationId: "m1", kind: "agent", status: "running", activations: [{ id: "a1" }, { id: "a2" }], items: 1, ...over }) as ExecutionSummary;

describe("stopping ONE job, as its row was drawn", () => {
  it("a chat Orchestra started: orchestra.stop with the subject its row was drawn with", async () => {
    const asked: unknown[] = [];
    const client = { request: async (r: unknown) => (asked.push(r), { stopped: ["c1"], cancelled: true, stop: "requested" }) };
    const subject = { kind: "run" as const, parent: "m1", runId: "r9" };
    expect(await stopStartedChat(client as never, { id: "c1", stop: subject })).toBeNull();
    expect(asked).toEqual([{ method: "orchestra.stop", conversationId: "c1", subject }]);
  });

  it("says what the core answered: already, gone, and its own words for a job that changed since it was drawn", async () => {
    const subject = { kind: "queued" as const, parent: "m1", since: 5 };
    const answering = (answer: unknown) => ({ request: async () => answer });
    expect(await stopStartedChat(answering({ stopped: [], cancelled: false, stop: "already" }) as never, { id: "c1", stop: subject })).toEqual({ key: "already", words: STOP_ALREADY });
    expect(await stopStartedChat(answering({ stopped: [], cancelled: false, stop: "gone" }) as never, { id: "c1", stop: subject })).toEqual({ key: "gone", words: STOP_GONE });
    const refused = { request: async () => { throw Object.assign(new Error("Quel lavoro è cambiato da quando hai premuto: non è stato fermato niente."), { status: 409 }); } };
    expect(await stopStartedChat(refused as never, { id: "c1", stop: subject })).toEqual({
      key: "refused",
      words: "Quel lavoro è cambiato da quando hai premuto: non è stato fermato niente.",
    });
  });

  it("a row with nothing at work (no subject) sends nothing", async () => {
    const asked: unknown[] = [];
    expect(await stopStartedChat({ request: async (r: unknown) => void asked.push(r) } as never, { id: "c1" })).toEqual({ key: "gone", words: STOP_GONE });
    expect(asked).toEqual([]);
  });

  it("a subagent: execution.stop with the activation its row was drawn with; nothing for a command, a started chat's row, or no activation", () => {
    expect(agentStopCommand(execution({}))).toEqual({ method: "execution.stop", conversationId: "m1", executionId: "e1", subject: { kind: "agent", activationId: "a2" } });
    expect(agentStopCommand(execution({ kind: "background-command" }))).toBeNull();
    expect(agentStopCommand(execution({ chat: { id: "c1" } as never }))).toBeNull();
    expect(agentStopCommand(execution({ activations: [] }))).toBeNull();
  });

  it("says what a subagent's stop came to; a provider that cannot stop one says so, the run untouched", () => {
    expect(agentStopWords({ accepted: true, cancelled: true, stop: "requested" })).toBeNull();
    expect(agentStopWords({ accepted: false, cancelled: false, stop: "gone" })).toEqual({ key: "gone", words: "Non stava più lavorando: non c'era niente da fermare." });
    expect(agentStopWords({ accepted: false, reason: "Codex ferma solo l'intero turno", cancelled: false, stop: "unavailable" })).toEqual({
      key: "unavailable",
      words: "Questo provider non ferma un solo subagente: Codex ferma solo l'intero turno. Il resto della chat continua.",
    });
  });

  it("a process of another Computer is read, not opened", () => {
    expect(opensAsProcess(execution({ kind: "background-command", items: 0 }))).toBe(true);
    expect(opensAsProcess(execution({}))).toBe(false);
  });
});

describe("the Riepilogo pinned in a chat of another Computer", () => {
  it("is this window's (summaryPinned from the shell), never that Computer's layout: no workspace is opened for it", () => {
    const pinned = (chat: string, says: (c: string) => boolean) =>
      capture(
        () => useActivityOpen({} as never, chat),
        (child) => createElement(RemoteWindowProvider, { value: { panel: null, summaryPinned: says } }, child),
      );
    expect(pinned("m1", (c) => c === "m1")).toBe(true);
    expect(pinned("m1", () => false)).toBe(false);
    // Not said by the shell: not pinned, whatever that Computer has pinned.
    expect(capture(() => useActivityOpen({} as never, "l1"))).toBe(false);
    toggleActivityPanel({} as never, "m1");
    expect(page.stores).toBe(0);
  });

  it("this Mac's chats: the core's workspace, as before", () => {
    page.other = false;
    expect(capture(() => useActivityOpen({} as never, "l1"))).toBe(true);
    expect(capture(() => useActivityOpen({} as never, "l2"))).toBe(false);
  });
});
