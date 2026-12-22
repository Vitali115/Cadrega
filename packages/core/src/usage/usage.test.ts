import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import type { UsageLimits, UsagePush } from "@cadrega/contracts";
import { claudeState, codexState, grokState, parseClaudeLine, parseCodexLine, parseGrokLine } from "./transcripts";
import { Ledger, type Source } from "./ledger";
import { buildReport, environmentOf, projectOf, zonedMidnight, type Attribution } from "./report";
import { lookup, price, ratesFromLiteLLM, type RateTable } from "./pricing";
import bundledRates from "./rates.json";
import { UsageService, type UsageInstance } from "./service";

const at = (iso: string) => `"timestamp":"${iso}"`;
const codexMeta = (iso: string, extra = "") =>
  `{${at(iso)},"type":"session_meta","payload":{"id":"s1","cwd":"/work/app","originator":"Codex Desktop"${extra}}}`;
const codexContext = (iso: string, model: string) => `{${at(iso)},"type":"turn_context","payload":{"model":"${model}"}}`;
const codexCount = (iso: string, input: number, cached: number, output: number, used = 17) =>
  `{${at(iso)},"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":${input},"cached_input_tokens":${cached},"output_tokens":${output},"reasoning_output_tokens":0}},"rate_limits":{"limit_id":"codex","primary":{"used_percent":${used},"window_minutes":10080,"resets_at":1791128355},"secondary":null}}}`;
const codexTask = (iso: string, kind: "task_started" | "task_complete", extra = "") => `{${at(iso)},"type":"event_msg","payload":{"type":"${kind}"${extra}}}`;
const claudeLine = (iso: string, id: string, request: string, input: number, output: number, model = "claude-opus-5-5", session = "c1") =>
  `{"type":"assistant",${at(iso)},"sessionId":"${session}","cwd":"/work/site","entrypoint":"cli","requestId":"${request}","message":{"id":"${id}","model":"${model}","usage":{"input_tokens":${input},"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":${output}}}}`;
const claudePrompt = (iso: string, text: string, session = "c1") =>
  `{"type":"user",${at(iso)},"sessionId":"${session}","cwd":"/work/site","entrypoint":"cli","promptId":"p","message":{"role":"user","content":${JSON.stringify(text)}}}`;
const claudeTool = (iso: string) => `{"type":"user",${at(iso)},"sessionId":"c1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},"toolUseResult":{}}`;

