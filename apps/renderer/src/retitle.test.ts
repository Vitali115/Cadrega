import { afterEach, describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import { retitleItem, retitleRequest, retitling } from "./retitleState";
import { retitleChat } from "./retitleRequest";

afterEach(() => {
  retitleRequest.set(null);
  retitling.set(new Set());
});

describe("«Rigenera titolo» in a chat's menu", () => {
  it("at rest: pressable, it asks for that chat", () => {
    const item = retitleItem("c-1", false);
    expect(item).toMatchObject({ label: "Rigenera titolo", icon: "refresh" });
    expect("disabled" in item && item.disabled).toBeFalsy();
    (item as { onSelect: () => void }).onSelect();
    expect(retitleRequest.get()).toBe("c-1");
  });
  it("while the title is written: says so, cannot be pressed", () => {
    expect(retitleItem("c-1", true)).toEqual({ key: "retitle", label: "Rigenerazione del titolo…", icon: "refresh", disabled: true });
  });
});

describe("the request", () => {
  const client = (answer: () => Promise<unknown>) => {
    const sent: unknown[] = [];
    let refreshed = 0;
    return {
      sent,
      refreshed: () => refreshed,
      client: {
        error: new Cell<string | null>(null),
        request: (async (body: unknown) => (sent.push(body), answer())) as never,
        refresh: async () => void refreshed++,
      },
    };
  };
  it("sends conversation.retitle once while it runs, then reads the chat again", async () => {
    let done!: () => void;
    const fake = client(() => new Promise<void>((r) => (done = r)));
    const one = retitleChat(fake.client, "c-1");
    expect(retitling.get().has("c-1")).toBe(true);
    await retitleChat(fake.client, "c-1");
    expect(fake.sent).toEqual([{ method: "conversation.retitle", conversationId: "c-1" }]);
    done();
    await one;
    expect(fake.refreshed()).toBe(1);
    expect(retitling.get().has("c-1")).toBe(false);
    expect(fake.client.error.get()).toBeNull();
  });
  it("a refusal is said, in the core's words, and the item comes back", async () => {
    const fake = client(() => Promise.reject(new Error("Nessun modello disponibile per scrivere il titolo.")));
    await retitleChat(fake.client, "c-2");
    expect(fake.client.error.get()).toBe("Nessun modello disponibile per scrivere il titolo.");
    expect(retitling.get().has("c-2")).toBe(false);
  });
});
