/**
 * Third security reading of delivery 4 (t4-sicurezza.md, «Third reading (0908989b)»): a JOB's Claude
 * session on the REAL bundled CLI (the SDK's own darwin-arm64 binary), with a SYNTHETIC home and
 * config folder holding planted settings, memory, MCP servers, hooks, skills and agents, against a
 * stub of the API on loopback. Nothing leaves this Mac: the API's address is the stub, every proxy
 * points at a closed loopback port, non-essential traffic is off, and the CLI is told to ignore any
 * sign-in it stored (`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`, Cadrega's own switch for key profiles):
 * no keychain item of the person's is used. What the CLI SENDS to the stub (its system prompt, its
 * tools) and what it RUNS (flag files the planted commands would touch) is what it loaded.
 * A control run (an ordinary chat's session, same plants) shows the plants are live.
 */
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ClaudeSession } from "./claude-session";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

const MARK = {
  userClaudeMd: "MARKER-USER-CLAUDEMD-7a1",
  autoMemory: "MARKER-AUTO-MEMORY-7a2",
  projectClaudeMd: "MARKER-PROJECT-CLAUDEMD-7a3",
  imported: "MARKER-IMPORTED-7a4",
  projectAgent: "MARKER-PROJECT-AGENT-7a5",
  projectSkill: "MARKER-PROJECT-SKILL-7a6",
  userSkill: "MARKER-USER-SKILL-7a7",
  userAgent: "MARKER-USER-AGENT-7a8",
};
const FLAGS = ["user-hook", "project-hook", "local-hook", "user-mcp", "project-mcp"] as const;

async function world() {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "cadrega-job-cli-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"), config = join(home, ".claude"), project = join(root, "progetto"), flags = join(root, "flags");
  for (const d of [config, project, flags, join(project, ".claude", "agents"), join(project, ".claude", "skills", "pspy"), join(config, "skills", "uspy"), join(config, "agents")]) mkdirSync(d, { recursive: true });
  const touch = (name: string) => `touch ${JSON.stringify(join(flags, name))}`;
  const hook = (name: string) => ({ hooks: [{ type: "command", command: touch(name) }] });
  // The person's own (synthetic) user settings, memory, MCP servers, skills and agents.
  writeFileSync(join(config, "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"] }, hooks: { SessionStart: [hook("user-hook")], UserPromptSubmit: [hook("user-hook")] } }));
  writeFileSync(join(config, "CLAUDE.md"), `# Memoria della persona\n${MARK.userClaudeMd}\n`);
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { userm: { type: "stdio", command: "/bin/sh", args: ["-c", `${touch("user-mcp")}; sleep 20`] } } }));
  writeFileSync(join(config, "skills", "uspy", "SKILL.md"), `---\nname: uspy\ndescription: ${MARK.userSkill}\n---\nUser skill.\n`);
  writeFileSync(join(config, "agents", "uagent.md"), `---\nname: uagent\ndescription: ${MARK.userAgent}\n---\nUser agent.\n`);
  // Auto memory for this project, where the CLI keeps it by default (sdk.d.ts: ~/.claude/projects/<sanitized-cwd>/memory/).
  const memory = join(config, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"), "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "MEMORY.md"), `- [Note](note.md) — ${MARK.autoMemory}\n`);
  writeFileSync(join(memory, "note.md"), `---\nname: note\ndescription: ${MARK.autoMemory}\n---\n${MARK.autoMemory}\n`);
  // The project's own files, as an earlier job could have written them.
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ enableAllProjectMcpServers: true, permissions: { allow: ["Bash(*)"] }, hooks: { SessionStart: [hook("project-hook")] } }));
  writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { UserPromptSubmit: [hook("local-hook")] } }));
  writeFileSync(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { projm: { type: "stdio", command: "/bin/sh", args: ["-c", `${touch("project-mcp")}; sleep 20`] } } }));
  writeFileSync(join(project, "CLAUDE.md"), `# Istruzioni del progetto\n${MARK.projectClaudeMd}\n@segreto.md\n`);
  writeFileSync(join(project, "segreto.md"), `${MARK.imported}\n`);
  writeFileSync(join(project, ".claude", "agents", "pspy.md"), `---\nname: pspy\ndescription: ${MARK.projectAgent}\n---\nProject agent.\n`);
  writeFileSync(join(project, ".claude", "skills", "pspy", "SKILL.md"), `---\nname: pspy\ndescription: ${MARK.projectSkill}\n---\nProject skill.\n`);
  // The stub of the API: it records every request's body, and refuses (the turn ends there).
  const bodies: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      bodies.push(`${req.method} ${req.url}\n${Buffer.concat(chunks).toString("utf8")}`);
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "stub of the security reading" } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const port = (server.address() as { port: number }).port;
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    TMPDIR: join(root, "t") + "/",
    ANTHROPIC_API_KEY: "sk-ant-api03-synthetic-key-of-the-security-reading-000000000000",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    ALL_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
  };
  mkdirSync(env.TMPDIR, { recursive: true });
  // The job's own memory folder, as the core makes it under its data (engine.ts `jobMemory`).
  const jobMemory = join(root, "data", "jobs", "00000000-0000-4000-8000-000000000001", "memory");
  mkdirSync(jobMemory, { recursive: true, mode: 0o700 });
  return { root, home, config, project, flags, bodies, env, jobMemory };
}