describe("transcript lines", () => {
  it("Codex: model from turn_context, cached input out of input, repeats and fork copies dropped", () => {
    const s = codexState();
    expect(parseCodexLine(codexMeta("2026-09-28T10:00:00Z"), s)).toBeNull();
    expect(s.facts).toMatchObject({ session: "s1", cwd: "/work/app", origin: "Codex Desktop" });
    // Before its turn_context the model is unknown: nothing counted, limits kept.
    expect(parseCodexLine(codexCount("2026-09-28T10:00:01Z", 100, 40, 10), s)?.records).toBeUndefined();
    parseCodexLine(codexContext("2026-09-28T10:00:02Z", "gpt-6-astra"), s);
    const first = parseCodexLine(codexCount("2026-09-28T10:00:03Z", 100, 40, 10), s)!;
    expect(first.records![0]).toMatchObject({ model: "gpt-6-astra", tokens: { input: 60, cachedInput: 40, output: 10 } });
    // The same payload again at a stream boundary: counted once.
    expect(parseCodexLine(codexCount("2026-09-28T10:00:04Z", 100, 40, 10), s)).toBeNull();
    // A new value of the week is kept as a change.
    expect(parseCodexLine(codexCount("2026-09-28T10:00:05Z", 50, 0, 5, 18), s)!.limits).toEqual([
      { at: Date.parse("2026-09-28T10:00:05Z"), windowId: "primary", usedPercent: 18, resetsAt: 1791128355000, windowMinutes: 10080 },
    ]);
    const fork = codexState();
    parseCodexLine(codexMeta("2026-09-28T11:00:00.000Z", ',"forked_from_id":"s0"'), fork);
    parseCodexLine(codexContext("2026-09-28T11:00:00.010Z", "gpt-6-astra"), fork);
    expect(parseCodexLine(codexCount("2026-09-28T11:00:00.020Z", 999, 0, 9), fork)).toBeNull();
    expect(parseCodexLine(codexCount("2026-09-28T11:00:07Z", 10, 0, 1), fork)!.records![0]!.tokens.input).toBe(10);
    expect(fork.facts).toMatchObject({ parent: "s0" });
    expect(fork.facts!.subagent).toBeUndefined();
  });
  it("Codex: a turn from task_started to task_complete, its duration when written; sub-agents have none", () => {
    const s = codexState();
    parseCodexLine(codexMeta("2026-09-28T10:00:00Z"), s);
    expect(parseCodexLine(codexTask("2026-09-28T10:00:01Z", "task_started"), s)).toBeNull();
    expect(parseCodexLine(codexTask("2026-09-28T10:05:00Z", "task_complete"), s)!.turn).toEqual({ start: Date.parse("2026-09-28T10:00:01Z"), end: Date.parse("2026-09-28T10:05:00Z") });
    const timed = parseCodexLine(codexTask("2026-09-28T11:00:10Z", "task_complete", ',"started_at":1790589600,"completed_at":1790589610,"duration_ms":10000'), s)!;
    expect(timed.turn).toEqual({ start: 1790589600000, end: 1790589610000 });
    const sub = codexState();
    parseCodexLine(codexMeta("2026-09-28T10:00:00Z", ',"source":{"subagent":{"thread_spawn":{"parent_thread_id":"p1"}}}'), sub);
    expect(sub.facts).toMatchObject({ parent: "p1", subagent: true });
    parseCodexLine(codexTask("2026-09-28T10:00:05Z", "task_started"), sub);
    expect(parseCodexLine(codexTask("2026-09-28T10:01:00Z", "task_complete"), sub)).toBeNull();
  });
  it("Claude: the notices of the CLI are not a model; a turn runs from a prompt to its last record", () => {
    expect(parseClaudeLine(claudeLine("2026-09-28T10:00:00Z", "m", "r", 1, 1, "<synthetic>"))).toBeNull();
    expect(parseClaudeLine(claudeLine("2026-09-28T10:00:00Z", "m", "r", 5, 2))!.records![0]!.key).toBe("m:r");
    const s = claudeState();
    const t = (iso: string) => Date.parse(iso);
    expect(parseClaudeLine(claudePrompt("2026-09-28T10:00:00Z", "Fix the build"), s, t("2026-09-28T10:00:00Z"))).toBeNull();
    expect(s.facts).toMatchObject({ session: "c1", cwd: "/work/site", origin: "cli", title: "Fix the build" });
    parseClaudeLine(claudeTool("2026-09-28T10:03:00Z"), s, t("2026-09-28T10:03:00Z"));
    parseClaudeLine(claudeLine("2026-09-28T10:04:00Z", "m2", "r2", 5, 2), s, t("2026-09-28T10:04:00Z"));
    expect(parseClaudeLine(claudePrompt("2026-09-28T12:00:00Z", "Next"), s, t("2026-09-28T12:00:00Z"))!.turn).toEqual({ start: t("2026-09-28T10:00:00Z"), end: t("2026-09-28T10:04:00Z"), model: "claude-opus-5-5" });
    // A fork's copy of its source's history: no turn of its own, its tokens marked as a copy.
    const fork = claudeState();
    const copied = (line: string) => line.replace('"sessionId"', '"forkedFrom":{"sessionId":"c0","messageUuid":"u"},"sessionId"');
    expect(parseClaudeLine(copied(claudePrompt("2026-09-28T09:00:00Z", "Old")), fork)).toBeNull();
    expect(fork.turnStart).toBe(0);
    expect(parseClaudeLine(copied(claudeLine("2026-09-28T09:01:00Z", "m0", "r0", 5, 2)), fork)!.records![0]!.copy).toBe(true);
    // An hour-long cache write is kept apart: it is priced higher.
    const hour = parseClaudeLine(claudeLine("2026-09-28T10:00:00Z", "m3", "r3", 1, 1).replace('"cache_creation_input_tokens":0', '"cache_creation_input_tokens":100,"cache_creation":{"ephemeral_1h_input_tokens":60}'))!;
    expect(hour.records![0]!.tokens).toMatchObject({ cacheWrite: 100, cacheWrite1h: 60 });
  });
  it("Grok: one record per model of turn_completed, with its cost and its duration", () => {
    const line = JSON.stringify({
      params: {
        sessionId: "g1",
        _meta: { agentTimestampMs: Date.parse("2026-09-28T10:00:00Z") },
        update: {
          sessionUpdate: "turn_completed",
          prompt_id: "p1",
          elapsed_ms: 30_000,
          usage: { inputTokens: 300, outputTokens: 20, cachedReadTokens: 100, modelUsage: { "grok-4.7-build": { inputTokens: 300, outputTokens: 20, cachedReadTokens: 100, costUsdTicks: 592960000 } } },
        },
      },
    });
    const parsed = parseGrokLine(line, grokState("/work/g"))!;
    expect(parsed.records).toEqual([
      { at: Date.parse("2026-09-28T10:00:00Z"), model: "grok-4.7-build", tokens: { input: 200, cachedInput: 100, cacheWrite: 0, output: 20, reasoning: 0 }, key: "g1:p1:grok-4.7-build", cost: 0.059296 },
    ]);
    expect(parsed.turn).toEqual({ start: Date.parse("2026-09-28T09:59:30Z"), end: Date.parse("2026-09-28T10:00:00Z"), model: "grok-4.7-build" });
  });
});

