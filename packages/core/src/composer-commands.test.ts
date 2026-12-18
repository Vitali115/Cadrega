import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { commandSchema, composerCommandsSchema, type Conversation, type Item, type Provider, type TurnMode } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { type Adapter, type ProviderContext } from "../../providers/src/types";
import { demo } from "../../providers/src/demo";
import { grokPrompt } from "../../providers/src/grok-protocol";
import { metaInput } from "../../providers/src/meta-protocol";
import { composerInput, listComposerCommands } from "./composer-commands";
import { Engine } from "./engine";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "cadrega-commands-"));
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  const cwd = join(root, "project"), home = join(root, "home");
  await mkdir(cwd);
  await mkdir(home);
  async function file(path: string, content: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return { cwd, home, file };
}

const lists = {
  claude: "compact clear review cost init memory doctor",
  codex: "compact review diff status model",
  antigravity: "compact schedule browser grill-me teamwork learn boost",
  grok: "compact clear",
  opencode: "compact clear init",
  meta: "compact clear",
  mistral: "compact retry usage reload",
  demo: "compact review diff status clear cost memory model schedule browser init doctor",
};
const providers = Object.keys(lists) as Provider[];
it.each(providers)("lists only %s commands, after the two modes", async provider => {
  const result = await listComposerCommands({ provider });
  expect(composerCommandsSchema.parse(result)).toEqual(result);
  expect(result.commands.slice(0, 3)).toMatchObject([
    { kind: "mode", command: "/plan", mode: "plan", native: ["codex", "claude", "antigravity", "grok"].includes(provider) },
    { kind: "mode", command: "/goal", mode: "goal", native: provider === "antigravity" || provider === "codex" },
    { id: "compact", command: "/compact", kind: "native", source: "cli" },
  ]);
  expect(result.commands.slice(2).map(c => c.id).join(" ")).toBe(lists[provider]);
});

it("prefers Claude project commands to user skills, protects built-ins, and bounds local reads", async () => {
  const { cwd, home, file } = await workspace();
  await file(join(cwd, ".claude/commands/one.md"), "---\r\nname: 'ship'\r\ndescription: >-\r\n  Build and\r\n  verify.\r\n---\r\n# Ignored");
  await file(join(cwd, ".claude/commands/plan.md"), "# Shadow");
  await file(join(cwd, ".claude/skills/check/SKILL.md"), "# Check paths");
  await file(join(home, ".claude/commands/doc.md"), '---\ndescription: "Document: APIs" # note\n---');
  await file(join(home, ".claude/skills/ship/SKILL.md"), "# Old");
  await file(join(home, ".claude/commands/big.md"), "x".repeat(25000) + "\n# Not read");
  await symlink(join(home, ".claude/commands/doc.md"), join(cwd, ".claude/commands/secret.md"));
  const { commands } = await listComposerCommands({ provider: "claude", cwd, home });
  expect(commands.filter(c => c.kind === "skill")).toMatchObject([
    { command: "/ship", description: "Build and verify.", source: "project" },
    { command: "/check", description: "Check paths", source: "project" },
    { command: "/big", description: "", source: "user" },
    { command: "/doc", description: "Document: APIs", source: "user" },
  ]);
});

it("scans only the selected provider's directories, never follows a linked config directory", async () => {
  const { cwd, home, file } = await workspace();
  for (const path of [join(cwd, ".agents/skills/shared"), join(cwd, ".cadrega/skills/local"), join(home, ".codex/skills/mine")])
    await file(join(path, "SKILL.md"), "# Test");
  await symlink(join(home, ".codex"), join(cwd, ".claude"));
  const skills = async (provider: string) => (await listComposerCommands({ provider, cwd, home })).commands.filter(c => c.kind === "skill").map(c => c.id);
  expect(await skills("claude")).toEqual([]);
  expect(await skills("codex")).toEqual(["shared", "mine"]);
  for (const p of ["antigravity", "grok", "opencode", "meta"]) expect(await skills(p)).toEqual(["shared", "local"]);
});

it("merges leading mode words once and leaves ordinary slash commands and quoted words intact", () => {
  expect(composerInput("/goal /plan\n/goal  check", ["plan"])).toEqual({ text: "check", modes: ["plan", "goal"] });
  for (const text of ["/planner", "/compact", "show /plan", "/goal.md"]) expect(composerInput(text)).toEqual({ text, modes: [] });
  expect(commandSchema.safeParse({ method: "run.start", conversationId: "a", text: "x", modes: ["bad"] }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "run.start", conversationId: "a", text: "x", modes: Array(5).fill("goal") }).success).toBe(false);
});

