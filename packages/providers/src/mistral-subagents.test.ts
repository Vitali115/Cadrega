import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "./types";
import { MistralNormalizer } from "./mistral-normalizer";
import { MISTRAL_STORE_LIMITS, MistralSessionStore, MistralStoreUnreadable, MistralSubagents, readMistralSubagents } from "./mistral-subagents";
import { action, append, assistant, delta, effect, envelope, pad, reasoning, replace, succeeded, turnId, user, writeStore } from "./fixtures/mistral-store";

// The child sessions read are those vibe-acp 3.2.4 wrote on 18 Dec 2026 for `agents.spawn` (turn 1)
// and `agents.send_message` (turn 2), names and texts changed (fixtures/mistral-store.ts).

let root: string;
beforeAll(async () => {
  const made = await mkdtemp(join(tmpdir(), "cadrega-mistral-children-"));
  root = join(await realpath(made), "logs", "session", "unified");
  await mkdir(root, { recursive: true });
});
afterAll(async () => {
  await rm(join(root, "..", "..", ".."), { recursive: true, force: true });
});

/* ----------------------------------------------------------------- Store */

it("reads a child's history from its generation (chunks, then the tail), then the journal's records as they land", async () => {
  const child = "child-0000000000000000000000a1";
  const { journal } = await writeStore(root, child, {
    chunks: [[user(child, 1, "Greet with one word."), reasoning(child, 1, "r1", "One word.")]],
    tail: [assistant(child, 1, "a1", "Ciao")],
    latestTurn: { id: turnId(child, 1), status: "completed", startedAt: 100, completedAt: 900 },
    journal: [action()],
  });
  const store = new MistralSessionStore(root, child);
  await store.read();
  expect(store.entries.map((e) => e.id)).toEqual([`user-${child}:turn:1-4`, "reasoning-r1-0", "assistant-a1"]);
  expect(store.ends.get(turnId(child, 1))).toEqual({ status: "completed", startedAt: 100, completedAt: 900 });
  expect(store.status).toBe("idle");
  // Turn 2 starts and works: Vibe appends its records; a record still being written waits for its newline.
  const running = effect(child, 2, "e1", "file_system.bash", { command: "ls" }, { outputText: "", status: "running" });
  await appendFile(journal, `${JSON.stringify(delta([append(user(child, 2, "List the files.")), append(running), envelope(child, 2, "in_progress")]))}\n`);
  const half = JSON.stringify(delta([replace({ ...running, generationStatus: "completed", state: succeeded({ stdout: "a.txt\n", stderr: "", returncode: 0 }) })]));
  await appendFile(journal, half.slice(0, 40));
  await store.read();
  expect(store.entries.at(-1)?.state.status).toBe("running");
  expect(store.status).toBe("running");
  await appendFile(journal, `${half.slice(40)}\n`);
  await store.read();
  expect(store.entries.at(-1)?.state.status).toBe("completed");
  // A removed entry, the whole history set at once, and a turn's outcome with its reason.
  await appendFile(
    journal,
    `${JSON.stringify(delta([{ op: "remove_entry", id: "effect-e1" }, envelope(child, 2, "failed")], { [turnId(child, 2)]: { startedAt: 1, completedAt: 2, termination: { outcome: "failed", message: "Rate limited" } } }))}\n`,
  );
  await store.read();
  expect(store.entries.some((e) => e.id === "effect-e1")).toBe(false);
  expect(store.ends.get(turnId(child, 2))).toMatchObject({ status: "failed", message: "Rate limited" });
  await appendFile(journal, `${JSON.stringify(delta([{ op: "set_history_entries", entries: [user(child, 1, "Greet with one word.")] }]))}\n`);
  await store.read();
  expect(store.entries).toHaveLength(1);
});

