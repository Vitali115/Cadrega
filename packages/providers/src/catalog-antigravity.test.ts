import { afterEach, expect, it, vi } from "vitest";
import type { ModelDescriptor, PermissionMode } from "@cadrega/contracts";
import type { CodexAccounts } from "./codex-accounts";
import type { ClaudeAccounts } from "./claude-accounts";
const native = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock("./antigravity-protocol", () => ({ probeAntigravity: native.probe }));
import { Catalog } from "./catalog";

afterEach(() => {
  vi.restoreAllMocks();
  native.probe.mockReset();
});
const model: ModelDescriptor = {
  provider: "antigravity",
  model: "from-native-config",
  label: "Native config model",
  description: "",
  efforts: ["adaptive", "high"],
  effort: "adaptive",
  fast: false,
  isDefault: true,
};
function catalog() {
  const env = { CADREGA_ANTIGRAVITY_HOME: "/tmp/isolated-test-profile" };
  const accounts = { list: async () => [] };
  const value = new Catalog(
    "/tmp",
    false,
    accounts as unknown as CodexAccounts,
    accounts as unknown as ClaudeAccounts,
    env,
  );
  const probes = value as unknown as {
    grok(): Promise<ModelDescriptor[]>;
    meta(): Promise<ModelDescriptor[]>;
    opencode(): Promise<ModelDescriptor[]>;
    mistral(): Promise<ModelDescriptor[]>;
  };
  const grok = vi.spyOn(probes, "grok").mockResolvedValue([]);
  vi.spyOn(probes, "meta").mockResolvedValue([]);
  vi.spyOn(probes, "opencode").mockResolvedValue([]);
  vi.spyOn(probes, "mistral").mockResolvedValue([]);
  return { value, env, grok };
}
it("discovers Antigravity models and permissions from its isolated runtime and refreshes both together", async () => {
  const modes: PermissionMode[] = ["ask", "fullAccess"];
  native.probe.mockResolvedValue({ models: [model], permissionModes: modes });
  const { value, env } = catalog();
  const result = await value.list();
  expect(result.models).toEqual([model]);
  expect(result.permissionModes).toEqual({ antigravity: modes });
  expect(native.probe).toHaveBeenCalledWith("/tmp", env);
  expect(await value.list()).toBe(result);
  expect(native.probe).toHaveBeenCalledTimes(1);
  native.probe.mockResolvedValue({
    models: [{ ...model, model: "new-native-config", efforts: [], effort: "" }],
    permissionModes: ["ask"],
  });
  const refreshed = await value.list(true);
  expect(refreshed.models.map((entry) => entry.model)).toEqual([
    "new-native-config",
  ]);
  expect(refreshed.permissionModes).toEqual({ antigravity: ["ask"] });
  expect(native.probe).toHaveBeenCalledTimes(2);
});
it("contains Antigravity startup failures without removing other providers' models or inventing a fallback", async () => {
  native.probe.mockRejectedValue(new Error("Antigravity sign-in required"));
  const { value, grok: probeGrok } = catalog();
  const grok: ModelDescriptor = {
    ...model,
    provider: "grok",
    model: "grok-native",
  };
  probeGrok.mockResolvedValue([grok]);
  const result = await value.list();
  expect(result.models).toEqual([grok]);
  expect(result.errors.antigravity).toContain("Antigravity sign-in required");
  expect(result.errors.grok).toBeUndefined();
  expect(result.permissionModes?.antigravity).toBeUndefined();
});