describe("prices", () => {
  const table = ratesFromLiteLLM(
    {
      "claude-opus-5-5": { input_cost_per_token: 4e-6, output_cost_per_token: 2e-5, cache_read_input_token_cost: 2e-7, cache_creation_input_token_cost: 5e-6, cache_creation_input_token_cost_above_1hr: 8e-6, provider_specific_entry: { fast: 2 } },
      "gpt-6-astra": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5, cache_read_input_token_cost: 1e-6, input_cost_per_token_priority: 2e-5, output_cost_per_token_priority: 1e-4 },
      "azure/gpt-6-astra": { input_cost_per_token: 9, output_cost_per_token: 9 },
      "claude-haiku-4-5": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6 },
    },
    1,
  );
  it("keeps bare names, reads tiers, and never guesses a family", () => {
    expect(Object.keys(table.models).sort()).toEqual(["claude-haiku-4-5", "claude-opus-5-5", "gpt-6-astra"]);
    expect(lookup(table, "claude-opus-5-5[1m]")).toBe(table.models["claude-opus-5-5"]);
    expect(lookup(table, "claude-haiku-4-5-20251001")).toBe(table.models["claude-haiku-4-5"]);
    expect(lookup(table, "opus")).toBeNull();
    const t = { input: 1000, cachedInput: 10_000, cacheWrite: 100, cacheWrite1h: 60, output: 500, reasoning: 0 };
    const p = price(lookup(table, "claude-opus-5-5"), "", t)!;
    expect(p.cost).toBeCloseTo(1000 * 4e-6 + 500 * 2e-5 + 10_000 * 2e-7 + 40 * 5e-6 + 60 * 8e-6, 12);
    expect(p.savings).toBeCloseTo(10_000 * (4e-6 - 2e-7), 12);
    // Priority: its own rates, or the fast multiplier; the cache keeps the standard ratio.
    expect(price(lookup(table, "gpt-6-astra"), "priority", { ...t, cacheWrite: 0, cacheWrite1h: 0 })!.cost).toBeCloseTo(1000 * 2e-5 + 500 * 1e-4 + 10_000 * 2e-6, 12);
    expect(price(lookup(table, "claude-opus-5-5"), "priority", t)!.cost).toBeCloseTo(2 * p.cost, 12);
  });
  it("ships a price for every model Codex 0.169.1 offers, GPT-6.2 at OpenAI's list prices", () => {
    const bundled = bundledRates as unknown as RateTable;
    for (const id of ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"])
      expect(lookup(bundled, id), id).not.toBeNull();
    // developers.openai.com/api/docs/pricing, 17 November 2026; Fast (priority) doubles every rate.
    // The table's order is input, output, cached input.
    expect(lookup(bundled, "gpt-6.2-sol")!.s.slice(0, 3)).toEqual([2e-6, 1e-5, 1e-7]);
    expect(lookup(bundled, "gpt-6.2-astra")!.s.slice(0, 3)).toEqual([8e-6, 4e-5, 4e-7]);
    expect(lookup(bundled, "gpt-6.2-astra")!.p!.slice(0, 3)).toEqual([1.6e-5, 8e-5, 8e-7]);
    expect(lookup(bundled, "gpt-6.2-sol")!.p!.slice(0, 3)).toEqual([4e-6, 2e-5, 2e-7]);
    // A model the table does not know has no price, never a guessed one.
    expect(price(lookup(bundled, "gpt-7-nova"), "", { input: 1, cachedInput: 0, cacheWrite: 0, output: 1, reasoning: 0 })).toBeNull();
  });
  it("ships prices for Claude 5.6 (Opus/Sonnet) and Gemini 4 models published under gemini/ in LiteLLM", () => {
    const bundled = bundledRates as unknown as RateTable;
    expect(lookup(bundled, "claude-opus-5-6")!.s).toEqual([4e-6, 2e-5, 2e-7, 5e-6, 8e-6]);
    expect(lookup(bundled, "claude-sonnet-5-6")!.s).toEqual([2e-6, 1e-5, 1e-7, 2.5e-6, 4e-6]);
    for (const id of ["gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen", "gemini-helium"])
      expect(lookup(bundled, id), id).not.toBeNull();
    // Bare LiteLLM entries win over `gemini/` prefixed duplicates when both exist.
    const mixed = ratesFromLiteLLM(
      {
        "gemini-3.8-flash": { input_cost_per_token: 7.5e-7, output_cost_per_token: 3.75e-6 },
        "gemini/gemini-3.8-flash": { input_cost_per_token: 9, output_cost_per_token: 9 },
        "gemini/gemini-4-neon": { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 1.5e-7 },
        "gemini/other-vendor": { input_cost_per_token: 1, output_cost_per_token: 1 },
      },
      1,
    );
    expect(mixed.models["gemini-3.8-flash"]!.s[0]).toBe(7.5e-7);
    expect(mixed.models["gemini-4-neon"]!.s.slice(0, 3)).toEqual([3e-6, 1.5e-5, 1.5e-7]);
    expect(mixed.models["other-vendor"]).toBeUndefined();
  });
});