it("reads a new generation whole when Vibe writes one, gzipped chunks included", async () => {
  const child = "child-0000000000000000000000a2";
  await writeStore(root, child, { sequence: 26, chunks: [[user(child, 1, "One.")]] });
  const store = new MistralSessionStore(root, child);
  await store.read();
  expect(store.entries).toHaveLength(1);
  await writeStore(root, child, {
    sequence: 65,
    gzip: true,
    chunks: [[user(child, 1, "One."), assistant(child, 1, "a1", "Uno")], [user(child, 2, "Two."), assistant(child, 2, "a2", "Due")]],
    latestTurn: { id: turnId(child, 2), status: "completed" },
  });
  await store.read();
  expect(store.entries.map((e) => e.id)).toEqual([`user-${child}:turn:1-4`, "assistant-a1", `user-${child}:turn:2-8`, "assistant-a2"]);
  expect(store.ends.get(turnId(child, 2))?.status).toBe("completed");
});

it("never reads outside the store: ids that are paths, links, documents changed or too large", async () => {
  for (const id of ["../escape", "..", ".", "a/b", "a\\b", "", "child-1/../../x", "-flag"]) expect(() => new MistralSessionStore(root, id)).toThrow(MistralStoreUnreadable);
  // A store elsewhere, reached by a link in the store's folder: refused.
  const outside = await mkdtemp(join(tmpdir(), "cadrega-mistral-outside-"));
  await writeStore(outside, "child-elsewhere", { chunks: [[user("child-elsewhere", 1, "secret")]] });
  await symlink(join(outside, "child-elsewhere"), join(root, "child-linked"));
  await expect(new MistralSessionStore(root, "child-linked").read()).rejects.toThrow("not a folder");
  // A CURRENT that is a link: refused (O_NOFOLLOW).
  const child = "child-0000000000000000000000a3";
  const { dir } = await writeStore(root, child, { chunks: [[user(child, 1, "Hi.")]] });
  await rm(join(dir, "CURRENT"));
  await symlink(join(outside, "child-elsewhere", "CURRENT"), join(dir, "CURRENT"));
  await expect(new MistralSessionStore(root, child).read()).rejects.toMatchObject({ code: process.platform === "win32" ? expect.any(String) : "ELOOP" });
  // A new generation caught mid-write (its manifest torn, or not the one CURRENT names): refused,
  // what was read stays, and it is read whole once Vibe finished it.
  const torn = "child-0000000000000000000000a4";
  await writeStore(root, torn, { sequence: 26, chunks: [[user(torn, 1, "Hi.")]] });
  const store = new MistralSessionStore(root, torn);
  await store.read();
  const next = await writeStore(root, torn, { sequence: 65, chunks: [[user(torn, 1, "Hi."), assistant(torn, 1, "a", "Ciao")]] });
  const manifest = join(next.dir, "generations", pad(65), "manifest.json");
  const whole = await readFile(manifest);
  await writeFile(manifest, whole.subarray(0, 40));
  await expect(store.read()).rejects.toThrow("incomplete document");
  await writeFile(manifest, `${JSON.stringify({ ...JSON.parse(whole.toString()), execution_state: "quiescent" })}\n`);
  await expect(store.read()).rejects.toThrow("document changed");
  expect(store.entries).toHaveLength(1);
  await writeFile(manifest, whole);
  await store.read();
  expect(store.entries.map((e) => e.id)).toEqual([`user-${torn}:turn:1-4`, "assistant-a"]);
  // A document past its bound is not read.
  const big = "child-0000000000000000000000a5";
  const huge = await writeStore(root, big, { chunks: [[user(big, 1, "x".repeat(64))]] });
  await writeFile(join(huge.dir, "CURRENT"), " ".repeat(MISTRAL_STORE_LIMITS.pointer + 1));
  await expect(new MistralSessionStore(root, big).read()).rejects.toThrow(MistralStoreUnreadable);
  await rm(outside, { recursive: true, force: true });
});

