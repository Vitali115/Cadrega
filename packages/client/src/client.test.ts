import { expect, it, vi } from "vitest";
import { Client, LaneWindow } from "./index";
import type { Bootstrap, Command, Item, Push, Transport, Turn } from "@cadrega/contracts";
function setup() {
  let listener: (p: Push) => void = () => {};
  const transport: Transport = {
    request: async <T>() => ({ items: [], before: null }) as T,
    subscribe: (l) => {
      listener = l;
      return () => {};
    },
  };
  const client = new Client(transport, () => {});
  return {
    client,
    push: (p: Push) => {
      listener(p);
      client.drain();
    },
  };
}
const item = (i: number, c = "c"): Omit<Item, "seq" | "order" | "length"> => ({
  id: String(i),
  conversationId: c,
  runId: "r",
  kind: "tool",
  title: "Output",
  text: "",
  provider: "codex",
  status: "running",
});
it("reconciles a terminal clock received during snapshot loading and ignores a stale start replay", async () => {
  let listener: (p: Push) => void = () => {},
    resolve!: (page: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  const client = new Client(
    {
      request: async <T>() => (await promise) as T,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    },
    () => {},
  );
  const turn: Turn = {
    id: "t",
    conversationId: "c",
    runId: "r",
    selection: { provider: "codex", model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/tmp",
    providerInstanceId: "codex:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1000,
    endedAt: null,
    startSeq: 1,
    endSeq: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  const selecting = client.select("c");
  listener({
    type: "events",
    events: [
      {
        type: "turn.completed",
        conversationId: "c",
        turnId: "t",
        status: "completed",
        endedAt: 13000,
        seq: 5,
      },
    ],
  });
  client.drain();
  resolve({
    items: [{ ...item(1), order: 2, seq: 2, length: 0 }],
    before: 2,
    turns: [turn],
  });
  await selecting;
  expect(client.turns.get("r")?.get()).toMatchObject({
    status: "completed",
    endedAt: 13000,
    endSeq: 5,
  });
  listener({
    type: "events",
    events: [{ type: "turn.started", conversationId: "c", turn, seq: 1 }],
  });
  client.drain();
  expect(client.turns.get("r")?.get().status).toBe("completed");
  await client.older();
  expect(client.turns.get("r")?.get()).toMatchObject({
    status: "completed",
    endedAt: 13000,
  });
  await client.select("");
  expect(client.turns.size).toBe(0);
  client.dispose();
});
it("notifies only the changed item and preserves the timeline index on deltas", async () => {
  const { client, push } = setup();
  await client.select("c");
  push({
    type: "events",
    events: Array.from({ length: 200 }, (_, i) => ({
      type: "item.start" as const,
      item: item(i),
      seq: i + 1,
    })),
  });
  const ids = client.ids.get();
  let changed = 0,
    unrelated = 0,
    index = 0;
  let layouts = 0;
  client.layout.subscribe(() => layouts++);
  client.items.get("50")!.subscribe(() => changed++);
  client.items.get("51")!.subscribe(() => unrelated++);
  client.ids.subscribe(() => index++);
  push({
    type: "events",
    events: Array.from({ length: 1000 }, (_, i) => ({
      type: "item.delta" as const,
      conversationId: "c",
      itemId: "50",
      text: "x",
      seq: 201 + i,
    })),
  });
  expect(client.ids.get()).toBe(ids);
  expect(changed).toBe(1);
  expect(unrelated).toBe(0);
  expect(index).toBe(0);
  expect(layouts).toBe(0);
  expect(client.items.get("50")!.get().text).toHaveLength(1000);
});
it("bounds mounted history state, ignores cold conversation output, and deduplicates replay", async () => {
  const { client, push } = setup();
  client.window = 240;
  await client.select("c");
  push({
    type: "events",
    events: Array.from({ length: 1000 }, (_, i) => ({
      type: "item.start" as const,
      item: { ...item(i), runId: `r${Math.floor(i / 10)}` },
      seq: i + 1,
    })),
  });
  expect(client.items.size).toBe(240);
  expect(client.ids.get()).toHaveLength(240);
  push({
    type: "events",
    events: [
      { type: "item.start", item: item(2000, "other"), seq: 1001 },
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "999",
        text: "x".repeat(40000),
        seq: 1002,
      },
    ],
  });
  expect(client.items.size).toBe(240);
  expect(client.items.get("999")!.get().text).toHaveLength(32768);
  push({
    type: "events",
    events: [
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "999",
        text: "duplicate",
        seq: 1002,
      },
    ],
  });
  expect(client.items.get("999")!.get().length).toBe(40000);
});

it("replays deltas received while a transcript snapshot is loading", async () => {
  let listener: (p: Push) => void = () => {},
    resolve!: (page: unknown) => void;
  const pagePromise = new Promise((r) => (resolve = r));
  const transport: Transport = {
    request: async <T>() => (await pagePromise) as T,
    subscribe: (fn) => {
      listener = fn;
      return () => {};
    },
  };
  const client = new Client(transport, () => {});
  const loading = client.select("c");
  listener({
    type: "events",
    events: [
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "1",
        text: " live",
        seq: 3,
      },
    ],
  });
  client.drain();
  resolve({
    items: [{ ...item(1), text: "snapshot", length: 8, seq: 2, order: 1 }],
    before: null,
  });
  await loading;
  expect(client.items.get("1")!.get().text).toBe("snapshot live");
});

it("applies what was held back while a page loaded before what came after it", async () => {
  let listener: (p: Push) => void = () => {},
    resolve!: (page: unknown) => void;
  const pagePromise = new Promise((r) => (resolve = r));
  const transport: Transport = {
    request: async <T>() => (await pagePromise) as T,
    subscribe: (fn) => {
      listener = fn;
      return () => {};
    },
  };
  const client = new Client(transport, () => {});
  const loading = client.select("c");
  // Saved after the core read the page: held back while it loads.
  listener({
    type: "events",
    events: [
      { type: "item.start", item: { ...item(1), text: "Leggo" }, seq: 3 },
      { type: "item.delta", conversationId: "c", itemId: "1", text: " il file", seq: 4 },
    ],
  });
  client.drain();
  // Saved later still, and no frame has drained it when the page lands.
  listener({
    type: "events",
    events: [{ type: "item.delta", conversationId: "c", itemId: "1", text: ", poi rispondo.", seq: 5 }],
  });
  resolve({ items: [], before: null });
  await loading;
  expect(client.items.get("1")!.get().text).toBe("Leggo il file, poi rispondo.");
});

