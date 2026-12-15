import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gestureOf, opaqueColour, SurfaceQueue, within } from "./surface-queue";

/** A queue with fake time, what it ran in order, and what it said. */
function setup() {
  const ran: string[] = [];
  const said: string[] = [];
  const held: string[] = [];
  const queue = new SurfaceQueue({ holdMs: 2000, held: (id, type) => held.push(`${id} ${type}`), log: (l) => said.push(l) });
  const message = (type: string, name = type, answer?: Promise<void>) =>
    queue.push("composer#1", type, async () => {
      ran.push(name);
      await answer;
    });
  return { queue, ran, said, held, message };
}
const never = () => new Promise<void>(() => {});
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("a surface's queue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs a surface's messages in the order sent", async () => {
    const { ran, message } = setup();
    let answer!: () => void;
    message("surface.capture", "picture", new Promise<void>((done) => (answer = done)));
    message("surface.input", "press");
    message("surface.commit", "text");
    await settle(10);
    expect(ran).toEqual(["picture"]);
    answer();
    await settle(10);
    expect(ran).toEqual(["picture", "press", "text"]);
  });

  it("lets the messages after one never answered go on after the hold, in order, and says which held them", async () => {
    const { ran, held, said, message } = setup();
    message("surface.capture", "picture", never());
    message("surface.input", "press");
    message("surface.commit", "text");
    await settle(1999);
    expect(ran).toEqual(["picture"]);
    await settle(2);
    expect(ran).toEqual(["picture", "press", "text"]);
    expect(held).toEqual(["composer#1 surface.capture"]);
    expect(said.some((l) => l.includes("surface.capture unanswered after 2000 ms"))).toBe(true);
  });

  it("applies only the last of sizes waiting back to back, and never one across another message", async () => {
    const { ran, message } = setup();
    let answer!: () => void;
    message("surface.capture", "picture", new Promise<void>((done) => (answer = done)));
    message("surface.size", "size 1");
    message("surface.size", "size 2");
    message("surface.size", "size 3");
    message("surface.context", "context");
    message("surface.size", "size 4");
    message("surface.size", "size 5");
    message("surface.key", "key");
    message("surface.size", "size 6");
    await settle(10);
    expect(ran).toEqual(["picture"]);
    answer();
    await settle(10);
    expect(ran).toEqual(["picture", "size 3", "context", "size 5", "key", "size 6"]);
    // A size that runs at once (nothing waits) is applied, and so is the next.
    message("surface.size", "size 7");
    await settle(10);
    message("surface.size", "size 8");
    await settle(10);
    expect(ran.slice(-2)).toEqual(["size 7", "size 8"]);
  });

  it("keeps each page's sizes to itself", async () => {
    const ran: string[] = [];
    const queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {} });
    let answer!: () => void;
    queue.push("a", "surface.capture", () => new Promise<void>((done) => (answer = done)));
    queue.push("a", "surface.size", async () => void ran.push("a 1"));
    queue.push("b", "surface.size", async () => void ran.push("b 1"));
    queue.push("a", "surface.size", async () => void ran.push("a 2"));
    await settle(10);
    answer();
    await settle(10);
    expect(ran).toEqual(["b 1", "a 2"]);
  });

  it("never lets a size or a context overtake a message sent before it, answered late or never", async () => {
    const { ran, message } = setup();
    message("surface.capture", "picture", never());
    message("surface.context", "context");
    await settle(300);
    message("surface.size", "size");
    message("surface.repaint", "repaint");
    expect(ran).toEqual(["picture"]);
    await settle(1800);
    expect(ran).toEqual(["picture", "context", "size", "repaint"]);
  });

  it("keeps an opening's turn however long it takes", async () => {
    const { ran, message } = setup();
    let opened!: () => void;
    message("surface.browser", "open", new Promise<void>((done) => (opened = done)));
    message("surface.context", "context");
    await settle(10_000);
    expect(ran).toEqual(["open"]);
    opened();
    await settle(10);
    expect(ran).toEqual(["open", "context"]);
  });

  it("says when nothing more waits for a surface", async () => {
    const idle: string[] = [];
    const queue = new SurfaceQueue({ holdMs: 2000, held: () => {}, log: () => {}, idle: (id) => idle.push(id) });
    queue.push("overlay#2", "surface.drag", async () => {});
    expect(queue.busy("overlay#2")).toBe(true);
    await settle(1);
    expect(queue.busy("overlay#2")).toBe(false);
    expect(idle).toEqual(["overlay#2"]);
  });

  it("waits for an answer a while, then goes on without it", async () => {
    let late = false;
    const answered = within(new Promise<number>((done) => setTimeout(() => done(7), 100)), 800);
    const unanswered = within(never(), 800).then((a) => (late = a === null));
    await settle(100);
    expect(await answered).toEqual({ value: 7 });
    await settle(800);
    await unanswered;
    expect(late).toBe(true);
  });
});

describe("what a person is told of an input not delivered", () => {
  it("is a press or a command key, never text, moves or scrolls", () => {
    expect(gestureOf("surface.input", { type: "mouseDown" })).toBe("click");
    expect(gestureOf("surface.input", { type: "keyDown", keyCode: "Escape" })).toBe("key");
    expect(gestureOf("surface.input", { type: "keyDown", keyCode: "Return" })).toBe("key");
    expect(gestureOf("surface.key")).toBe("key");
    expect(gestureOf("surface.edit")).toBe("edit");
    expect(gestureOf("surface.input", { type: "mouseMove" })).toBeNull();
    expect(gestureOf("surface.input", { type: "mouseUp" })).toBeNull();
    expect(gestureOf("surface.input", { type: "keyDown", keyCode: "a" })).toBeNull();
    expect(gestureOf("surface.commit")).toBeNull();
    expect(gestureOf("surface.compose")).toBeNull();
    expect(gestureOf("surface.scroll")).toBeNull();
  });
});

describe("a page's ground", () => {
  it("is taken when opaque, in any of the forms getComputedStyle gives", () => {
    expect(opaqueColour("rgb(255, 255, 255)")).toEqual([1, 1, 1, 1]);
    expect(opaqueColour("rgba(0, 51, 102, 1)")).toEqual([0, 0.2, 0.4, 1]);
    expect(opaqueColour("rgb(0 51 102 / 100%)")).toEqual([0, 0.2, 0.4, 1]);
  });
  it("is none when translucent, transparent or not a colour it can read", () => {
    expect(opaqueColour("rgba(0, 0, 0, 0)")).toBeUndefined();
    expect(opaqueColour("rgba(20, 20, 20, 0.6)")).toBeUndefined();
    expect(opaqueColour("rgb(0 0 0 / 50%)")).toBeUndefined();
    expect(opaqueColour("color(srgb 1 1 1)")).toBeUndefined();
    expect(opaqueColour("")).toBeUndefined();
    expect(opaqueColour(undefined)).toBeUndefined();
  });
});
