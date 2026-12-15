import { describe, expect, it } from "vitest";
import { FrameDrawer } from "./frameDrawer";

/**
 * Delivery 3, the viewer page's order of drawing (frameDrawer.ts): another Computer keeps a few frames
 * in flight on a road with a round trip, so several arrive before the first is drawn. One decode at a
 * time, the newest waiting, the replaced one acknowledged as skipped, never an older frame drawn over a
 * newer one, nothing waiting for a frame that cannot be drawn.
 */
type H = { stream: string; frameId: number };
function fixture() {
  const decodes: Array<{ id: number; done: (ok: boolean) => void }> = [];
  const drawn: number[] = [];
  const skipped: number[] = [];
  const discarded: number[] = [];
  let canvas = true;
  const drawer = new FrameDrawer<H, { id: number }>({
    decode: (jpeg) =>
      new Promise((resolve, reject) => decodes.push({ id: jpeg[0]!, done: (ok) => (ok ? resolve({ id: jpeg[0]! }) : reject(new Error("bad jpeg"))) })),
    show: () => canvas,
    discard: (picture) => void discarded.push(picture.id),
    drawn: (h) => void drawn.push(h.frameId),
    skipped: (h) => void skipped.push(h.frameId),
  });
  const offer = (id: number, stream = "s1") => drawer.offer({ stream, frameId: id }, new Uint8Array([id]));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { drawer, decodes, drawn, skipped, discarded, offer, settle, noCanvas: () => (canvas = false) };
}

describe("the viewer page's frames", () => {
  it("one decode at a time; frames arriving meanwhile: the newest waits, each one it replaces is acknowledged as skipped at once", async () => {
    const t = fixture();
    t.offer(1);
    t.offer(2);
    t.offer(3);
    t.offer(4);
    expect(t.decodes.map((d) => d.id)).toEqual([1]);
    expect(t.skipped).toEqual([2, 3]);
    t.decodes[0]!.done(true);
    await t.settle();
    expect(t.drawn).toEqual([1]);
    expect(t.decodes.map((d) => d.id)).toEqual([1, 4]);
    t.decodes[1]!.done(true);
    await t.settle();
    expect(t.drawn).toEqual([1, 4]);
  });

  it("never an older frame over a newer one: a frame of the same stream older than the one drawn is skipped, not drawn", async () => {
    const t = fixture();
    t.offer(5);
    t.decodes[0]!.done(true);
    await t.settle();
    t.offer(3);
    t.offer(5);
    expect(t.skipped).toEqual([3, 5]);
    expect(t.decodes).toHaveLength(1);
    // Another stream (the road opened again: its frames count from 1) is drawn.
    t.offer(1, "s2");
    t.decodes[1]!.done(true);
    await t.settle();
    expect(t.drawn).toEqual([5, 1]);
  });

  it("a picture that does not decode, or with nothing to draw on, is acknowledged as skipped: the road never waits for it", async () => {
    const t = fixture();
    t.offer(1);
    t.decodes[0]!.done(false);
    await t.settle();
    expect(t.skipped).toEqual([1]);
    t.noCanvas();
    t.offer(2);
    t.decodes[1]!.done(true);
    await t.settle();
    expect(t.skipped).toEqual([1, 2]);
    expect(t.discarded).toEqual([2]);
    expect(t.drawn).toEqual([]);
  });

  it("what waits when the road goes is let go, said skipped", async () => {
    const t = fixture();
    t.offer(1);
    t.offer(2);
    t.drawer.clear();
    expect(t.skipped).toEqual([2]);
    t.decodes[0]!.done(true);
    await t.settle();
    expect(t.drawn).toEqual([1]);
    expect(t.decodes).toHaveLength(1);
  });
});