it("ends the loading when its page fails, so live events and the next read come in", async () => {
  let listener: (p: Push) => void = () => {},
    fail = true;
  const transport: Transport = {
    request: async <T>(command: { method: string }) => {
      if (command.method !== "timeline.page") return [] as T;
      if (fail) throw new Error("core restarting");
      return { items: [{ ...item(1), status: "completed", seq: 5, order: 3, length: 0 }], before: null } as T;
    },
    subscribe: (fn) => {
      listener = fn;
      return () => {};
    },
  };
  const push = (p: Push) => {
    listener(p);
    client.drain();
  };
  const client = new Client(transport, () => {});
  const loading = client.select("c");
  push({ type: "events", events: [{ type: "item.start", item: item(1), seq: 3 }] });
  await expect(loading).rejects.toThrow("core restarting");
  // What was held back while it loaded is applied; what comes now comes in.
  expect(client.ids.get()).toEqual(["1"]);
  push({ type: "events", events: [{ type: "item.start", item: item(2), seq: 4 }] });
  expect(client.ids.get()).toEqual(["1", "2"]);
  // The next read brings the page.
  fail = false;
  await client.latest();
  expect(client.ids.get()).toEqual(["1"]);
  expect(client.items.get("1")!.get().status).toBe("completed");
});

it("reconciles part revisions racing a snapshot without notifying unrelated rows", async () => {
  let listener: (p: Push) => void = () => {},
    resolve!: (v: unknown) => void;
  const pending = new Promise((r) => (resolve = r));
  const client = new Client(
    {
      request: async <T>() => (await pending) as T,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    },
    () => {},
  );
  const loading = client.select("c");
  const part = { id: "body", kind: "output" as const, format: "text" as const };
  listener({
    type: "events",
    events: [
      {
        type: "item.part",
        conversationId: "c",
        itemId: "1",
        part,
        operation: "append",
        baseRevision: 0,
        revision: 1,
        text: "snapshot",
        seq: 2,
      },
      {
        type: "item.part",
        conversationId: "c",
        itemId: "1",
        part,
        operation: "replace",
        baseRevision: 1,
        revision: 2,
        text: "corrected 🪑",
        seq: 3,
      },
    ],
  });
  client.drain();
  resolve({
    items: [
      {
        ...item(1),
        text: "snapshot",
        length: 8,
        seq: 2,
        order: 1,
        parts: [
          {
            ...part,
            text: "snapshot",
            length: 8,
            revision: 1,
            order: 2,
            seq: 2,
          },
        ],
      },
    ],
    before: null,
  });
  await loading;
  expect(client.items.get("1")!.get().text).toBe("corrected 🪑");
  expect(client.items.get("1")!.get().length).toBe(11);
  expect(client.items.get("1")!.get().parts?.[0]?.revision).toBe(2);
  client.dispose();
});
it("keeps global diff totals independent of the item window, applies zero, and does not notify token layout", async () => {
  const { client, push } = setup();
  client.window = 240;
  await client.select("c");
  push({
    type: "events",
    events: Array.from({ length: 300 }, (_, i) => ({
      type: "item.start" as const,
      item: { ...item(i), runId: i < 60 ? `old${Math.floor(i / 10)}` : "r" },
      seq: i + 1,
    })),
  });
  let layout = 0;
  client.layout.subscribe(() => layout++);
  const diff = {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    revision: 1,
    state: "live" as const,
    attribution: "workspace-observed" as const,
    files: 500,
    additions: 700,
    deletions: 90,
    binaryFiles: 1,
    updatedAt: 1,
  };
  push({
    type: "events",
    events: [{ type: "workspace.diff", conversationId: "c", diff, seq: 301 }],
  });
  expect(client.ids.get()).toHaveLength(240);
  expect(client.diffCell("r").get()?.files).toBe(500);
  expect(layout).toBe(0);
  push({
    type: "events",
    events: [
      {
        type: "workspace.diff",
        conversationId: "c",
        diff: { ...diff, files: 0, additions: 0, deletions: 0, revision: 2 },
        seq: 302,
      },
    ],
  });
  push({
    type: "events",
    events: [{ type: "workspace.diff", conversationId: "c", diff, seq: 301 }],
  });
  expect(client.diffCell("r").get()?.files).toBe(0);
  expect(layout).toBe(0);
  client.dispose();
});

it("keeps the active diff subscription alive while paging to older turns", async () => {
  let listener = (_p: Push) => {},
    requests = 0;
  const activeDiff = {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    revision: 1,
    state: "live" as const,
    attribution: "workspace-observed" as const,
    files: 1,
    additions: 1,
    deletions: 0,
    binaryFiles: 0,
    updatedAt: 1,
  };
  const client = new Client(
    {
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
      request: async <T>() =>
        (++requests === 1
          ? {
              items: [{ ...item(1000), order: 1000, seq: 1000, length: 0 }],
              before: 1000,
              diffs: [activeDiff],
            }
          : {
              items: Array.from({ length: 240 }, (_, i) => ({
                ...item(i),
                runId: "old",
                order: i,
                seq: i,
                length: 0,
              })),
              before: null,
            }) as T,
    },
    () => {},
  );
  client.conversations.set([
    {
      id: "c",
      title: "Current",
      cwd: "/tmp",
      provider: "codex",
      model: "",
      state: "running",
      runId: "r",
      updatedAt: 1,
    },
  ]);
  client.window = 240;
  await client.select("c");
  const observed = client.diffCell("r");
  let notifications = 0;
  observed.subscribe(() => notifications++);
  await client.older();
  // The working run is never paged out, even past the window.
  expect(client.items.has("1000")).toBe(true);
  expect(client.ids.get()).toHaveLength(241);
  expect(client.diffCell("r")).toBe(observed);
  listener({
    type: "events",
    events: [
      {
        type: "workspace.diff",
        conversationId: "c",
        diff: { ...activeDiff, files: 2, revision: 2 },
        seq: 1001,
      },
    ],
  });
  client.drain();
  expect(observed.get()?.files).toBe(2);
  expect(notifications).toBe(1);
  client.dispose();
});

