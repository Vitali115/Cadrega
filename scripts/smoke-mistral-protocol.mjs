// Live smoke of the Mistral Vibe provider: Cadrega's own adapter, catalog, fork and version
// checker against the installed `vibe-acp` and the person's signed-in Mistral account.
//
//   CADREGA_NATIVE_SMOKE=1 pnpm smoke:mistral            every probe
//   CADREGA_NATIVE_SMOKE=1 pnpm smoke:mistral --only=3,6 some of them
//   … --verbose                                          every event and wire message
//
// Nothing of the person's is written: every session lives in a temporary CADREGA_MISTRAL_DIR that
// is removed at the end, the workspaces are temporary folders, and `config.toml` of the person's
// Vibe home is hashed before and after. The report goes to .test-data/reports/mistral-protocol.json.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("Uses the native Mistral Vibe account. Set CADREGA_NATIVE_SMOKE=1.");

const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
const only = flag("only")?.split(",").map(Number);
const verbose = process.argv.includes("--verbose");
const wanted = (n) => !only || only.includes(n);
const NANO = flag("nano") ?? "mistral-5-0-nano";
const FLASH = flag("flash") ?? "mistral-5-0-flash";
/** The model that delegates and calls Cadrega's tools (probe 5). */
const DIRECTOR = flag("director") ?? FLASH;

/* ------------------------------------------------------------ Isolation */

await mkdir(".test-data/reports", { recursive: true });
await mkdir(".test-data/smoke-mistral", { recursive: true });
// realpath: Vibe reports paths as the system resolves them (/private/var/… on macOS).
const root = await realpath(await mkdtemp(join(tmpdir(), "cadrega-mistral-smoke-")));
const personVibe = resolve(process.env.VIBE_HOME?.trim() || join(homedir(), ".vibe"));
const personConfig = join(personVibe, "config.toml");
const sha = async (path) => {
  const data = await readFile(path).catch(() => null);
  return data ? createHash("sha256").update(data).digest("hex") : "absent";
};
const configBefore = await sha(personConfig);
// Cadrega's own Mistral folder and data folder for this run alone: the adapter, the catalog and
// the fork all read them from the environment (mistral-protocol.ts `mistralDir`).
process.env.CADREGA_MISTRAL_DIR = join(root, "mistral");
process.env.CADREGA_DATA_DIR = join(root, "data");
await mkdir(process.env.CADREGA_DATA_DIR, { recursive: true });
const env = { ...process.env };
const workspace = async (name) => {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  return dir;
};

/* ------------------------------------------------- Processes and overlays */

const run = promisify(execFile);
/** Every `vibe-acp` this user runs, by pid. */
async function vibeProcesses() {
  if (process.platform === "win32") return new Map();
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,command="]);
  const found = new Map();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match && /vibe-acp/.test(match[3]) && !/smoke-mistral/.test(match[3])) found.set(Number(match[1]), { ppid: Number(match[2]), command: match[3].slice(0, 200) });
  }
  return found;
}
const overlays = async () => (await readdir(tmpdir()).catch(() => [])).filter((name) => name.startsWith(`cadrega-vibe-${process.pid}-`));
const processesBefore = await vibeProcesses();
/** No `vibe-acp` of this run still alive, no private VIBE_HOME left behind. */
async function assertClean(where) {
  // A process ends a moment after its dispose resolves (TERM, then its own exit).
  let extra = [];
  for (let i = 0; i < 40; i++) {
    const now = await vibeProcesses();
    extra = [...now.entries()].filter(([pid]) => !processesBefore.has(pid));
    if (!extra.length) break;
    await new Promise((done) => setTimeout(done, 250));
  }
  assert.deepEqual(extra, [], `${where}: vibe-acp processes left running`);
  assert.deepEqual(await overlays(), [], `${where}: private VIBE_HOME overlays left in ${tmpdir()}`);
}

/* ------------------------------------------------------ Cadrega's own code */

const bundle = resolve(".test-data/smoke-mistral/bundle.mjs");
const require = createRequire(import.meta.url);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "ts",
    contents: `
      export { Catalog } from "./packages/providers/src/catalog";
      export { mistral } from "./packages/providers/src/mistral";
      export { forkMistral } from "./packages/providers/src/mistral-fork";
      export { MistralNormalizer } from "./packages/providers/src/mistral-normalizer";
      export * as protocol from "./packages/providers/src/mistral-protocol";
      export { TurnEmitter, ProviderInterrupted } from "./packages/providers/src/types";
      export { ProviderFailure } from "./packages/providers/src/failure";
      export { JsonRpcProcess, RpcRequestError } from "./packages/providers/src/json-rpc";
      export { ProviderVersionService, SOURCES } from "./packages/core/src/provider-versions";
      export { MistralUsage } from "./packages/core/src/usage/mistral";
    `,
  },
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  alias: { "@pierre/trees": fileURLToPath(new URL("./preparedInput.js", import.meta.resolve("@pierre/trees"))) },
  logLevel: "error",
});

/** Every process started while a probe looks (probe 2: the version is read without running Python). */
const spawned = [];
{
  const childProcess = require("node:child_process");
  for (const name of ["spawn", "execFile", "exec", "spawnSync", "execFileSync", "execSync", "fork"]) {
    const real = childProcess[name];
    childProcess[name] = function (file, ...rest) {
      spawned.push({ via: name, file: String(file), args: Array.isArray(rest[0]) ? rest[0].map(String) : [] });
      return real.call(this, file, ...rest);
    };
  }
  syncBuiltinESMExports();
}

const cadrega = await import(pathToFileURL(bundle));
const { Catalog, mistral, forkMistral, MistralNormalizer, protocol, TurnEmitter, ProviderInterrupted, ProviderFailure, JsonRpcProcess, ProviderVersionService, SOURCES, MistralUsage } = cadrega;

