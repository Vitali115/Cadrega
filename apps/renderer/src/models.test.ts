import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { Command, Loadout, ModelCatalog, Turn } from "@cadrega/contracts";
import { forkable } from "./ForkTurnAction";
import { MISTRAL_EFFORTS, MODELS_RETRY_MS, ModelStore, catalogModelKey, catalogModelLabel, effortLabel, mistralEffortOrder, opencodeModelLabel, opencodeProvider, pickerEffortLevels, pickerPermissionModes, selectionFor, thinkingLabel } from "./models";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const empty = (): ModelCatalog => ({ models: [], errors: {} });
it("uses only Antigravity's advertised effort levels and native defaults", () => {
  const model = { provider: "antigravity" as const, model: "native-model", label: "Native model", description: "From the runtime", efforts: ["low", "high"], effort: "high", fast: false, isDefault: true };
  expect(pickerEffortLevels(model)).toEqual(["low", "high"]);
  expect(pickerEffortLevels({ ...model, efforts: [], effort: "" })).toEqual(["auto"]);
  expect(selectionFor(model, { provider: "antigravity", model: "previous", effort: "ultra", fast: true })).toEqual({ provider: "antigravity", providerInstanceId: undefined, model: "native-model", effort: "high", fast: false });
  expect(thinkingLabel("adaptive")).toBe("adaptive");
  expect(thinkingLabel("")).toBe("Automatico");
  expect(pickerEffortLevels({ ...model, provider: "codex" })).toEqual(["low", "high", "max", "ultra"]);
  // GPT-6.3 Astra's own level past Ultra: kept where the model lists it, in its place, with its word.
  expect(pickerEffortLevels({ ...model, provider: "codex", efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] })).toEqual(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
  expect(thinkingLabel("persistent")).toBe("Persistente");
  expect(catalogModelLabel({ ...model, label: "Native model (High)" })).toBe("Native model (High)");
  expect(catalogModelLabel({ ...model, provider: "claude", label: "Native model (High)" })).toBe("Native model");
  expect(catalogModelKey({ ...model, model: "first-native-id" })).not.toBe(catalogModelKey({ ...model, model: "second-native-id" }));
  expect(catalogModelKey({ ...model, provider: "claude", model: "first-native-id" })).toBe(catalogModelKey({ ...model, provider: "claude", model: "second-native-id" }));
});
it("names OpenCode's provider/model ids gracefully and keeps each one apart", () => {
  const model = { provider: "opencode" as const, model: "opencode/big-pickle", label: "Big Pickle", description: "", efforts: ["low", "medium", "high"], effort: "medium", fast: false, isDefault: true };
  // The catalogue's own name, its level words and all: OpenCode's variants are its efforts.
  expect(catalogModelLabel(model)).toBe("Big Pickle");
  expect(catalogModelLabel({ ...model, label: "GPT-5 (high)" })).toBe("GPT-5 (high)");
  // No name, or only the id: the id read as words.
  expect(catalogModelLabel({ ...model, label: "opencode/big-pickle" })).toBe("Big Pickle");
  expect(catalogModelLabel({ ...model, label: "" })).toBe("Big Pickle");
  expect(opencodeModelLabel("anthropic/claude-sonnet-4-5")).toBe("Claude Sonnet 4.5");
  expect(opencodeModelLabel("zai/glm-5.3-flash-free", "glm-5.3-flash-free")).toBe("GLM 5.3 Flash Free");
  expect(opencodeModelLabel("openrouter/openai/gpt-oss-120b")).toBe("GPT OSS 120b");
  expect(opencodeModelLabel("deepseek-v4.1-flash-free")).toBe("Deepseek V4.1 Flash Free");
  expect(opencodeProvider("anthropic/claude-sonnet-4-5")).toBe("anthropic");
  expect(opencodeProvider("big-pickle")).toBe("");
  // One model through two providers: two rows, never merged by their name.
  const anthropic = { ...model, model: "anthropic/claude-sonnet-4-5", label: "Claude Sonnet 4.5" };
  expect(catalogModelKey(anthropic)).not.toBe(catalogModelKey({ ...anthropic, model: "openrouter/anthropic/claude-sonnet-4.5" }));
  // Its variants are the whole ladder: no Max or Ultra of the picker's own; none, Automatico alone.
  expect(pickerEffortLevels(model)).toEqual(["low", "medium", "high"]);
  expect(pickerEffortLevels({ ...model, efforts: [], effort: "" })).toEqual(["auto"]);
  expect(selectionFor(model, { provider: "opencode", model: "other", effort: "xhigh", fast: true })).toEqual({ provider: "opencode", providerInstanceId: undefined, model: "opencode/big-pickle", effort: "medium", fast: false });
});
it("offers OpenCode its own three permission modes, as the contracts give them", () => {
  expect(pickerPermissionModes("opencode", empty()).map((row) => row.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
});
it("forks an OpenCode turn at the message its provider confirmed", () => {
  const turn: Pick<Turn, "status" | "selection" | "endSeq" | "checkpoint"> = { status: "completed", selection: { provider: "opencode", model: "opencode/big-pickle", effort: "", fast: false }, endSeq: 12, checkpoint: { kind: "opencode-message", id: "msg_01" } };
  expect(forkable(turn)).toBe(true);
  expect(forkable({ ...turn, checkpoint: null })).toBe(false);
  expect(forkable({ ...turn, status: "running" })).toBe(false);
});
describe("Mistral Vibe", () => {
  const model = { provider: "mistral" as const, model: "devstral-2", label: "Devstral 2", description: "", efforts: ["high", "off", "max", "low", "medium"], effort: "medium", fast: false, isDefault: true };
  it("takes Vibe's thinking levels as its stops, off to max, and adds none of the picker's own", () => {
    expect(MISTRAL_EFFORTS).toEqual(["off", "low", "medium", "high", "max"]);
    expect(pickerEffortLevels(model)).toEqual(["off", "low", "medium", "high", "max"]);
    expect(pickerEffortLevels({ ...model, efforts: ["low", "high"] })).toEqual(["low", "high"]);
    expect(pickerEffortLevels({ ...model, efforts: [], effort: "" })).toEqual(["auto"]);
    // A level it does not know yet goes last, in the order it came.
    expect(mistralEffortOrder(["turbo", "max", "off", "extra"])).toEqual(["off", "max", "turbo", "extra"]);
    expect(thinkingLabel("off")).toBe("Spento");
    expect(effortLabel("off")).toBe("Off");
    expect(selectionFor(model, { provider: "mistral", model: "other", effort: "ultra", fast: true })).toEqual({ provider: "mistral", providerInstanceId: undefined, model: "devstral-2", effort: "medium", fast: false });
  });
  it("keeps each model by its id and its own name", () => {
    expect(catalogModelLabel({ ...model, label: "Devstral 2 (high)" })).toBe("Devstral 2 (high)");
    expect(catalogModelKey(model)).toBe("devstral-2");
    expect(catalogModelKey({ ...model, model: "devstral-2-local" })).not.toBe(catalogModelKey(model));
  });
  it("offers Vibe's three modes, less any its runtime withholds", () => {
    expect(pickerPermissionModes("mistral", empty()).map((row) => row.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
    // `enable_auto_approve = false`, or an organization's policy: auto-approve is not offered.
    expect(pickerPermissionModes("mistral", { ...empty(), permissionModes: { mistral: ["ask", "acceptEdits"] } }).map((row) => row.id)).toEqual(["ask", "acceptEdits"]);
    expect(pickerPermissionModes("mistral", { ...empty(), permissionModes: { mistral: [] } }).map((row) => row.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
  });
  it("forks a turn at its last assistant message, once Vibe confirmed it", () => {
    const turn: Pick<Turn, "status" | "selection" | "endSeq" | "checkpoint"> = { status: "completed", selection: { provider: "mistral", model: "devstral-2", effort: "", fast: false }, endSeq: 9, checkpoint: { kind: "mistral-assistant", id: "assistant-6f1c" } };
    expect(forkable(turn)).toBe(true);
    expect(forkable({ ...turn, checkpoint: null })).toBe(false);
    expect(forkable({ ...turn, status: "running" })).toBe(false);
  });
});
it("exposes only the permission modes advertised by the Antigravity runtime", () => {
  expect(pickerPermissionModes("antigravity", empty())).toEqual([]);
  expect(pickerPermissionModes("antigravity", { ...empty(), permissionModes: { antigravity: ["ask", "fullAccess"] } }).map((row) => row.id)).toEqual(["ask", "fullAccess"]);
  expect(pickerPermissionModes("claude", empty()).map((row) => row.id)).toEqual(["auto", "ask", "acceptEdits", "fullAccess"]);
});
it("offers Antigravity history forks only at closed turn boundaries and preserves native fork requirements elsewhere", () => {
  const turn: Pick<Turn, "status" | "selection" | "endSeq" | "checkpoint"> = { status: "completed", selection: { provider: "antigravity", model: "native-model", effort: "", fast: false }, endSeq: 42, checkpoint: null };
  for (const status of ["completed", "failed", "interrupted"] as const)
    expect(forkable({ ...turn, status })).toBe(true);
  expect(forkable({ ...turn, status: "running" })).toBe(false);
  expect(forkable({ ...turn, endSeq: null })).toBe(false);
  for (const provider of ["codex", "claude", "grok", "meta"] as const) {
    const native = { ...turn, selection: { ...turn.selection, provider } };
    expect(forkable(native)).toBe(false);
    expect(forkable({ ...native, checkpoint: { kind: "codex-turn", id: "native-cursor" } })).toBe(true);
  }
});
const saved: Loadout = {
  slots: [{ provider: "claude", providerInstanceId: "claude:work", model: "old-model", effort: "high", fast: false }, null, null, null, null],
  defaultSlot: 0,
};
function fixture(reads: Promise<ModelCatalog>[], loadout: Loadout | null = saved) {
  const error = new Cell<string | null>(null);
  const request = vi.fn((command: Command): Promise<unknown> => {
    if (command.method === "models.list") return reads.shift()!;
    if (command.method === "loadout.get") return Promise.resolve(loadout);
    if (command.method === "loadout.save") return Promise.resolve(null);
    throw new Error(`Unexpected request: ${command.method}`);
  });
  const store = new ModelStore({ request, error } as unknown as Client);
  return { store, request, error };
}

describe("ModelStore", () => {
  it("reads the catalog again when the accounts change, so a new account wears its colour at once", async () => {
    const one: ModelCatalog = { ...empty(), accounts: [{ id: "codex:default", provider: "codex" }] } as ModelCatalog;
    const two: ModelCatalog = { ...empty(), accounts: [{ id: "codex:default", provider: "codex" }, { id: "codex:work", provider: "codex" }] } as ModelCatalog;
    const error = new Cell<string | null>(null);
    const pushes = new Set<(push: { type: string }) => void>();
    const reads = [Promise.resolve(one), Promise.resolve(two)];
    const request = vi.fn((command: Command): Promise<unknown> => (command.method === "models.list" ? reads.shift()! : Promise.resolve(saved)));
    const store = new ModelStore({ request, error, pushes } as unknown as Client);
    // Not loaded: a push asks nothing of a window that never read the catalog.
    for (const fn of pushes) fn({ type: "accounts" });
    expect(request).not.toHaveBeenCalled();
    await store.load();
    for (const fn of pushes) fn({ type: "usage" });
    expect(request.mock.calls.filter(([c]) => c.method === "models.list")).toHaveLength(1);
    for (const fn of pushes) fn({ type: "accounts" });
    await vi.waitFor(() => expect(store.catalog.get().accounts).toHaveLength(2));
  });
  it("initializes an Antigravity-only installation from its reported default", async () => {
    const catalog: ModelCatalog = { ...empty(), models: [{ provider: "antigravity", model: "native-default", label: "Native default", description: "", efforts: ["adaptive"], effort: "adaptive", fast: false, isDefault: true }] };
    const { store } = fixture([Promise.resolve(catalog)], null);
    await store.load();
    expect(store.defaultSelection()).toMatchObject({ provider: "antigravity", model: "native-default", effort: "adaptive" });
    expect(store.loadout.get().slots).toHaveLength(5);
  });
  it("keeps the five-slot loadout bounded when every provider and the diagnostic stream is installed", async () => {
    const providers = ["codex", "claude", "grok", "meta", "antigravity", "demo"] as const;
    const catalog: ModelCatalog = { ...empty(), models: providers.map((provider) => ({ provider, model: `${provider}-native`, label: provider, description: "", efforts: [], effort: "", fast: false, isDefault: true })) };
    const { store, error } = fixture([Promise.resolve(catalog)], null);
    await store.load();
    expect(error.get()).toBeNull();
    expect(store.loadout.get().slots.map((slot) => slot?.provider)).toEqual(["codex", "claude", "grok", "meta", "antigravity"]);
  });
  it("coalesces concurrent loads and reads again when a forced refresh arrives in flight", async () => {
    const first = deferred<ModelCatalog>(), second = deferred<ModelCatalog>();
    const { store, request } = fixture([first.promise, second.promise]);
    const loading = store.load();
    expect(store.load()).toBe(loading);
    expect(store.load(true)).toBe(loading);
    expect(store.load(true)).toBe(loading);
    first.resolve(empty());
    await vi.waitFor(() => expect(request.mock.calls.filter(([c]) => c.method === "models.list")).toHaveLength(2));
    expect(store.loading.get()).toBe(true);
    const fresh = { ...empty(), accountErrors: { "claude:work": "Signed out" } };
    second.resolve(fresh);
    await loading;
    expect(store.catalog.get()).toEqual(fresh);
    expect(store.loading.get()).toBe(false);
    expect(request.mock.calls.filter(([c]) => c.method === "models.list").map(([c]) => c)).toEqual([
      { method: "models.list", refresh: false },
      { method: "models.list", refresh: true },
    ]);
    expect(request.mock.calls.filter(([c]) => c.method === "loadout.get")).toHaveLength(1);
  });

  it("keeps saved selections when their models are no longer listed and uses the cache until refreshed", async () => {
    const { store, request } = fixture([Promise.resolve(empty()), Promise.resolve(empty())]);
    await store.load();
    await store.load();
    expect(request.mock.calls.filter(([c]) => c.method === "models.list")).toHaveLength(1);
    await store.load(true);
    expect(store.loadout.get()).toEqual(saved);
    expect(store.defaultSelection()).toEqual(saved.slots[0]);
  });

  it("does not overwrite an edited loadout when a catalog refresh completes", async () => {
    const refresh = deferred<ModelCatalog>();
    const { store } = fixture([Promise.resolve(empty()), refresh.promise]);
    await store.load();
    const reading = store.load(true);
    const edited: Loadout = { ...saved, slots: [null, ...saved.slots.slice(1)] };
    store.save(edited);
    refresh.resolve(empty());
    await reading;
    expect(store.loadout.get()).toEqual(edited);
  });

  it("honors a queued refresh even when the previous read fails", async () => {
    const first = deferred<ModelCatalog>();
    const { store, error } = fixture([first.promise, Promise.resolve(empty())]);
    const reading = store.load();
    store.load(true);
    first.reject(new Error("Previous read failed"));
    await reading;
    expect(error.get()).toContain("Previous read failed");
    expect(store.catalog.get()).toEqual(empty());
    expect(store.loadout.get()).toEqual(saved);
    expect(store.loading.get()).toBe(false);
  });
});

// The bench's real round on the two Macs (24 Nov): a first read that failed once left the launcher
// refusing every Return until its page was made again. Now it is tried again by itself, said apart.
describe("a first read that fails", () => {
  function failing(failures: number) {
    const pushes = new Set<(p: { type: string }) => void>();
    const error = new Cell<string | null>(null);
    let left = failures;
    const request = vi.fn((command: Command): Promise<unknown> => {
      if (command.method === "loadout.get") return Promise.resolve(saved);
      if (command.method !== "models.list") return Promise.resolve(null);
      return left-- > 0 ? Promise.reject(new Error("relay hiccup")) : Promise.resolve(empty());
    });
    const store = new ModelStore({ pushes, request, error } as unknown as Client);
    const reads = () => request.mock.calls.filter(([c]) => c.method === "models.list").length;
    return { store, error, reads, push: (type: string) => { for (const fn of pushes) fn({ type }); } };
  }
  afterEach(() => vi.useRealTimers());

  it("is said «failed», tried again by itself after a short wait, then «read»; its error said once, not at each try", async () => {
    vi.useFakeTimers();
    const t = failing(2);
    expect(t.store.readState.get()).toBe("reading");
    await t.store.load();
    expect(t.store.readState.get()).toBe("failed");
    expect(t.store.isLoaded()).toBe(false);
    expect(t.error.get()).toContain("relay hiccup");
    t.error.set(null);
    await vi.advanceTimersByTimeAsync(MODELS_RETRY_MS[0]);
    expect(t.reads()).toBe(2);
    expect(t.store.readState.get()).toBe("failed");
    expect(t.error.get()).toBeNull();
    await vi.advanceTimersByTimeAsync(MODELS_RETRY_MS[1]);
    expect(t.reads()).toBe(3);
    expect(t.store.readState.get()).toBe("read");
    expect(t.store.isLoaded()).toBe(true);
    expect(t.store.loadout.get()).toEqual(saved);
    // Read: no more tries.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.reads()).toBe(3);
  });

  it("its tries are bounded; then the connection back (reset), the accounts changing or a refused Return try again at once", async () => {
    vi.useFakeTimers();
    const t = failing(1_000);
    await t.store.load();
    await vi.advanceTimersByTimeAsync(MODELS_RETRY_MS.reduce((a, b) => a + b, 0) + 60_000);
    const bounded = t.reads();
    expect(bounded).toBe(1 + MODELS_RETRY_MS.length);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.reads()).toBe(bounded);
    t.push("reset");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(bounded + 1);
    t.push("accounts");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.reads()).toBe(bounded + 2);
    await t.store.retry();
    expect(t.reads()).toBe(bounded + 3);
    // Each trigger starts the tries over: the next one comes after the first wait again.
    await vi.advanceTimersByTimeAsync(MODELS_RETRY_MS[0]);
    expect(t.reads()).toBe(bounded + 4);
  });

  it("a retry while a read is under way waits for that read, never a second one beside it; read, a retry reads nothing", async () => {
    const first = deferred<ModelCatalog>();
    const request = vi.fn((command: Command): Promise<unknown> => (command.method === "models.list" ? first.promise : Promise.resolve(saved)));
    const store = new ModelStore({ request, error: new Cell(null) } as unknown as Client);
    const reading = store.load();
    const again = store.retry();
    first.resolve(empty());
    await Promise.all([reading, again]);
    expect(request.mock.calls.filter(([c]) => c.method === "models.list")).toHaveLength(1);
    expect(store.readState.get()).toBe("read");
    await store.retry();
    expect(request.mock.calls.filter(([c]) => c.method === "models.list")).toHaveLength(1);
  });
});

// Sol's review of 6d1db0b3 (review-tests/tint-review.test.ts): the real ModelStore on deferred
// answers, no provider. Adapted: the fixture is named `pushed` beside this file's own, and each
// test ends by answering what it left asked; the assertions are Sol's.
describe("ModelStore and the accounts changing", () => {
  const cat = (name: string) => ({ models: [], errors: {}, accounts: [{ id: "codex:default", provider: "codex", name }] });
  function pushed() {
    const pushes = new Set<(p: { type: string }) => void>();
    const pending: ReturnType<typeof deferred<unknown>>[] = [];
    const request = vi.fn((q: Command) => {
      if (q.method !== "models.list") return Promise.resolve(null);
      const d = deferred<unknown>();
      pending.push(d);
      return d.promise;
    });
    const store = new ModelStore({ pushes, request, error: new Cell(null) } as unknown as Client);
    return { store, pending, request, push: (type = "accounts") => { for (const fn of pushes) fn({ type }); } };
  }
  it("an accounts push during the first load must not be lost", async () => {
    const t = pushed();
    const first = t.store.load();
    t.push();
    t.pending[0]!.resolve(cat("old"));
    await first;
    await Promise.resolve();
    expect(t.pending.length).toBe(2);
    t.pending[1]?.resolve(cat("new"));
    await vi.waitFor(() => expect((t.store.catalog.get().accounts as { name: string }[])[0]!.name).toBe("new"));
  });
  it("an accounts push during an in-flight reread must schedule a fresh read", async () => {
    const t = pushed();
    const first = t.store.load();
    t.pending[0]!.resolve(cat("initial"));
    await first;
    t.push();
    expect(t.pending.length).toBe(2);
    t.push();
    t.push();
    t.pending[1]!.resolve(cat("stale before last push"));
    await t.store.reread();
    await Promise.resolve();
    // One more read for the three pushes, not three.
    expect(t.pending.length).toBe(3);
    t.pending[2]?.resolve(cat("latest"));
    await vi.waitFor(() => expect((t.store.catalog.get().accounts as { name: string }[])[0]!.name).toBe("latest"));
    expect(t.pending.length).toBe(3);
  });
  it("a reconnect reset must refresh the already loaded accounts catalog", async () => {
    const t = pushed();
    const first = t.store.load();
    t.pending[0]!.resolve(cat("before disconnect"));
    await first;
    t.push("reset");
    expect(t.pending.length).toBe(2);
    t.pending[1]?.resolve(cat("after reconnect"));
    await vi.waitFor(() => expect((t.store.catalog.get().accounts as { name: string }[])[0]!.name).toBe("after reconnect"));
    // Never a provider asked for an invalidation: the core's catalog as it holds it.
    expect(t.request.mock.calls.filter(([q]) => q.method === "models.list").every(([q]) => !(q as { refresh?: boolean }).refresh)).toBe(true);
  });
});