function windowed(total: number) {
  // A conversation of `total` records behind a transport that pages both ways.
  let listener = (_p: Push) => {};
  const all = Array.from({ length: total }, (_, i) => ({
    ...item(i),
    // Turns of ten records: pages and trims fall between them.
    runId: `r${Math.floor(i / 10)}`,
    order: i + 1,
    seq: i + 1,
    length: 0,
  }));
  const requests: { before?: number; after?: number }[] = [];
  const client = new Client(
    {
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
      request: async <T>(input: unknown) => {
        const command = input as { before?: number; after?: number };
        requests.push({ before: command.before, after: command.after });
        if (command.after !== undefined) {
          const rest = all.filter((i) => i.order > command.after!);
          const items = rest.slice(0, 60);
          return {
            items,
            before: items[0]?.order ?? null,
            after: rest.length > 60 ? items.at(-1)!.order : null,
          } as T;
        }
        const rest = all.filter((i) => i.order < (command.before ?? Infinity));
        const items = rest.slice(-60);
        return {
          items,
          before: rest.length > 60 ? items[0]!.order : null,
        } as T;
      },
    },
    () => {},
  );
  client.window = 240;
  const push = (p: Push) => {
    listener(p);
    client.drain();
  };
  return { client, push, all, requests };
}
it("stays live while earlier pages fit the window", async () => {
  const { client, push } = windowed(200);
  await client.select("c");
  await client.older();
  expect(client.ids.get()).toHaveLength(120);
  expect(client.live.get()).toBe(true);
  expect(client.after.get()).toBeNull();
  push({
    type: "events",
    events: [{ type: "item.start", item: item(900), seq: 900 }],
  });
  expect(client.ids.get().at(-1)).toBe("900");
});
it("slides away from the tail and rejoins it without losing live output", async () => {
  const { client, push, all } = windowed(400);
  await client.select("c");
  for (let i = 0; i < 4; i++) await client.older();
  expect(client.ids.get()).toHaveLength(240);
  expect(client.ids.get()[0]).toBe("100");
  expect(client.live.get()).toBe(false);
  expect(client.after.get()).toBe(340);
  // Saved while detached: it is read back from the store, not from the push.
  all.push({ ...item(400), order: 401, seq: 401, length: 0 });
  push({
    type: "events",
    events: [{ type: "item.start", item: item(400), seq: 401 }],
  });
  expect(client.items.has("400")).toBe(false);
  await client.newer();
  expect(client.live.get()).toBe(false);
  expect(client.ids.get().at(-1)).toBe("399");
  expect(client.before.get()).toBe(161);
  await client.newer();
  expect(client.live.get()).toBe(true);
  expect(client.after.get()).toBeNull();
  expect(client.ids.get().at(-1)).toBe("400");
  // One record over: the oldest whole run leaves, not a single record.
  expect(client.ids.get()).toHaveLength(231);
  push({
    type: "events",
    events: [
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "400",
        text: "x",
        seq: 402,
      },
    ],
  });
  expect(client.items.get("400")!.get().text).toBe("x");
});
it("keeps the live turn arriving while the reader is elsewhere, and trims whole runs once the view follows again", async () => {
  const { client, push, all } = windowed(60);
  await client.select("c");
  client.followTail = false;
  const live = Array.from({ length: 200 }, (_, i) => ({
    ...item(60 + i),
    runId: `r${Math.floor((60 + i) / 10)}`,
    order: 61 + i,
    seq: 61 + i,
    length: 0,
  }));
  all.push(...live);
  push({
    type: "events",
    events: live.map((i) => ({
      type: "item.start" as const,
      item: i,
      seq: i.seq,
    })),
  });
  // Nothing read leaves, and the window never detaches from the live turn.
  expect(client.ids.get()).toHaveLength(260);
  expect(client.ids.get()[0]).toBe("0");
  expect(client.live.get()).toBe(true);
  expect(client.after.get()).toBeNull();
  client.followTail = true;
  const next = { ...item(260), runId: "r26", order: 261, seq: 261, length: 0 };
  all.push(next);
  push({
    type: "events",
    events: [{ type: "item.start", item: next, seq: 261 }],
  });
  // Back at the tail, whole runs leave from the top until it fits.
  expect(client.ids.get()).toHaveLength(231);
  expect(client.ids.get()[0]).toBe("30");
  expect(client.before.get()).toBe(31);
  let emptied = false;
  client.ids.subscribe(() => (emptied ||= client.ids.get().length === 0));
  await client.latest();
  expect(emptied).toBe(false);
  expect(client.live.get()).toBe(true);
  expect(client.ids.get().at(-1)).toBe("260");
});
it("marks a run cut by a capped page until a later page reaches past it", async () => {
  const pages = [
    { items: [{ ...item(5), runId: "long", order: 5, seq: 5, length: 0 }], before: 5, cut: "long" },
    { items: [{ ...item(4), runId: "long", order: 4, seq: 4, length: 0 }], before: 4, cut: "long" },
    {
      items: [
        { ...item(2), runId: "short", order: 2, seq: 2, length: 0 },
        { ...item(3), runId: "long", order: 3, seq: 3, length: 0 },
      ],
      before: null,
    },
  ];
  const client = new Client(
    {
      subscribe: () => () => {},
      request: async <T>(command: { method: string }) =>
        (command.method === "timeline.page" ? pages.shift() : []) as T,
    },
    () => {},
  );
  await client.select("c");
  expect([...client.cut.get()]).toEqual([["long", "head"]]);
  await client.older();
  expect([...client.cut.get()]).toEqual([["long", "head"]]);
  await client.older();
  expect(client.cut.get().size).toBe(0);
});

it("routes a lane's events to its own window, opens lanes through the live connection and takes pushed summaries", async () => {
  let listener: (p: Push) => void = () => {};
  const commands: any[] = [];
  const client = new Client(
    {
      clientId: "conn-1",
      request: async <T>(command: any) => {
        commands.push(command);
        if (command.method === "timeline.page")
          return {
            items:
              command.scope === "A"
                ? [
                    {
                      ...item(50),
                      agent: { id: "A", activationId: "A" },
                      order: 50,
                      seq: 50,
                      length: 0,
                    },
                  ]
                : [],
            before: null,
          } as T;
        if (command.method === "executions.list") return [] as T;
        return {} as T;
      },
      subscribe: (l) => {
        listener = l;
        return () => {};
      },
    },
    () => {},
  );
  const push = (p: Push) => {
    listener(p);
    client.drain();
  };
  await client.select("c");
  expect(commands.find((c) => c.method === "timeline.page")?.scope).toBe(
    "root",
  );
  const context = { turnId: "t", runId: "r" };
  push({
    type: "events",
    events: [
      {
        type: "item.start",
        item: item(1),
        seq: 1,
        context: { ...context, scope: "root" },
      },
      {
        type: "item.start",
        item: { ...item(2), agent: { id: "A", activationId: "A" } },
        seq: 2,
        context: { ...context, scope: "A" },
      },
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "2",
        text: "child",
        seq: 3,
        context: { ...context, scope: "A" },
      },
    ],
  });
  expect(client.ids.get()).toEqual(["1"]);
  expect(client.layout.get()).toBe(1);
  const lane = client.lane("A");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(commands.find((c) => c.method === "events.scopes")).toEqual({
    method: "events.scopes",
    clientId: "conn-1",
    conversationId: "c",
    scopes: ["A"],
  });
  expect(lane.ids.get()).toEqual(["50"]);
  push({
    type: "events",
    events: [
      {
        type: "item.start",
        item: { ...item(60), agent: { id: "A", activationId: "A" } },
        seq: 60,
        context: { ...context, scope: "A" },
      },
      {
        type: "item.delta",
        conversationId: "c",
        itemId: "60",
        text: "more",
        seq: 61,
        context: { ...context, scope: "A" },
      },
      {
        type: "item.complete",
        conversationId: "c",
        itemId: "60",
        status: "completed",
        seq: 62,
        context: { ...context, scope: "A" },
      },
    ],
  });
  expect(lane.ids.get()).toEqual(["50", "60"]);
  expect(lane.items.get("60")!.get()).toMatchObject({
    text: "more",
    status: "completed",
  });
  expect(client.ids.get()).toEqual(["1"]);
  expect(client.layout.get()).toBe(1);
  push({
    type: "executions",
    conversationId: "c",
    executions: [
      {
        id: "A",
        conversationId: "c",
        runId: "r",
        kind: "agent",
        name: "Agent",
        parentId: null,
        status: "running",
        startSeq: 2,
        endSeq: null,
        lastSeq: 62,
        startedAt: null,
        endedAt: null,
        activations: [],
        items: 2,
        tools: 2,
        pending: 0,
      },
    ],
  });
  expect(client.executions.get().map((e) => e.id)).toEqual(["A"]);
  push({ type: "executions", conversationId: "other", executions: [] });
  expect(client.executions.get()).toHaveLength(1);
  // Two views on one agent share its lane: the first to let go leaves it open.
  expect(client.lane("A")).toBe(lane);
  client.closeLane("A");
  expect(client.lanes.get("A")).toBe(lane);
  client.closeLane("A");
  await new Promise((r) => setTimeout(r, 0));
  expect(commands.at(-1)).toEqual({
    method: "events.scopes",
    clientId: "conn-1",
    conversationId: "c",
    scopes: [],
  });
  expect(client.lanes.size).toBe(0);
});