describe("ledger", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const setup = async () => {
    dir = await mkdtemp(join(tmpdir(), "cadrega-usage-"));
    const codex = join(dir, "codex", "sessions", "2026", "09", "28");
    const claude = join(dir, "claude", "projects", "p");
    await mkdir(codex, { recursive: true });
    await mkdir(claude, { recursive: true });
    const sources: Source[] = [
      { instanceId: "codex:default", provider: "codex", dir: join(dir, "codex", "sessions") },
      { instanceId: "codex:default", provider: "codex", dir: join(dir, "codex", "archived_sessions") },
      { instanceId: "claude:default", provider: "claude", dir: join(dir, "claude", "projects") },
    ];
    return { codex, claude, sources, ledger: new Ledger(join(dir, "ledger.sqlite")) };
  };
  const now = Date.parse("2026-09-28T18:00:00Z");

  it("counts today and the week per instance, a response once across files, for the session that had it first", async () => {
    const { codex, claude, sources, ledger } = await setup();
    await writeFile(join(codex, "rollout-a.jsonl"), [codexMeta("2026-09-28T09:00:00Z"), codexContext("2026-09-28T09:00:01Z", "gpt-6-astra"), codexCount("2026-09-28T09:00:02Z", 1000, 0, 100), codexCount("2026-09-25T09:00:02Z", 10, 0, 0)].join("\n") + "\n");
    // Claude repeats a response's usage per content block, and a fork copies it,
    // marked forkedFrom; the fork's file is even created first here.
    const copied = (line: string) => line.replace('"sessionId"', '"forkedFrom":{"sessionId":"orig","messageUuid":"u"},"sessionId"');
    await writeFile(join(claude, "b.jsonl"), [copied(claudeLine("2026-09-28T09:00:00Z", "m1", "r1", 50, 5, undefined, "fork")), claudeLine("2026-09-20T09:00:00Z", "m2", "r2", 7, 0, undefined, "fork")].join("\n") + "\n");
    await writeFile(join(claude, "a.jsonl"), [claudeLine("2026-09-28T08:00:00Z", "m0", "r0", 1, 0, undefined, "orig"), claudeLine("2026-09-28T09:00:00Z", "m1", "r1", 50, 5, undefined, "orig"), claudeLine("2026-09-28T09:00:00Z", "m1", "r1", 50, 5, undefined, "orig")].join("\n") + "\n");
    await ledger.scan(sources, 0, { full: true });
    expect(ledger.totals(sources, "UTC", now)).toEqual({
      "codex:default": { today: 1100, week: 1110 },
      "claude:default": { today: 56, week: 56 },
    });
    const days = ledger.days(sources, "UTC", "2026-09-20", "2026-09-28");
    expect(days.map((d) => [d.day, d.instanceId, d.records])).toEqual([
      ["2026-09-20", "claude:default", 1],
      ["2026-09-25", "codex:default", 1],
      ["2026-09-28", "claude:default", 2],
      ["2026-09-28", "codex:default", 1],
    ]);
    // m1 belongs to "orig", which produced it, whichever file was read first.
    const files = new Map(ledger.files().map((f) => [f.id, f.session] as const));
    const m1 = ledger.usage(Date.parse("2026-09-28T09:00:00Z"), Date.parse("2026-09-28T09:15:00Z")).filter((u) => files.get(u.file) !== undefined && u.model === "claude-opus-5-5");
    expect(m1.map((u) => files.get(u.file))).toEqual(["orig"]);
  });

  it("reads only the lines a growing file added, and keeps a half-written line for later", async () => {
    const { codex, sources, ledger } = await setup();
    const file = join(codex, "rollout-b.jsonl");
    await writeFile(file, [codexMeta("2026-09-28T09:00:00Z"), codexContext("2026-09-28T09:00:01Z", "gpt-6-sol"), codexCount("2026-09-28T09:00:02Z", 100, 0, 0)].join("\n") + "\n" + codexCount("2026-09-28T09:10:00Z", 7, 0, 0).slice(0, 40));
    const first = await ledger.scan(sources, 0);
    expect(first.read).toBe(1);
    expect(ledger.totals(sources, "UTC", now)["codex:default"]!.today).toBe(100);
    await writeFile(file, [codexMeta("2026-09-28T09:00:00Z"), codexContext("2026-09-28T09:00:01Z", "gpt-6-sol"), codexCount("2026-09-28T09:00:02Z", 100, 0, 0), codexCount("2026-09-28T09:10:00Z", 7, 0, 0)].join("\n") + "\n");
    const second = await ledger.scan(sources, 0);
    expect(second.read).toBe(1);
    expect(second.bytes).toBeLessThan(first.bytes);
    expect(ledger.totals(sources, "UTC", now)["codex:default"]!.today).toBe(107);
    // Unchanged: nothing read.
    expect((await ledger.scan(sources, 0)).read).toBe(0);
    // The ledger survives a restart.
    ledger.close();
    const again = new Ledger(join(dir, "ledger.sqlite"));
    expect((await again.scan(sources, 0)).read).toBe(0);
    expect(again.totals(sources, "UTC", now)["codex:default"]!.today).toBe(107);
    again.close();
  });

  it("reads compressed rollouts, does not count a compressed or archived copy twice, keeps what the harness deleted", async () => {
    const { codex, claude, sources, ledger } = await setup();
    const lines = [codexMeta("2026-09-28T09:00:00Z"), codexContext("2026-09-28T09:00:01Z", "gpt-6-sol"), codexCount("2026-09-28T09:00:02Z", 100, 0, 0)].join("\n") + "\n";
    const mtime = new Date("2026-09-28T09:30:00Z");
    await writeFile(join(codex, "rollout-z.jsonl.zst"), zstdCompressSync(Buffer.from(lines)));
    await utimes(join(codex, "rollout-z.jsonl.zst"), mtime, mtime);
    await writeFile(join(codex, "rollout-c.jsonl"), lines.replace('"id":"s1"', '"id":"s2"'));
    await utimes(join(codex, "rollout-c.jsonl"), mtime, mtime);
    await ledger.scan(sources, 0, { full: true });
    expect(ledger.totals(sources, "UTC", now)["codex:default"]!.today).toBe(200);
    // Codex compresses rollout-c keeping its mtime, then archives it: the same file.
    await writeFile(join(codex, "rollout-c.jsonl.zst"), zstdCompressSync(Buffer.from(lines.replace('"id":"s1"', '"id":"s2"'))));
    await utimes(join(codex, "rollout-c.jsonl.zst"), mtime, mtime);
    await rm(join(codex, "rollout-c.jsonl"));
    expect((await ledger.scan(sources, 0, { full: true })).read).toBe(0);
    const archived = join(dir, "codex", "archived_sessions");
    await mkdir(archived, { recursive: true });
    await rename(join(codex, "rollout-c.jsonl.zst"), join(archived, "rollout-c.jsonl.zst"));
    expect((await ledger.scan(sources, 0, { full: true })).read).toBe(0);
    expect(ledger.totals(sources, "UTC", now)["codex:default"]!.today).toBe(200);
    // Claude Code deletes old transcripts: their figures stay, marked gone.
    await writeFile(join(claude, "old.jsonl"), claudeLine("2026-06-01T09:00:00Z", "m9", "r9", 5, 0) + "\n");
    await ledger.scan(sources, 0, { full: true });
    await rm(join(claude, "old.jsonl"));
    await ledger.scan(sources, 0, { full: true });
    expect(ledger.days(sources, "UTC", "2026-06-01", "2026-06-01")).toHaveLength(1);
    expect(ledger.coverage().find((c) => c.provider === "claude")).toMatchObject({ files: 1, gone: 1, since: Date.parse("2026-06-01T09:00:00Z") });
    ledger.close();
  });

  it("ends a Claude turn at the agent's last record, not at the next prompt's queued record", async () => {
    const { claude, sources, ledger } = await setup();
    const queued = (iso: string) => `{"type":"queue-operation","operation":"enqueue",${at(iso)},"sessionId":"c1","content":"Next"}`;
    await writeFile(
      join(claude, "q.jsonl"),
      [
        claudePrompt("2026-09-28T10:00:00Z", "Fix the build"),
        claudeLine("2026-09-28T10:04:00Z", "m1", "r1", 5, 2),
        // Hours later the person writes again: the queue's record comes first.
        queued("2026-09-28T15:00:00Z"),
        claudePrompt("2026-09-28T15:00:00Z", "Next"),
        claudeLine("2026-09-28T15:02:00Z", "m2", "r2", 5, 2),
      ].join("\n") + "\n",
    );
    await ledger.scan(sources, 0, { full: true });
    const spans = ledger.turns(Date.parse("2026-09-28T00:00:00Z"), Date.parse("2026-09-29T00:00:00Z")).map((t) => [t.start, t.end]);
    expect(spans[0]).toEqual([Date.parse("2026-09-28T10:00:00Z"), Date.parse("2026-09-28T10:04:00Z")]);
    ledger.close();
  });

  it("puts a turn on the local day, not the UTC one", async () => {
    const { claude, sources, ledger } = await setup();
    await appendFile(join(claude, "tz.jsonl"), claudeLine("2026-09-27T23:30:00Z", "m9", "r9", 1, 1) + "\n");
    await ledger.scan(sources, 0);
    expect(ledger.days(sources, "Europe/Rome", "2026-09-28", "2026-09-28").map((d) => d.day)).toEqual(["2026-09-28"]);
    expect(ledger.days(sources, "UTC", "2026-09-27", "2026-09-27").map((d) => d.day)).toEqual(["2026-09-27"]);
    ledger.close();
  });
});