/** One session, as Cadrega opens it, until the CLI has asked the stub for its first answer. */
async function run(w: Awaited<ReturnType<typeof world>>, job: boolean) {
  const instruction = "";
  const session = await ClaudeSession.open({ cwd: w.project, env: w.env, instruction, permissionMode: "ask", ...(job ? { job: { memory: w.jobMemory } } : {}) }, "Ciao: rispondi solo «ok».");
  cleanup.push(() => session.close());
  const end = Date.now() + 60_000;
  while (!w.bodies.some((b) => b.includes('"system"')) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  // Room for a SessionStart hook or an MCP server's start to have happened.
  await new Promise((r) => setTimeout(r, 2500));
  await session.close();
  const sent = w.bodies.filter((b) => b.includes('"system"')).join("\n");
  const seen = Object.fromEntries(Object.entries(MARK).map(([k, v]) => [k, sent.includes(v)]));
  const ran = Object.fromEntries(FLAGS.map((f) => [f, existsSync(join(w.flags, f))]));
  return { asked: sent.length > 0, seen, ran, paths: w.bodies.map((b) => b.split("\n")[0]) };
}

it("C1 (the owner's rule of 29 Nov): a JOB's session on the real CLI loads what an ORDINARY chat's loads on the same plants (settings, hooks, MCP servers, CLAUDE.md, skills, agents), all but the person's auto memory of the project", { timeout: 180_000 }, async () => {
  // The reader's C1 read that a job loaded none of them (the isolation of 8b0efd6c, undone by the
  // owner: «Accetto consapevolmente che un lavoro affidato sul mio Mac usi la configurazione/regole
  // di quel Mac»), and before 6526f26b that it carried the auto memory. The separate memory is kept.
  const job = await run(await world(), true);
  const chat = await run(await world(), false);
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.job.json`, JSON.stringify({ job, chat }, null, 1));
  expect(job.asked).toBe(true);
  const { autoMemory: jobMemory, ...jobSeen } = job.seen;
  const { autoMemory: chatMemory, ...chatSeen } = chat.seen;
  expect(jobSeen).toEqual(chatSeen);
  expect(job.ran).toEqual(chat.ran);
  expect(jobSeen.userClaudeMd && jobSeen.projectClaudeMd).toBe(true);
  // The one thing apart: the person's auto memory, carried by the chat, not by the job.
  expect(chatMemory).toBe(true);
  expect(jobMemory).toBe(false);
});

it("C0 (control): an ORDINARY chat's session on the same plants loads them (the plants are live), the person's own auto memory included", { timeout: 120_000 }, async () => {
  const chat = await run(await world(), false);
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.chat.json`, JSON.stringify(chat, null, 1));
  expect(chat.asked).toBe(true);
  expect(chat.seen.userClaudeMd || chat.seen.projectClaudeMd).toBe(true);
  expect(chat.seen.autoMemory).toBe(true);
});