it("reads its open lanes again when the same chat is selected again after missing their events (a parked tab shown again, a reset)", async () => {
  let listener: (p: Push) => void = () => {};
  const commands: Array<Record<string, any>> = [];
  const watched: string[] = [];
  // What the core holds of each lane: the parked tab hears none of it come.
  const held: Record<string, Item[]> = { A: [], B: [] };
  const child = (i: number, scope: string, runId = "r"): Item => ({
    ...item(i),
    runId,
    agent: { id: scope, activationId: scope },
    order: i,
    seq: i,
    length: 0,
  });
  const client = new Client(
    {
      clientId: "conn-park",
      watch: async (id: string) => void watched.push(id),
      request: async <T>(command: Record<string, any>) => {
        commands.push(command);
        if (command.method === "timeline.page") {
          if (command.scope === "root") return { items: [], before: null } as T;
          const all = held[command.scope] ?? [];
          if (command.before != null) {
            const older = all.filter((i) => i.order < command.before);
            return { items: older, before: null } as T;
          }
          const last = all.at(-1);
          const tail = last ? all.filter((i) => i.runId === last.runId) : [];
          return { items: tail, before: tail.length < all.length ? tail[0]!.order : null } as T;
        }
        if (command.method === "executions.list") return [] as T;
        if (command.method === "bootstrap")
          return { conversations: [], queue: [], outbox: [] } as unknown as T;
        return {} as T;
      },
      subscribe: (l) => {
        listener = l;
        return () => {};
      },
    } as Transport,
    () => {},
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await client.select("c");
  // Lane A opened while its agent had done nothing yet: read, and empty.
  const lane = client.lane("A");
  // Lane B read away from its tail: the reader paged back into an older run.
  held.B = [child(10, "B", "r1"), child(20, "B", "r2")];
  const paged = client.lane("B");
  paged.window = 1;
  await tick();
  await tick();
  expect([lane.read.get(), lane.ids.get()]).toEqual([true, []]);
  expect(paged.ids.get()).toEqual(["20"]);
  await paged.older();
  expect([paged.ids.get(), paged.live.get()]).toEqual([["10"], false]);

  // Parked: the tab follows no chat, and the agent's whole next activation passes unheard.
  await client.transport.watch!("");
  held.A = [child(30, "A"), child(31, "A"), child(32, "A")];
  held.B = [...held.B, child(40, "B", "r3")];
  expect(lane.ids.get()).toEqual([]);

  // Shown again: the same chat selected again.
  const before = commands.length;
  await client.select("c");
  await tick();
  const after = commands.slice(before);
  expect(watched.at(-1)).toBe("c");
  const told = after.findIndex((c) => c.method === "events.scopes");
  expect(after[told]).toEqual({ method: "events.scopes", clientId: "conn-park", conversationId: "c", scopes: ["A", "B"] });
  // The lane at its tail is read again, after the core knows it again; the paged one stays put.
  const reread = after.findIndex((c) => c.method === "timeline.page" && c.scope === "A");
  expect(reread).toBeGreaterThan(told);
  expect(after.some((c) => c.method === "timeline.page" && c.scope === "B")).toBe(false);
  expect(lane.ids.get()).toEqual(["30", "31", "32"]);
  expect(lane.read.get()).toBe(true);
  expect([paged.ids.get(), paged.live.get()]).toEqual([["10"], false]);
  // Still the same windows: the views holding them see the records.
  expect(client.lanes.get("A")).toBe(lane);

  // A connection made again (reset → bootstrap → select): the lane reads what it missed too.
  held.A = [...held.A, child(33, "A")];
  const beforeReset = commands.length;
  listener({ type: "reset" });
  for (let i = 0; i < 6; i++) await tick();
  const afterReset = commands.slice(beforeReset);
  expect(afterReset.some((c) => c.method === "events.scopes")).toBe(true);
  expect(afterReset.filter((c) => c.method === "timeline.page").map((c) => c.scope)).toEqual(["root", "A"]);
  expect(lane.ids.get()).toEqual(["30", "31", "32", "33"]);
});

it("sends folder leases in order, collapsed to what the views want", async () => {
  const sent: string[] = [];
  let release!: () => void;
  const transport: Transport = {
    clientId: "w1",
    request: async <T>(command: { method: string }) => {
      if (command.method.startsWith("workspace.")) {
        sent.push(command.method);
        // The first request is slow: later ones must wait for it.
        if (sent.length === 1) await new Promise<void>((r) => (release = r));
      }
      return undefined as T;
    },
    subscribe: () => () => {},
  };
  const client = new Client(transport, () => {});
  const stop = client.watchFolder("/repo", () => {});
  stop();
  const again = client.watchFolder("/repo", () => {});
  await new Promise((r) => setTimeout(r, 0));
  expect(sent).toEqual(["workspace.watch"]);
  release();
  await new Promise((r) => setTimeout(r, 0));
  // watch, unwatch, watch became one watch: the lease is still held.
  expect(sent).toEqual(["workspace.watch"]);
  again();
  await new Promise((r) => setTimeout(r, 0));
  expect(sent).toEqual(["workspace.watch", "workspace.unwatch"]);
});

it("keeps a conversation pushed while a bootstrap snapshot is on its way", async () => {
  let listener: (p: Push) => void = () => {},
    answer!: (b: unknown) => void;
  const chat = (id: string, patch = {}) => ({
    id,
    title: id,
    cwd: "/tmp",
    provider: "codex" as const,
    model: "",
    state: "completed" as const,
    runId: null,
    updatedAt: 1,
    ...patch,
  });
  const client = new Client(
    {
      request: async <T>(command: { method: string }) =>
        (command.method === "bootstrap"
          ? await new Promise<unknown>((r) => (answer = r))
          : { items: [], before: null }) as T,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    },
    () => {},
  );
  const loading = client.refresh();
  // Read while the snapshot, taken before the read, is still travelling.
  listener({
    type: "events",
    events: [
      { type: "conversation", conversation: chat("a", { readAt: 5 }), seq: 1 },
    ],
  });
  client.drain();
  answer({
    conversations: [chat("a"), chat("b")],
    approvals: [],
    outbox: [],
  });
  await loading;
  const rows = client.conversations.get();
  expect(rows.find((c) => c.id === "a")?.readAt).toBe(5);
  expect(rows.map((c) => c.id).sort()).toEqual(["a", "b"]);
  // A later snapshot is newer than that push again.
  const again = client.refresh();
  answer({
    conversations: [chat("a", { readAt: 9 }), chat("b")],
    approvals: [],
    outbox: [],
  });
  await again;
  expect(client.conversations.get().find((c) => c.id === "a")?.readAt).toBe(9);
});
it("the chat just left shows at once coming back, and what was just read is not read again", async () => {
  const row = (id: string, seq: number) => ({ ...item(Number(id), "w"), id, seq, order: seq });
  let pages = 0;
  const transport: Transport = {
    request: async <T>(command: unknown) => {
      if ((command as { method: string }).method !== "timeline.page") return [] as T;
      pages++;
      return { items: [row("1", 1)], before: null } as T;
    },
    subscribe: () => () => {},
  };
  const client = new Client(transport, () => {});
  await client.select("a");
  const read = pages;
  await client.warm(["b", "c"]);
  expect(pages).toBe(read + 2);
  // Just read, or in front: nothing to read.
  await client.warm(["b", "c", "a"]);
  expect(pages).toBe(read + 2);
  await client.select("b");
  const back = client.select("a");
  await Promise.resolve();
  expect(client.ids.get()).toEqual(["1"]);
  await back;
  client.dispose();
});
it("shows a warmed chat at once, then keeps its rows' cells when the fresh page lands", async () => {
  const row = (id: string, seq: number, text = "") => ({ ...item(Number(id), "w"), id, seq, order: seq, length: text.length, text, status: "completed" as const });
  let pages = 0,
    release!: () => void;
  const transport: Transport = {
    request: async <T>(command: unknown) => {
      const c = command as { method: string; conversationId?: string };
      if (c.method !== "timeline.page") return [] as T;
      pages++;
      // the warm read answers at once; the select's own read waits
      if (pages > 1) await new Promise<void>((r) => (release = r));
      return { items: [row("1", 1, "ciao"), row("2", 2, "mondo")], before: null } as T;
    },
    subscribe: () => () => {},
  };
  const client = new Client(transport, () => {});
  await client.warm(["w"]);
  const selecting = client.select("w");
  await Promise.resolve();
  // before the fresh page: the warm one is already there
  expect(client.ids.get()).toEqual(["1", "2"]);
  const cell = client.items.get("2");
  release();
  await selecting;
  expect(client.items.get("2")).toBe(cell);
  expect(pages).toBe(2);
  client.dispose();
});

it("counts each chat's images as the media push tells them, for pages that do not read the chat", () => {
  const { client, push } = setup();
  push({ type: "media", conversationIds: ["a", "b"] });
  push({ type: "media", conversationIds: ["a"] });
  expect(client.chatMedia.get()).toEqual({ a: 2, b: 1 });
  expect(client.mediaRevision.get()).toBe(0);
});

it("follows another chat for its lanes and summaries only, reading none of its timeline", async () => {
  let listener: (p: Push) => void = () => {};
  const commands: Array<Record<string, unknown>> = [];
  const watched: string[] = [];
  const client = new Client(
    {
      clientId: "conn-2",
      watch: async (id: string) => void watched.push(id),
      request: async <T>(command: Record<string, unknown>) => {
        commands.push(command);
        if (command.method === "timeline.page")
          return {
            items: [{ ...item(7, "child"), agent: { id: "A", activationId: "A" }, order: 7, seq: 7, length: 0 }],
            before: null,
          } as T;
        if (command.method === "executions.list") return [{ id: "A", conversationId: "child" }] as T;
        return {} as T;
      },
      subscribe: (l) => {
        listener = l;
        return () => {};
      },
    } as Transport,
    () => {},
  );
  const push = (p: Push) => {
    listener(p);
    client.drain();
  };
  await client.followLanes("child");
  expect(watched).toEqual(["child"]);
  // No page of its timeline: only its summaries.
  expect(commands.map((c) => c.method)).toEqual(["executions.list"]);
  expect(client.executions.get().map((e) => e.id)).toEqual(["A"]);
  const lane = client.lane("A");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  expect(commands).toContainEqual({ method: "events.scopes", clientId: "conn-2", conversationId: "child", scopes: ["A"] });
  expect(lane.ids.get()).toEqual(["7"]);
  const context = { turnId: "t", runId: "r" };
  push({
    type: "events",
    events: [
      { type: "item.start", item: item(1, "child"), seq: 8, context: { ...context, scope: "root" } },
      { type: "item.start", item: { ...item(8, "child"), agent: { id: "A", activationId: "A" } }, seq: 9, context: { ...context, scope: "A" } },
    ],
  });
  // The lane gets its records; the chat's own are let go.
  expect(lane.ids.get()).toEqual(["7", "8"]);
  expect(client.ids.get()).toEqual([]);
  expect(client.items.size).toBe(0);
  // A connection made again reads the lane again, still no timeline.
  const before = commands.length;
  push({ type: "reset" });
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const after = commands.slice(before);
  expect(after.some((c) => c.method === "bootstrap")).toBe(false);
  expect(after.filter((c) => c.method === "timeline.page").map((c) => c.scope)).toEqual(["A"]);
});

it("says when a chat's summaries and a lane's first page have been read, and keeps a chat's list while it is followed again", async () => {
  const commands: Array<Record<string, unknown>> = [];
  let lists: Array<(value: unknown) => void> = [];
  let pages: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  const client = new Client(
    {
      clientId: "conn-3",
      watch: async () => {},
      request: <T>(command: Record<string, unknown>) => {
        commands.push(command);
        if (command.method === "executions.list") return new Promise<T>((resolve) => lists.push(resolve as (value: unknown) => void));
        if (command.method === "timeline.page")
          return new Promise<T>((resolve, reject) => pages.push({ resolve: resolve as (value: unknown) => void, reject }));
        return Promise.resolve({} as T);
      },
      subscribe: () => () => {},
    } as Transport,
    () => {},
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // Before its list is read an empty list says nothing: a view says neither «none» nor a row gone.
  expect(client.executionsListed.get()).toBeNull();
  const first = client.followLanes("child");
  await tick();
  expect([client.executions.get(), client.executionsListed.get()]).toEqual([[], null]);
  lists.shift()!([{ id: "A", conversationId: "child" }]);
  await first;
  expect([client.executions.get().map((e) => e.id), client.executionsListed.get()]).toEqual([["A"], "child"]);

  // The same chat followed again with no lane open (its page shown again): the list read stays
  // on screen while it is read again. It was emptied first, and said «none» for that time.
  const again = client.followLanes("child");
  await tick();
  expect([client.executions.get().map((e) => e.id), client.executionsListed.get()]).toEqual([["A"], "child"]);
  lists.shift()!([{ id: "A", conversationId: "child" }, { id: "B", conversationId: "child" }]);
  await again;
  expect(client.executions.get().map((e) => e.id)).toEqual(["A", "B"]);

  // A lane: not read until its first page is, whatever its records; then read, and still so
  // while it is read again (the same chat followed again keeps it and what it shows).
  const lane = client.lane("A");
  await tick();
  expect([lane.read.get(), lane.ids.get()]).toEqual([false, []]);
  pages.shift()!.resolve({ items: [{ ...item(7, "child"), agent: { id: "A", activationId: "A" }, order: 7, seq: 7, length: 0 }], before: null });
  await tick();
  expect([lane.read.get(), lane.ids.get()]).toEqual([true, ["7"]]);
  const third = client.followLanes("child");
  await tick();
  await tick();
  expect(client.lane("A")).toBe(lane);
  client.closeLane("A");
  expect([lane.read.get(), lane.ids.get(), client.executions.get().length]).toEqual([true, ["7"], 2]);
  lists.shift()!([{ id: "A", conversationId: "child" }]);
  for (const page of pages.splice(0)) page.resolve({ items: [], before: null });
  await third;
  // A first page that fails is read too: its error is what the lane says, not a wait without end.
  const failing = client.lane("B");
  await tick();
  expect(failing.read.get()).toBe(false);
  pages.shift()!.reject(new Error("no such lane"));
  await tick();
  expect([failing.read.get(), failing.error.get()]).toEqual([true, "Error: no such lane"]);

  // Another chat is another list: nothing of the first is shown for it, and it is not read yet.
  const other = client.followLanes("other");
  await tick();
  expect([client.executions.get(), client.executionsListed.get()]).toEqual([[], null]);
  lists.shift()!([]);
  await other;
  expect([client.executions.get(), client.executionsListed.get()]).toEqual([[], "other"]);
});

it("renews 1,500 retained folders with one lease request in flight after a reset", async () => {
  const count = 1500;
  let push!: (p: Push) => void;
  let active = 0, peak = 0;
  const seen: string[] = [];
  let finished!: () => void;
  const client = new Client({
    clientId: "window-1",
    request: async <T>(cmd: { method: string; cwd?: string }) => {
      if (cmd.method === "workspace.watch") {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        seen.push(cmd.cwd!);
        active--;
        if (seen.length === count) finished();
      }
      return { conversations: [], approvals: [] } as T;
    },
    subscribe: fn => { push = fn; return () => {}; },
  }, () => {});
  const folders = Array.from({length: count}, (_, i) => "/project/" + i);
  let drained = new Promise<void>(resolve => { finished = resolve; });
  for (const cwd of folders) client.watchFolder(cwd, () => {});
  await drained;
  seen.length = 0;
  drained = new Promise<void>(resolve => { finished = resolve; });
  push({ type: "reset" });
  await drained;
  expect(seen).toEqual(folders);
  expect(peak).toBe(1);
});

it("a bootstrap in flight cannot mark the client ready after a fatal storage notice", async () => {
  let publish!: (push: Push) => void;
  let reply!: (value: Bootstrap) => void;
  const bootstrap = new Promise<Bootstrap>(resolve => { reply = resolve; });
  const client = new Client({
    request: async <T>() => (await bootstrap) as T,
    subscribe: listener => { publish = listener; return () => {}; },
  });
  const refreshed = client.refresh();
  const failure = "The storage does not answer. Recent writes may be unconfirmed. Restart Cadrega to reopen storage.";
  publish({ type: "reset", error: failure });
  reply({ conversations: [], approvals: [] } as unknown as Bootstrap);
  await refreshed;
  expect(client.error.get()).toBe(failure);
  expect(client.connected.get()).toBe(false);
});

it.each([null, "A newer error"])("clears only the restart notice after reconnecting (%s)", async newer => {
  let push!: (value: Push) => void;
  const client = new Client({
    request: async <T>() => ({ conversations: [], approvals: [] } as unknown as Bootstrap) as T,
    subscribe: listener => { push = listener; return () => {}; },
  });
  push({ type: "reset", error: "Riavvia Cadrega." });
  push({ type: "reset" });
  if (newer) client.error.set(newer);
  await new Promise(resolve => setImmediate(resolve));
  expect(client.connected.get()).toBe(true);
  expect(client.error.get()).toBe(newer);
});

it("resends the desired lease after losing the reply to an already recorded intent", async () => {
  vi.useFakeTimers();
  const delivered: string[] = [];
  const client = new Client({
    clientId: "window",
    request: async <T>(cmd: Command) => {
      delivered.push(cmd.method);
      if (delivered.length === 1 || delivered.length === 3) throw new Error("response lost");
      return {} as T;
    },
    subscribe: () => () => {},
  });
  try {
    const close = client.watchFolder("/repo", () => {});
    await vi.advanceTimersByTimeAsync(1000);
    close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toEqual(["workspace.watch", "workspace.watch", "workspace.unwatch", "workspace.unwatch"]);
  } finally {
    client.dispose();
    vi.useRealTimers();
  }
});

it("replays only the current lease intent under the identity the attached stream grants", async () => {
  const sent: Command[] = [];
  let push!: (p: Push) => void;
  const client = new Client({
    clientId: "window", streamLeases: true,
    subscribe: fn => { push = fn; return () => {}; },
    request: async <T>(cmd: Command) => { sent.push(cmd); return {} as T; },
  });
  try {
    const release = client.watchFolder("/old", () => {});
    client.watchFolder("/kept", () => {});
    await Promise.resolve();
    expect(sent).toEqual([]);
    const first = crypto.randomUUID(), second = crypto.randomUUID();
    push({ type: "workspace.lease", leaseId: first });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    release();
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    push({ type: "workspace.lease", leaseId: second });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(sent).toMatchObject([
      { cwd: "/old", method: "workspace.watch", leaseId: first },
      { cwd: "/kept", method: "workspace.watch", leaseId: first },
      { cwd: "/old", method: "workspace.unwatch", leaseId: first },
      { cwd: "/kept", method: "workspace.watch", leaseId: second },
    ]);
  } finally { client.dispose(); }
});

it("replays an active watch under a fresh grant even if an old-generation RPC hangs", async () => {
  vi.useFakeTimers();
  let push!: (message: Push) => void;
  let link!: (up: boolean) => void;
  let release!: () => void;
  const oldReply = new Promise<void>(resolve => { release = resolve; });
  const sent: Command[] = [];
  const signals: AbortSignal[] = [];
  const client = new Client({
    clientId: "window", streamLeases: true,
    onLink: listener => { link = listener; return () => {}; },
    subscribe: listener => { push = listener; return () => {}; },
    request: async <T>(command: Command, signal?: AbortSignal) => {
      signals.push(signal!);
      sent.push(command);
      if (sent.length === 1) await oldReply;
      return {} as T;
    },
  });
  const first = "11111111-1111-4111-8111-111111111111";
  const second = "22222222-2222-4222-8222-222222222222";
  try {
    client.watchFolder("/fixture", () => {});
    push({ type: "workspace.lease", leaseId: first });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    link(false);
    expect(signals[0]?.aborted).toBe(true);
    push({ type: "workspace.lease", leaseId: second });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals[1]?.aborted).toBe(false);
    expect(sent).toContainEqual(expect.objectContaining({ method: "workspace.watch", leaseId: second }));
  } finally { client.dispose(); release(); vi.useRealTimers(); }
});

it("shows a rejected record for the selected chat and clears that notice when the person switches", async () => {
  const message = "Cadrega non riesce a leggere il record richiesto: tabella turns, riga t.";
  const client = new Client({
    request: async <T>(command: Command) => {
      if (command.method === "executions.list") throw Object.assign(new Error(message),{status:422});
      return {items:[],turns:[],diffs:[],hasMore:false} as T;
    },
    subscribe: () => () => {},
  },() => {});
  await client.select("a");
  await expect(client.request({method:"executions.list",conversationId:"a"})).rejects.toThrow(message);
  expect(client.error.get()).toBe(message);
  await client.select("");
  expect(client.error.get()).toBe(null);
  await expect(client.request({method:"executions.list",conversationId:"a"})).rejects.toThrow(message);
  expect(client.error.get()).toBe(null);
});

// bot-remoto (REVISION 3, the conductor's decision on Sol's third reading): what the latest page the
// client read holds, and nothing else. A Bot chat page of another Computer certifies it (`chat.presented`).
it("holds the outcome of the latest page it read, moved by no event, until a new read answers", async () => {
  let listener: (p: Push) => void = () => {};
  const pages: Record<string, unknown> = {
    c: { items: [], before: null, state: { outcome: 3, seen: 2 } },
    old: { items: [], before: null },
  };
  let answer!: () => void;
  const held = new Promise<void>((r) => (answer = r));
  let first = true;
  const client = new Client(
    {
      request: async <T>(command: Command) => {
        if (command.method === "timeline.page" && command.conversationId === "c" && first) {
          first = false;
          await held;
        }
        return (command.method === "timeline.page" ? pages[command.conversationId] : []) as T;
      },
      subscribe: (l) => {
        listener = l;
        return () => {};
      },
    },
    () => {},
  );
  const record = (id: string, outcome: number) => ({ id, title: id, cwd: "/", provider: "codex", state: "idle", runId: null, updatedAt: outcome, outcome }) as never;
  const push = (...events: unknown[]) => {
    listener({ type: "events", events } as Push);
    client.drain();
  };
  const reading = client.select("c");
  push({ type: "conversation", conversation: record("c", 2), seq: 1 });
  expect(client.drawnOutcome.get(), "not answered yet").toBeNull();
  answer();
  await reading;
  expect(client.drawnOutcome.get(), "the page's marker").toBe(3);
  // The chat's own record, another chat's, the catalog's list: none of them moves it.
  push({ type: "conversation", conversation: record("c", 4), seq: 2 }, { type: "conversation", conversation: record("other", 9), seq: 3 });
  client.conversations.set([{ ...client.conversations.get().find((c) => c.id === "c")!, outcome: 7 }]);
  expect(client.drawnOutcome.get()).toBe(3);
  // A new read of its tail: cleared while it reads, then that page's marker.
  pages.c = { items: [], before: null, state: { outcome: 4, seen: 3 } };
  const again = client.select("c");
  expect(client.drawnOutcome.get()).toBeNull();
  await again;
  expect(client.drawnOutcome.get()).toBe(4);
  // A page with no marker (a core before wire 4): none.
  await client.select("old");
  expect(client.drawnOutcome.get()).toBeNull();
});

/* ---- Lanes read again, told to the core, and their summaries: Astra's review of 4d11cb1d7. */

const deferred = <T = unknown>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};
const flush = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const laneItem = (i: number, scope: string, runId = "r"): Item => ({
  ...item(i),
  runId,
  agent: { id: scope, activationId: scope },
  order: i,
  seq: i,
  length: 0,
});