describe("report", () => {
  const rates: RateTable = { fetchedAt: 1, source: "bundled", models: { "gpt-6-astra": { s: [1e-5, 5e-5, 1e-6, 1e-5, 1e-5] } } };
  const t = (iso: string) => Date.parse(iso);
  const files = [
    { id: 1, provider: "codex" as const, instance: "codex:default", session: "thread-cadrega", parent: null, subagent: false, cwd: "/work/app/.cadrega/worktrees/op/x", origin: "cadrega_3", title: null, branch: null, firstAt: 0, lastAt: 0, gone: false },
    { id: 2, provider: "codex" as const, instance: "codex:default", session: "sub", parent: "thread-cadrega", subagent: true, cwd: "/tmp/x", origin: "cadrega_3", title: null, branch: null, firstAt: 0, lastAt: 0, gone: false },
    { id: 3, provider: "codex" as const, instance: "codex:default", session: "external", parent: null, subagent: false, cwd: "/Users/me/.codex/worktrees/ab12/app", origin: "Codex Desktop", title: "Ship it", branch: null, firstAt: 0, lastAt: 0, gone: true },
  ];
  const counts = (input: number): [number, number, number, number, number, number, number] => [input, 1000, 0, 0, 100, 0, 1];
  const usage = [
    { file: 1, q: t("2026-10-27T08:00:00Z") / 900_000, model: "gpt-6-astra", tier: "" as const, counts: counts(100), cost: 0 },
    { file: 2, q: t("2026-10-27T08:15:00Z") / 900_000, model: "gpt-6-astra", tier: "" as const, counts: counts(50), cost: 0 },
    { file: 3, q: t("2026-10-27T09:00:00Z") / 900_000, model: "mystery-1", tier: "" as const, counts: counts(10), cost: 0 },
  ];
  const turns = [
    // Cadrega's own turn already counts the chat: the transcript's is ignored.
    { file: 1, start: t("2026-10-27T08:00:00Z"), end: t("2026-10-27T08:30:00Z") },
    { file: 3, start: t("2026-10-27T08:20:00Z"), end: t("2026-10-27T09:20:00Z") },
  ];
  const att: Attribution = {
    conversations: [
      { id: "chat-1", title: "Usage window", cwd: "/work/app", provider: "codex", instanceId: "codex:default" },
      { id: "fork-1", title: "Usage window", cwd: "/work/app/.cadrega/worktrees/op/app", provider: "codex", instanceId: "codex:default", forkOf: "chat-1" },
    ],
    turns: [
      { conversationId: "chat-1", session: "thread-cadrega", instanceId: "codex:default", model: "gpt-6-astra", startedAt: t("2026-10-27T08:00:00Z"), endedAt: t("2026-10-27T08:40:00Z"), status: "completed" },
      { conversationId: "chat-1", session: "thread-cadrega", instanceId: "codex:default", model: "gpt-6-astra", startedAt: 0, endedAt: null, status: "unknown" },
      // A fork repeats the turn in its own journal: still the source's.
      { conversationId: "fork-1", session: "thread-cadrega", instanceId: "codex:default", model: "gpt-6-astra", startedAt: t("2026-10-27T08:00:00Z"), endedAt: t("2026-10-27T08:40:00Z"), status: "completed", copy: true },
    ],
  };
  const query = (groupBy: "chat" | "project" | "environment", resolution: "hour" | "day" = "day") => ({
    since: zonedMidnight("2026-10-27", "Europe/Rome"),
    until: zonedMidnight("2026-10-28", "Europe/Rome"),
    sinceDay: "2026-10-27",
    untilDay: "2026-10-27",
    timeZone: "Europe/Rome",
    resolution,
    groupBy,
    metric: "time" as const,
    now: t("2026-10-27T20:00:00Z"),
  });
  const run = (q: ReturnType<typeof query>) => buildReport(q, { files, usage, turns }, att, rates, [], { scannedAt: 1, scanning: false });

  it("gives a chat its transcript and its sub-agents, the rest to their own sessions and projects", () => {
    const r = run(query("chat"));
    const chat = r.rows.find((x) => x.conversationId === "chat-1")!;
    expect(chat).toMatchObject({ label: "Usage window", environment: "cadrega", cwd: "/work/app" });
    expect(chat.figures.tokens.input).toBe(150);
    expect(chat.figures).toMatchObject({ runs: 1, agentMs: 40 * 60_000, activeMs: 40 * 60_000, sessions: 1 });
    const external = r.rows.find((x) => x.id === "session:codex:external")!;
    expect(external).toMatchObject({ label: "Ship it", environment: "codex-app", cwd: "/work/app" });
    // A model without a price is left out of the cost and said so.
    expect(external.figures.unpriced).toBe(1110);
    expect(r.pricing.unpricedModels).toEqual(["mystery-1"]);
    expect(r.total.cost).toBeCloseTo(2 * (1000 * 1e-6 + 100 * 5e-5) + 150 * 1e-5, 10);
    // Time: 08:00–08:40 and 08:20–09:20 overlap; their union is 80 minutes, their sum 100.
    expect(r.total).toMatchObject({ runs: 2, agentMs: 100 * 60_000, activeMs: 80 * 60_000, sessions: 2 });
  });
  it("groups by project and environment, and spreads time over local hours", () => {
    expect(run(query("project")).rows.map((x) => x.id)).toEqual(["/work/app"]);
    expect(run(query("environment")).rows.map((x) => [x.id, x.figures.activeMs / 60_000])).toEqual([["codex-app", 60], ["cadrega", 40]]);
    const hours = run(query("chat", "hour"));
    expect(hours.points).toHaveLength(24);
    // 08:00 UTC is 09:00 in Rome (summer time ends on 25 October, so +1 here).
    const nine = hours.points.find((p) => p.hour === 9)!;
    expect(nine.activeMs).toBe(60 * 60_000);
    expect(nine.parts["codex:default"]!.activeMs).toBe(60 * 60_000);
    expect(hours.points.find((p) => p.hour === 10)!.activeMs).toBe(20 * 60_000);
  });
  it("names environments and projects", () => {
    expect(environmentOf("codex", "cadrega_desktop")).toBe("cadrega");
    expect(environmentOf("codex", "codex-tui")).toBe("codex-cli");
    expect(environmentOf("claude", "sdk-ts")).toBe("claude-sdk");
    expect(environmentOf("claude", "claude-desktop")).toBe("claude-desktop");
    const roots = ["/Users/me/Documents/Cadrega-3"];
    expect(projectOf("/Users/me/Documents/Cadrega-3.worktrees/usage/apps", roots, { conversations: [], turns: [] })).toBe("/Users/me/Documents/Cadrega-3");
    expect(projectOf("/private/var/folders/x/T/run", roots, { conversations: [], turns: [] })).toBe("temp");
    expect(projectOf("/Users/me/Library/Bots/b1", roots, { conversations: [], turns: [], botsRoot: "/Users/me/Library/Bots" })).toBe("bots");
  });
});

