/**
 * Mistral Vibe in the usage panel (`mistral:default`): its plan's monthly budget, a key's «API
 * key» plan, a sign-out said as such; Mistral's list prices; the ledger, which reads nothing of it.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageLimits } from "@cadrega/contracts";
import { ProviderFailure } from "../../../providers/src/failure";
import { mistralBudget, type MistralAccount } from "../../../providers/src/mistral-protocol";
import { MISTRAL_ACCOUNT_FRESH_MS, MISTRAL_USAGE_SIGNED_OUT, MistralUsage } from "./mistral";
import { UsageService } from "./service";
import { MISTRAL_RATES, lookup, price, type RateTable } from "./pricing";
import { Ledger } from "./ledger";
import { environmentOf } from "./report";
import bundled from "./rates.json";

const dirs: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "mistral-usage-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const RESET = Date.parse("2027-01-01T00:00:00Z");
const pro = (used = 42): MistralAccount => ({ plan: "Pro", credential: "login", email: "someone@example.invalid", budget: { usedPercent: used, resetsAt: RESET, payg: false } });
const BUDGET = (used: number) => ({ id: "budget", kind: "monthly", usedPercent: used, resetsAt: RESET, windowMinutes: 30 * 24 * 60 });

describe("Mistral Vibe's allowance", () => {
  it("is the catalog's fresh account, else one probe of Vibe's own, shared by reads at once", async () => {
    let now = Date.parse("2026-12-18T10:00:00Z");
    let account: MistralAccount = pro();
    const probe = vi.fn(async () => ({ account }));
    const usage = new MistralUsage({ probe, now: () => now });
    usage.observed(pro(40));
    expect((await usage.read()).limits).toEqual({ checkedAt: now, source: "probe", windows: [BUDGET(40)], plan: "Pro" });
    expect(probe).not.toHaveBeenCalled();
    now += MISTRAL_ACCOUNT_FRESH_MS;
    const [a, b] = await Promise.all([usage.read(), usage.read()]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a.limits).toMatchObject({ plan: "Pro", windows: [BUDGET(42)] });
    // The probe's reading stands in turn: no second process within five minutes.
    account = pro(60);
    expect((await usage.read()).limits.windows).toEqual([BUDGET(42)]);
    expect(probe).toHaveBeenCalledTimes(1);
    // A catalog probe that found nothing makes the next read ask Vibe.
    usage.observed(undefined);
    now += MISTRAL_ACCOUNT_FRESH_MS;
    expect((await usage.read()).limits.windows).toEqual([BUDGET(60)]);
  });

  it("says an API key's plan, billed by use, and a sign-out apart from a failed read", async () => {
    const key = new MistralUsage({ probe: async () => ({ account: { plan: "API key", credential: "key" } }) });
    expect((await key.read()).limits).toMatchObject({
      plan: "API key",
      windows: [],
      unavailable: { reason: "unsupported", message: expect.stringContaining("API key") },
    });
    const signedOut = new MistralUsage({
      probe: async () => {
        throw new ProviderFailure({ class: "auth", code: "not_logged_in", message: "Mistral Vibe is not signed in", evidence: "structured", retryable: false });
      },
    });
    expect((await signedOut.read()).limits).toMatchObject({ windows: [], unavailable: { reason: "signedOut", message: MISTRAL_USAGE_SIGNED_OUT } });
    // Vibe answered neither read, or the probe failed: a failure, so the last values stay (stale).
    await expect(new MistralUsage({ probe: async () => ({}) }).read()).rejects.toThrow(/did not report its account/);
    await expect(new MistralUsage({ probe: async () => Promise.reject(new Error("spawn vibe-acp ENOENT")) }).read()).rejects.toThrow(/ENOENT/);
  });

  it("is mistral:default in the usage service: read, then moved by each turn's budget", async () => {
    const dataDir = await temp();
    const usage = new MistralUsage({ probe: async () => ({ account: pro(42) }) });
    const read = vi.fn(async (_id: string, provider: string) => (provider === "mistral" ? usage.read() : Promise.reject(new Error("not this one"))));
    const service = new UsageService({
      dataDir,
      instances: () => [{ instanceId: "mistral:default", provider: "mistral", transcripts: [], enabled: true }],
      read,
      startDelay: 60_000,
    });
    service.refresh("mistral:default", true);
    const limits = async () => {
      for (let i = 0; i < 200; i++) {
        const account = service.snapshot().accounts.find((a) => a.instanceId === "mistral:default");
        if (account?.limits) return account.limits as UsageLimits;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error("no limits");
    };
    expect(await limits()).toMatchObject({ plan: "Pro", source: "probe", windows: [BUDGET(42)] });
    expect(read).toHaveBeenCalledWith("mistral:default", "mistral");
    // The turn's own report (mistral.ts `reportBudget`) moves the window, plan kept.
    service.observe("mistral:default", mistralBudget(pro(55))!);
    expect(service.snapshot().accounts[0]!.limits).toMatchObject({ plan: "Pro", source: "live", windows: [BUDGET(55)] });
    await service.close();
  });
});

describe("Mistral's prices", () => {
  const empty: RateTable = { fetchedAt: null, source: "litellm", models: {} };
  const million = { input: 1e6, cachedInput: 1e6, cacheWrite: 0, output: 1e6, reasoning: 0 };
  it("are Mistral's own for the models Vibe runs, by id and alias, whatever table is loaded", () => {
    for (const table of [empty, bundled as unknown as RateTable]) {
      for (const id of ["mistral-5-0-nano", "mistral-5-nano", "mistral-nano-5-0"]) expect(lookup(table, id)).toBe(MISTRAL_RATES["mistral-5-0-nano"]);
      for (const id of ["mistral-5-0-flash", "mistral-5-flash", "mistral-flash-5-0"]) expect(lookup(table, id)).toBe(MISTRAL_RATES["mistral-5-0-flash"]);
      for (const id of ["mistral-large-4-0", "mistral-large-4", "mistral/mistral-large-4-0", "Mistral-Large-4-0"]) expect(lookup(table, id)).toBe(MISTRAL_RATES["mistral-large-4-0"]);
    }
    // Per million tokens: input, cache read, output.
    expect(price(lookup(empty, "mistral-5-0-nano"), "", million)!.cost).toBeCloseTo(0.105 + 0.0125 + 0.3, 10);
    expect(price(lookup(empty, "mistral-5-0-flash"), "", million)!.cost).toBeCloseTo(0.21 + 0.025 + 0.6, 10);
    expect(price(lookup(empty, "mistral-large-4-0"), "", million)!.cost).toBeCloseTo(0.7 + 0.07 + 2.1, 10);
    // What the cache saved: the input's price less the cache read's.
    expect(price(lookup(empty, "mistral-large-4-0"), "", { ...million, input: 0, output: 0 })!.savings).toBeCloseTo(0.63, 10);
    // A cache write costs the input's price (Mistral charges none apart).
    expect(price(lookup(empty, "mistral-5-0-nano"), "", { input: 0, cachedInput: 0, cacheWrite: 1e6, output: 0, reasoning: 0 })!.cost).toBeCloseTo(0.105, 10);
  });

  it("leave unpriced what Mistral lists no price for", () => {
    for (const id of ["mistral-medium-latest", "mistral-medium-3.5", "mistral-medium", "zai-glm-5-3", "deepseek-v4-1-flash-1017", "mistral-large-latest"])
      expect(lookup(empty, id)).toBeNull();
    // A table that does price a model keeps its word.
    const own = { s: [1, 2, 3, 4, 5] as [number, number, number, number, number] };
    expect(lookup({ ...empty, models: { "mistral-5-0-nano": own } }, "mistral-5-0-nano")).toBe(own);
  });
});

describe("Mistral Vibe in the ledger", () => {
  it("is named, its folders read for nothing: Vibe keeps a running total per session, no record per response", async () => {
    const dir = await temp();
    const session = join(dir, "unified", "1f3e0c6a-2f5b-4f43-8f5d-0a1b2c3d4e5f");
    await mkdir(session, { recursive: true });
    await writeFile(join(session, "meta.json"), JSON.stringify({ session_id: "1f3e", token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_input_tokens: 0 } }));
    await writeFile(join(session, "messages.jsonl"), JSON.stringify({ role: "assistant", content: "ciao" }) + "\n");
    const ledger = new Ledger(":memory:");
    try {
      await ledger.scan([{ instanceId: "mistral:default", provider: "mistral", dir }], 0, { full: true });
      expect((ledger.db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n).toBe(0);
      expect((ledger.db.prepare("SELECT COUNT(*) AS n FROM responses").get() as { n: number }).n).toBe(0);
    } finally {
      ledger.close();
    }
    expect(environmentOf("mistral", null)).toBe("vibe-cli");
    expect(environmentOf("mistral", "cadrega_3")).toBe("cadrega");
  });
});