it("keeps a lane its reader scrolled up in, with the older records paged in, when the chat is selected again (whole window)", async () => {
  const commands: Array<Record<string, any>> = [];
  // 101 records: the latest page holds the last run (100 records), the one before it is older.
  const held: Item[] = [laneItem(1, "B", "r1"), ...Array.from({ length: 100 }, (_, i) => laneItem(i + 2, "B", "r2"))];
  const client = new Client(
    {
      clientId: "conn-scroll",
      watch: async () => {},
      request: async <T>(command: Record<string, any>) => {
        commands.push(command);
        if (command.method === "timeline.page") {
          if (command.scope === "root") return { items: [], before: null } as T;
          const scoped = command.scope === "B" ? held : [laneItem(500, "A")];
          if (command.before != null) return { items: scoped.filter((i) => i.order < command.before), before: null } as T;
          const tail = scoped.filter((i) => i.runId === scoped.at(-1)!.runId);
          return { items: tail, before: tail.length < scoped.length ? tail[0]!.order : null } as T;
        }
        if (command.method === "executions.list") return [] as T;
        return {} as T;
      },
      subscribe: () => () => {},
    } as Transport,
    () => {},
  );
  await client.select("c");
  const reader = client.lane("B");
  const tail = client.lane("A");
  await flush();
  expect(reader.ids.get()).toHaveLength(100);
  await reader.older();
  // Still within its window: live, all 101 records, and the reader above the tail.
  expect([reader.ids.get().length, reader.live.get(), reader.window]).toEqual([101, true, 6000]);
  reader.followTail = false;
  const before = commands.length;
  await client.select("c");
  await flush();
  const pages = commands.slice(before).filter((c) => c.method === "timeline.page" && c.scope !== "root");
  // The lane at the tail is read again; the one read above it keeps its records and its place.
  expect(pages.map((c) => c.scope)).toEqual(["A"]);
  expect([reader.ids.get().length, reader.followTail]).toEqual([101, false]);
  expect(tail.ids.get()).toEqual(["500"]);
});

