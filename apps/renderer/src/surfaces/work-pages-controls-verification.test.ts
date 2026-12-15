import { afterEach, expect, it, vi } from "vitest";
import type { ChatReference, DelegationRow, SurfaceContext } from "@cadrega/contracts";
import type { Client } from "@cadrega/client";

const runtime = vi.hoisted(() => ({ current: null as null | Hooks, send: vi.fn(async (_request: unknown) => {}) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: () => null,
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useMemo: (get: () => unknown) => get(),
  useState: (initial: unknown) => runtime.current!.state(initial),
  useEffect: (effect: () => void, deps: unknown[]) => runtime.current!.effect(effect, deps),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("../ui", () => ({ Icon: () => null, useCell: (cell: { get(): unknown }) => cell.get() }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("./bridge", () => ({ shell: { request: runtime.send } }));
import { ActivityDelegations } from "../ActivityDelegations";
import { ChatMention } from "../ChatMention";
import { surfaceContext } from "./context";

class Hooks {
  private index = 0;
  private slots: unknown[] = [];
  private effects: Array<() => void> = [];
  render<T>(component: () => T): T {
    this.index = 0;
    runtime.current = this;
    try { return component(); }
    finally { runtime.current = null; }
  }
  state(initial: unknown) {
    const index = this.index++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === "function" ? initial() : initial;
    return [this.slots[index], (next: unknown) => {
      this.slots[index] = typeof next === "function" ? next(this.slots[index]) : next;
    }];
  }
  effect(effect: () => void, deps: unknown[]) {
    const index = this.index++;
    const prior = this.slots[index] as unknown[] | undefined;
    if (!prior || deps.some((dep, i) => dep !== prior[i])) this.effects.push(effect);
    this.slots[index] = deps;
  }
  commit() { for (const effect of this.effects.splice(0)) effect(); }
}

type El = { type: ((props: any) => El) | string; props: Record<string, any> };
function find(node: unknown, test: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, test);
      if (match) return match;
    }
    return;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const el = node as El;
  return test(el) ? el : find(el.props.children, test);
}

const mini = "K".repeat(43);
const ref: ChatReference = { id: "same", title: "Analisi", computer: { pin: mini, name: "Mac mini" } };
const id = "00112233-4455-4677-8899-aabbccddeeff";
const since = 1_700_000_000_000;
const owner = "asking";
const job: DelegationRow = {
  delegationId: id, targetPin: mini, targetName: "Mac mini", phase: "working",
  reach: "reachable", since, createdAt: since, delivered: false, jobChatId: "different-job-id",
  stopSubject: { kind: "job", parent: owner, delegationId: id, phase: "working", since },
};
const visit = (exposure: number, fields?: Partial<SurfaceContext>) => surfaceContext.set({
  visible: true,
  remotePanel: { owner, exposure, executionId: null },
  chatReferences: { exposure, computers: [] },
  ...fields,
});
const flush = async () => { await import("./bridge"); for (let i = 0; i < 8; i++) await Promise.resolve(); };
const click = (el: El) => el.props.onClick({ stopPropagation() {} });
const chip = (hooks: Hooks, chat = ref) => hooks.render(() => ChatMention({ chat, source: owner, place: "queue" })) as El;
const display = (el: El, name: string) => find(el, (child) => child.props.className === name)?.props.children;
const draw = (hooks: Hooks, client: Client, rows = [job]) => hooks.render(() => ActivityDelegations({ client, owner, rows })) as El;
const action = (tree: El, name: string) => {
  const direct = find(tree, (child) => child.props[name] !== undefined);
  if (direct) return direct;
  const row = find(tree, (child) => typeof child.type === "function" && child.props.row?.delegationId === id)!;
  const rendered = new Hooks().render(() => (row.type as (props: unknown) => El)(row.props));
  return find(rendered, (child) => child.props[name] !== undefined)!;
};

afterEach(() => {
  vi.unstubAllGlobals();
  runtime.send.mockClear();
  surfaceContext.set({});
});

it("a queued remote chip sends OpenChatReference with the actual preload bridge shape", async () => {
  vi.stubGlobal("window", { cadregaDesktop: { shell: { request: runtime.send } } });
  visit(9);
  const hooks = new Hooks();
  const el = chip(hooks);
  hooks.commit();
  expect(el.type).toBe("button");
  click(el);
  await flush();
  expect(runtime.send).toHaveBeenCalledWith({ action: "OpenChatReference", ref, source: owner, exposure: 9, requestId: expect.any(Number) });
});

it("with a working bridge, identical chips in one visit give the result only to the pressed instance", async () => {
  // Supply the legacy global too so the test can reach the gesture logic on both old and corrected code.
  vi.stubGlobal("window", { cadregaShell: {}, cadregaDesktop: { shell: { request: runtime.send } } });
  visit(9);
  const left = new Hooks(), right = new Hooks();
  const a = chip(left), b = chip(right);
  left.commit();
  right.commit();
  click(b);
  await flush();
  const request = runtime.send.mock.calls[0]![0] as { requestId: number };
  visit(9, { chatReferenceResult: { requestId: request.requestId, source: owner, ref, status: "unreachable" } });
  expect(chip(left).props["data-chip-state"]).toBe("ready");
  expect(chip(right).props["data-chip-state"]).toBe("unreachable");
  expect(a.props["data-chat-chip"]).toBe(b.props["data-chat-chip"]);
});

it("ignores a late matching chip result in the first render of another visit", async () => {
  vi.stubGlobal("window", { cadregaShell: {}, cadregaDesktop: { shell: { request: runtime.send } } });
  visit(9);
  const hooks = new Hooks();
  const original = chip(hooks);
  hooks.commit();
  click(original);
  await flush();
  const request = runtime.send.mock.calls[0]![0] as { requestId: number };
  visit(10, { chatReferenceResult: { requestId: request.requestId, source: owner, ref, status: "unreachable" } });
  expect(chip(hooks).props["data-chip-state"]).toBe("ready");
});

it("Apri sends the drawn delegation subject, and a retired visit cannot send it", async () => {
  visit(9);
  const el = draw(new Hooks(), {} as Client);
  const open = action(el, "data-delegation-open");
  click(open);
  await flush();
  expect(runtime.send.mock.calls).toEqual([[{ action: "remote.panel", op: "job", owner, exposure: 9, delegationId: id }]]);
  visit(10);
  click(open);
  await flush();
  expect(runtime.send).toHaveBeenCalledOnce();
});

it.each(["data-delegation-stop", "data-stop-all"])("a retired remote page's %s handler cannot send against the old visit", async (name) => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "MacBook" } });
  visit(9);
  const request = vi.fn(async () => ({ stop: "asked" }));
  const drawn = draw(new Hooks(), { request } as unknown as Client);
  const control = action(drawn, name);
  surfaceContext.set({ visible: false, remotePanel: null });
  // Shell context is already retired. Invoke the callback captured in the previous commit.
  click(control);
  await flush();
  expect(request).not.toHaveBeenCalled();
});

