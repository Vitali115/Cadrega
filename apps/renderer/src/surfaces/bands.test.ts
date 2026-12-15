import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { ComposerContext } from "@cadrega/contracts";
import { bandOf, isSideBand, keysOf, liveOf, sideOf } from "./bands";

// Delivery 1 & Delivery 4 (t4-guscio-disegno.md §5): bands on local and remote composer pages.
const chat = (conversation: string, extra: Record<string, unknown> = {}) => ({ conversation, width: 600, height: 400, ...extra });

it("this Mac's ordinary unbanded pages: the chat in front has the keys and is the one band shown", () => {
  for (const layout of [
    { generation: 1, front: "new", chats: [chat("new")], zoom: 1 },
    { generation: 2, front: "a", chats: [chat("a")], zoom: 1 },
    // A switch under way: the chat leaving and the chat coming, the second entry not shown for gestures.
    { generation: 3, front: "b", chats: [chat("b"), chat("a")], zoom: 1 },
  ] as ComposerContext[]) {
    expect(keysOf(layout)).toBe(layout.front);
    expect([...liveOf(layout)]).toEqual([layout.front]);
    expect(sideOf(layout)).toBeNull();
    expect(isSideBand(layout, layout.front)).toBe(false);
    expect(bandOf(layout)).toBeUndefined();
  }
});

it("Case 4 — two bands on the same page (parent + child/job): both live; keys where the shell says, none when null", () => {
  const parent = { generation: 4, front: "p", chats: [chat("p"), chat("c", { side: true })], zoom: 1, keyboard: "c", bandGeneration: 7 } as ComposerContext;
  expect(keysOf(parent)).toBe("c");
  expect([...liveOf(parent)]).toEqual(["p", "c"]);
  expect(sideOf(parent)).toBe("c");
  expect(isSideBand(parent, "p")).toBe(false);
  expect(isSideBand(parent, "c")).toBe(true);
  expect(bandOf(parent)).toBe(7);
  expect(keysOf({ ...parent, keyboard: "p" } as ComposerContext)).toBe("p");
  expect(keysOf({ ...parent, keyboard: null } as ComposerContext)).toBeNull();
  // The second entry of a switch (no `side`) is never a band shown for gestures, whatever else is said.
  const switching = { ...parent, chats: [chat("p"), chat("c")] } as ComposerContext;
  expect([...liveOf(switching)]).toEqual(["p"]);
  expect(sideOf(switching)).toBeNull();
  // A band generation that is not a positive whole number is none.
  for (const bad of [0, -1, 1.5, Number.NaN]) expect(bandOf({ ...parent, bandGeneration: bad } as ComposerContext)).toBeUndefined();
});

it("Cases 1, 2, 3 — Job band alone on its page (`composer@K` or `composer:side`), including same chat id on both Computers (window.json)", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("../../../../packages/contracts/src/fixtures/computer-jobs/window.json", import.meta.url), "utf8"),
  ) as { directions: Array<{ asker: { chatId: string }; job: { chatId: string }; askerComposer: string; jobComposer: string }> };

  // Both Computers have a chat called "same".
  expect(fixture.directions).toHaveLength(2);
  for (const dir of fixture.directions) {
    expect(dir.asker.chatId).toBe("same");
    expect(dir.job.chatId).toBe("same");
    // Job band alone on the right: front === "same", chats: [{ conversation: "same", side: true }], keyboard: null or "same"
    const rightNoKeys = {
      generation: 10,
      front: dir.job.chatId,
      chats: [chat(dir.job.chatId, { side: true })],
      zoom: 1,
      keyboard: null,
      bandGeneration: 12,
    } as ComposerContext;
    expect(sideOf(rightNoKeys)).toBe("same");
    expect(isSideBand(rightNoKeys, "same")).toBe(true);
    expect([...liveOf(rightNoKeys)]).toEqual(["same"]);
    expect(keysOf(rightNoKeys)).toBeNull();
    expect(bandOf(rightNoKeys)).toBe(12);

    const rightWithKeys = { ...rightNoKeys, keyboard: "same", bandGeneration: 13 } as ComposerContext;
    expect(sideOf(rightWithKeys)).toBe("same");
    expect(keysOf(rightWithKeys)).toBe("same");
    expect(bandOf(rightWithKeys)).toBe(13);
  }
});