it("reads the parent's registry of agents by name, and nothing else of it", async () => {
  const parent = "26377068-fd22-bc5f-5b9f-1df35e304daf";
  await writeStore(root, parent, {
    runtime: {
      core_system_instructions: "You are Mistral Vibe… (never read)",
      subagents: {
        children: {
          "ciao-1": { agent_name: "ciao-1", child_session_id: "child-6babeb9f713949bb067262cf", instructions: "never read", state: { type: "idle" } },
          "bad-1": { agent_name: "bad-1", child_session_id: "../../etc" },
        },
      },
    },
  });
  const registry = await readMistralSubagents(root, parent);
  expect([...registry]).toEqual([["ciao-1", "child-6babeb9f713949bb067262cf"]]);
  await expect(readMistralSubagents(root, "../x")).resolves.toEqual(new Map());
});

/* ----------------------------------------------------------------- Lanes */

const events: Event[] = [];
function context(): ProviderContext {
  return {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "mistral",
    cwd: "/tmp",
    model: "mistral-5-0-flash",
    text: "hello",
    instruction: "",
    session: null,
    env: {},
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    approve: async () => ({ allow: true }),
  };
}
const starts = () => events.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
const updates = (itemId: string) => events.filter((e): e is Extract<Event, { type: "item.update" }> => e.type === "item.update" && e.itemId === itemId);
const parts = (itemId: string, id = "body") =>
  events.filter((e): e is Extract<Event, { type: "item.part" }> => e.type === "item.part" && e.itemId === itemId && e.part.id === id);
const text = (itemId: string, id = "body") => parts(itemId, id).reduce((value, e) => (e.operation === "replace" ? e.text : value + e.text), "");
const completed = (itemId: string) => events.find((e): e is Extract<Event, { type: "item.complete" }> => e.type === "item.complete" && e.itemId === itemId)?.status;
const activityOf = (itemId: string) => {
  const item = starts().find((i) => i.id === itemId)!;
  return { ...item.activity, ...updates(itemId).reduce((all, u) => ({ ...all, ...u.patch.activity }), {}) } as Record<string, any>;
};
const detailOf = (itemId: string) => {
  const item = starts().find((i) => i.id === itemId)!;
  return { ...item, ...updates(itemId).reduce((all, u) => ({ ...all, ...u.patch }), {}) } as Record<string, any>;
};
/** The rows of an agent's activation (its lane), in order. */
const lane = (rowId: string) => starts().filter((i) => i.parentItemId === rowId);
function setup(parent = "native") {
  const emit = new TurnEmitter(context());
  emit.session(parent, "mistral-5-0-flash");
  const subagents = new MistralSubagents(emit, root, parent, { interval: 60_000 });
  const normalizer = new MistralNormalizer(emit, parent, "mistral-5-0-flash", subagents);
  const update = (u: Record<string, unknown>) => normalizer.update({ sessionId: parent, update: u });
  return { emit, subagents, normalizer, update };
}
/** Vibe's `agents.spawn` over ACP: in progress, then «Started <name>» with the child's session. */
function spawn(update: (u: Record<string, unknown>) => void, id: string, name: string, task: string, child: string) {
  const meta = { tool_name: "agents.spawn", effect_kind: "subagent", agent: "generic", task };
  const rawInput = { agent: "generic", task };
  update({ sessionUpdate: "tool_call", toolCallId: id, title: `Starting ${name}`, kind: "think", status: "in_progress", rawInput, _meta: meta });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    title: `Starting ${name}`,
    kind: "think",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: `Started ${name}` } }],
    rawInput,
    rawOutput: { _meta: { "mistral.vibe.subagent": { agentName: name, childSessionId: child } }, content: [], structured_content: { type: "success" }, type: "success" },
    _meta: { ...meta, child_session_id: child },
  });
}
/** Vibe's `agents.send_message` over ACP: a generic tool naming the agent by its path. */
function message(update: (u: Record<string, unknown>) => void, id: string, name: string, text: string, status = "completed") {
  const meta = { tool_name: "agents.send_message", effect_kind: "tool" };
  const rawInput = { agent_path: `/root/${name}`, message: text };
  update({ sessionUpdate: "tool_call", toolCallId: id, title: "agents.send_message", kind: "other", status: "in_progress", rawInput, _meta: meta });
  update({ sessionUpdate: "tool_call_update", toolCallId: id, kind: "other", status, rawOutput: { content: [], structured_content: { type: status === "failed" ? "failure" : "success" }, type: "success" }, _meta: meta });
}
beforeEach(() => {
  events.length = 0;
});