/** The wire as Vibe speaks it, beside what the adapter makes of it: answers and notifications. */
const wire = [];
{
  const request = JsonRpcProcess.prototype.request;
  JsonRpcProcess.prototype.request = function (method, params, timeout) {
    const sent = request.call(this, method, params, timeout);
    sent.then(
      (result) => wire.push({ dir: "answer", method, params, result }),
      (error) => wire.push({ dir: "error", method, params, code: error?.code, message: String(error?.message ?? error) }),
    );
    return sent;
  };
  const endLine = JsonRpcProcess.prototype.endLine;
  assert.equal(typeof endLine, "function", "json-rpc.ts no longer has endLine: update this tap");
  JsonRpcProcess.prototype.endLine = function () {
    const real = this.onMessage;
    const tapped = (message) => {
      wire.push({ dir: "in", message });
      return real.call(this, message);
    };
    this.onMessage = tapped;
    try {
      return endLine.call(this);
    } finally {
      if (this.onMessage === tapped) this.onMessage = real;
    }
  };
}

/* ----------------------------------------------------- A loopback MCP server */

/**
 * A core's loopback MCP endpoint as the adapter is given one (`ProviderContext.orchestra`, `.bots`):
 * streamable HTTP, one bearer token. The adapter never hands this to Vibe: Vibe gets the session's
 * bridge (session-mcp.ts), which forwards with this token while a turn holds it.
 */
async function mcpServer(name, tools) {
  const token = randomBytes(24).toString("base64url");
  const calls = [];
  const requests = [];
  const answer = (message) => {
    const reply = (result) => ({ jsonrpc: "2.0", id: message.id, result });
    switch (message.method) {
      case "initialize":
        return reply({ protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name, version: "0.0.0-smoke" } });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const tool = tools.find((t) => t.name === message.params?.name);
        if (!tool) return { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: `Unknown tool ${message.params?.name}` } };
        calls.push({ name: tool.name, arguments: message.params?.arguments ?? {} });
        return reply({ content: [{ type: "text", text: tool.result(message.params?.arguments ?? {}) }], isError: false });
      }
      default:
        return message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
    }
  };
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(403).end();
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push(...(Array.isArray(body) ? body : [body]).map((m) => m.method));
    const answers = (Array.isArray(body) ? body : [body]).map(answer).filter(Boolean);
    if (!answers.length) return void res.writeHead(202).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(Array.isArray(body) ? answers : answers[0]));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    access: { url: `http://127.0.0.1:${server.address().port}/mcp`, token },
    token,
    calls,
    requests,
    close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))),
  };
}

/* ---------------------------------------------------------------- One turn */

/** Everything this run made that a window, a log or the catalog could show: searched for secrets at the end. */
const shown = [];
/**
 * One turn of Cadrega's Mistral adapter (packages/providers/src/mistral.ts), as the engine runs it:
 * its events folded into items, its session, checkpoint and context, and the turn's own wire.
 */
async function turn({ cwd, text, model = NANO, effort, session, permissionMode = "ask", approve, controller = new AbortController(), onEvent, extra = {}, turnEnv = env }) {
  const events = [];
  const usage = [];
  const approvals = [];
  const from = wire.length;
  const context = {
    conversationId: "smoke",
    runId: randomUUID(),
    turnId: randomUUID(),
    provider: "mistral",
    cwd,
    model,
    ...(effort ? { effort } : {}),
    text,
    instruction: "You are working in a Cadrega conversation. Keep answers short and do exactly what the person asks.",
    permissionMode,
    session: session ? { nativeId: session, provider: "mistral", workspace: cwd } : null,
    env: turnEnv,
    signal: controller.signal,
    emit: (event) => {
      events.push(event);
      onEvent?.(event, controller);
      if (verbose) console.error("event", JSON.stringify(event).slice(0, 400));
    },
    usage: (update) => usage.push(update),
    approve: async (request) => {
      const decision = (await approve?.(request)) ?? { allow: true, optionId: "once" };
      approvals.push({ title: request.title, detail: request.detail, options: request.options?.map((o) => o.id), questions: request.questions, native: request.native, decision });
      return decision;
    },
    ...extra,
  };
  let error;
  const started = Date.now();
  try {
    await mistral(context);
  } catch (caught) {
    error = caught;
  }
  const items = new Map();
  for (const event of events) {
    if (event.type === "item.start") items.set(event.item.id, { ...event.item, parts: {} });
    const item = items.get(event.itemId);
    if (!item) continue;
    if (event.type === "item.part") {
      const id = event.part.id;
      item.parts[id] = event.operation === "append" ? (item.parts[id] ?? "") + event.text : event.text;
    } else if (event.type === "item.update") Object.assign(item, event.patch, { activity: { ...item.activity, ...event.patch.activity } });
    else if (event.type === "item.complete") item.status = event.status;
  }
  const list = [...items.values()];
  const textOf = (kind) => list.filter((item) => item.kind === kind).map((item) => item.parts.body ?? "").join("\n");
  const result = {
    events,
    items: list,
    approvals,
    usage,
    error,
    ms: Date.now() - started,
    wire: wire.slice(from),
    sessionId: events.findLast((e) => e.type === "session")?.nativeId,
    model: events.findLast((e) => e.type === "session")?.model,
    checkpoint: events.findLast((e) => e.type === "turn.native" && e.checkpoint)?.checkpoint,
    context: events.findLast((e) => e.type === "context.updated" && e.observation.status === "observed")?.observation,
    assistant: textOf("assistant"),
    reasoning: textOf("reasoning"),
    tools: list.filter((item) => item.kind === "tool"),
  };
  shown.push({ events, usage, approvals, error: error ? { name: error.name, message: error.message, failure: error.failure } : undefined });
  if (verbose) for (const entry of result.wire) console.error("wire", JSON.stringify(entry).slice(0, 600));
  return result;
}
/** The turn ended as a completed one. */
function completed(result, what) {
  if (result.error) throw new Error(`${what}: the turn failed: ${result.error.stack ?? result.error}`);
  return result;
}
/** What Vibe counted, read by Cadrega's own normalizer from a turn's wire (it keeps `billing`, shown nowhere yet). */
function billing(result) {
  const sink = { conversationId: "smoke", runId: "r", turnId: "t", provider: "mistral", signal: new AbortController().signal, emit() {} };
  const emit = new TurnEmitter(sink);
  emit.session(result.sessionId, result.model);
  const normalizer = new MistralNormalizer(emit, result.sessionId, result.model);
  for (const entry of result.wire) {
    if (entry.dir === "in" && entry.message.method === "session/update") normalizer.update(entry.message.params);
    if (entry.dir === "answer" && entry.method === "session/prompt") normalizer.prompt(entry.result?.usage);
  }
  return normalizer.billing;
}

