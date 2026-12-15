import { afterEach, beforeEach, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { opencodeDefaultEffort, opencodeEfforts, opencodeModels, parseOpencodeModels, probeOpencode } from "./opencode-models";
import { opencodeMessageId, opencodePermissionRules, opencodeChildPermissionRules, opencodeFailure, opencodeQuestions, opencodeAnswers, splitOpencodeModel } from "./opencode-protocol";
import { OPENCODE_MISSING } from "./opencode-session";
import { fakeOpencodeHome } from "./fixtures/opencode-fake";

let home: Awaited<ReturnType<typeof fakeOpencodeHome>>;
beforeEach(async () => {
  home = await fakeOpencodeHome();
});
afterEach(async () => {
  await home.dispose();
});

// The shape `opencode models --verbose` prints on 1.19.6: a slug line, then its Model, pretty-printed.
const VERBOSE = `opencode/big-pickle
{
  "id": "big-pickle",
  "providerID": "opencode",
  "name": "Big Pickle",
  "status": "active",
  "capabilities": { "reasoning": true, "attachment": false, "toolcall": true, "input": { "text": true, "image": false } },
  "cost": { "input": 0, "output": 0, "cache": { "read": 0, "write": 0 } },
  "limit": { "context": 200000, "output": 32000 },
  "variants": { "high": { "reasoningEffort": "high" }, "low": { "reasoningEffort": "low" }, "medium": { "reasoningEffort": "medium" } },
  "options": { "note": "a } inside a string { does not end it" }
}
anthropic/claude-sonnet-5-5
{
  "id": "claude-sonnet-5-5",
  "providerID": "anthropic",
  "name": "Claude Sonnet 5.5",
  "status": "active",
  "capabilities": { "attachment": true, "input": { "image": true } },
  "cost": { "input": 3, "output": 15 },
  "limit": { "context": 1000000, "input": 900000, "output": 64000 },
  "variants": { "max": { "effort": "max" }, "high": { "thinking": { "type": "adaptive" }, "effort": "high" }, "low": {} }
}
openai/gpt-old
{
  "id": "gpt-old",
  "providerID": "openai",
  "name": "GPT Old",
  "status": "deprecated",
  "variants": {}
}
`;

it("parses `models --verbose` into connected models: variants as efforts, window, images, free, deprecated", () => {
  const rows = parseOpencodeModels(VERBOSE);
  expect(rows.map((r) => r.slug)).toEqual(["opencode/big-pickle", "anthropic/claude-sonnet-5-5", "openai/gpt-old"]);
  expect((rows[0]!.model as Record<string, unknown>).options).toEqual({ note: "a } inside a string { does not end it" });
  const models = opencodeModels(rows);
  expect(models[0]).toEqual({
    provider: "opencode",
    model: "opencode/big-pickle",
    label: "Big Pickle",
    description: "OpenCode Zen · 200K contesto · gratuito",
    efforts: ["low", "medium", "high"],
    effort: "medium",
    fast: false,
    isDefault: true,
  });
  expect(models[1]).toMatchObject({
    model: "anthropic/claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    description: "anthropic · 1M contesto · immagini",
    efforts: ["low", "high", "max"],
    effort: "high",
    isDefault: false,
  });
  expect(models[2]).toMatchObject({ efforts: [], effort: "", secondary: true });
  // Plain `models` (an older CLI): slugs only.
  expect(opencodeModels(parseOpencodeModels("opencode/a\nopencode/b\n")).map((m) => [m.model, m.label])).toEqual([["opencode/a", "a"], ["opencode/b", "b"]]);
});

it("orders efforts by Cadrega's ladder and picks T3 Code's default", () => {
  expect(opencodeEfforts({ max: {}, minimal: {}, custom: {}, high: {} })).toEqual(["minimal", "high", "max", "custom"]);
  expect(opencodeEfforts(null)).toEqual([]);
  expect(opencodeDefaultEffort("google", ["low", "high"])).toBe("high");
  expect(opencodeDefaultEffort("openai", ["low", "medium", "high"])).toBe("medium");
  expect(opencodeDefaultEffort("x", ["only"])).toBe("only");
  expect(opencodeDefaultEffort("x", ["low", "high"])).toBe("");
});

it("probes the person's binary with updates and fetches off, and says a missing one in Italian", async () => {
  const list = join(home.root, "models.txt");
  await writeFile(list, VERBOSE);
  const models = await probeOpencode(home.work, { PATH: process.env.PATH, CADREGA_OPENCODE_BINARY: home.binary, FAKE_OPENCODE_MODELS: list });
  expect(models.map((m) => m.model)).toEqual(["opencode/big-pickle", "anthropic/claude-sonnet-5-5", "openai/gpt-old"]);
  await expect(probeOpencode(home.work, { CADREGA_OPENCODE_BINARY: join(home.root, "none") })).rejects.toThrow(OPENCODE_MISSING);
});

it.each([
  ["Unknown argument: verbose", true],
  ["error: unrecognized option '--verbose'", true],
  ["configuration unavailable", false],
  ["unknown provider: verbose", false],
] as const)("retries only if the CLI rejects --verbose (%s)", async (diagnostic, legacy) => {
  const log = join(home.root, "calls");
  await writeFile(home.binary, `#!/bin/sh
echo "$*" >> "$CALLS"
if [ "$2" = "--verbose" ]; then echo "$DIAGNOSTIC" >&2; exit 1; fi
echo "opencode/legacy"
`);
  const probe = probeOpencode(home.work, {
    CADREGA_OPENCODE_BINARY: home.binary, CALLS: log, DIAGNOSTIC: diagnostic,
  });
  if (legacy) expect((await probe).map(m => m.model)).toEqual(["opencode/legacy"]);
  else await expect(probe).rejects.toThrow(diagnostic);
  expect(await readFile(log, "utf8")).toBe("models --verbose\n" + (legacy ? "models\n" : ""));
});

it("maps modes to rulesets, children keep their own restriction, ids ascend, failures are classified", () => {
  expect(opencodePermissionRules("fullAccess")).toEqual([{ permission: "*", pattern: "*", action: "allow" }]);
  const ask = opencodePermissionRules("ask");
  expect(ask[0]).toEqual({ permission: "*", pattern: "*", action: "deny" });
  expect(ask).toContainEqual({ permission: "bash", pattern: "*", action: "ask" });
  expect(ask).not.toContainEqual({ permission: "edit", pattern: "*", action: "allow" });
  expect(opencodePermissionRules("acceptEdits").at(-1)).toEqual({ permission: "edit", pattern: "*", action: "allow" });
  const child = opencodeChildPermissionRules("acceptEdits", [{ permission: "*", pattern: "*", action: "deny" }, { permission: "task", pattern: "*", action: "deny" }]);
  expect(child.slice(0, -1)).toEqual(opencodePermissionRules("acceptEdits"));
  expect(child.at(-1)).toEqual({ permission: "task", pattern: "*", action: "deny" });
  const ids = Array.from({ length: 50 }, () => opencodeMessageId());
  expect([...ids].sort()).toEqual(ids);
  expect(ids[0]).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  expect(splitOpencodeModel("openrouter/anthropic/claude")).toEqual({ providerID: "openrouter", modelID: "anthropic/claude" });
  expect(splitOpencodeModel("nope")).toBeUndefined();
  expect(opencodeFailure({ name: "MessageAbortedError" })).toBeUndefined();
  expect(opencodeFailure({ name: "APIError", data: { message: "slow down", statusCode: 429, isRetryable: true } })).toMatchObject({ class: "rate_limit", retryable: true, code: "http_429" });
  expect(opencodeFailure({ name: "APIError", data: { message: "<none>", statusCode: 400, responseBody: '{"error":{"code":"insufficient_quota","message":"You exceeded your quota"}}' } })).toMatchObject({
    class: "auth",
    need: "billing",
    message: "You exceeded your quota (HTTP 400)",
  });
  expect(opencodeFailure({ name: "ContextOverflowError", data: { message: "too long" } })).toMatchObject({ class: "context_limit" });
  expect(opencodeFailure({ name: "ProviderAuthError", data: { providerID: "anthropic", message: "no key" } })).toMatchObject({ class: "auth", retryable: false });
  expect(opencodeFailure({ name: "UnknownError", data: { message: "Model not found: x/y" } })).toMatchObject({ class: "provider", message: "Model not found: x/y" });
});

it("maps questions to Cadrega's and answers back by label, one array per question", () => {
  const questions = opencodeQuestions([
    { question: "Which?", header: "Pick a DB", options: [{ label: "SQLite", description: "file" }, { label: "Postgres", description: "server" }], multiple: true },
    { question: "Name?", header: "", options: [], custom: true },
    { question: "", header: "skipped" },
  ]);
  expect(questions).toEqual([
    { id: "question-0-pick-a-db", question: "Which?", options: ["SQLite", "Postgres"], descriptions: { SQLite: "file", Postgres: "server" }, multiSelect: true, required: true, allowCustomAnswer: true },
    { id: "question-1", question: "Name?", options: [], descriptions: {}, multiSelect: false, required: true, allowCustomAnswer: true },
  ]);
  expect(opencodeAnswers(questions, { "question-0-pick-a-db": ["SQLite", "Postgres"], "question-1": "cadrega" })).toEqual([["SQLite", "Postgres"], ["cadrega"]]);
});