describe("usage service", () => {
  const instances: UsageInstance[] = [
    { instanceId: "codex:default", provider: "codex", transcripts: "/none", enabled: true },
    { instanceId: "codex:work", provider: "codex", transcripts: "/none2", enabled: true },
    { instanceId: "grok:default", provider: "grok", transcripts: "/none3", enabled: false },
  ];
  const read = (usedPercent: number): UsageLimits => ({ checkedAt: 0, source: "probe", windows: [{ id: "primary", kind: "session", usedPercent, windowMinutes: 300 }] });
  const make = async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-usage-service-"));
    let clock = Date.parse("2026-09-28T10:00:00Z");
    const reads: string[] = [];
    let fail = false;
    const pushes: UsagePush[] = [];
    const service = new UsageService({
      dataDir: dir,
      instances: () => instances,
      now: () => clock,
      read: async (instanceId) => {
        reads.push(instanceId);
        if (fail) throw new Error("offline");
        return { limits: { ...read(instanceId === "codex:work" ? 64 : 17), checkedAt: clock }, identity: "same" };
      },
    });
    service.listeners.add((p) => pushes.push(p));
    return { dir, service, reads, pushes, tick: (ms: number) => (clock += ms), setFail: (v: boolean) => (fail = v) };
  };
  const settleReads = () => new Promise((r) => setTimeout(r, 20));

  it("reads enabled accounts, then only what is stale unless forced", async () => {
    const t = await make();
    t.service.refresh();
    await settleReads();
    expect(t.reads.sort()).toEqual(["codex:default", "codex:work"]);
    t.tick(60_000);
    t.service.refresh();
    await settleReads();
    expect(t.reads).toHaveLength(2);
    t.service.refresh("codex:work", true);
    await settleReads();
    expect(t.reads).toHaveLength(3);
    // Two accounts signed in to one identity share their capacity.
    expect(t.service.snapshot().accounts.find((a) => a.instanceId === "codex:work")!.sharedWith).toEqual(["codex:default"]);
    await t.service.close();
    await rm(t.dir, { recursive: true, force: true });
  });

  it("keeps the last good windows when a read fails, and merges live updates", async () => {
    const t = await make();
    t.service.refresh("codex:default");
    await settleReads();
    t.setFail(true);
    t.tick(20_000);
    t.service.refresh("codex:default", true);
    await settleReads();
    const kept = t.service.snapshot().accounts.find((a) => a.instanceId === "codex:default")!.limits!;
    expect(kept.stale).toBe(true);
    expect(kept.windows[0]!.usedPercent).toBe(17);
    t.service.observe("codex:default", { windows: [{ id: "primary", kind: "session", usedPercent: 30 }] });
    const live = t.service.snapshot().accounts.find((a) => a.instanceId === "codex:default")!.limits!;
    expect(live).toMatchObject({ source: "live", windows: [{ usedPercent: 30, windowMinutes: 300 }] });
    expect(live.stale).toBeUndefined();
    await new Promise((r) => setTimeout(r, 600));
    expect(t.pushes.length).toBeGreaterThan(0);
    expect(t.pushes.at(-1)!.snapshot.accounts).toHaveLength(3);
    await t.service.close();
    await rm(t.dir, { recursive: true, force: true });
  });

  it("keeps what it read as the limits' history, for usage.history", async () => {
    const t = await make();
    t.service.refresh("codex:default");
    await settleReads();
    t.service.observe("codex:default", { windows: [{ id: "primary", kind: "session", usedPercent: 25 }] });
    await new Promise((r) => setTimeout(r, 50));
    const history = await t.service.history("2026-09-27", "2026-09-29", "UTC");
    expect(history.days).toEqual([]);
    expect(history.limits.map((p) => [p.instanceId, p.windowId, p.usedPercent, p.source])).toEqual([
      ["codex:default", "primary", 17, "probe"],
      ["codex:default", "primary", 25, "live"],
    ]);
    await t.service.close();
    await rm(t.dir, { recursive: true, force: true });
  });
});