it("tells the core again a lane opened while followLanes waited for its connection, and reads it again", async () => {
  const commands: Array<Record<string, any>> = [];
  const connection = deferred<void>();
  let connected = false;
  let held: Item[] = [];
  const client = new Client(
    {
      clientId: "conn-follow",
      watch: async (id: string) => {
        if (id) await connection.promise;
        connected = !!id;
      },
      request: async <T>(command: Record<string, any>) => {
        commands.push(command);
        // The core knows no connection of this page for the chat until it is made.
        if (command.method === "events.scopes") return { subscribed: connected } as T;
        if (command.method === "timeline.page") return { items: held, before: null } as T;
        if (command.method === "executions.list") return [] as T;
        return {} as T;
      },
      subscribe: () => () => {},
    } as Transport,
    () => {},
  );
  const following = client.followLanes("child");
  await flush();
  const lane = client.lane("A");
  await flush();
  // Told before the connection existed, and read empty.
  expect(commands.filter((c) => c.method === "events.scopes")).toHaveLength(1);
  expect([lane.read.get(), lane.ids.get()]).toEqual([true, []]);
  held = [laneItem(7, "A")];
  connection.resolve();
  await following;
  await flush();
  const told = commands.filter((c) => c.method === "events.scopes");
  expect(told).toHaveLength(2);
  expect(told[1]).toEqual({ method: "events.scopes", clientId: "conn-follow", conversationId: "child", scopes: ["A"] });
  expect(commands.filter((c) => c.method === "timeline.page" && c.scope === "A")).toHaveLength(2);
  expect(lane.ids.get()).toEqual(["7"]);
});