// Several Gemini accounts (antigravity-accounts.ts): each probed with its own profile; the first
// keeps untagged models (`antigravity:default`), the others carry their id and name.
it("probes each enabled Gemini account with its own profile and tags the others' models", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AntigravityAccounts } = await import("./antigravity-accounts");
  const root = mkdtempSync(join(tmpdir(), "gemini-catalog-"));
  try {
    const service = () => ({ busy: false, status: async () => ({ installed: true, state: "connected" as const }), refresh: async () => ({ installed: true, state: "connected" as const }), login: async () => ({ id: "x", status: "pending" as const }), loginStatus: (id: string) => ({ id, status: "pending" as const }), completeLogin: async (id: string) => ({ id, status: "completed" as const }), cancelLogin: async (id: string) => ({ id, status: "cancelled" as const }), close: async () => {} });
    const registry = new AntigravityAccounts({ root, service });
    const work = await registry.add("Lavoro");
    // Signed in, both: an account never signed in is not probed at all.
    const { mkdirSync: mk, writeFileSync: wr } = await import("node:fs");
    for (const id of ["antigravity:default", work.id]) { mk(join(registry.profile(id), "antigravity-acp"), { recursive: true }); wr(join(registry.profile(id), "antigravity-acp", "antigravity-oauth-token"), "{}"); }
    const off = await registry.add("Spento");
    await registry.update(off.id, { enabled: false });
    const env = { CADREGA_ANTIGRAVITY_HOME: "/tmp/isolated-test-profile" };
    const accounts = { list: async () => [] };
    const value = new Catalog("/tmp", false, accounts as unknown as CodexAccounts, accounts as unknown as ClaudeAccounts, env, registry);
    const probes = value as unknown as { grok(): Promise<ModelDescriptor[]>; meta(): Promise<ModelDescriptor[]>; opencode(): Promise<ModelDescriptor[]>; mistral(): Promise<ModelDescriptor[]> };
    vi.spyOn(probes, "grok").mockResolvedValue([]);
    vi.spyOn(probes, "meta").mockResolvedValue([]);
    vi.spyOn(probes, "opencode").mockResolvedValue([]);
    vi.spyOn(probes, "mistral").mockResolvedValue([]);
    native.probe.mockImplementation(async () => ({ models: [model], permissionModes: [] }));
    // Gemini's part may come after the others' (it never holds them): read once it has.
    const settled = async () => {
      const told = new Promise<void>((done) => { value.onLate = () => done(); });
      const first = await value.list(true);
      if (first.models.some((m) => m.provider === "antigravity") || first.errors.antigravity || Object.keys(first.accountErrors ?? {}).length) return first;
      await told;
      return value.list();
    };
    const result = await settled();
    expect(native.probe.mock.calls.map(([, e]) => e.CADREGA_ANTIGRAVITY_PROFILE_DIR)).toEqual([join(root, "profile"), registry.profile(work.id)]);
    const gemini = result.models.filter((m) => m.provider === "antigravity");
    expect(gemini.map((m) => [m.providerInstanceId, m.accountName])).toEqual([[undefined, undefined], [work.id, "Lavoro"]]);
    expect(result.accounts?.filter((a) => a.provider === "antigravity").map((a) => [a.name, a.state])).toEqual([["Gemini", "connected"], ["Lavoro", "connected"], ["Spento", "disabled"]]);
    // One account that does not answer has its own error; the provider's error only when none answers.
    native.probe.mockImplementation(async (_cwd: string, probeEnv: NodeJS.ProcessEnv) => probeEnv.CADREGA_ANTIGRAVITY_PROFILE_DIR === join(root, "profile") ? { models: [model] } : { models: [] });
    const partial = await settled();
    expect(partial.accountErrors?.[work.id]).toContain("Catalogo Gemini non disponibile");
    expect(partial.errors.antigravity).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// What waits for what (point 5 of the third reading): the other providers' models never wait for
// Gemini's checks; one runtime launch per account where a check just gave the same answer.
it("answers with the other providers' models without waiting for Gemini, then takes Gemini's when they come", async () => {
  const { mkdtempSync, mkdirSync: mk, writeFileSync: wr, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AntigravityAccounts } = await import("./antigravity-accounts");
  const root = mkdtempSync(join(tmpdir(), "gemini-order-"));
  try {
    // The account's own check is under way (the start's background check), slow as a launch offline.
    let checked = () => {};
    const checking = new Promise<void>((done) => { checked = done; });
    const answer = { models: [model], permissionModes: [] as PermissionMode[] };
    let launches = 0;
    const first = {
      busy: false,
      lastProbe: undefined as undefined | { at: number; result: { models: unknown[] } },
      status: async () => ({ installed: true, state: "connected" as const }),
      async refresh() { launches++; await checking; this.lastProbe = { at: Date.now(), result: answer }; return { installed: true, state: "connected" as const }; },
      observe(result: { models: unknown[] }) { this.lastProbe = { at: Date.now(), result }; },
      login: async () => ({ id: "x", status: "pending" as const }), loginStatus: (id: string) => ({ id, status: "pending" as const }), completeLogin: async (id: string) => ({ id, status: "completed" as const }), cancelLogin: async (id: string) => ({ id, status: "cancelled" as const }), close: async () => {},
    };
    const registry = new AntigravityAccounts({ root, first, service: () => first });
    mk(join(registry.profile("antigravity:default"), "antigravity-acp"), { recursive: true });
    wr(join(registry.profile("antigravity:default"), "antigravity-acp", "antigravity-oauth-token"), "{}");
    await registry.list(false, false); // the start: checked in the background
    const accounts = { list: async () => [] };
    const value = new Catalog("/tmp", false, accounts as unknown as CodexAccounts, accounts as unknown as ClaudeAccounts, {}, registry);
    const probes = value as unknown as { grok(): Promise<ModelDescriptor[]>; meta(): Promise<ModelDescriptor[]>; opencode(): Promise<ModelDescriptor[]>; mistral(): Promise<ModelDescriptor[]> };
    vi.spyOn(probes, "grok").mockResolvedValue([{ ...model, provider: "grok", model: "grok-fast" }]);
    vi.spyOn(probes, "meta").mockResolvedValue([]);
    vi.spyOn(probes, "opencode").mockResolvedValue([]);
    vi.spyOn(probes, "mistral").mockResolvedValue([]);
    native.probe.mockImplementation(async () => { launches++; return answer; });
    let late = 0;
    value.onLate = () => late++;
    const now = await value.list(true);
    // The others are there at once; Gemini is not yet, and nothing says it failed.
    expect(now.models.map((m) => m.provider)).toEqual(["grok"]);
    expect(now.errors.antigravity).toBeUndefined();
    checked();
    await new Promise((done) => setTimeout(done, 20));
    expect(late).toBe(1);
    const after = await value.list();
    expect(after.models.map((m) => m.provider).sort()).toEqual(["antigravity", "grok"]);
    // One launch: the check's; the catalog took its answer.
    expect(launches).toBe(1);
    expect(native.probe).not.toHaveBeenCalled();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
