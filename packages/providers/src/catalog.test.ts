import { expect, it } from "vitest";
import { modelMatches } from "@cadrega/contracts";
import { codexModels, mergeClaudeModels } from "./catalog";

const FULL = ["low", "medium", "high", "xhigh", "max"];
const row = (value: string, resolvedModel: string, displayName: string, extra = {}) => ({
  value, resolvedModel, displayName, description: "Native account catalog", ...extra,
});
const current = [
  row("default", "claude-opus-5-5", "Default (recommended)", { supportsEffort: true, supportedEffortLevels: FULL, supportsFastMode: true }),
  row("opus", "claude-opus-5-5", "Opus 5.5", { supportsEffort: true, supportedEffortLevels: FULL, supportsFastMode: true }),
  row("fable", "claude-fable-5-1", "Fable 5.1", { supportsEffort: true, supportedEffortLevels: FULL }),
  row("sonnet", "claude-sonnet-5-5", "Sonnet 5.5", { supportsEffort: true, supportedEffortLevels: FULL }),
  row("haiku", "claude-haiku-5-5", "Haiku 5.5", { supportsEffort: true, supportedEffortLevels: FULL }),
  row("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001", "Haiku 4.5"),
];

it("uses only the current account's reported models, including Haiku 5.5 and its native effort levels", () => {
  const models = mergeClaudeModels(current);
  expect(models.filter(m => !m.secondary).map(m => m.label)).toEqual(["Opus 5.5", "Fable 5.1", "Sonnet 5.5", "Haiku 5.5"]);
  expect(models.filter(m => m.secondary).map(m => m.label)).toEqual(["Haiku 4.5"]);
  expect(models.find(m => m.model === "haiku")).toMatchObject({ efforts: FULL, effort: "high" });
  expect(models.some(m => m.unverified)).toBe(false);
  expect(models.some(m => m.model === "claude-opus-4-6[1m]")).toBe(false);
  expect(models.filter(m => m.isDefault)).toHaveLength(1);
});
it("puts a new generation the runtime reports first and its predecessor under other models (Fable 5.2, 2026-11-09)", () => {
  // CLI 2.1.321's own catalog: `fable` now runs Fable 5.2, Fable 5.1 keeps its id.
  const models = mergeClaudeModels([
    current[0]!, current[1]!,
    row("fable", "claude-fable-5-2", "Fable 5.2", { supportsEffort: true, supportedEffortLevels: FULL, supportsFastMode: true }),
    current[3]!, current[4]!,
    row("claude-fable-5-1", "claude-fable-5-1", "Fable 5.1", { supportsEffort: true, supportedEffortLevels: FULL }),
  ]);
  expect(models.filter(m => !m.secondary).map(m => m.label)).toEqual(["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"]);
  expect(models.filter(m => m.secondary).map(m => m.label)).toEqual(["Fable 5.1"]);
  expect(models.find(m => m.label === "Fable 5.2")).toMatchObject({ model: "fable", resolvedModel: "claude-fable-5-2", efforts: FULL, effort: "high", fastTier: "fast" });
  for (const model of ["fable", "claude-fable-5-2"])
    expect(modelMatches(models.find(m => m.label === "Fable 5.2")!, { provider: "claude", model })).toBe(true);
});
it("handles Claude SDK 0.3.354 Opus 5.6 and Sonnet 5.6 cleanly on both subscription and API-key descriptions", () => {
  // Subscription catalog from CLI 2.1.354: Opus 5.6 and Sonnet 5.6 lead, 5.5 predecessors move to secondary.
  const sub = mergeClaudeModels([
    { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "Opus 5.6 · For complex work and everyday tasks", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6", description: "For complex work and everyday tasks", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "claude-opus-5-5", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "For complex work and everyday tasks", supportsEffort: true, supportedEffortLevels: FULL, supportsFastMode: true },
    { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2", description: "For your toughest challenges", supportsEffort: true, supportedEffortLevels: FULL, supportsFastMode: true },
    { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6", description: "Most efficient for simpler tasks", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "claude-sonnet-5-5", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Most efficient for simpler tasks", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Fastest for quick answers", supportsEffort: true, supportedEffortLevels: FULL },
  ]);
  expect(sub.filter(m => !m.secondary).map(m => m.label)).toEqual(["Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5"]);
  expect(sub.filter(m => m.secondary).map(m => m.label)).toEqual(["Opus 5.5", "Sonnet 5.5"]);
  expect(sub.find(m => m.label === "Opus 5.6")).toMatchObject({ model: "default", resolvedModel: "claude-opus-5-6", isDefault: true, efforts: FULL, effort: "high" });
  expect(sub.find(m => m.label === "Sonnet 5.6")).toMatchObject({ model: "sonnet", resolvedModel: "claude-sonnet-5-6", efforts: FULL, effort: "high" });
  // API-key / default profile description in 0.3.354: "Use the default model (currently Opus 5.6) · $4/$20 per Mtok".
  const api = mergeClaudeModels([
    { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", description: "Use the default model (currently Opus 5.6) · $4/$20 per Mtok", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", description: "Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet", description: "Sonnet 5.6 · Most efficient for simpler tasks · $2/$10 per Mtok", supportsEffort: true, supportedEffortLevels: FULL },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", description: "Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok", supportsEffort: true, supportedEffortLevels: FULL },
  ]);
  expect(api.map(m => m.label)).toEqual(["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"]);
  expect(api[0]).toMatchObject({ model: "default", resolvedModel: "claude-opus-5-6", isDefault: true });
});
it("does not fill missing families or upgrade an account's older models from a static manifest", () => {
  const models = mergeClaudeModels([
    { value: "default", displayName: "Default (recommended)", description: "Opus 4.8 with 1M context · Most capable" },
    { value: "sonnet", displayName: "Sonnet", description: "Sonnet 4.6 · Daily tasks" },
    { value: "sonnet[1m]", displayName: "Sonnet (1M context)", description: "Sonnet 4.6 with 1M context · Daily tasks" },
    { value: "haiku", displayName: "Haiku", description: "Haiku 4.5 · Fastest" },
  ]);
  expect(models.map(m => m.label)).toEqual(["Opus 4.8", "Sonnet 4.6 200K", "Sonnet 4.6", "Haiku 4.5"]);
  expect(models.map(m => m.model)).toEqual(["default", "sonnet", "sonnet[1m]", "haiku"]);
  expect(models.every(m => !m.unverified)).toBe(true);
});
it("keeps a limited account catalog limited instead of deriving entitlement from a plan name", () => {
  const models = mergeClaudeModels(current.filter(m => ["sonnet", "haiku"].includes(m.value)));
  expect(models.map(m => m.label)).toEqual(["Sonnet 5.5", "Haiku 5.5"]);
  expect(models.some(m => /Opus|Fable/.test(m.label))).toBe(false);
  expect(mergeClaudeModels([])).toEqual([]);
});
it("prefers the default alias regardless of report order and keeps explicit identifiers usable", () => {
  const models = mergeClaudeModels([current[1]!, current[0]!]);
  expect(models).toHaveLength(1);
  expect(models[0]).toMatchObject({ model: "default", resolvedModel: "claude-opus-5-5", isDefault: true });
  expect(models[0]!.aliases).toEqual(expect.arrayContaining(["opus", "claude-opus-5-5"]));
  for (const model of ["default", "opus", "claude-opus-5-5"])
    expect(modelMatches(models[0]!, { provider: "claude", model })).toBe(true);
  expect(modelMatches({ ...models[0]!, providerInstanceId: "claude:A" }, { provider: "claude", providerInstanceId: "claude:B", model: "opus" })).toBe(false);
});
it("merges redundant native 1M spellings without inventing an unreported 1M option for older models", () => {
  const models = mergeClaudeModels([
    row("default", "claude-opus-5-5[1m]", "Opus 5.5"),
    row("opus", "claude-opus-5-5", "Opus 5.5"),
    row("claude-opus-4-6", "claude-opus-4-6", "Opus 4.6"),
  ]);
  expect(models).toHaveLength(2);
  expect(models[0]!.aliases).toContain("claude-opus-5-5");
  expect(models[1]).toMatchObject({ model: "claude-opus-4-6", label: "Opus 4.6 200K", secondary: true });
  expect(models.some(m => m.model === "claude-opus-4-6[1m]")).toBe(false);
});
it("uses capability metadata rather than guessing effort or Fast support from a model family", () => {
  const models = mergeClaudeModels([
    row("haiku", "claude-haiku-5-5", "Haiku 5.5", { supportedEffortLevels: ["low", "medium"], supportsEffort: true }),
    row("old", "claude-haiku-4-5", "Haiku 4.5", { supportsEffort: false, supportedEffortLevels: ["high"] }),
  ]);
  expect(models[0]).toMatchObject({ effort: "low", efforts: ["low", "medium"] });
  expect(models.every(m => !m.fastTier)).toBe(true);
  expect(models[1]).toMatchObject({ effort: "", efforts: [] });
});
it("keeps unknown future and custom models reported by the native runtime", () => {
  const models = mergeClaudeModels([
    row("nova", "custom-nova", "Nova 1"),
    row("nova[1m]", "custom-nova-2", "Nova 2 with 1M context"),
  ]);
  expect(models.map(m => [m.model, m.label])).toEqual([["nova", "Nova 1"], ["nova[1m]", "Nova 2"]]);
});

const codexModel = (
  model: string,
  displayName: string,
  extra: Partial<Parameters<typeof codexModels>[0][number]> = {},
) => ({
  model,
  displayName,
  description: "",
  isDefault: false,
  supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map(
    (reasoningEffort) => ({ reasoningEffort }),
  ),
  defaultReasoningEffort: "medium",
  serviceTiers: [{ id: "priority", name: "Fast" }],
  additionalSpeedTiers: ["fast"],
  upgrade: null,
  ...extra,
});
/** Codex's list for this account on 2026-09-22, before GPT-6 Sol and Luna. */
const listed = [
  codexModel("gpt-6-astra", "GPT-6-Astra", { isDefault: true }),
  codexModel("gpt-reserve", "GPT-Reserve", { hidden: true }),
  codexModel("gpt-5.6-sol", "GPT-5.6-Sol", { defaultReasoningEffort: "low" }),
  codexModel("gpt-5.6-terra", "GPT-5.6-Terra"),
  codexModel("gpt-5.6-luna", "GPT-5.6-Luna"),
  codexModel("gpt-5.5", "GPT-5.5", { upgrade: "gpt-5.6-sol" }),
  codexModel("codex-auto-review", "Codex Auto Review", { hidden: true }),
];

it("lists Codex's models as the server gives them, superseded ones apart", () => {
  const models = codexModels(listed);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual([
    "GPT-6 Astra",
    "GPT-5.6 Sol",
    "GPT-5.6 Terra",
    "GPT-5.6 Luna",
  ]);
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual([
    "GPT-5.5",
  ]);
  expect(models[0]).toMatchObject({
    provider: "codex",
    model: "gpt-6-astra",
    isDefault: true,
    effort: "medium",
    efforts: FULL,
    fastTier: "priority",
  });
  expect(models.find((m) => m.model === "gpt-5.6-sol")!.effort).toBe("low");
});

/** The same list once GPT-6 Sol and Luna reached the account, that evening. */
const listedGpt6 = [
  listed[0]!,
  codexModel("gpt-6-sol", "GPT-6-Sol"),
  codexModel("gpt-6-luna", "GPT-6-Luna"),
  codexModel("gpt-5.6-sol", "GPT-5.6-Sol"),
  codexModel("gpt-5.6-terra", "GPT-5.6-Terra"),
  codexModel("gpt-5.6-luna", "GPT-5.6-Luna"),
  listed[5]!,
];
const gpt6Main = ["GPT-6 Astra", "GPT-6 Sol", "GPT-5.6 Terra", "GPT-6 Luna"];
const gpt6Others = ["GPT-5.6 Sol", "GPT-5.6 Luna", "GPT-5.5"];

it("keeps GPT-5.6 Terra between Sol and Luna while GPT-6 has no Terra", () => {
  const models = codexModels(listedGpt6);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual(
    gpt6Main,
  );
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual(
    gpt6Others,
  );
});

/** The list Codex 0.159.2 gets for this account on 2026-09-30, with GPT-6.1 Sol. */
const listedGpt61 = [
  codexModel("gpt-6.1-sol", "GPT-6.1-Sol", {
    isDefault: true,
    supportedReasoningEfforts: [...FULL, "ultra"].map((reasoningEffort) => ({
      reasoningEffort,
    })),
  }),
  codexModel("gpt-6-astra", "GPT-6-Astra"),
  codexModel("gpt-6-sol", "GPT-6-Sol"),
  codexModel("gpt-6-luna", "GPT-6-Luna"),
  codexModel("gpt-reserve", "GPT-Reserve", { hidden: true }),
  codexModel("gpt-5.6-sol", "GPT-5.6-Sol"),
  codexModel("gpt-5.6-terra", "GPT-5.6-Terra"),
  codexModel("gpt-5.6-luna", "GPT-5.6-Luna"),
  codexModel("gpt-5.5", "GPT-5.5", { upgrade: "gpt-6.1-sol" }),
  codexModel("codex-auto-review", "Codex Auto Review", { hidden: true }),
];

it("puts GPT-6.1 Sol in the main list and GPT-6 Sol under other models", () => {
  const models = codexModels(listedGpt61);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual([
    "GPT-6 Astra",
    "GPT-6.1 Sol",
    "GPT-5.6 Terra",
    "GPT-6 Luna",
  ]);
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual([
    "GPT-6 Sol",
    "GPT-5.6 Sol",
    "GPT-5.6 Luna",
    "GPT-5.5",
  ]);
  expect(models.find((m) => m.model === "gpt-6.1-sol")).toMatchObject({
    isDefault: true,
    efforts: [...FULL, "ultra"],
    fastTier: "priority",
  });
});

it("reads generations from the ids, whatever successors the server hints", () => {
  // During the rollout the server pointed GPT-5.6 Terra at GPT-6 Sol, then
  // dropped every GPT-5.6 hint; the lists must not move with it.
  const hinted: Record<string, string> = {
    "gpt-5.6-sol": "gpt-6-sol",
    "gpt-5.6-terra": "gpt-6-sol",
    "gpt-5.6-luna": "gpt-6-luna",
  };
  const models = codexModels(
    listedGpt6.map((m) =>
      hinted[m.model] ? { ...m, upgrade: hinted[m.model] } : m,
    ),
  );
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual(
    gpt6Main,
  );
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual(
    gpt6Others,
  );
});

it("moves GPT-5.6 Terra under other models once a GPT-6 Terra is listed", () => {
  const models = codexModels([
    ...listedGpt6,
    codexModel("gpt-6-terra", "GPT-6-Terra"),
  ]);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual([
    "GPT-6 Astra",
    "GPT-6 Sol",
    "GPT-6 Terra",
    "GPT-6 Luna",
  ]);
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual([
    "GPT-5.6 Sol",
    "GPT-5.6 Terra",
    "GPT-5.6 Luna",
    "GPT-5.5",
  ]);
});
it("shows GPT-6.1 Terra only when the account's native catalog advertises it", () => {
  const models = codexModels([...listedGpt61, codexModel("gpt-6.1-terra", "GPT-6.1-Terra")]);
  expect(models.filter(m => !m.secondary).map(m => m.label)).toEqual(["GPT-6 Astra", "GPT-6.1 Sol", "GPT-6.1 Terra", "GPT-6 Luna"]);
  expect(models.find(m => m.model === "gpt-5.6-terra")?.secondary).toBe(true);
  expect(codexModels(listedGpt61.filter(m => !m.model.includes("terra"))).some(m => m.model.includes("terra"))).toBe(false);
});

const ULTRA = [...FULL, "ultra"].map((reasoningEffort) => ({ reasoningEffort }));
/**
 * The list Codex 0.169.1 gives with no sign-in, on 2026-11-17: GPT-6.2 Sol
 * (the new default) and GPT-6.2 Astra; GPT-6.1 Terra's name comes with a space.
 */
const listedGpt62 = [
  codexModel("gpt-6.2-sol", "GPT-6.2-Sol", { isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6.2-astra", "GPT-6.2-Astra", { defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6.1-terra", "GPT-6.1 Terra", { defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6.1-sol", "GPT-6.1-Sol", { defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6-astra", "GPT-6-Astra", { defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6-sol", "GPT-6-Sol", { supportedReasoningEfforts: ULTRA }),
  codexModel("gpt-6-luna", "GPT-6-Luna"),
  codexModel("gpt-5.6-sol", "GPT-5.6-Sol", { defaultReasoningEffort: "low", supportedReasoningEfforts: ULTRA, upgrade: "gpt-6-sol" }),
  codexModel("gpt-5.6-terra", "GPT-5.6-Terra", { supportedReasoningEfforts: ULTRA, upgrade: "gpt-6-sol" }),
  codexModel("gpt-5.6-luna", "GPT-5.6-Luna", { upgrade: "gpt-6-luna" }),
  codexModel("gpt-daybreak-blue-latest", "Daybreak Blue", { hidden: true }),
  codexModel("gpt-daybreak-red-latest", "Daybreak Red", { hidden: true }),
  codexModel("gpt-5.5", "GPT-5.5", { upgrade: "gpt-6-sol", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"].map((reasoningEffort) => ({ reasoningEffort })) }),
  codexModel("codex-auto-review", "Codex Auto Review", { hidden: true }),
];

it("puts GPT-6.2 Astra and Sol in the main list, the default first among the Sols, and their elders under other models", () => {
  const models = codexModels(listedGpt62);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual(["GPT-6.2 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra", "GPT-6 Luna"]);
  expect(models.filter((m) => m.secondary).map((m) => m.label)).toEqual([
    "GPT-6 Astra",
    "GPT-6.1 Sol",
    "GPT-6 Sol",
    "GPT-5.6 Sol",
    "GPT-5.6 Terra",
    "GPT-5.6 Luna",
    "GPT-5.5",
  ]);
  expect(models.filter((m) => m.isDefault).map((m) => m.model)).toEqual(["gpt-6.2-sol"]);
  for (const id of ["gpt-6.2-sol", "gpt-6.2-astra"])
    expect(models.find((m) => m.model === id)).toMatchObject({ effort: "low", efforts: [...FULL, "ultra"], fastTier: "priority" });
  expect(models.find((m) => m.model === "gpt-6-luna")!.efforts).toEqual(FULL);
});

/**
 * GPT-6.3 Astra, as Codex's catalog lists it from 0.177.0 (openai/codex#67276, 2026-12-11): first in
 * the list, with a level of its own past Ultra, «persistent».
 */
it("puts GPT-6.3 Astra first with its own levels, and GPT-6.2 Astra under other models", () => {
  const PERSISTENT = [...FULL, "ultra", "persistent"].map((reasoningEffort) => ({ reasoningEffort }));
  const models = codexModels([
    codexModel("gpt-6.3-astra", "GPT-6.3-Astra", { defaultReasoningEffort: "low", supportedReasoningEfforts: PERSISTENT }),
    ...listedGpt62,
  ]);
  expect(models.filter((m) => !m.secondary).map((m) => m.label)).toEqual(["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra", "GPT-6 Luna"]);
  expect(models.filter((m) => m.secondary).map((m) => m.label).slice(0, 2)).toEqual(["GPT-6.2 Astra", "GPT-6 Astra"]);
  expect(models.find((m) => m.model === "gpt-6.3-astra")).toMatchObject({ effort: "low", efforts: [...FULL, "ultra", "persistent"], fastTier: "priority" });
  // The default stays the server's: a new model takes nobody's place by itself.
  expect(models.filter((m) => m.isDefault).map((m) => m.model)).toEqual(["gpt-6.2-sol"]);
});

it("shows a model of a tier or a form it does not know, with a readable label, after the known tiers", () => {
  const models = codexModels([
    codexModel("gpt-7-nova", "GPT-7-Nova"),
    codexModel("gpt-sol-latest", "GPT Sol Latest"),
    ...listedGpt62,
  ]);
  const nova = models.find((m) => m.model === "gpt-7-nova")!;
  expect(nova).toMatchObject({ label: "GPT-7 Nova" });
  expect(nova.secondary).toBeUndefined();
  expect(models.find((m) => m.model === "gpt-sol-latest")).toMatchObject({ label: "GPT Sol Latest" });
  expect(models.find((m) => m.model === "gpt-sol-latest")!.secondary).toBeUndefined();
  // The known tiers keep their order; the unknown ones follow, as the server gave them.
  expect(models.filter((m) => !m.secondary).map((m) => m.model)).toEqual([
    "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-7-nova", "gpt-sol-latest",
  ]);
});

it("keeps a model in the main list while its successor is not offered", () => {
  const models = codexModels([
    codexModel("gpt-5.6-luna", "GPT-5.6-Luna", { upgrade: "gpt-6-luna" }),
    codexModel("gpt-6-luna", "GPT-6-Luna", { hidden: true }),
  ]);
  expect(models).toEqual([expect.not.objectContaining({ secondary: true })]);
  expect(models[0]!.label).toBe("GPT-5.6 Luna");
});

it("scopes duplicate model IDs, voice and failures to their Codex account", async () => {
  const { Catalog } = await import("./catalog");
  const { vi } = await import("vitest");
  const accounts = {
    list: async () => [
      { id: "codex:default", name: "Codex", enabled: true, managed: false, state: "connected" },
      { id: "codex:A", name: "Lavoro", enabled: true, managed: true, state: "connected" },
      { id: "codex:B", name: "B", enabled: true, managed: true, state: "connected" },
      { id: "codex:C", name: "C", enabled: false, managed: true, state: "disabled" },
    ],
    acquire: (id: string) => ({ launch: { instanceId: id, key: id }, release: vi.fn() }),
    verifyHome: async () => {},
  };
  const catalog = new Catalog("/tmp", false, accounts as any);
  const models = codexModels([{ model: "shared", displayName: "Shared", description: "", isDefault: true, supportedReasoningEfforts: [], defaultReasoningEffort: "" }]);
  vi.spyOn(catalog as any, "codex").mockImplementation(async (launch: any) => {
    if (launch.instanceId === "codex:B") throw new Error("fixture secret not public");
    return { models, voice: launch.instanceId === "codex:A" };
  });
  vi.spyOn(catalog as any, "claude").mockResolvedValue({ models: [], account: {} });
  for (const method of ["grok", "meta", "opencode", "mistral"]) vi.spyOn(catalog as any, method).mockResolvedValue([]);
  const value = await catalog.list();
  expect(value.models.map(m => [m.providerInstanceId ?? "codex:default", m.model])).toEqual([["codex:default", "shared"], ["codex:A", "shared"]]);
  expect(value.voice).toBe(false);
  expect(value.voiceAccounts).toMatchObject({ "codex:A": true, "codex:default": false });
  expect(value.accountErrors!["codex:B"]).toBeTruthy();
  expect(value.errors.codex).toBeUndefined();
  expect(JSON.stringify(value)).not.toContain("fixture secret");
  vi.restoreAllMocks();
});