it("shows a spawned agent's turn in its lane, live, and its real end: completed, its answer, the end in the caller's thread", async () => {
  const child = "child-6babeb9f713949bb067262cf";
  const task = "Create ciao-1.txt containing ciao and a newline, then confirm.";
  const { journal } = await writeStore(root, child, { sequence: 1, tail: [user(child, 1, task)], latestTurn: { id: turnId(child, 1), status: "in_progress" }, status: { type: "running" } });
  const { emit, subagents, update } = setup("parent-1");
  spawn(update, "effect-a3cc5f63", "ciao-1", task, child);
  const row = starts()[0]!;
  // The row is the agent, named crisply, its task the activation's prompt.
  expect(row.title).toBe("ciao-1");
  expect(text(row.id, "prompt")).toBe(task);
  expect(activityOf(row.id)).toMatchObject({ kind: "agent", taskId: child, agentStatus: "running", background: true });
  // The child works: what it wrote so far shows in its lane.
  const write = effect(child, 1, "w1", "file_system.write_file", { path: "/w/ciao-1.txt", content: "ciao\n" }, { outputText: "", status: "running" });
  await appendFile(journal, `${JSON.stringify(delta([append(reasoning(child, 1, "r1", "Write the file, then read it back.")), append(assistant(child, 1, "m1", "Creating the file.")), append(write), envelope(child, 1, "in_progress")]))}\n`);
  await subagents.sync();
  let rows = lane(row.id);
  expect(rows.map((r) => [r.kind, r.title])).toEqual([
    ["reasoning", "Reasoning"],
    ["assistant", "Mistral Vibe"],
    ["tool", "file_system.write_file"],
  ]);
  for (const r of rows) expect(r.agent).toEqual({ id: activityOf(row.id).agentId, activationId: row.id, name: "ciao-1", nativeThreadId: child });
  expect(text(rows[0]!.id)).toBe("Write the file, then read it back.");
  expect(activityOf(rows[2]!.id)).toMatchObject({ kind: "file.change", files: [{ path: "/w/ciao-1.txt" }] });
  expect(text(rows[2]!.id, "diff")).toContain("+ciao");
  expect(completed(rows[2]!.id)).toBeUndefined();
  expect(activityOf(row.id).agentStatus).toBe("running");
  // It finishes: the tool's result, a command, its answer, and the turn's end.
  const read = effect(child, 1, "b1", "file_system.bash", { command: "cat /w/ciao-1.txt" }, succeeded({ command: "cat", returncode: 0, stdout: "ciao\n", stderr: "" }));
  await appendFile(
    journal,
    `${JSON.stringify(delta([replace({ ...write, generationStatus: "completed", state: succeeded({ bytes_written: 5, path: "/w/ciao-1.txt" }) }), append(read), append(assistant(child, 1, "m2", "Done: /w/ciao-1.txt contains ciao.")), envelope(child, 1, "completed")]))}\n`,
  );
  await subagents.sync();
  rows = lane(row.id);
  expect(rows.map((r) => r.title)).toEqual(["Reasoning", "Mistral Vibe", "file_system.write_file", "file_system.bash", "Mistral Vibe"]);
  expect(completed(rows[2]!.id)).toBe("completed");
  expect(text(rows[2]!.id)).toContain('"bytes_written": 5');
  expect(activityOf(rows[3]!.id)).toMatchObject({ kind: "command", command: "cat /w/ciao-1.txt", exitCode: 0 });
  expect(text(rows[3]!.id)).toBe("ciao\n");
  expect(detailOf(rows[4]!.id).responsePhase).toBe("final");
  expect(activityOf(row.id)).toMatchObject({ agentStatus: "completed", resolution: "provider", tokens: 48_215, durationMs: 8_000 });
  expect(text(row.id, "summary")).toBe("Done: /w/ciao-1.txt contains ciao.");
  const finished = starts().find((i) => i.activity?.collaboration?.operation === "finished")!;
  expect(finished).toMatchObject({ title: "ciao-1", activity: { agentId: activityOf(row.id).agentId, agentStatus: "completed" } });
  expect(finished.parentItemId).toBeUndefined();
  // Nothing more for it, and the seal keeps its end.
  const before = events.length;
  await subagents.sync();
  expect(events.length).toBe(before);
  await subagents.close();
  emit.seal("completed");
  expect(activityOf(row.id)).toMatchObject({ agentStatus: "completed", resolution: "provider" });
  // Records that are not the projection's never reach the chat.
  expect(JSON.stringify(events)).not.toContain("never shown");
});

