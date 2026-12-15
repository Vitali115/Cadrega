import { describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import type { SidebarOp } from "@cadrega/contracts";
import { SidebarStore } from "./sidebarState";

/** A client whose core answers every batch with a new revision and records what it received. */
function core() {
  const received: SidebarOp[] = [];
  let revision = 0;
  const client = {
    transport: { clientId: "test" },
    pushes: new Set(),
    error: new Cell<string | null>(null),
    request: async (r: { method: string; ops?: SidebarOp[] }) => {
      if (r.method === "sidebar.apply") {
        received.push(...(r.ops ?? []));
        return { revision: ++revision };
      }
      return null;
    },
  };
  return { client, received };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("Archivia on what a row stands for, as the core receives it", () => {
  it("a folded family of four sends four chat.archive in sidebar.apply, one per chat", async () => {
    const { client, received } = core();
    const store = new SidebarStore(client as never);
    store.archive(["head", "fork-1", "fork-2", "fork-3"]);
    await settle();
    expect(received.filter((op) => op.type === "chat.archive")).toEqual(
      ["head", "fork-1", "fork-2", "fork-3"].map((id) => ({ type: "chat.archive", id, archived: true })),
    );
    expect(store.state.get().archived.toSorted()).toEqual(["fork-1", "fork-2", "fork-3", "head"]);
  });

  it("a chat alone sends one", async () => {
    const { client, received } = core();
    new SidebarStore(client as never).archive(["alone"]);
    await settle();
    expect(received).toEqual([{ type: "chat.archive", id: "alone", archived: true }]);
  });
});