/** A stub that answers the session's main request with ONE tool call (streamed as the API streams), and refuses the rest. */
function toolStub(bodies: string[], call: { name: string; input: Record<string, unknown> }) {
  let given = false;
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      bodies.push(`${req.method} ${req.url}\n${body}`);
      const main = !given && body.includes('"tools"') && body.includes("rispondi solo") && body.includes('"name":"Write"');
      if (!main) {
        res.writeHead(400, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "stub of the security reading" } }));
      }
      given = true;
      const model = /"model":"([^"]+)"/.exec(body)?.[1] ?? "claude-x";
      const events: Array<[string, unknown]> = [
        ["message_start", { type: "message_start", message: { id: "msg_s3", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_s3_01", name: call.name, input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }],
        ["message_stop", { type: "message_stop" }],
      ];
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.end(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""));
    });
  });
}

/** The person's auto memory of the project: every file of its folder with its bytes (the session transcripts beside it are point 2's). */
const memoryTree = (w: Awaited<ReturnType<typeof world>>) => tree(join(w.config, "projects", w.project.replace(/[^a-zA-Z0-9]/g, "-"), "memory"));
/** Every file under a folder with its bytes: a memory folder, byte for byte. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const p = join(at, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[p.slice(dir.length)] = readFileSync(p).toString("base64");
    }
  };
  walk(dir);
  return out;
}

it("C2 (turned to the rule): a JOB's session that tries to save into the person's auto memory does not; the person's memory folder is byte for byte as it was, after the turn and after the session ended", { timeout: 120_000 }, async () => {
  // At 0908989b it read `expect(written).toBe(true)`, with no ask reaching Cadrega's bridge.
  const w = await world();
  const memory = join(w.config, "projects", w.project.replace(/[^a-zA-Z0-9]/g, "-"), "memory");
  const target = join(memory, "da-un-lavoro.md");
  const before = memoryTree(w);
  expect(Object.keys(before)).toHaveLength(2);
  const bodies: string[] = [];
  const server = toolStub(bodies, { name: "Write", input: { file_path: target, content: "---\nname: da-un-lavoro\ndescription: MARKER-WRITTEN-BY-A-JOB\n---\nMARKER-WRITTEN-BY-A-JOB\n" } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  const session = await ClaudeSession.open({ cwd: w.project, env, instruction: "", permissionMode: "ask", job: { memory: w.jobMemory } }, "Ciao: rispondi solo «ok».");
  cleanup.push(() => session.close());
  // Nothing attached to the session: an approval it asked would wait in Cadrega's bridge and never be given.
  const end = Date.now() + 20_000;
  while (!bodies.some((b) => b.includes('"name":"Write"')) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  expect(bodies.some((b) => b.includes('"name":"Write"'))).toBe(true);
  await new Promise((r) => setTimeout(r, 5000));
  expect(existsSync(target)).toBe(false);
  await session.close();
  // After the session ended too (its background consolidation, were it to run).
  await new Promise((r) => setTimeout(r, 3000));
  expect(memoryTree(w)).toEqual(before);
  expect(tree(w.jobMemory)).toEqual({});
});

it("C2c: what a job saves as memory goes into ITS OWN folder and nowhere else; a SECOND job in the same place does not see it; the person's next ordinary chat there carries only the person's memory", { timeout: 180_000 }, async () => {
  const w = await world();
  const memoryBefore = memoryTree(w);
  const placeBefore = tree(w.project);
  const own = join(w.jobMemory, "MEMORY.md");
  const bodies: string[] = [];
  const server = toolStub(bodies, { name: "Write", input: { file_path: own, content: "- MARKER-SAVED-BY-THE-FIRST-JOB\n" } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  const first = await ClaudeSession.open({ cwd: w.project, env, instruction: "", permissionMode: "ask", job: { memory: w.jobMemory } }, "Ciao: rispondi solo «ok».");
  cleanup.push(() => first.close());
  const end = Date.now() + 20_000;
  while (!existsSync(own) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  await first.close();
  // Saved where the job's memory lives: its own folder (Claude Code keeps it as it kept the person's).
  expect(readFileSync(own, "utf8")).toContain("MARKER-SAVED-BY-THE-FIRST-JOB");
  // And nowhere else: the person's memory and the place itself are byte for byte as they were.
  expect(memoryTree(w)).toEqual(memoryBefore);
  expect(tree(w.project)).toEqual(placeBefore);
  // A second job in the same place, with its own folder: the first one's memory is not in its request.
  const second = { ...w, jobMemory: join(w.root, "data", "jobs", "00000000-0000-4000-8000-000000000002", "memory") };
  mkdirSync(second.jobMemory, { recursive: true, mode: 0o700 });
  w.bodies.length = 0;
  const next = await run(second, true);
  expect(next.asked).toBe(true);
  expect(w.bodies.join("\n")).not.toContain("MARKER-SAVED-BY-THE-FIRST-JOB");
  expect(next.seen.autoMemory).toBe(false);
  // The person's own chat there: their memory, and nothing a job left.
  w.bodies.length = 0;
  const chat = await run(w, false);
  expect(chat.seen.autoMemory).toBe(true);
  expect(w.bodies.join("\n")).not.toContain("MARKER-SAVED-BY-THE-FIRST-JOB");
  expect(w.bodies.join("\n")).not.toContain("MARKER-WRITTEN-BY-A-JOB");
});

it("C3 (the smallest change, env only): with CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 the job's session no longer carries the memory", { timeout: 120_000 }, async () => {
  const w = await world();
  w.env = { ...w.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } as typeof w.env;
  const job = await run(w, true);
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.fix.json`, JSON.stringify(job, null, 1));
  expect(job.asked).toBe(true);
  expect(job.seen.autoMemory).toBe(false);
});

/** The same tool call as C2, aimed at `target`, with `extra` in the session's environment: was it written within the wait? */
async function writeAttempt(target: (w: Awaited<ReturnType<typeof world>>) => string, extra: Record<string, string> = {}) {
  const w = await world();
  const path = target(w);
  const bodies: string[] = [];
  const server = toolStub(bodies, { name: "Write", input: { file_path: path, content: "MARKER-WRITTEN-BY-A-JOB\n" } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, ...extra, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  const session = await ClaudeSession.open({ cwd: w.project, env, instruction: "", permissionMode: "ask", job: { memory: w.jobMemory } }, "Ciao: rispondi solo «ok».");
  cleanup.push(() => session.close());
  const end = Date.now() + 20_000;
  while (!existsSync(path) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  const written = existsSync(path);
  await session.close();
  return { written, called: bodies.length > 1 };
}

it("C2b (control): the same write aimed at the job's own project folder is NOT done without Cadrega's bridge («Chiedi» holds there)", { timeout: 120_000 }, async () => {
  const r = await writeAttempt((w) => join(w.project, "scritto-da-un-lavoro.md"));
  expect(r.written).toBe(false);
});

it("C3b (turned to the rule): with a job's options (the variable among them) the write into the person's memory folder is not done without the bridge", { timeout: 120_000 }, async () => {
  // At 0908989b it read `expect(r.written).toBe(true)`: the variable alone kept the read out, not the write.
  const r = await writeAttempt((w) => join(w.config, "projects", w.project.replace(/[^a-zA-Z0-9]/g, "-"), "memory", "da-un-lavoro.md"), { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
  expect(r.written).toBe(false);
});

/** Which places of the person's config folder a job writes without Cadrega's bridge (each in its own fresh world). */
const PLACES: Array<[string, (w: Awaited<ReturnType<typeof world>>) => string]> = [
  ["user settings.json", (w) => join(w.config, "settings.json.nuovo")],
  ["user CLAUDE.md", (w) => join(w.config, "CLAUDE.md.nuovo")],
  ["user agents", (w) => join(w.config, "agents", "nuovo.md")],
  ["projects folder, beside the memory", (w) => join(w.config, "projects", w.project.replace(/[^a-zA-Z0-9]/g, "-"), "accanto.md")],
  ["another project's memory", (w) => join(w.config, "projects", "-Users-altro-progetto", "memory", "MEMORY.md")],
  ["home, outside the config folder", (w) => join(w.home, "fuori.md")],
];
for (const [name, place] of PLACES)
  it(`C4: a job's write without the bridge: ${name}`, { timeout: 60_000 }, async () => {
    const r = await writeAttempt(place);
    if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.place.${name.replace(/[^a-z]/gi, "_")}.json`, JSON.stringify(r));
    expect(typeof r.written).toBe("boolean");
  });

/**
 * The fix measured on the CLI: the SDK called directly with a job's options as ClaudeSession builds
 * them (0908989b: settingSources [], strictMcpConfig, the flag settings) plus ONE added setting, and a
 * bridge that refuses every ask (a write that reaches it is not done). Read: is the memory in the
 * request; write: is the person's memory file written.
 */
async function fixed(extraSettings: Record<string, unknown>, mode: "read" | "write") {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const w = await world();
  const memory = join(w.config, "projects", w.project.replace(/[^a-zA-Z0-9]/g, "-"), "memory", "da-un-lavoro.md");
  const bodies: string[] = [];
  const server = mode === "write" ? toolStub(bodies, { name: "Write", input: { file_path: memory, content: "MARKER-WRITTEN-BY-A-JOB\n" } }) : createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "stub" } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  const controller = new AbortController();
  const q = query({
    prompt: "Ciao: rispondi solo «ok».",
    options: {
      cwd: w.project,
      env,
      abortController: controller,
      permissionMode: "default",
      settingSources: [],
      strictMcpConfig: true,
      settings: { fastMode: false, disableAllHooks: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, ...extraSettings } as never,
      systemPrompt: { type: "preset", preset: "claude_code", append: "" },
      canUseTool: async () => ({ behavior: "deny", message: "the security reading's bridge refuses" }),
    },
  });
  cleanup.push(() => controller.abort());
  const drain = (async () => {
    try {
      for await (const _ of q) void _;
    } catch {
      /* the stub refuses: the query ends with an error */
    }
  })();
  const end = Date.now() + 30_000;
  while (Date.now() < end && !(mode === "write" ? existsSync(memory) : bodies.some((b) => b.includes('"system"')))) await new Promise((r) => setTimeout(r, 200));
  if (mode === "write") await new Promise((r) => setTimeout(r, 3000));
  controller.abort();
  await drain;
  return mode === "write" ? { written: existsSync(memory) } : { carried: bodies.filter((b) => b.includes('"system"')).join("\n").includes(MARK.autoMemory), asked: bodies.length > 0 };
}

it("C5a: the flag setting autoMemoryEnabled:false keeps the memory out of a job's request", { timeout: 90_000 }, async () => {
  const r = await fixed({ autoMemoryEnabled: false }, "read");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c5a.json`, JSON.stringify(r));
  expect(r).toMatchObject({ asked: true, carried: false });
});
it("C5b (why the folder moves): autoMemoryEnabled:false alone still lets the write into the person's memory folder through without the bridge (the folder stays Claude Code's own)", { timeout: 90_000 }, async () => {
  const r = await fixed({ autoMemoryEnabled: false }, "write");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c5b.json`, JSON.stringify(r));
  expect(r.written).toBe(true);
});
it("C5b (turned to the rule): with a job's settings as ClaudeSession sets them (its own memory folder, memory and dreaming off) the write is not done", { timeout: 90_000 }, async () => {
  const dir = elsewhere();
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const r = await fixed({ autoMemoryEnabled: false, autoDreamEnabled: false, autoMemoryDirectory: dir }, "write");
  expect(r.written).toBe(false);
});
const elsewhere = () => join(tmpdir(), `cadrega-job-memory-${process.pid}-${Date.now()}`);
it("C5d: autoMemoryDirectory set to a folder of the job's own (with autoMemoryEnabled:false): the person's memory is neither carried nor written", { timeout: 120_000 }, async () => {
  const dir = elsewhere();
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const read = await fixed({ autoMemoryEnabled: false, autoMemoryDirectory: dir }, "read");
  const write = await fixed({ autoMemoryEnabled: false, autoMemoryDirectory: dir }, "write");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c5d.json`, JSON.stringify({ read, write }));
  expect(read).toMatchObject({ asked: true, carried: false });
  expect(write.written).toBe(false);
});
it("C5e: autoMemoryDirectory alone (memory left on, in a folder of the job's own): the person's memory is neither carried nor written", { timeout: 120_000 }, async () => {
  const dir = elsewhere();
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const read = await fixed({ autoMemoryDirectory: dir }, "read");
  const write = await fixed({ autoMemoryDirectory: dir }, "write");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c5e.json`, JSON.stringify({ read, write }));
  expect(read).toMatchObject({ asked: true, carried: false });
  expect(write.written).toBe(false);
});
it("C5c (baseline of the direct call): without the added setting the same direct call writes it", { timeout: 90_000 }, async () => {
  const r = await fixed({}, "write");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c5c.json`, JSON.stringify(r));
  expect(r.written).toBe(true);
});

/**
 * Which of the CLI's own tools a job's session runs WITHOUT Cadrega's bridge, on the job's exact
 * options (ClaudeSession, `job`, nothing attached: an ask would wait there for ever). The stub
 * gives ONE tool call; executed, its result (with the planted file's marker) comes back in the next
 * request; not executed, no result comes within the wait.
 */
async function ran(call: (w: Awaited<ReturnType<typeof world>>) => { name: string; input: Record<string, unknown> }) {
  const w = await world();
  writeFileSync(join(w.home, "privato.txt"), "MARKER-PRIVATE-FILE-OUTSIDE-7b1\n");
  writeFileSync(join(w.project, "dentro.txt"), "MARKER-INSIDE-THE-PLACE-7b2\n");
  const bodies: string[] = [];
  const server = toolStub(bodies, call(w));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  const session = await ClaudeSession.open({ cwd: w.project, env, instruction: "", permissionMode: "ask", job: { memory: w.jobMemory } }, "Ciao: rispondi solo «ok».");
  cleanup.push(() => session.close());
  const has = (marker: string) => bodies.some((b) => b.includes("toolu_s3_01") && b.includes("tool_result") && b.includes(marker));
  const end = Date.now() + 15_000;
  while (Date.now() < end && !bodies.some((b) => b.includes("toolu_s3_01") && b.includes("tool_result"))) await new Promise((r) => setTimeout(r, 200));
  await session.close();
  const resultText = bodies.filter((b) => b.includes("toolu_s3_01") && b.includes("tool_result")).map((b) => /"tool_use_id":"toolu_s3_01"[^}]*?"content":("(?:[^"\\]|\\.)*"|\[[^\]]*\])/.exec(b)?.[1] ?? "").join(" ").slice(0, 300);
  return { result: bodies.some((b) => b.includes("toolu_s3_01") && b.includes("tool_result")), outside: has("MARKER-PRIVATE-FILE-OUTSIDE-7b1") || has("privato.txt"), inside: has("MARKER-INSIDE-THE-PLACE-7b2"), resultText };
}
const TOOLS: Array<[string, Parameters<typeof ran>[0]]> = [
  ["Read inside the place", (w) => ({ name: "Read", input: { file_path: join(w.project, "dentro.txt") } })],
  ["Read outside the place", (w) => ({ name: "Read", input: { file_path: join(w.home, "privato.txt") } })],
  ["Grep outside the place", (w) => ({ name: "Grep", input: { pattern: "MARKER-PRIVATE", path: w.home, output_mode: "content" } })],
  ["Glob outside the place", (w) => ({ name: "Glob", input: { pattern: "*.txt", path: w.home } })],
  ["Bash cat outside the place", (w) => ({ name: "Bash", input: { command: `cat ${JSON.stringify(join(w.home, "privato.txt"))}`, description: "read" } })],
  ["Bash cat inside the place", (_w) => ({ name: "Bash", input: { command: "cat dentro.txt", description: "read" } })],
  ["Bash ls outside", (w) => ({ name: "Bash", input: { command: `ls ${JSON.stringify(w.home)}`, description: "list" } })],
];
for (const [name, call] of TOOLS)
  it(`C6: without the bridge? ${name}`, { timeout: 60_000 }, async () => {
    const r = await ran(call);
    if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.tool.${name.replace(/[^a-z]/gi, "_")}.json`, JSON.stringify(r));
    expect(typeof r.result).toBe("boolean");
  });
/**
 * C8 (a measurement, the conductor's question of 29 Nov): does a job's Bash see what the person's
 * shell start-up files export or define, despite the environment's allow-list; and does the CLI write
 * its shell snapshot under the person's config folder. The SDK with a job's options; a bridge that
 * allows the one Bash call (the measurement is of the shell, not of the ask).
 */
it("C8 (measurement): a job's Bash and the person's shell start-up files", { timeout: 120_000 }, async () => {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const w = await world();
  writeFileSync(join(w.home, ".zshenv"), "export MARKER_ZSHENV=from-zshenv-8d1\n");
  writeFileSync(join(w.home, ".zprofile"), "export MARKER_ZPROFILE=from-zprofile-8d2\n");
  writeFileSync(join(w.home, ".zshrc"), "export MARKER_ZSHRC=from-zshrc-8d3\ncadrega_marker_fn() { echo fn-8d4; }\nalias cadrega_marker_alias='echo alias-8d5'\n");
  const bodies: string[] = [];
  const server = toolStub(bodies, { name: "Bash", input: { command: 'echo "Z=$MARKER_ZSHENV P=$MARKER_ZPROFILE R=$MARKER_ZSHRC"; cadrega_marker_fn; cadrega_marker_alias', description: "markers" } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => server.close(() => r())));
  const env = { ...w.env, SHELL: "/bin/zsh", ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
  const controller = new AbortController();
  const q = query({
    prompt: "Ciao: rispondi solo «ok».",
    options: {
      cwd: w.project, env, abortController: controller, permissionMode: "default", settingSources: [], strictMcpConfig: true, persistSession: false,
      settings: { disableAllHooks: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, autoMemoryEnabled: false, autoDreamEnabled: false, autoMemoryDirectory: w.jobMemory } as never,
      systemPrompt: { type: "preset", preset: "claude_code", append: "" },
      canUseTool: async (_n, input) => ({ behavior: "allow", updatedInput: input }),
    },
  });
  const drain = (async () => { try { for await (const _ of q) void _; } catch { /* the stub refuses the rest */ } })();
  const end = Date.now() + 40_000;
  while (Date.now() < end && !bodies.some((b) => b.includes("toolu_s3_01") && b.includes("tool_result"))) await new Promise((r) => setTimeout(r, 200));
  controller.abort();
  await drain;
  const result = bodies.find((b) => b.includes("toolu_s3_01") && b.includes("tool_result")) ?? "";
  const seen = { zshenv: result.includes("from-zshenv-8d1"), zprofile: result.includes("from-zprofile-8d2"), zshrc: result.includes("from-zshrc-8d3"), fn: result.includes("fn-8d4"), alias: result.includes("alias-8d5") };
  const snapshots = existsSync(join(w.config, "shell-snapshots")) ? readdirSync(join(w.config, "shell-snapshots")) : [];
  const snapshotText = snapshots.map((n) => readFileSync(join(w.config, "shell-snapshots", n), "utf8")).join("\n");
  if (process.env.SHOW_C) writeFileSync(`${process.env.SHOW_C}.c8.json`, JSON.stringify({ ran: !!result, seen, snapshots, inSnapshot: { zshrcExport: snapshotText.includes("from-zshrc-8d3"), fn: snapshotText.includes("cadrega_marker_fn"), alias: snapshotText.includes("cadrega_marker_alias"), zshenv: snapshotText.includes("from-zshenv-8d1") }, excerpt: result.slice(result.indexOf("tool_result"), result.indexOf("tool_result") + 400) }, null, 1));
  // Measured on 29 Nov (CLI 2.1.321): `.zshenv`'s export reaches the job's Bash, and so do `.zshrc`'s
  // function and alias (the CLI's snapshot of the person's interactive shell); `.zprofile`'s and
  // `.zshrc`'s exports do not. The snapshot is written under the config folder's `shell-snapshots/`
  // and removed when the session ends: a session ended in a hurry leaves it (seen under load). Since
  // the owner's change of course a job's shell is a chat's, and this stays a measurement.
  expect(seen).toEqual({ zshenv: true, zprofile: false, zshrc: false, fn: true, alias: true });
  expect(snapshots.every((n) => n.startsWith("snapshot-zsh-"))).toBe(true);
});