it("gives a spawn and a message to the same agent in one turn each their own turn of the child", async () => {
  const child = "child-0000000000000000000000b1";
  const { journal } = await writeStore(root, child, { sequence: 1, tail: [user(child, 1, "Say ciao.")], latestTurn: { id: turnId(child, 1), status: "in_progress" } });
  const { emit, subagents, update } = setup("parent-2");
  spawn(update, "effect-s1", "helper", "Say ciao.", child);
  await appendFile(journal, `${JSON.stringify(delta([append(assistant(child, 1, "t1", "Ciao")), envelope(child, 1, "completed")]))}\n`);
  message(update, "effect-m1", "helper", "Now say goodbye.");
  await appendFile(
    journal,
    `${JSON.stringify(delta([append(user(child, 2, "Now say goodbye.")), append(reasoning(child, 2, "t2", "Goodbye it is.")), append(assistant(child, 2, "t2", "Arrivederci")), envelope(child, 2, "completed")]))}\n`,
  );
  await subagents.sync();
  const [spawned, sent] = starts().filter((i) => i.activity?.kind === "agent");
  expect(sent!.title).toBe("helper");
  // The same agent, a second activation.
  expect(activityOf(sent!.id).agentId).toBe(activityOf(spawned!.id).agentId);
  expect(activityOf(sent!.id)).toMatchObject({ taskId: child, tool: "agents.send_message", agentStatus: "completed", resolution: "provider" });
  expect(text(sent!.id, "prompt")).toBe("Now say goodbye.");
  expect(lane(spawned!.id).map((r) => text(r.id))).toEqual(["Ciao"]);
  expect(lane(sent!.id).map((r) => text(r.id))).toEqual(["Goodbye it is.", "Arrivederci"]);
  expect(text(spawned!.id, "summary")).toBe("Ciao");
  expect(text(sent!.id, "summary")).toBe("Arrivederci");
  await subagents.close();
  emit.seal("completed");
});

it("names a later turn's message by the registry and the core's agent, and shows only the turn it started", async () => {
  const parent = "parent-3";
  const child = "child-0000000000000000000000c1";
  await writeStore(root, parent, { runtime: { subagents: { children: { "ciao-2": { agent_name: "ciao-2", child_session_id: child } } } } });
  // Turn 1 ran in an earlier Cadrega turn (an earlier process): only turn 2 is this message's.
  const { journal } = await writeStore(root, child, {
    sequence: 26,
    chunks: [[user(child, 1, "Greet.", Date.now() - 600_000), assistant(child, 1, "old", "Ciao")]],
    latestTurn: { id: turnId(child, 1), status: "completed" },
  });
  const { emit, subagents, normalizer, update } = setup(parent);
  normalizer.seed([{ agentId: "agent-ciao-2", name: "Starting ciao-2", taskId: child, toolUseIds: ["effect-old"], kind: "agent" }]);
  await subagents.preload();
  expect(subagents.registry.get("ciao-2")).toBe(child);
  message(update, "effect-m2", "ciao-2", "Write ciao-2.txt.");
  const row = starts()[0]!;
  expect(row.title).toBe("ciao-2");
  expect(activityOf(row.id)).toMatchObject({ kind: "agent", agentId: "agent-ciao-2", taskId: child, agentStatus: "running", background: true });
  // The child has not begun the new turn yet: nothing of its old turn is shown.
  await subagents.sync();
  expect(lane(row.id)).toEqual([]);
  await appendFile(journal, `${JSON.stringify(delta([append(user(child, 2, "Write ciao-2.txt.")), append(assistant(child, 2, "new", "Written.")), envelope(child, 2, "completed")]))}\n`);
  await subagents.sync();
  expect(lane(row.id).map((r) => text(r.id))).toEqual(["Written."]);
  expect(activityOf(row.id)).toMatchObject({ agentId: "agent-ciao-2", agentStatus: "completed", resolution: "provider" });
  await subagents.close();
  emit.seal("completed");
});

