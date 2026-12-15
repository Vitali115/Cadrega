import { describe, expect, it, vi } from "vitest";

/**
 * The window facts of a page of another Computer (remoteWindow.ts, contract T1): read from this
 * Mac's shell, and the one request about the panel carrying what the control was drawn with.
 */
vi.mock("../ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get() }));

import { askPanel, drawnOf, PANEL_STALE, readPanel, surfaceWindow, type RemotePanelRequest } from "../remoteWindow";
import { surfaceContext } from "./context";

describe("a page of another Computer's window facts", () => {
  it("reads its panel only as the contract says it", () => {
    expect(readPanel({ owner: "m1", exposure: 2, executionId: null })).toEqual({ owner: "m1", exposure: 2, executionId: null });
    expect(readPanel({ owner: "m1", exposure: 2, executionId: "e1" })?.executionId).toBe("e1");
    for (const bad of [null, undefined, {}, { owner: "", exposure: 1, executionId: null }, { owner: "m1", exposure: 0, executionId: null }, { owner: "m1", exposure: 1 }])
      expect(readPanel(bad), JSON.stringify(bad)).toBeNull();
  });

  it("a tab page takes its panel from its context and pins nothing; with none shown, a control is not drawn", () => {
    const shown = surfaceWindow({ remotePanel: { owner: "m1", exposure: 4, executionId: null } } as never);
    expect(shown.panel).toEqual({ owner: "m1", exposure: 4, executionId: null });
    expect(shown.summaryPinned("m1")).toBe(false);
    expect(drawnOf(shown)).toEqual({ owner: "m1", exposure: 4 });
    expect(drawnOf(surfaceWindow({ remotePanel: null } as never))).toBeNull();
    expect(drawnOf({ panel: { owner: "m1", exposure: 1, executionId: null }, summaryPinned: () => true, source: "m1" })).toEqual({ owner: "m1", exposure: 1, source: "m1" });
  });

  it("sends remote.panel with the ids the control was drawn with", async () => {
    const sent: RemotePanelRequest[] = [];
    const send = async (r: RemotePanelRequest) => void sent.push(r);
    const now = () => ({ owner: "m1", exposure: 4, executionId: null });
    expect(await askPanel({ owner: "m1", exposure: 4 }, { op: "child", child: "c1" }, now, send)).toBe("sent");
    expect(await askPanel({ owner: "m1", exposure: 4, source: "m1" }, { op: "agents", executionId: null }, now, send)).toBe("sent");
    expect(sent).toEqual([
      { action: "remote.panel", owner: "m1", exposure: 4, op: "child", child: "c1" },
      { action: "remote.panel", owner: "m1", exposure: 4, source: "m1", op: "agents", executionId: null },
    ]);
  });

  it("drawn for a panel the page already knows is gone (another mother, or another exposure, A→B→A included): nothing sent, never retargeted", async () => {
    const sent: RemotePanelRequest[] = [];
    const send = async (r: RemotePanelRequest) => void sent.push(r);
    expect(await askPanel({ owner: "m1", exposure: 4 }, { op: "child", child: "c1" }, () => ({ owner: "m2", exposure: 5, executionId: null }), send)).toBe("stale");
    expect(await askPanel({ owner: "m1", exposure: 4 }, { op: "child", child: "c1" }, () => ({ owner: "m1", exposure: 6, executionId: null }), send)).toBe("stale");
    expect(await askPanel({ owner: "m1", exposure: 4 }, { op: "child", child: "c1" }, () => null, send)).toBe("stale");
    expect(sent).toEqual([]);
    expect(PANEL_STALE).toBe("Il pannello è cambiato mentre lo premevi: riprova.");
  });

  it("a tab page's «now» is its context as last told", () => {
    surfaceContext.set({ remotePanel: { owner: "m1", exposure: 2, executionId: null } } as never);
    const window = surfaceWindow(surfaceContext.get());
    surfaceContext.set({ remotePanel: { owner: "m1", exposure: 3, executionId: null } } as never);
    expect(window.current!()).toEqual({ owner: "m1", exposure: 3, executionId: null });
    surfaceContext.set({});
  });

  it("Delivery 4: op: 'job' sends ONLY owner, exposure, optional source, op: 'job' and delegationId (never jobChatId or targetPin)", async () => {
    const sent: RemotePanelRequest[] = [];
    const send = async (r: RemotePanelRequest) => void sent.push(r);
    const now = () => ({ owner: "same", exposure: 9, executionId: null });
    expect(
      await askPanel(
        { owner: "same", exposure: 9, source: "same" },
        { op: "job", delegationId: "00112233-4455-4677-8899-aabbccddeeff" },
        now,
        send,
      ),
    ).toBe("sent");
    expect(sent).toEqual([
      {
        action: "remote.panel",
        owner: "same",
        exposure: 9,
        source: "same",
        op: "job",
        delegationId: "00112233-4455-4677-8899-aabbccddeeff",
      },
    ]);
    expect(Object.keys(sent[0]).sort()).toEqual(["action", "delegationId", "exposure", "op", "owner", "source"]);
    // Stale panel exposure refuses op: "job" without sending
    expect(
      await askPanel(
        { owner: "same", exposure: 9 },
        { op: "job", delegationId: "00112233-4455-4677-8899-aabbccddeeff" },
        () => ({ owner: "same", exposure: 10, executionId: null }),
        send,
      ),
    ).toBe("stale");
    expect(sent).toHaveLength(1);
  });
});
