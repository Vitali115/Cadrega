import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_CODEX_ACCOUNT, type ModelDescriptor } from "@cadrega/contracts";
import { Catalog } from "./catalog";
import { CodexAccounts } from "./codex-accounts";
import { accountIdentity } from "./codex-instance";
import type { ClaudeAccounts } from "./claude-accounts";

vi.mock("./antigravity-protocol", () => ({ probeAntigravity: async () => ({ models: [] }) }));
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "catalog-probes-")); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function fixture(accounts: CodexAccounts) {
  const catalog = new Catalog(root, false, accounts, { list: async () => [] } as unknown as ClaudeAccounts);
  const providers = catalog as unknown as Record<"meta" | "grok" | "opencode" | "mistral", () => Promise<ModelDescriptor[]>>;
  const meta = vi.spyOn(providers, "meta").mockResolvedValue([]);
  const grok = vi.spyOn(providers, "grok").mockResolvedValue([]);
  const opencode = vi.spyOn(providers, "opencode").mockResolvedValue([]);
  const mistral = vi.spyOn(providers, "mistral").mockResolvedValue([]);
  return { catalog, meta, grok, opencode, mistral };
}
const status = (id: string) => ({ account: { type: "chatgpt", email: id + "@test.invalid" } });
const row = { model: "same", displayName: "Same", description: "", supportedReasoningEfforts: [], defaultReasoningEffort: "", isDefault: true };

it("shares the boot and refresh probes, pins each home and verifies identity before and after the models", async () => {
  const profiles = await Promise.all(["work", "changed", "wrong", "off"].map(async name => {
    const uuid = randomUUID(), id = "codex:" + uuid;
    await mkdir(join(root, uuid));
    return { id, name, revision: 1, storage: "file", enabled: name !== "off", identity: accountIdentity(status(id)) };
  }));
  await writeFile(join(root, "accounts.json"), JSON.stringify({ version: 1, accounts: profiles }));
  const calls: { id: string; methods: string[]; home?: string; cwd?: string }[] = [];
  let live = 0, peak = 0, changeAccounts = false;
  const accounts = new CodexAccounts(root, ({ instanceId: id, home }, cwd) => {
    const methods: string[] = [];
    calls.push({ id, methods, home, cwd });
    peak = Math.max(peak, ++live);
    return {
      send() {}, onMessage() {}, onExit() {}, async dispose() { live--; },
      async request<T>(method: string) {
        methods.push(method);
        const name = profiles.find(p => p.id === id)?.name;
        if (method === "account/read")
          return status(changeAccounts && (name === "wrong" || (name === "changed" && methods.includes("model/list"))) ? "foreign" : id) as T;
        if (method === "model/list") {
          await new Promise(resolve => setImmediate(resolve));
          return { data: [row], nextCursor: null } as T;
        }
        return {} as T;
      },
    };
  });
  await accounts.init();
  const { catalog } = fixture(accounts);
  // Orchestra starts reading accounts before the renderer asks for models.
  await accounts.list();
  const first = await catalog.list();
  expect(calls).toHaveLength(4);
  expect(first.models.map(m => m.providerInstanceId ?? DEFAULT_CODEX_ACCOUNT).sort())
    .toEqual([DEFAULT_CODEX_ACCOUNT, ...profiles.slice(0, 3).map(p => p.id)].sort());
  expect(await catalog.list()).toBe(first);
  changeAccounts = true;
  const refresh = catalog.list(true);
  expect(catalog.list(true)).toBe(refresh);
  const [next] = await Promise.all([refresh, accounts.list(true)]);
  expect(next.models.map(m => m.providerInstanceId ?? DEFAULT_CODEX_ACCOUNT)).toEqual([DEFAULT_CODEX_ACCOUNT, profiles[0]!.id]);
  expect(next.voiceAccounts).toEqual({ [DEFAULT_CODEX_ACCOUNT]: true, [profiles[0]!.id]: true });
  expect(Object.keys(next.accountErrors!).sort()).toEqual([profiles[1]!.id, profiles[2]!.id].sort());
  expect(JSON.stringify(next)).not.toContain("foreign");
  expect(calls).toHaveLength(8);
  for (const [index, { id, methods, home, cwd }] of calls.entries()) {
    expect(cwd).toBe(root);
    expect(home).toBe(id === DEFAULT_CODEX_ACCOUNT ? undefined : join(root, id.slice(6)));
    expect(methods).toEqual(index >= 4 && id === profiles[2]!.id ? ["initialize", "account/read"] :
      ["initialize", "account/read", "model/list", "account/read"]);
  }
  expect(peak).toBeLessThanOrEqual(2);
  expect(live).toBe(0);
  await accounts.update(profiles[0]!.id, { enabled: false });
  await accounts.close();
});

it("returns status while models are pending and holds the same lease through the last page", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const methods: string[] = [];
  const dispose = vi.fn(async () => {});
  const accounts = new CodexAccounts(root, () => ({
    send() {}, onMessage() {}, onExit() {}, dispose,
    async request<T>(method: string, params: unknown) {
      methods.push(method);
      if (method === "account/read") return status("user") as T;
      if (method === "model/list") {
        await gate;
        if ((params as { cursor?: string }).cursor === "page-2") throw new Error("private diagnostic");
        return { data: [row], nextCursor: "page-2" } as T;
      }
      return {} as T;
    },
  }));
  const { catalog } = fixture(accounts);
  const [account] = await accounts.list();
  expect(account?.state).toBe("connected");
  expect(dispose).not.toHaveBeenCalled();
  const refresh = catalog.list(true);
  release();
  const result = await refresh;
  expect(methods).toEqual(["initialize", "account/read", "model/list", "model/list"]);
  expect(dispose).toHaveBeenCalledOnce();
  expect(result.models).toEqual([]);
  expect(result.errors.codex).toBeTruthy();
  expect(JSON.stringify(result)).not.toContain("private diagnostic");
  expect((await accounts.list())[0]?.state).toBe("connected");
  await accounts.close();
});

it("publishes usable models first, coalesces late answers and ignores superseded probes", async () => {
  const { catalog, grok, meta, opencode } = fixture({ list: async () => [] } as unknown as CodexAccounts);
  const model: ModelDescriptor = { provider: "grok", model: "one", label: "One", description: "", efforts: [], effort: "", fast: false, isDefault: true };
  grok.mockResolvedValue([model]);
  let finish!: (models: ModelDescriptor[]) => void;
  let fail!: (error: Error) => void;
  meta.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  opencode.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  const late = catalog.onLate = vi.fn();
  const first = await catalog.list(true);
  expect(first.models).toEqual([model]);
  expect(first.errors.opencode).toBeUndefined();
  expect(late).not.toHaveBeenCalled();
  finish([{ ...model, provider: "meta" }]);
  fail(new Error("offline"));
  await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
  const after = await catalog.list();
  expect(after.models.map(m => m.provider)).toEqual(["grok", "meta"]);
  expect(after.errors.opencode).toBe("offline");
  expect(first.models).toEqual([model]);
  expect(first.errors.opencode).toBeUndefined();
  expect(opencode).toHaveBeenCalledOnce();
  opencode.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await catalog.list(true);
  const refreshed = await catalog.list(true);
  finish([{ ...model, provider: "opencode" }]);
  await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
  expect(await catalog.list()).toBe(refreshed);
  expect(late).toHaveBeenCalledOnce();
});