it("tells the core its lanes one request at a time, so an older set never lands after a newer one, and tells it again after a failure", async () => {
  const sent: Array<{ scopes: string[]; answer: ReturnType<typeof deferred> }> = [];
  // The core replaces a connection's whole set with each request, as it gets it.
  let core: string[] = [];
  const client = new Client(
    {
      clientId: "conn-scopes",
      watch: async () => {},
      request: async <T>(command: Record<string, any>) => {
        if (command.method === "events.scopes") {
          const answer = deferred();
          sent.push({ scopes: command.scopes, answer });
          return (await answer.promise) as T;
        }
        if (command.method === "timeline.page") return { items: [], before: null } as T;
        if (command.method === "executions.list") return [] as T;
        return {} as T;
      },
      subscribe: () => () => {},
    } as Transport,
    () => {},
  );
  await client.select("c");
  client.lane("A");
  await flush();
  client.lane("B");
  await flush();
  // One on its way: the second set waits for it.
  expect(sent.map((s) => s.scopes)).toEqual([["A"]]);
  // However late the first arrives, the newer set follows it.
  core = sent[0]!.scopes;
  sent[0]!.answer.resolve({ subscribed: true });
  await flush();
  expect(sent.map((s) => s.scopes)).toEqual([["A"], ["A", "B"]]);
  core = sent[1]!.scopes;
  sent[1]!.answer.resolve({ subscribed: true });
  await flush();
  expect(core).toEqual(["A", "B"]);
  expect(sent).toHaveLength(2);
  // A failure is said, and not taken as told: the next change sends the whole set again.
  client.lane("C");
  await flush();
  sent[2]!.answer.reject(new Error("core away"));
  await flush();
  expect(client.error.get()).toContain("core away");
  client.closeLane("B");
  await flush();
  expect(sent.map((s) => s.scopes).at(-1)).toEqual(["A", "C"]);
  sent.at(-1)!.answer.resolve({ subscribed: true });
  await flush();
});