it("says a child's failed turn failed, with Vibe's reason, and closes what it left open", async () => {
  const child = "child-0000000000000000000000d1";
  const running = effect(child, 1, "x1", "file_system.bash", { command: "sleep 100" }, { outputText: "partial output\n", status: "running" });
  await writeStore(root, child, {
    sequence: 1,
    tail: [user(child, 1, "Do it."), running],
    latestTurn: { id: turnId(child, 1), status: "failed" },
    outcomes: { [turnId(child, 1)]: { startedAt: 1, completedAt: 5, termination: { outcome: "failed", error: { message: "Model rate limit reached" } } } },
  });
  const { emit, subagents, update } = setup("parent-4");
  spawn(update, "effect-f1", "worker", "Do it.", child);
  await subagents.sync();
  const row = starts()[0]!;
  const [tool] = lane(row.id);
  expect(text(tool!.id)).toBe("partial output\n");
  expect(completed(tool!.id)).toBe("failed");
  expect(activityOf(row.id)).toMatchObject({ agentStatus: "failed", resolution: "provider" });
  expect(text(row.id, "summary")).toBe("Model rate limit reached");
  await subagents.close();
  emit.seal("completed");
  expect(activityOf(row.id).agentStatus).toBe("failed");
});

it("keeps an agent still working when the turn ends running, read one last time, and the seal says its outcome was not observed", async () => {
  const child = "child-0000000000000000000000e1";
  const { journal } = await writeStore(root, child, { sequence: 1, tail: [user(child, 1, "Work for a long time.")], latestTurn: { id: turnId(child, 1), status: "in_progress" } });
  const { emit, subagents, update } = setup("parent-5");
  spawn(update, "effect-u1", "slow", "Work for a long time.", child);
  // Written after the last tick: the closing read still shows it.
  await appendFile(journal, `${JSON.stringify(delta([append(reasoning(child, 1, "u1", "Still thinking.")), envelope(child, 1, "in_progress")]))}\n`);
  await subagents.close();
  emit.seal("completed");
  const row = starts()[0]!;
  expect(lane(row.id).map((r) => text(r.id))).toEqual(["Still thinking."]);
  expect(activityOf(row.id)).toMatchObject({ agentStatus: "unobserved", resolution: "run-boundary" });
  expect(starts().some((i) => i.activity?.collaboration?.operation === "finished")).toBe(false);
});

it("reads nothing for a child session named as a path, and keeps a refused message's agent untouched", async () => {
  const { emit, subagents, update } = setup("parent-6");
  spawn(update, "effect-p1", "escape", "Read secrets.", "../../../../etc");
  message(update, "effect-p2", "nobody", "Hello?", "failed");
  await subagents.sync();
  await subagents.close();
  emit.seal("completed");
  const [spawned, refused] = starts();
  expect(lane(spawned!.id)).toEqual([]);
  expect(activityOf(spawned!.id)).toMatchObject({ agentStatus: "unobserved" });
  expect(activityOf(refused!.id)).toMatchObject({ kind: "agent", agentStatus: "failed", resolution: "provider" });
});
