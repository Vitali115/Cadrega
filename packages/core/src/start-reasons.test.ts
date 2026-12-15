import { afterEach, expect, it, vi } from "vitest";
import { Database } from "../../persistence/src/database";
import { Engine } from "./engine";
import { Orchestra } from "./orchestra";

// P1 of the sixth reading (docs/archive-compatibility.md, "Closed words"): where the start keeps or
// shows why something did not go on, closed words with parameters from closed sets. These are the
// caught-error sites the generated archives of the differential do not reach; the error carries a
// marker in its message, its code and its name, as a library's error naming a stored value would.
const marker = "zz_reason_marker";
const hostile = () => Object.assign(new Error(`${marker} /fixture/${marker}`), { code: marker, name: marker });
afterEach(() => vi.restoreAllMocks());

function fake(fields: Record<string, unknown>) {
  return Object.assign(Object.create(Orchestra.prototype), fields) as Record<string, any>;
}

it("names a native fork that could not be prepared in closed words", async () => {
  const unit = fake({
    get: (id: string) => (id === "copy" ? { id: "copy", forkOperationId: "op" } : { id }),
    host: {
      copy: async () => { throw hostile(); },
      storage: { forkOperation: async () => ({ id: "op", phase: "copying", sourceConversationId: "source", sourceTurnId: "turn", conversation: { id: "copy" } }) },
    },
  });
  const said = await unit.prepareNative("copy");
  expect(said).toBe("The fork could not be prepared (UNKNOWN)");
  // An OS or SQLite code is a bounded code: kept.
  unit.host.copy = async () => { throw Object.assign(new Error(marker), { code: "ENOSPC" }); };
  expect(await unit.prepareNative("copy")).toBe("The fork could not be prepared (ENOSPC)");
  // The source gone: its own words.
  unit.get = (id: string) => (id === "copy" ? { id: "copy", forkOperationId: "op" } : undefined);
  expect(await unit.prepareNative("copy")).toBe("the chat it is a copy of is gone");
});

it("stores a chat a fork could not copy with closed words", async () => {
  const updates: any[] = [];
  const fork = { id: "fork", title: marker, provider: "demo" };
  const original = { id: "original", title: marker, orchestra: { key: marker, parent: "source", root: "source", depth: 1 } };
  const op = { id: "op", phase: "ready", sourceConversationId: "source", cutoff: 0, conversation: { id: "fork" } };
  const unit = fake({
    get: (id: string) => (id === "fork" ? fork : { id }),
    require: (id: string) => (id === "fork" ? fork : { id }),
    refresh: async () => undefined,
    limits: { forkChats: "copy" },
    host: {
      storage: { forkOperation: async () => op, turns: async () => [] },
      update: (c: unknown) => updates.push(c),
      flush: async () => undefined,
      saveFork: async () => undefined,
    },
    startedBy: async () => [original],
    turnsAt: async () => ({ state: "idle" }),
    copy: async () => { throw hostile(); },
    stateOf: () => "idle",
    present: () => undefined,
    prepareCopies: () => undefined,
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await unit.forkedOnce(op, "copy");
  const chats = updates.at(-1)?.orchestraForked?.chats;
  expect(chats).toEqual([expect.objectContaining({ id: "original", error: "The copy could not be made (UNKNOWN)" })]);
  // The chat's title and key are there as themselves; the error's message is not.
  expect(JSON.stringify(updates.at(-1).orchestraForked)).not.toContain("/fixture/");
  // What was logged: the closed reason only.
  expect(JSON.stringify((console.warn as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain(marker);
});

it("keeps a started chat's refusal in closed words, a provider by its label", async () => {
  const db = new Database(":memory:");
  const storage = {
    ...Object.fromEntries(["inventoryPage", "turns", "session", "executions", "questions", "outbox", "append"].map((method) => [method, async (...args: unknown[]) => (db as any)[method](...args)])),
    onFailure() {},
  };
  const engine = new Engine(storage as never, { demo: (async () => undefined) as never }, { defaultCwd: "/fixture" } as never);
  try {
    const host = (engine as unknown as { orchestra: { host: { task: (...args: unknown[]) => string | undefined } } }).orchestra.host;
    const child = { id: "child", title: marker, provider: marker, model: marker, effort: marker, cwd: "/fixture", createdAt: 1, updatedAt: 1, state: "idle", runId: null };
    const parent = { id: "parent", title: marker };
    expect(host.task(child, parent, marker, false)).toBe("an unknown provider is not available");
    expect(host.task({ ...child, provider: "demo" }, parent, marker, false)).not.toContain(marker);
    // A turn that cannot open: the error's own message never becomes the refusal.
    (engine as unknown as { openTurn: () => never }).openTurn = () => { throw hostile(); };
    (engine as unknown as { require: (id: string) => unknown }).require = () => ({ ...child, provider: "demo" });
    const refused = host.task({ ...child, provider: "demo" }, parent, marker, false);
    expect(refused).toBe("It could not start (UNKNOWN)");
  } finally {
    await engine.close();
    db.close();
  }
});

it("tells an agent a fork failure by the code of what failed inside it, and keeps the list's own words", async () => {
  const { ForkFailure } = await import("./forks");
  const { caught, startError } = await import("../../persistence/src/start-words");
  // An OS failure inside the fork: its code, never its message.
  expect(caught(new ForkFailure(`${marker} raw`, "fork", Object.assign(new Error(marker), { code: "ENOSPC" })), "The copy could not be made ({code})")).toBe("The copy could not be made (ENOSPC)");
  // Words the list made inside it: kept as they are.
  expect(caught(new ForkFailure(`${marker} raw`, "fork", startError("Missing native checkpoint for {provider}", undefined, { provider: "claude" })), "The copy could not be made ({code})")).toBe("Missing native checkpoint for claude");
  // A message shaped like closed words, made by nobody: not kept.
  expect(caught(new Error(`It is working (tabella a, riga "k") ${marker}`), "It could not start ({code})")).toBe("It could not start (Error)");
  expect(caught(new Error(`demo is not available: tabella conversations, riga "${marker}`), "It could not start ({code})")).not.toContain(marker);
});