it("keeps what came while overlapping reads of a lane were on their way, and what an older read brought when the newer fails", async () => {
  const context = { turnId: "t", runId: "r", scope: "A" };
  const start = (i: number) => ({ type: "item.start" as const, item: laneItem(i, "A"), seq: i, context });
  // The newer read fails after the older one came: what the older brought, then what came meanwhile.
  {
    const reads: Array<ReturnType<typeof deferred>> = [];
    const lane = new LaneWindow(<T>() => {
      const read = deferred<T>();
      reads.push(read as ReturnType<typeof deferred>);
      return read.promise;
    }, "c", "A");
    const first = lane.open();
    lane.apply([start(10)]);
    const second = lane.latest();
    lane.apply([start(11)]);
    expect(lane.ids.get()).toEqual([]);
    reads[0]!.resolve({ items: [laneItem(5, "A")], before: null });
    await flush(1);
    // Still loading: what came waits for the last read.
    expect(lane.read.get()).toBe(false);
    reads[1]!.reject(new Error("gone for a moment"));
    await Promise.all([first, second]);
    expect(lane.ids.get()).toEqual(["5", "10", "11"]);
    expect(lane.read.get()).toBe(true);
    expect(lane.error.get()).toBe("Error: gone for a moment");
  }
  // The newer read comes first: the older one's page never replaces it, and nothing is shown twice.
  {
    const reads: Array<ReturnType<typeof deferred>> = [];
    const lane = new LaneWindow(<T>() => {
      const read = deferred<T>();
      reads.push(read as ReturnType<typeof deferred>);
      return read.promise;
    }, "c", "A");
    const first = lane.open();
    lane.apply([start(10)]);
    const second = lane.latest();
    lane.apply([start(11)]);
    reads[1]!.resolve({ items: [laneItem(5, "A"), laneItem(10, "A")], before: null });
    await flush(1);
    reads[0]!.resolve({ items: [laneItem(5, "A")], before: null });
    await Promise.all([first, second]);
    expect(lane.ids.get()).toEqual(["5", "10", "11"]);
    expect([lane.read.get(), lane.error.get()]).toEqual([true, null]);
  }
});

it("keeps summaries pushed while the list was being read: an older list never turns «completed» back to «running»", async () => {
  let listener: (p: Push) => void = () => {};
  const list = deferred<unknown>();
  const client = new Client(
    {
      watch: async () => {},
      request: async <T>(command: Record<string, any>) => {
        if (command.method === "executions.list") return (await list.promise) as T;
        if (command.method === "timeline.page") return { items: [], before: null } as T;
        return {} as T;
      },
      subscribe: (l) => {
        listener = l;
        return () => {};
      },
    } as Transport,
    () => {},
  );
  const summary = (status: "running" | "completed") => ({
    id: "A",
    conversationId: "c",
    runId: "r",
    kind: "agent" as const,
    name: "Agent",
    parentId: null,
    status,
    startSeq: 1,
    endSeq: status === "completed" ? 9 : null,
    lastSeq: 9,
    startedAt: null,
    endedAt: null,
    activations: [],
    items: 1,
    tools: 0,
    pending: 0,
  });
  await client.select("c");
  listener({ type: "executions", conversationId: "c", executions: [summary("completed")] });
  list.resolve([summary("running")]);
  await flush();
  expect(client.executions.get().map((e) => e.status)).toEqual(["completed"]);
  expect(client.executionsListed.get()).toBe("c");
});
