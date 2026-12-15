import { expect, it } from "vitest";
import type { ModelDescriptor, Provider } from "@cadrega/contracts";
import { normalizeRole, resolveTarget, type TargetInventory } from "./orchestra-target";

function model(provider: Provider, name: string, extra: Partial<ModelDescriptor> = {}): ModelDescriptor {
  return { provider, model: name, label: "Friendly", isDefault: false, description: "", fast: false,
    effort: "", efforts: [], ...extra };
}
const defaults = { provider: "codex", model: "original", effort: "medium", account: "codex:default" };
const inventory: TargetInventory = {
  models: [
    model("codex", "original", { aliases: ["common"] }),
    model("claude", "opus-4", { aliases: ["opus", "common", "ambiguous"], resolvedModel: "real", secondary: true }),
    model("claude", "opus-4", { providerInstanceId: "claude:other" }),
    model("grok", "grok-5", { aliases: ["ambiguous"] }),
    model("meta", "opus-4", { providerInstanceId: "meta:key" }), model("demo", "opus-4"),
    model("antigravity", "opus-4"), model("opencode", "opus-4"),
  ],
  available: p => p !== "antigravity", allowed: p => p !== "demo",
  unavailable: { opencode: "offline" }, usable: (_p, id) => id !== "meta:key",
};

it("infers one allowed provider from exact secondary, alias or resolved IDs, never chooses an account", () => {
  for (const name of ["opus-4", "opus", "real"]) {
    const input = Object.freeze({ model: name, effort: "high" });
    expect(resolveTarget(input, defaults, inventory)).toEqual({
      target: { provider: "claude", model: name, effort: "high" }, inferred: "claude", inferred_provider: "claude",
    });
  }
  expect(resolveTarget({ model: "ambiguous", account: "grok:default" }, defaults, inventory).target)
    .toEqual({ provider: "grok", model: "ambiguous", account: "grok:default" });
  expect(resolveTarget({ model: "opus-4", account: "meta:key" }, defaults, inventory)).toEqual({
    target: { provider: "codex", model: "opus-4", account: "meta:key" },
  });
});

it("keeps a valid default, rejects ambiguity in deterministic order and never fails over", () => {
  expect(resolveTarget({ model: "common" }, defaults, inventory)).toEqual({
    default_provider: "codex", target: { provider: "codex", model: "common", account: "codex:default" },
  });
  for (const snapshot of [inventory, { ...inventory, models: [...inventory.models!].reverse() }]) {
    expect(() => resolveTarget({ model: "ambiguous" }, defaults, snapshot))
      .toThrow(expect.objectContaining({ code: "ambiguous_model", candidates: ["claude", "grok"] }));
  }
  expect(resolveTarget({}, defaults, inventory)).toEqual({ target: defaults });
  for (const name of ["opus-", "Friendly", "OPUS", "default", "unknown"]) {
    expect(resolveTarget({ model: name }, defaults, inventory)).toEqual({
      target: { provider: "codex", model: name, account: "codex:default" },
    });
  }
  expect(resolveTarget({ model: "opus" }, defaults, undefined).target.provider).toBe("codex");
  const explicit = { provider: "opencode", model: "opus", account: "opencode:default" };
  expect(resolveTarget(explicit, defaults, inventory)).toEqual({ target: explicit });
  expect(resolveTarget({ provider: "claude" }, defaults, inventory).target).toEqual({ provider: "claude" });
});

it("normalizes whitespace and controls, respects 40 UTF-16 units, word and grapheme boundaries", () => {
  for (const raw of [undefined, "", " \n\t\u0000\u202e "]) expect(normalizeRole(raw)).toEqual({ trimmed: false });
  expect(normalizeRole("\u0000  Code\t\nreview \u0001 ")).toEqual({ role: "Code review", trimmed: false });
  const exact = "😀".repeat(20);
  expect(normalizeRole(exact)).toEqual({ role: exact, trimmed: false });
  const phrase = "a".repeat(29);
  expect(normalizeRole(phrase + " thislastworddoesnotfit", "task")).toEqual({
    role: phrase + "…", trimmed: true, warning: { code: "role_trimmed", task: "task", role: phrase + "…" },
  });
  expect(normalizeRole("x".repeat(41)).role).toBe("x".repeat(39) + "…");
  expect(normalizeRole(phrase + "/anotherlongword").role).toBe(phrase + "…");
  expect(normalizeRole("x".repeat(38) + "👨‍👨‍👧‍👦").role).toBe("x".repeat(38) + "…");
  expect(normalizeRole("A" + "\u0301".repeat(45_000)).role).toBe("…");
  const plan = Array.from({ length: 24 }, (_, i) => ({ id: "" + i, prompt: "p".repeat(40_000), role: exact + "!" }));
  const warnings = plan.map(t => normalizeRole(t.role, t.id).warning);
  expect(warnings.every((w, i) => w?.role === "😀".repeat(19) + "…" && w?.task === "" + i)).toBe(true);
  expect(JSON.stringify(warnings)).not.toContain("!");
});