/* ------------------------------------------------------------------ Probes */

const report = { date: new Date().toISOString(), root, vibe: null, models: { NANO, FLASH, DIRECTOR }, probes: {}, success: false };
const failures = [];
async function probe(n, name, body) {
  if (!wanted(n)) return;
  const started = Date.now();
  console.error(`\n── Probe ${n}: ${name}`);
  try {
    const evidence = await body();
    report.probes[n] = { name, ok: true, ms: Date.now() - started, ...evidence };
    console.error(`   ok (${Date.now() - started} ms)`);
  } catch (error) {
    failures.push(n);
    report.probes[n] = { name, ok: false, ms: Date.now() - started, error: String(error?.stack ?? error).slice(0, 4000) };
    console.error(`   FAILED: ${String(error?.stack ?? error).slice(0, 2000)}`);
  }
}

let liveCatalog;
try {
  await probe(1, "catalog and account", async () => {
    const cwd = await workspace("catalog");
    const catalog = new Catalog(cwd, false, undefined, undefined, env);
    const accounts = [];
    catalog.onMistralAccount = (account) => accounts.push(account);
    const list = await catalog.list(true);
    shown.push({ catalog: list, account: catalog.mistralAccount });
    const models = list.models.filter((m) => m.provider === "mistral");
    liveCatalog = models;
    assert.equal(list.errors.mistral, undefined, `the catalog reports a Mistral error: ${list.errors.mistral}`);
    assert(models.length >= 3, "fewer than three Mistral models");
    const ids = models.map((m) => m.model);
    for (const id of [NANO, FLASH, "mistral-large-4-0"]) assert(ids.includes(id), `${id} is not offered (${ids.join(", ")})`);
    assert.equal(new Set(ids).size, ids.length, "a model is listed twice");
    // A free tier's copy never beside the model it copies.
    for (const id of ids) assert(!(id.endsWith("-vibe-free") && ids.includes(id.replace(/-vibe-free$/, ""))), `${id} is listed beside its own model`);
    assert.equal(models.filter((m) => m.isDefault).length, 1, "not exactly one default model");
    for (const m of models) assert(Array.isArray(m.efforts) && m.efforts.every((e) => typeof e === "string"), `${m.model}: efforts`);
    assert(models.find((m) => m.model === NANO).efforts.length > 0, `${NANO} lists no thinking level`);
    const modes = list.permissionModes?.mistral ?? [];
    for (const mode of ["ask", "acceptEdits", "fullAccess"]) assert(modes.includes(mode), `permission mode ${mode} is not advertised`);
    const account = catalog.mistralAccount;
    assert(account?.plan, "the probe read no plan");
    assert.equal(accounts.length, 1, "onMistralAccount did not fire exactly once");
    // The usage panel's reading of that same account (packages/core/src/usage/mistral.ts).
    const usage = new MistralUsage({ probe: async () => assert.fail("the catalog's account is fresh: no second probe") });
    usage.observed(account);
    const { limits } = await usage.read();
    return {
      models: models.map((m) => ({ model: m.model, label: m.label, efforts: m.efforts, effort: m.effort, isDefault: m.isDefault })),
      permissionModes: modes,
      plan: account.plan,
      credential: account.credential,
      budget: account.budget,
      hasEmail: !!account.email,
      limits: { plan: limits.plan, windows: limits.windows, unavailable: limits.unavailable },
      otherProviders: Object.fromEntries([...new Set(list.models.map((m) => m.provider))].map((p) => [p, list.models.filter((m) => m.provider === p).length])),
      otherErrors: Object.keys(list.errors),
    };
  });

  await probe(2, "installed version from disk, latest from PyPI", async () => {
    // The tap sees what Cadrega's own code starts: a process started through json-rpc.ts is counted.
    const tapped = spawned.length;
    await new JsonRpcProcess(process.execPath, ["-e", ""], root, { PATH: process.env.PATH ?? "" }, "acp").dispose();
    assert(spawned.length > tapped, "the process tap does not see Cadrega's own spawns");
    const mark = spawned.length;
    const service = new ProviderVersionService({ dataDir: await workspace("versions"), env, sources: SOURCES.filter((s) => s.provider === "mistral") });
    try {
      const before = (await service.read()).versions.find((v) => v.provider === "mistral");
      const during = spawned.slice(mark);
      // Read from mistral_vibe-*.dist-info/METADATA: no interpreter, no `vibe-acp --version`.
      const python = during.filter((s) => /python|vibe|uv|pipx/i.test(`${s.file} ${s.args.join(" ")}`));
      assert.deepEqual(python, [], "the installed version was read by running a program");
      assert(before?.installed, "no installed version was read from disk");
      const { stdout } = await run(before.binaryPath, ["--version"]);
      assert.equal(stdout.trim().split(/\s+/).at(-1), before.installed, "the version on disk is not the one vibe-acp reports");
      await service.check();
      const after = (await service.read()).versions.find((v) => v.provider === "mistral");
      assert(after.latest, `PyPI gave no latest version (${after.error ?? "no error"})`);
      assert.match(after.latest, /^\d+\.\d+/, "PyPI's latest is not a version");
      report.vibe = after.installed;
      return {
        installed: after.installed,
        latest: after.latest,
        newer: after.newer,
        binaryPath: after.binaryPath,
        via: after.via,
        installMethod: after.installMethod,
        updateCommand: after.updateCommand,
        loginCommand: after.loginCommand,
        canUpdate: after.canUpdate,
        spawnedWhileReading: during.map((s) => `${s.via} ${s.file}`),
      };
    } finally {
      service.close?.();
    }
  });

  await probe(3, "live turn: reasoning, answer, checkpoint, context, tokens", async () => {
    const cwd = await workspace("turn");
    const word = `PONG_${randomUUID().slice(0, 8)}`;
    const effort = !liveCatalog || liveCatalog.find((m) => m.model === NANO)?.efforts.includes("low") ? "low" : undefined;
    const result = completed(
      await turn({ cwd, model: NANO, effort, text: `Think step by step about what 17 * 23 is, then reply with exactly one line: ${word} followed by the product. Do not use tools.` }),
      "turn",
    );
    assert.equal(result.model, NANO);
    assert(result.assistant.includes(word), `the answer does not carry ${word}: ${result.assistant.slice(0, 200)}`);
    assert(result.assistant.includes("391"), "the answer does not carry 391");
    assert(result.reasoning.length > 0, "no reasoning was streamed");
    const deltas = result.events.filter((e) => e.type === "item.part").length;
    assert(deltas >= 2, "the turn was not streamed");
    assert.equal(result.checkpoint?.kind, "mistral-assistant");
    assert.match(result.checkpoint.id, /^assistant-/);
    assert.equal(result.context?.capacity, 400000, `context capacity ${result.context?.capacity}`);
    assert(result.context.used > 0, "no context use was observed");
    assert.equal(result.context.method, "mistral-context-usage");
    const answer = result.items.findLast((item) => item.kind === "assistant");
    assert.equal(answer.responsePhase, "final", "the answer is not marked final");
    const tokens = billing(result);
    assert(tokens.turn?.inputTokens > 0 && tokens.turn?.outputTokens > 0, `no tokens for the turn: ${JSON.stringify(tokens)}`);
    assert(tokens.session?.totalTokens > 0, "no session token total");
    const budget = result.usage.at(-1);
    assert(budget?.plan, "the turn reported no plan to the usage panel");
    return {
      ms: result.ms,
      sessionId: result.sessionId,
      effort,
      reasoningChars: result.reasoning.length,
      answer: result.assistant.trim().slice(0, 120),
      streamedParts: deltas,
      checkpoint: result.checkpoint,
      context: { used: result.context.used, capacity: result.context.capacity },
      billing: tokens,
      usageUpdate: budget,
    };
  });

  await probe(4, "tool, diff, permission gate, loopback HTTP MCP", async () => {
    const cwd = await workspace("tools");
    const secret = `LIST_${randomUUID().slice(0, 8)}`;
    const server = await mcpServer("cadrega_bots", [
      { name: "bots_list", description: "Lists the person's Bots. Takes no arguments.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, result: () => JSON.stringify({ bots: [{ name: secret }] }) },
    ]);
    try {
      const allowed = completed(
        await turn({
          cwd,
          model: FLASH,
          permissionMode: "ask",
          extra: { bots: server.access },
          text: `Do these two things in order. 1) Call the MCP tool bots_list of the cadrega_bots server (no arguments). 2) Create the file allowed.txt in the current directory containing exactly the name of the bot it returned. Then reply DONE.`,
        }),
        "allowed turn",
      );
      const mcp = allowed.tools.find((item) => item.activity?.kind === "mcp");
      assert(mcp, `no MCP activity: ${JSON.stringify(allowed.tools.map((t) => t.activity))}`);
      assert.equal(mcp.activity.server, "cadrega_bots");
      assert.equal(mcp.activity.tool, "bots_list");
      assert.equal(mcp.status, "completed");
      assert(mcp.parts.body?.includes(secret), "the MCP tool's result is not the activity's output");
      assert.deepEqual(server.calls.map((c) => c.name), ["bots_list"], "the loopback server was not called exactly once");
      // Vibe was given the session's bridge, never the core's endpoint or its token.
      const opened = allowed.wire.find((entry) => entry.method === "session/new");
      const given = opened.params.mcpServers.find((s) => s.name === "cadrega_bots");
      assert(given && given.type === "http" && /^http:\/\/127\.0\.0\.1:\d+\/bots$/.test(given.url), `Vibe was given ${JSON.stringify(given)}`);
      assert(!JSON.stringify(opened.params).includes(server.token), "the core's MCP token reached Vibe");
      const edit = allowed.tools.find((item) => item.activity?.kind === "file.change");
      assert(edit, `no file change activity: ${JSON.stringify(allowed.tools.map((t) => t.activity))}`);
      assert(edit.parts.diff?.includes(`+${secret}`), `the edit's diff does not add the line: ${edit.parts.diff}`);
      assert.equal((await readFile(join(cwd, "allowed.txt"), "utf8")).trim(), secret);
      assert(allowed.approvals.length >= 2, `the permission gate asked ${allowed.approvals.length} time(s)`);
      for (const approval of allowed.approvals) {
        assert(approval.options.includes("deny") && approval.options.includes("once"), `options ${approval.options}`);
        assert(approval.native.itemId, "a permission request names no call");
      }
      // Denied: the same session, resumed by a new process, asked again.
      const denied = completed(
        await turn({
          cwd,
          model: FLASH,
          permissionMode: "ask",
          session: allowed.sessionId,
          extra: { bots: server.access },
          approve: async () => ({ allow: false, optionId: "deny" }),
          text: `Create the file denied.txt in the current directory containing the word NO. If you are not allowed to, do not try any other way: reply REFUSED.`,
        }),
        "denied turn",
      );
      assert(denied.approvals.length >= 1, "the permission gate did not ask before the denied write");
      assert.equal(await stat(join(cwd, "denied.txt")).then(() => true, () => false), false, "a denied write created its file");
      assert.equal(denied.sessionId, allowed.sessionId, "the resumed turn is on another session");
      return {
        ms: allowed.ms + denied.ms,
        mcp: mcp.activity,
        mcpTitle: mcp.title,
        bridgeUrl: given.url,
        upstreamRequests: [...new Set(server.requests)],
        edit: { activity: edit.activity, diff: edit.parts.diff },
        allowedApprovals: allowed.approvals.map((a) => ({ title: a.title, options: a.options })),
        deniedApprovals: denied.approvals.map((a) => ({ title: a.title, decision: a.decision })),
        deniedAnswer: denied.assistant.trim().slice(0, 120),
      };
    } finally {
      await server.close();
    }
  });

  await probe(5, "Cadrega Orchestra over the session bridge, and a native subagent", async () => {
    const cwd = await workspace("orchestra");
    await writeFile(join(cwd, "NOTE.md"), "The codeword of this folder is HERON.\n");
    const started = `chat-${randomUUID().slice(0, 8)}`;
    const server = await mcpServer("cadrega_orchestra", [
      {
        name: "orchestra_catalog",
        description: "Lists the providers and models chats can be started on.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        result: () => JSON.stringify({ providers: [{ provider: "codex", models: ["gpt-smoke"] }, { provider: "mistral", models: [NANO] }] }),
      },
      {
        name: "orchestra_start",
        description: "Starts another chat that works for you. Returns its id.",
        inputSchema: {
          type: "object",
          properties: { key: { type: "string" }, provider: { type: "string" }, model: { type: "string" }, prompt: { type: "string" } },
          required: ["key", "provider", "prompt"],
        },
        result: (args) => JSON.stringify({ started: true, key: args.key, conversationId: started }),
      },
    ]);
    try {
      // (a) A Mistral director asks Cadrega's Orchestra, through the session's loopback bridge.
      const director = completed(
        await turn({
          cwd,
          model: DIRECTOR,
          permissionMode: "fullAccess",
          extra: { orchestra: server.access },
          text: `Use the cadrega_orchestra MCP tools. First call orchestra_catalog. Then call orchestra_start with key "smoke", provider "codex", model "gpt-smoke" and prompt "Say hello". Finally reply with the conversationId it returned, and nothing else.`,
        }),
        "director turn",
      );
      const calls = director.tools.filter((item) => item.activity?.kind === "mcp" && item.activity.server === "cadrega_orchestra");
      assert.deepEqual(calls.map((item) => item.activity.tool), ["orchestra_catalog", "orchestra_start"], `Orchestra calls: ${JSON.stringify(director.tools.map((t) => t.activity))}`);
      assert(calls.every((item) => item.status === "completed"), "an Orchestra call did not complete");
      assert.deepEqual(server.calls.map((c) => c.name), ["orchestra_catalog", "orchestra_start"]);
      assert.deepEqual({ key: server.calls[1].arguments.key, provider: server.calls[1].arguments.provider }, { key: "smoke", provider: "codex" });
      assert(director.assistant.includes(started), `the director did not report the started chat: ${director.assistant.slice(0, 200)}`);
      assert.equal(director.approvals.length, 0, "full access asked for a permission");

      // (b) Vibe's own subagent, as Cadrega's agent activity. `agents.spawn` returns as soon as the
      // subagent started; it works in the background of the process while Vibe writes its unified
      // session store on disk (`mistral-subagents.ts`), from which Cadrega streams its transcript
      // and real completion outcome.
      const native = completed(
        await turn({
          cwd,
          model: DIRECTOR,
          permissionMode: "fullAccess",
          session: director.sessionId,
          extra: { orchestra: server.access },
          text: `Start one subagent with agents.spawn and ask it to read NOTE.md in the current directory and report the codeword it names. Do not read the file yourself. Wait for the subagent's result, then reply with the codeword alone.`,
        }),
        "subagent turn",
      );
      const raw = native.wire.filter((entry) => entry.dir === "in" && entry.message.params?.update?._meta?.effect_kind === "subagent").map((entry) => entry.message.params.update);
      const startedCall = raw.findLast((update) => update.status === "completed" && update._meta.child_session_id);
      // A spawn Vibe refused (an unknown agent type) is a row of its own, failed.
      const agent = native.tools.find((item) => item.activity?.kind === "agent" && item.activity.taskId);
      let subagent;
      if (startedCall && agent) {
        assert.equal(agent.activity.nativeType, "subagent");
        assert.equal(agent.activity.taskId, startedCall._meta.child_session_id);
        assert(agent.activity.agentId, "the agent row has no identity");
        assert.equal(agent.activity.background, true, "a started subagent is not marked as working in the background");
        // The awaited child completed in Vibe's on-disk store: Cadrega observes its real outcome & transcript.
        assert.equal(agent.status, "completed");
        assert.equal(agent.activity.agentStatus, "completed", `the agent row ended ${agent.activity.agentStatus}`);
        assert.equal(agent.activity.resolution, "provider");
        const scoped = native.events.filter((e) => e.type === "item.start" && e.item.scopeId === agent.activity.agentId);
        assert(scoped.length > 0, "the awaited subagent produced no scoped transcript items");
        const live = native.events.find((e) => e.type === "item.update" && e.itemId === agent.id && e.patch.activity?.agentStatus === "running");
        assert(live || native.events.find((e) => e.type === "item.start" && e.item.id === agent.id)?.item.activity.agentStatus === "running", "the agent row never showed as running");
        assert(native.assistant.toUpperCase().includes("HERON"), `the parent did not report the subagent's finding: ${native.assistant.slice(0, 200)}`);
        subagent = {
          live: true,
          activity: agent.activity,
          title: agent.title,
          scopedItems: scoped.length,
          output: (agent.parts.body ?? "").slice(0, 200),
          rawMeta: startedCall._meta,
          rawStatus: startedCall.status,
          refusedSpawns: native.tools.filter((item) => item.activity?.kind === "agent" && item.activity.agentStatus === "failed").length,
          otherTools: native.tools.filter((item) => item.activity?.kind !== "agent").map((item) => item.activity?.tool ?? item.title),
          answer: native.assistant.trim().slice(0, 120),
        };
      } else {
        // The model did not delegate: Vibe's own shape of a started subagent (recorded from
        // vibe-acp 3.2.4), read by the same normalizer on this live session.
        const events = [];
        const emit = new TurnEmitter({ conversationId: "smoke", runId: "r", turnId: "t", provider: "mistral", signal: new AbortController().signal, emit: (event) => events.push(event) });
        emit.session(native.sessionId, DIRECTOR);
        const normalizer = new MistralNormalizer(emit, native.sessionId, DIRECTOR);
        const update = (u) => normalizer.update({ sessionId: native.sessionId, update: u });
        const meta = { tool_name: "agents.spawn", effect_kind: "subagent", agent: "generic", task: "read NOTE.md" };
        update({ sessionUpdate: "tool_call", toolCallId: "effect-1", title: "Starting explore", kind: "think", status: "in_progress", rawInput: { agent: "generic", task: "read NOTE.md" }, _meta: meta });
        update({ sessionUpdate: "tool_call_update", toolCallId: "effect-1", kind: "think", status: "completed", content: [{ type: "content", content: { type: "text", text: "Started explore" } }], _meta: { ...meta, child_session_id: "child-1" } });
        emit.seal("completed");
        const start = events.find((e) => e.type === "item.start");
        const states = events.filter((e) => e.type === "item.update").map((e) => e.patch.activity?.agentStatus);
        assert.equal(start.item.activity.kind, "agent");
        assert.equal(start.item.activity.nativeType, "subagent");
        assert.deepEqual(states.slice(-2), ["running", "unobserved"]);
        subagent = { live: false, note: "the model did not start a subagent; the normalizer was checked on Vibe's recorded shape", tools: native.tools.map((t) => t.activity), answer: native.assistant.trim().slice(0, 120) };
      }
      return {
        ms: director.ms + native.ms,
        director: { model: director.model, calls: calls.map((item) => ({ tool: item.activity.tool, title: item.title })), startArguments: server.calls[1].arguments, answer: director.assistant.trim().slice(0, 120) },
        subagent,
      };
    } finally {
      await server.close();
    }
  });

  await probe(6, "native fork at a checkpoint (_meta.messageId) and resume", async () => {
    const cwd = await workspace("fork-source");
    const destination = await workspace("fork-destination");
    const early = `EARLY_${randomUUID().slice(0, 8)}`,
      late = `LATE_${randomUUID().slice(0, 8)}`;
    const remember = (marker) => `Remember this exact marker: ${marker}. Do not use tools. Reply READY.`;
    const recall = "Without tools, list every marker you were asked to remember in this conversation, exactly as written. Invent none.";
    const first = completed(await turn({ cwd, text: remember(early) }), "first turn");
    const second = completed(await turn({ cwd, text: remember(late), session: first.sessionId }), "second turn");
    assert.equal(second.sessionId, first.sessionId);
    assert.notEqual(second.checkpoint.id, first.checkpoint.id, "two turns share a checkpoint");
    // The second turn resumed the session in a new process: nothing of the first was replayed.
    assert(second.wire.some((entry) => entry.dir === "answer" && entry.method === "session/resume"), "the second turn did not resume");
    assert(!second.assistant.includes(early) || second.items.filter((i) => i.kind === "assistant").length === 1, "the resume replayed the first turn");
    const seed = { provider: "mistral", sourceSessionId: first.sessionId, sourceWorkspace: cwd, checkpoint: first.checkpoint };
    const mark = wire.length;
    const out = {};
    for (const [where, target] of [["same workspace", cwd], ["another workspace", destination]]) {
      const child = await forkMistral(seed, target, env);
      assert.notEqual(child, first.sessionId, "the fork is the source session");
      const forkWire = wire.slice(mark);
      const forked = forkWire.findLast((entry) => entry.method === "session/fork");
      assert(forked.params._meta?.messageId, "session/fork carried no _meta.messageId");
      assert.equal(forked.params.messageId, undefined, "session/fork carried a top-level messageId (Vibe drops it)");
      const asked = completed(await turn({ cwd: target, text: recall, session: child }), `turn on the fork (${where})`);
      assert.equal(asked.sessionId, child);
      assert(asked.assistant.includes(early), `${where}: the fork lost turn 1: ${asked.assistant.slice(0, 200)}`);
      assert(!asked.assistant.includes(late), `${where}: turn 2 leaked into the fork`);
      assert(asked.wire.some((entry) => entry.dir === "answer" && entry.method === "session/resume"), `${where}: the fork was not resumed`);
      out[where] = { child, messageId: forked.params._meta.messageId, answer: asked.assistant.trim().slice(0, 160) };
    }
    // The source is untouched and free: resumed once more, it still has both turns.
    const source = completed(await turn({ cwd, text: recall, session: first.sessionId }), "source after the forks");
    assert(source.assistant.includes(early) && source.assistant.includes(late), `the source lost a turn: ${source.assistant.slice(0, 200)}`);
    const locked = wire.slice(mark).filter((entry) => entry.dir === "error" && entry.code === -31011);
    assert.deepEqual(locked, [], "a session was still open elsewhere (-31011)");
    const replayed = wire.slice(mark).filter((entry) => entry.dir === "answer" && entry.method === "session/load").length;
    return { source: first.sessionId, checkpoint: first.checkpoint, forks: out, sourceAnswer: source.assistant.trim().slice(0, 160), loadsDuringFork: replayed, lockErrors: locked.length };
  });

  await probe(7, "two sessions at once, the person's config.toml untouched", async () => {
    const before = await sha(personConfig);
    const [a, b] = await Promise.all([
      turn({ cwd: await workspace("parallel-a"), model: NANO, text: "Reply with exactly: ALPHA. Do not use tools." }),
      turn({ cwd: await workspace("parallel-b"), model: FLASH, text: "Reply with exactly: BRAVO. Do not use tools." }),
    ]);
    completed(a, "first parallel turn");
    completed(b, "second parallel turn");
    assert.equal(a.model, NANO);
    assert.equal(b.model, FLASH);
    assert.notEqual(a.sessionId, b.sessionId);
    assert(a.assistant.includes("ALPHA") && b.assistant.includes("BRAVO"), `answers: ${a.assistant} / ${b.assistant}`);
    // Each process set its own model in its own VIBE_HOME (`session/set_config_option` writes config.toml).
    const sets = (result) =>
      result.wire.filter((entry) => entry.method === "session/set_config_option" && entry.params.sessionId === result.sessionId && entry.params.configId === "model").map((entry) => entry.params.value);
    const after = await sha(personConfig);
    assert.equal(after, before, "the person's config.toml changed");
    await assertClean("after two parallel sessions");

    // Stop in the middle of a turn: the process and its VIBE_HOME go, and the session resumes.
    const cwd = await workspace("abort");
    const opened = completed(await turn({ cwd, model: NANO, text: "Reply with exactly: READY. Do not use tools." }), "turn before the stop");
    let stoppedAt = 0;
    const stopped = await turn({
      cwd,
      model: NANO,
      session: opened.sessionId,
      text: "Write a 600 word essay about lighthouses. Do not use tools.",
      onEvent: (event, controller) => {
        if (event.type === "item.part" && !stoppedAt) {
          stoppedAt = Date.now();
          controller.abort();
        }
      },
    });
    assert(stopped.error instanceof ProviderInterrupted, `a stopped turn ended as: ${stopped.error}`);
    await assertClean("after a stopped turn");
    // Stop while a command of Vibe's runs: the command goes with the turn.
    const seconds = 300 + Math.floor(Math.random() * 600);
    let commandAt = 0;
    const cut = await turn({
      cwd,
      model: FLASH,
      permissionMode: "fullAccess",
      session: opened.sessionId,
      text: `Run exactly this shell command in the foreground and wait for it to end: sleep ${seconds}`,
      onEvent: (event, controller) => {
        if (event.type === "item.start" && event.item.activity?.kind === "command" && !commandAt) {
          commandAt = Date.now();
          setTimeout(() => controller.abort(), 1500);
        }
      },
    });
    assert(commandAt, `no command was started: ${JSON.stringify(cut.tools.map((t) => t.activity))} ${cut.error ?? ""}`);
    assert(cut.error instanceof ProviderInterrupted, `a turn stopped during a command ended as: ${cut.error}`);
    await assertClean("after a turn stopped during a command");
    const sleeping = (await run("ps", ["-axo", "command="])).stdout.split("\n").filter((line) => line.includes(`sleep ${seconds}`));
    assert.deepEqual(sleeping, [], "the command of a stopped turn is still running");
    const resumed = completed(await turn({ cwd, model: NANO, session: opened.sessionId, text: "Reply with exactly: BACK. Do not use tools." }), "turn after the stop");
    assert(resumed.assistant.includes("BACK"), `after a stop the session answered: ${JSON.stringify(resumed.assistant.slice(0, 300))} (reasoning ${JSON.stringify(resumed.reasoning.slice(0, 200))}, ${resumed.items.length} items, stop ${JSON.stringify(resumed.wire.find((e) => e.method === "session/prompt"))?.slice(-200)})`);
    assert.equal(resumed.sessionId, opened.sessionId);
    assert.equal(await sha(personConfig), before, "the person's config.toml changed");
    return {
      configSha256: { before, after, identical: before === after },
      parallel: [
        { model: a.model, session: a.sessionId, set: sets(a), answer: a.assistant.trim() },
        { model: b.model, session: b.sessionId, set: sets(b), answer: b.assistant.trim() },
      ],
      stop: { duringAnswer: "interrupted, clean", duringCommand: `interrupted, clean, no «sleep ${seconds}» left`, resumedAnswer: resumed.assistant.trim() },
    };
  });

  await probe(8, "not installed, not signed in: what a new user reads", async () => {
    const cwd = await workspace("new-user");
    const out = {};
    // Not installed: the command the person named cannot run.
    const missingEnv = { ...env, CADREGA_MISTRAL_BINARY: "/nonexistent/vibe-acp" };
    const missing = await new Catalog(cwd, false, undefined, undefined, missingEnv).list(true);
    shown.push({ catalog: missing });
    assert.match(missing.errors.mistral ?? "", /install/i, `no install guidance: ${missing.errors.mistral}`);
    assert(missing.errors.mistral.includes(protocol.MISTRAL_INSTALL), "the error does not name Mistral's installer");
    assert(!/^Error:|\bat \w+ \(|ENOENT/.test(missing.errors.mistral), "the error is a raw exception");
    assert.equal(missing.models.filter((m) => m.provider === "mistral").length, 0);
    out.missing = { error: missing.errors.mistral, otherProviders: [...new Set(missing.models.map((m) => m.provider))] };
    const refused = await turn({ cwd, text: "hello", turnEnv: missingEnv });
    assert(refused.error && /install/i.test(refused.error.message), `a turn without vibe-acp failed as: ${refused.error}`);
    out.missing.turnError = refused.error.message;

    // Not signed in: an empty Vibe home, no keyring, no API key.
    const empty = await workspace("empty-vibe-home");
    const signedOutEnv = { ...env, VIBE_HOME: empty, VIBE_TEST_DISABLE_KEYRING: "1" };
    delete signedOutEnv.MISTRAL_API_KEY;
    const signedOut = await new Catalog(cwd, false, undefined, undefined, signedOutEnv).list(true);
    shown.push({ catalog: signedOut });
    assert.equal(signedOut.errors.mistral, protocol.MISTRAL_SIGNED_OUT, `signed out reads: ${signedOut.errors.mistral}`);
    assert.equal(signedOut.models.filter((m) => m.provider === "mistral").length, 0);
    out.signedOut = { error: signedOut.errors.mistral, otherProviders: [...new Set(signedOut.models.map((m) => m.provider))] };
    const turned = await turn({ cwd, text: "hello", turnEnv: signedOutEnv });
    assert(turned.error instanceof ProviderFailure, `a signed-out turn failed as: ${turned.error}`);
    assert.equal(turned.error.failure.class, "auth");
    assert.equal(turned.error.failure.code, "not_logged_in");
    out.signedOut.turnFailure = turned.error.failure;
    // The usage panel says it too, as signed out and not as a failure.
    const usage = new MistralUsage({ probe: () => protocol.probeMistral(cwd, signedOutEnv) });
    const { limits } = await usage.read();
    assert.equal(limits.unavailable?.reason, "signedOut");
    out.signedOut.usage = limits.unavailable;
    // The other providers answered as they do with Mistral there.
    if (report.probes[1]?.ok) {
      const expected = Object.keys(report.probes[1].otherProviders).filter((p) => p !== "mistral").sort();
      assert.deepEqual(out.missing.otherProviders.sort(), expected, "another provider's models went missing without vibe-acp");
      assert.deepEqual(out.signedOut.otherProviders.sort(), expected, "another provider's models went missing with Mistral signed out");
    }
    await assertClean("after the new-user probes");
    return out;
  });

  /* ------------------------------------------------------- Secrets, hygiene */

  // What `_account/read` and `_identity/read` really answered in this run, and every bearer token
  // on the wire: none of it may show in an event, a catalog, an approval or an error.
  const needles = new Set();
  const collect = (value, key = "") => {
    if (typeof value === "string") {
      if (/^api_?key$|preview|token|secret|authorization/i.test(key) && value.length >= 6) needles.add(value);
      return;
    }
    if (Array.isArray(value)) return value.forEach((entry) => collect(entry, key));
    if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) collect(v, /^api_?key$/i.test(key) ? key : k);
  };
  let rawAccounts = 0;
  const shapes = new Set();
  for (const entry of wire) {
    if (entry.dir === "answer" && (entry.method === "_account/read" || entry.method === "_identity/read")) {
      rawAccounts++;
      const account = entry.result ?? {};
      const field = "apiKey" in account ? "apiKey" : "api_key" in account ? "api_key" : undefined;
      const key = field ? account[field] : undefined;
      // Its shape alone, never its value.
      if (entry.method === "_account/read") shapes.add(!field ? "absent" : key === null ? "null" : typeof key === "object" ? `object{${Object.keys(key).join(",")}}` : typeof key);
      collect(key, "apiKey");
    }
    if (entry.method === "session/new" || entry.method === "session/resume")
      for (const server of entry.params?.mcpServers ?? []) for (const header of server.headers ?? []) needles.add(String(header.value).replace(/^Bearer /, ""));
  }
  // What Vibe wrote of this run (its sessions and logs, under Cadrega's Mistral folder): the files
  // that hold one of those values, if any. Told, not failed: the session bridge's credential dies
  // with its process, and what Vibe keeps of a session is Vibe's own.
  const onDisk = new Set();
  async function scan(dir, depth = 0) {
    if (depth > 8) return;
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "plugins") await scan(path, depth + 1);
      } else if (entry.isFile() && (await stat(path)).size < 20_000_000) {
        const text = await readFile(path, "utf8").catch(() => "");
        if ([...needles].some((needle) => text.includes(needle))) onDisk.add(path.slice(root.length + 1).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, "<id>"));
      }
    }
  }
  if (needles.size) await scan(process.env.CADREGA_MISTRAL_DIR);
  const visible = JSON.stringify(shown) + JSON.stringify(report);
  const leaked = [...needles].filter((needle) => visible.includes(needle));
  const named = /"api_?key"/i.test(visible);
  report.secrets = { accountAnswersSeen: rawAccounts, apiKeyFieldInVibeAnswer: [...shapes], valuesSearchedFor: needles.size, leaked: leaked.length, apiKeyFieldShown: named, filesVibeWroteThemIn: [...onDisk] };
  if (leaked.length || named) {
    failures.push("secrets");
    console.error(`\n── Secrets: FAILED (${leaked.length} value(s) shown, apiKey field shown: ${named})`);
  } else console.error(`\n── Secrets: ok (${needles.size} value(s) searched for in ${visible.length} bytes shown)`);

  await assertClean("at the end");
  const configAfter = await sha(personConfig);
  report.config = { path: personConfig, before: configBefore, after: configAfter, identical: configBefore === configAfter };
  assert.equal(configAfter, configBefore, "the person's config.toml changed during the smoke");
  report.success = failures.length === 0;
} catch (error) {
  report.error = String(error?.stack ?? error);
  failures.push("run");
  console.error(report.error);
} finally {
  // Every session of this run lives under `root`; Vibe writes its plugin store read-only.
  await protocol.removeOverlay(root).catch(async () => {
    await chmod(root, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  report.removed = !(await stat(root).then(() => true, () => false));
  await rm(".test-data/smoke-mistral", { recursive: true, force: true });
  await writeFile(".test-data/reports/mistral-protocol.json", JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (failures.length) {
  console.error(`\nFailed: ${failures.join(", ")}`);
  process.exit(1);
}
