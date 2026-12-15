import { describe, expect, it } from "vitest";
import { sidebarStateSchema, type Later } from "@cadrega/contracts";
import { LaterFront } from "./laterFront";
import { HELD_REST } from "./sidebarView";

const NOW = 10_000_000;
const state = (later: Later[]) => sidebarStateSchema.parse({ later });
const come: Later = { id: "c", at: NOW - 7_200_000, until: NOW - 60_000 };
const none = { take: null, wake: null };
/** The front's steps as the window makes them: at the change of the chat in front, then at the wake. */
function walk(front: LaterFront, selected: string, s: ReturnType<typeof state>, from: number) {
  const first = front.step(selected, s, from);
  return first.wake === null ? first : front.step(selected, s, first.wake);
}

describe("a reminder taken by bringing its chat to the front (the web window; docs/sidebar.md's rule)", () => {
  it("come before the person brought the chat in front: taken once the person has stayed on it for the rest", () => {
    const front = new LaterFront();
    const s = state([come]);
    front.chose("c", s, NOW);
    expect(front.step("c", s, NOW)).toEqual({ take: null, wake: NOW + HELD_REST });
    expect(front.step("c", s, NOW + HELD_REST - 1)).toEqual({ take: null, wake: NOW + HELD_REST });
    expect(front.step("c", s, NOW + HELD_REST)).toEqual({ take: "c", wake: null });
    // Once.
    expect(front.step("c", s, NOW + 2 * HELD_REST)).toEqual(none);
  });

  it("come DURING the wait: not taken (the chat came in front before its time); the island says it", () => {
    const front = new LaterFront();
    const s = state([{ id: "c", at: NOW - 1000, until: NOW + 100 }]);
    front.chose("c", s, NOW);
    expect(walk(front, "c", s, NOW)).toEqual(none);
  });

  it("put off during the wait (another window, the island's «Fra 1 ora»): not taken", () => {
    const front = new LaterFront();
    front.chose("c", state([come]), NOW);
    expect(front.step("c", state([come]), NOW).wake).toBe(NOW + HELD_REST);
    // Put off, and come again by the time the rest ends: another reminder, not the one brought in front.
    expect(front.step("c", state([{ ...come, until: NOW + 100 }]), NOW + HELD_REST)).toEqual(none);
  });

  it("the front changes during the wait (the moveset passing through): not taken", () => {
    const front = new LaterFront();
    const s = state([come]);
    front.chose("c", s, NOW);
    expect(front.step("c", s, NOW).wake).toBe(NOW + HELD_REST);
    expect(front.step("x", s, NOW + 100)).toEqual(none);
    expect(front.step("c", s, NOW + HELD_REST)).toEqual(none);
  });

  it("the same chat brought in front twice: one take", () => {
    const front = new LaterFront();
    const s = state([come]);
    front.chose("c", s, NOW);
    expect(front.step("c", s, NOW).wake).toBe(NOW + HELD_REST);
    // Clicked again during the wait: the rest counts from the second.
    front.chose("c", s, NOW + 200);
    expect(front.step("c", s, NOW + HELD_REST)).toEqual({ take: null, wake: NOW + 200 + HELD_REST });
    expect(front.step("c", s, NOW + 200 + HELD_REST)).toEqual({ take: "c", wake: null });
    // Taken: the document no longer has it, and a third click arms nothing.
    front.chose("c", state([]), NOW + 1000);
    expect(walk(front, "c", state([]), NOW + 1000)).toEqual(none);
  });

  it("a chat that came in front by itself, or one saved without a reminder, is not taken", () => {
    const front = new LaterFront();
    expect(walk(front, "c", state([come]), NOW)).toEqual(none);
    front.chose("e", state([{ id: "e", at: NOW }]), NOW);
    expect(walk(front, "e", state([{ id: "e", at: NOW }]), NOW)).toEqual(none);
  });
});