it("a confirmed stop replaces the previous unconfirmed notice in its row", async () => {
  visit(9);
  const hooks = new Hooks();
  const request = vi.fn(async () => ({ stop: "asked", row: { ...job, reach: "unreachable" } }));
  const client = { request } as unknown as Client;
  const drawn = draw(hooks, client);
  hooks.commit();
  click(action(drawn, "data-delegation-stop"));
  await flush();
  const stopped = draw(hooks, client, [{ ...job, phase: "stopped", stopSubject: undefined, delivered: true }]);
  const item = find(stopped, (child) => typeof child.type === "function" && child.props.row?.delegationId === id)!;
  const row = new Hooks().render(() => (item.type as (props: unknown) => El)(item.props));
  expect(display(row, "activity-delegation-phase")).toBe("Fermato");
  expect(display(row, "activity-delegation-said")).toBeUndefined();
});

it("sends the drawn stop subject and shows the core's stale-subject refusal after a redraw", async () => {
  visit(9);
  const hooks = new Hooks();
  let reject!: (e: Error) => void;
  const request = vi.fn((_command: unknown) => new Promise((_resolve, no) => { reject = no; }));
  const client = { request } as unknown as Client;
  const first = draw(hooks, client);
  hooks.commit();
  click(action(first, "data-delegation-stop"));
  const later: DelegationRow = {
    ...job, phase: "waitingForPerson", since: since + 1,
    stopSubject: { ...job.stopSubject!, phase: "waitingForPerson", since: since + 1 },
  };
  draw(hooks, client, [later]);
  const refusal = "Il lavoro non è più quello mostrato: guarda di nuovo.";
  reject(new Error(refusal));
  await flush();
  expect(request.mock.calls).toEqual([[{ method: "delegation.stop", conversationId: owner, subject: job.stopSubject }]]);
  const current = draw(hooks, client, [later]);
  const item = find(current, (child) => typeof child.type === "function" && child.props.row?.delegationId === id)!;
  const row = new Hooks().render(() => (item.type as (props: unknown) => El)(item.props));
  expect(display(row, "activity-delegation-said")).toBe(refusal);
});

it("bulk-stop does not add a new row that arrives while the captured requests are outstanding", async () => {
  visit(9);
  const hooks = new Hooks();
  let release!: (value: unknown) => void;
  const request = vi.fn((_command: unknown) => new Promise((done) => { release = done; }));
  const client = { request } as unknown as Client;
  const first = draw(hooks, client);
  hooks.commit();
  click(action(first, "data-stop-all"));
  const nextId = "11112233-4455-4677-8899-aabbccddeeff";
  const newJob = { ...job, delegationId: nextId, stopSubject: { ...job.stopSubject!, delegationId: nextId } };
  draw(hooks, client, [job, newJob]);
  release({ stop: "asked" });
  await flush();
  expect(request.mock.calls).toEqual([[{ method: "delegation.stop", conversationId: owner, subject: job.stopSubject }]]);
});
