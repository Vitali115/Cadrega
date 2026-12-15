import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";

/**
 * This Mac's own Media list (media/chatMedia.ts `useChatMedia`) behaves as at the integration
 * base, c760ae41 (the verifier's MV-L2): the link going and coming back alone reads nothing again,
 * and a list is read whatever the link says, as before. (The Media view of another Computer's chat
 * does not use this hook: its page has its own client, media/computerMediaSource.ts.)
 */
const runtime = vi.hoisted(() => ({ current: null as null | Hooks, session: null as null | { active: boolean } }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (v: unknown) => runtime.current!.state(v),
  useEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
  useRef: (v: unknown) => runtime.current!.ref(v),
  // The composer's session (composerSession.ts): none, the app's window; or a footer in front or parked.
  useContext: () => runtime.session,
}));
vi.mock("../ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get() }));

import { useChatMedia } from "../media/chatMedia";

class Hooks {
  slots: any[] = [];
  n = 0;
  pending: (() => void)[] = [];
  state(v: unknown) {
    const i = this.n++;
    if (!(i in this.slots)) this.slots[i] = v;
    return [this.slots[i], (x: unknown) => (this.slots[i] = typeof x === "function" ? x(this.slots[i]) : x)];
  }
  ref(v: unknown) {
    const i = this.n++;
    if (!(i in this.slots)) this.slots[i] = { current: v };
    return this.slots[i];
  }
  effect(f: () => void | (() => void), d?: unknown[]) {
    const i = this.n++;
    const old = this.slots[i];
    if (!old || !old.d || old.d.length !== d?.length || old.d.some((v: unknown, k: number) => !Object.is(v, d![k])))
      this.pending.push(() => {
        old?.off?.();
        this.slots[i] = { d, off: f() };
      });
  }
  render<T>(draw: () => T): T {
    this.n = 0;
    runtime.current = this;
    const out = draw();
    for (const task of this.pending.splice(0)) task();
    return out;
  }
}
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const image = { id: "l1", name: "Local.png", type: "image/png", origin: "user" };

function list(linked: boolean) {
  let reads = 0;
  const client = {
    linked: new Cell(linked),
    mediaRevision: new Cell(0),
    chatMedia: new Cell<Record<string, number>>({}),
    error: new Cell<string | null>(null),
    request: async () => {
      reads++;
      return [image];
    },
  };
  const hooks = new Hooks();
  const draw = () => hooks.render(() => useChatMedia(client as never, "c1"));
  return { client, draw, reads: () => reads };
}

describe("this Mac's own Media list", () => {
  it("a same-core reconnect alone does not read the list again (MV-L2)", async () => {
    const l = list(true);
    l.draw();
    await pause();
    expect(l.reads()).toBe(1);
    l.client.linked.set(false);
    l.draw();
    l.client.linked.set(true);
    l.draw();
    // Longer than a warm list's settle (120 ms): a read again would have gone by now.
    await pause(200);
    expect(l.reads()).toBe(1);
  });

  it("reads whatever the link says, as before; and again for a `media` push of its chat", async () => {
    const l = list(false);
    l.draw();
    await pause();
    expect(l.reads()).toBe(1);
    // A warm list waits for a burst to settle (120 ms) before it reads again.
    l.client.chatMedia.set({ c1: 1 });
    l.draw();
    await pause(200);
    expect(l.reads()).toBe(2);
  });

  it("a page that ran again after a freeze, or was shown again, reads the list once more; hidden, nothing", async () => {
    // A frozen page runs nothing and hears no push (the helper freezes every page while the window is
    // out of sight): when it runs again (`resume`) or is shown again it reads the list (2026-11-26).
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    vi.stubGlobal("document", page);
    try {
      const l = list(true);
      l.draw();
      await pause();
      expect(l.reads()).toBe(1);
      page.dispatchEvent(new Event("resume"));
      l.draw();
      // A warm list's settle (120 ms) and a little more.
      await pause(200);
      expect(l.reads()).toBe(2);
      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      l.draw();
      // A warm list's settle (120 ms) and a little more.
      await pause(200);
      expect(l.reads()).toBe(2);
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
      l.draw();
      await pause(200);
      expect(l.reads()).toBe(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("in a composer's footer parked for another chat: no read on resume or on being shown; one when its chat comes in front again", async () => {
    // The front-only rule (composerSession.ts `useFrontOnly`, surfaces/frontOnly.test.ts).
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    vi.stubGlobal("document", page);
    runtime.session = { active: true };
    try {
      const l = list(true);
      l.draw();
      await pause();
      expect(l.reads()).toBe(1);
      runtime.session = { active: false };
      l.draw();
      await pause(200);
      page.dispatchEvent(new Event("resume"));
      page.dispatchEvent(new Event("visibilitychange"));
      l.draw();
      await pause(200);
      expect(l.reads()).toBe(1);
      runtime.session = { active: true };
      l.draw();
      l.draw();
      await pause(200);
      expect(l.reads()).toBe(2);
      // In front again, it listens again.
      page.dispatchEvent(new Event("resume"));
      l.draw();
      await pause(200);
      expect(l.reads()).toBe(3);
    } finally {
      runtime.session = null;
      vi.unstubAllGlobals();
    }
  });
});