async function setup(provider: Provider, act?: Adapter) {
  const { cwd, home, file } = await workspace();
  const db = new Database(":memory:");
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions"] as const;
  const storage = Object.fromEntries(methods.map(m => [m, async (...args: any[]) => (db[m] as (...args: any[]) => unknown).apply(db, args)])) as AsyncPersistence;
  const observed: ProviderContext[] = [];
  const adapter: Adapter = async c => { observed.push(c); await act?.(c); };
  const engine = new Engine(storage, { [provider]: adapter }, {
    defaultCwd: cwd, home, maxRuns: 2, remoteReserved: [{ path: home }],
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const { id } = await engine.request({ method: "conversation.create", provider, cwd }) as Conversation;
  const run = async (text: string, modes?: TurnMode[]) => {
    await engine.request({ method: "run.start", conversationId: id, text, modes });
    await engine.runs.get(id)?.done;
    await engine.flush();
    return observed.at(-1)!;
  };
  return { cwd, home, file, id, engine, run, observed, db };
}

it("resolves conversation and selected providers and keeps paired reads out of local skill folders", async () => {
  const { cwd, home, file, id, engine } = await setup("codex");
  await file(join(cwd, ".agents/skills/local/SKILL.md"), "# Read");
  await file(join(home, ".codex/skills/private/SKILL.md"), "# Private");
  const query = { method: "composer.commands", conversationId: id };
  const local = composerCommandsSchema.parse(await engine.request(query));
  expect(local.provider).toBe("codex");
  expect(local.commands.slice(-2).map(c => c.id)).toEqual(["local", "private"]);
  expect(await engine.request({ ...query, provider: "claude" })).toMatchObject({ provider: "claude" });
  const remote = (cwd: string) => engine.request({ ...query, cwd }, undefined, undefined, undefined, "user", "remote");
  expect(composerCommandsSchema.parse(await remote(cwd)).commands.some(c => c.kind === "skill")).toBe(false);
  await expect(remote(home)).rejects.toThrow();
});

it.each(providers)("routes Plan and Goal for %s and restores the normal turn", async provider => {
  const { engine, id, run } = await setup(provider);
  if (provider !== "demo") await engine.request({ method: "permissions.configure", conversationId: id, provider, mode: "fullAccess" });
  const plan = await run("/plan  inspect", ["plan"]);
  expect(plan).toMatchObject({ text: provider === "antigravity" ? "/plan inspect" : "inspect", permissionMode: "ask", modes: ["plan"] });
  expect(plan.instruction).toContain("Plan Mode");
  expect(plan.instruction).toContain("Do NOT edit files");
  const goal = await run("/goal finish");
  expect(goal.text).toBe(provider === "antigravity" ? "/goal finish" : "finish");
  expect(goal.instruction).toContain("Goal Mode");
  expect(goal.instruction).toContain("set_goals");
  expect(goal.permissionMode).toBe(provider === "demo" ? "ask" : "fullAccess");
  const plain = await run("/compact");
  expect(plain.instruction).not.toMatch(/Cadrega (Plan|Goal) Mode/);
  expect(plain.text).toBe("/compact");
  if (provider === "demo") {
    const events: unknown[] = [];
    await demo({ ...plain, emit: event => { events.push(event); } });
    expect(events).toContainEqual(expect.objectContaining({ type: "item.start", item: expect.objectContaining({ activity: { kind: "compaction" } }) }));
  }
  if (provider === "grok") expect((await grokPrompt({ ...plain, instruction: "scope" }, false))[0].text).toBe("/compact");
  if (provider === "meta") expect(await metaInput(plain, "scope")).toEqual([{ type: "text", text: "/compact" }]);
});

it("preserves mode choices through Outbox add, retry and edit and applies them on a new turn", async () => {
  const { id, engine, observed } = await setup("codex");
  const add = { method: "queue.add", id: randomUUID(), conversationId: id, selection: { provider: "codex" }, text: "task", modes: ["goal"] };
  await engine.request(add);
  await expect(engine.request({ ...add, modes: ["plan"] })).rejects.toThrow("different content");
  expect(await engine.request({ ...add, method: "queue.edit", revision: 1, modes: ["plan"] })).toMatchObject({ modes: ["plan"] });
  await engine.request({ method: "queue.send", id: add.id, conversationId: id, revision: 2, mode: "next_turn" });
  await engine.runs.get(id)?.done;
  expect(observed[0].instruction).toContain("Plan Mode");
});

it("persists modes, pauses without failure, resumes an edited goal and annotates only its final reply", async () => {
  let first = true;
  const { engine, id, db, observed } = await setup("claude", async c => {
    if (first) {
      first = false;
      await new Promise<void>(resolve => c.signal.addEventListener("abort", () => resolve(), { once: true }));
      return;
    }
    for (const text of ["Progress", "Done"])
      c.emit({ type: "item.start", item: { kind: "assistant", id: randomUUID(), status: "completed", runId: c.runId,
        conversationId: c.conversationId, provider: c.provider, title: "Claude", text } });
  });
  const pushed: Conversation[] = [];
  engine.listeners.add(p => {
    if (p.type === "events") for (const e of p.events) if (e.type === "conversation") pushed.push(e.conversation);
  });
  const request = (method: string, fields = {}) => engine.request({ method, conversationId: id, ...fields });
  await request("run.start", { text: "/goal Check" });
  await vi.waitFor(() => expect(observed.length).toBe(1));
  const active = db.conversation(id)?.goal;
  expect(active).toMatchObject({ status: "active", native: false, objective: "Check" });
  const time = vi.spyOn(Date, "now").mockReturnValue(active!.updatedAt + 3500);
  try {
    expect(await request("goal.set", { status: "paused" })).toMatchObject({ goal: { status: "paused", timeUsedSeconds: 3 } });
    expect(db.conversation(id)?.state).toBe("interrupted");
    time.mockReturnValue(active!.updatedAt + 20000);
    expect(await request("goal.set", { objective: "Verify" })).toMatchObject({ goal: { objective: "Verify", status: "paused", timeUsedSeconds: 3 } });
    await request("goal.set", { status: "active" });
    await engine.runs.get(id)?.done;
    expect(observed.at(-1)?.text).toContain("Verify");
    expect(db.conversation(id)?.goal).toMatchObject({ objective: "Verify", status: "complete", timeUsedSeconds: 3 });
    expect(await request("bootstrap")).toMatchObject({ conversations: [expect.objectContaining({ goal: expect.objectContaining({ status: "complete" }) })] });
    const { items } = await request("timeline.page") as { items: Item[] };
    expect(items.filter(i => i.kind === "user")).toMatchObject([{ text: "Check", modes: ["goal"] }]);
    expect(items.filter(i => i.goalCompleted)).toMatchObject([{ text: "Done", goalCompleted: { elapsedSeconds: 3 } }]);
    expect(pushed.map(c => c.goal?.status)).toEqual(expect.arrayContaining(["active", "paused", "complete"]));
    expect(await request("goal.clear")).toEqual({ ok: true });
    expect(db.conversation(id)?.goal).toBeNull();
    await request("run.start", { text: "/plan /goal Verify" });
    await engine.runs.get(id)?.done;
    expect(db.conversation(id)?.goal).toBeNull();
    const page = await request("timeline.page") as { items: Item[] };
    expect(page.items.filter(i => i.kind === "user").at(-1)?.modes).toEqual(["plan", "goal"]);
    expect(page.items.filter(i => i.goalCompleted)).toHaveLength(1);
  } finally { time.mockRestore(); }
});

it("clears a running Demo goal without allowing a late success to replace it", async () => {
  const { engine, id, db, observed } = await setup("demo", demo);
  await engine.request({ method: "run.start", conversationId: id, text: "Check", modes: ["goal"] });
  await vi.waitFor(() => expect(observed.length).toBe(1));
  await engine.request({ method: "goal.clear", conversationId: id });
  expect(db.conversation(id)).toMatchObject({ goal: null, state: "interrupted" });
  expect(engine.runs.has(id)).toBe(false);
});

it("gives the Demo goal a live interval and a timed assistant footer", async () => {
  const { engine, id, run, db } = await setup("demo", demo);
  await run("Check", ["goal"]);
  const elapsedSeconds = db.conversation(id)?.goal?.timeUsedSeconds;
  expect(elapsedSeconds).toBeGreaterThanOrEqual(4);
  const page = await engine.request({ method: "timeline.page", conversationId: id }) as { items: Item[] };
  expect(page.items.at(-1)).toMatchObject({ kind: "assistant", goalCompleted: { elapsedSeconds } });
}, 10000);

it("restarts active non-native work with the edited objective", async () => {
  let first = true;
  const { engine, id, db, observed } = await setup("grok", async c => {
    if (!first) return;
    first = false;
    await new Promise<void>(resolve => c.signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  await engine.request({ method: "run.start", conversationId: id, text: "/goal Original" });
  await vi.waitFor(() => expect(observed.length).toBe(1));
  await engine.request({ method: "goal.set", conversationId: id, objective: "Revised" });
  await engine.runs.get(id)?.done;
  expect(observed).toHaveLength(2);
  expect(observed[0].signal.aborted).toBe(true);
  expect(observed[1].text).toContain("Revised");
  expect(db.conversation(id)?.goal).toMatchObject({ status: "complete", objective: "Revised" });
});

it("respects the native clock and never attaches the old completion to a later reply", async () => {
  const { run, db, id } = await setup("codex", async c => {
    if (c.modes?.includes("goal")) c.goalUpdated?.({
      objective: "Check", status: "complete", native: true, timeUsedSeconds: 9, createdAt: 1000, updatedAt: 10000,
    });
    c.emit({ type: "item.start", item: { kind: "assistant", id: randomUUID(), status: "completed", runId: c.runId,
      conversationId: c.conversationId, provider: c.provider, title: "Codex", text: c.text } });
  });
  await run("Check", ["goal"]);
  await run("Next");
  const items = db.page(id, undefined, 10).items;
  expect(items.filter(i => i.goalCompleted)).toMatchObject([{ text: "Check", goalCompleted: { elapsedSeconds: 9 } }]);
});
