import { expect, it, vi } from "vitest";

/**
 * bot-remoto (Sol's fourth reading): `useFollowedChat` reads its chat again when it comes back on
 * screen, which replaces the records with the latest page (Client.mergePage "latest"). With
 * `rereadWhen` saying no (a Bot chat page whose reader is in earlier messages), the chat already read
 * is only followed again; its first read, and every other surface, as before.
 */
const runtime = vi.hoisted(() => ({ current: null as Hooks | null }));
vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  return {
    ...real,
    useState: (v: unknown) => runtime.current!.state(v),
    useRef: (v: unknown) => runtime.current!.ref(v),
    useEffect: (f: () => void | (() => void), d?: unknown[]) => runtime.current!.effect(f, d),
  };
});
vi.mock("./bridge", () => ({ shell: { request: async () => ({}) }, surfaceContext: { get: () => ({}) } }));
// What hooks.ts brings along for the other hooks; this one needs none of it.
vi.mock("../agentTintWatch", () => ({ watchAgentTint: () => () => {} }));
vi.mock("../appearance", () => ({ appearanceStore: () => ({}) }));
vi.mock("../styles/store", () => ({ styleStore: () => ({}) }));
vi.mock("../visual/followTheme", () => ({ useVisualTheme: () => {} }));
vi.mock("../queue", () => ({ messageQueue: () => ({ start: () => () => {} }) }));
vi.mock("../bots/BotMark", () => ({ photoURL: { set() {} } }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => ({}), NEW_CHAT: "new" }));
vi.mock("../chatOverlay", () => ({ domOccluded: () => false, trackLayout: () => () => {} }));
vi.mock("../orchestraChats", () => ({ setChatOpener: () => {} }));

import { useFollowedChat } from "./hooks";

class Hooks {
  slots: any[] = [];
  n = 0;
  pending: (() => void)[] = [];
  state(v: unknown) {
    const i = this.n++;
    if (!(i in this.slots)) this.slots[i] = typeof v === "function" ? (v as () => unknown)() : v;
    return [this.slots[i], (x: unknown) => (this.slots[i] = typeof x === "function" ? (x as (p: unknown) => unknown)(this.slots[i]) : x)];
  }
  ref(v: unknown) {
    return this.state({ current: v })[0];
  }
  effect(f: () => void | (() => void), d?: unknown[]) {
    const i = this.n++;
    const old = this.slots[i];
    if (!old || !d || !old.d || old.d.length !== d.length || old.d.some((v: unknown, k: number) => !Object.is(v, d[k])))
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

it("comes back on screen without reading again while its reader is away from the tail", async () => {
  const steps: string[] = [];
  const client = {
    select: vi.fn(async (id: string) => void steps.push(`select ${id}`)),
    transport: { watch: async (id: string) => void steps.push(`watch ${id}`) },
    error: { set: vi.fn() },
  } as never;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  let atTail = false;
  const hooks = new Hooks();
  const draw = (visible: boolean) => hooks.render(() => useFollowedChat(client, "bot-1", visible, () => atTail));
  // Its first read, whatever the reader's place.
  draw(true);
  await settle();
  draw(false);
  await settle();
  // Back on screen in earlier messages: followed again, not read.
  draw(true);
  await settle();
  // Parked again, then back at the tail: read again, as before.
  draw(false);
  await settle();
  atTail = true;
  draw(true);
  await settle();
  expect(steps).toEqual(["select bot-1", "watch ", "watch bot-1", "watch ", "select bot-1"]);
});

it("drops superseded visits queued behind a slow read and parks only after it finishes", async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const select = vi.fn(() => gate);
  const watch = vi.fn(async (_id: string) => {});
  const client = { select, transport: { watch }, error: { set: vi.fn() } } as never;
  const hooks = new Hooks();
  const draw = (visible: boolean) => hooks.render(() => useFollowedChat(client, "bot-1", visible));
  expect(draw(true)).toBe("loading");
  await new Promise((done) => setTimeout(done, 0));
  expect(select).toHaveBeenCalledTimes(1);
  draw(false);
  draw(true);
  draw(false);
  expect(watch).not.toHaveBeenCalled();
  release();
  await new Promise((done) => setTimeout(done, 0));
  expect(draw(false)).toBe("ready");
  expect(select).toHaveBeenCalledTimes(1);
  expect(watch.mock.calls).toEqual([[""]]);
});

it("releases a parked stream even if its first read fails and retries on return", async () => {
  const select = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  const watch = vi.fn(async (_id: string) => {});
  const client = { select, transport: { watch }, error: { set: vi.fn() } } as never;
  const hooks = new Hooks();
  const draw = (visible: boolean) => hooks.render(() => useFollowedChat(client, "bot-1", visible));
  draw(false);
  await new Promise((done) => setTimeout(done, 0));
  expect(draw(false)).toBe("failed");
  expect(watch.mock.calls).toEqual([[""]]);
  draw(true);
  await new Promise((done) => setTimeout(done, 0));
  expect(draw(true)).toBe("ready");
});

it("without rereadWhen, reads again each time it comes back, as before", async () => {
  const steps: string[] = [];
  const client = {
    select: vi.fn(async (id: string) => void steps.push(`select ${id}`)),
    transport: { watch: async (id: string) => void steps.push(`watch ${id}`) },
    error: { set: vi.fn() },
  } as never;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const hooks = new Hooks();
  const draw = (visible: boolean) => hooks.render(() => useFollowedChat(client, "c-1", visible));
  draw(true);
  await settle();
  draw(false);
  await settle();
  draw(true);
  await settle();
  expect(steps).toEqual(["select c-1", "watch ", "select c-1"]);
});
