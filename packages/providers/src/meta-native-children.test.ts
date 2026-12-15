import { mkdtemp, mkdir, appendFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MetaNativeChildren } from "./meta-native-children";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "meta-native-test-"));
  roots.push(root);
  const dir = join(root, "sessions", "root");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "session.jsonl");
  await writeFile(path, "");
  return { root, path, reader: new MetaNativeChildren(root) };
}
const line = (record: unknown, sessionId = "root") =>
  JSON.stringify({
    stream: { id: sessionId },
    payload: { kind: "subagent_control", record },
  }) + "\n";
const spawn = {
  kind: "spawn_accepted",
  subagent_id: "agent",
  task_id: "task",
  parent_run_id: "turn",
  role: "Figlio",
  objective: "Read the file",
};
it("waits for whole JSONL records, preserves native identities and ignores other session records", async () => {
  const { reader, path } = await fixture();
  await reader.add("root", path);
  const record = line(spawn);
  await appendFile(path, record.slice(0, -3));
  expect(await reader.read()).toEqual([]);
  await appendFile(
    path,
    record.slice(-3) + line({ ...spawn, subagent_id: "foreign" }, "foreign"),
  );
  const events = await reader.read();
  expect(events).toHaveLength(1);
  expect(events[0]?.params?.item).toMatchObject({
    itemId: "task",
    subagentId: "agent",
    status: "inProgress",
  });
  expect(await reader.read()).toEqual([]);
});
it("hydrates identity on resume without replaying old activity, then follows the same child", async () => {
  const { reader, path } = await fixture();
  await appendFile(path, line(spawn));
  await reader.add("root", path, true);
  expect(await reader.read()).toEqual([]);
  await appendFile(
    path,
    line({
      kind: "child_session_bound",
      subagent_id: "agent",
      child_session_id: "child",
    }),
  );
  expect((await reader.read())[0]?.params?.item).toMatchObject({
    itemId: "task",
    childSessionId: "child",
    revision: 2,
  });
  await appendFile(
    path,
    line({
      kind: "result_ready",
      subagent_id: "agent",
      text: "DONE",
      summary: "Done",
      error_kind: null,
    }),
  );
  expect((await reader.read())[0]?.params?.item).toMatchObject({
    status: "completed",
    result: { text: "DONE" },
  });
});
it("never reads a provider-supplied path outside this host's session directory", async () => {
  const { reader, root } = await fixture();
  const outside = join(root, "outside", "root");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "session.jsonl"), "");
  await expect(
    reader.add("root", join(outside, "session.jsonl")),
  ).rejects.toThrow("invalid native session log path");
});
it("does not interpret tool output or assistant prose as a native child record", async () => {
  const { reader, path } = await fixture();
  await reader.add("root", path);
  await appendFile(
    path,
    JSON.stringify({
      stream: { id: "root" },
      payload: {
        kind: "run",
        event: {
          text: JSON.stringify({ kind: "subagent_control", record: spawn }),
        },
      },
    }) + "\n",
  );
  expect(await reader.read()).toEqual([]);
});
it("keeps a resumed agent's identity while opening a new task activation", () => {
  const reader = new MetaNativeChildren("/unused");
  reader.fold("root", spawn);
  reader.fold("root", {
    kind: "child_session_bound",
    subagent_id: "agent",
    child_session_id: "child",
  });
  reader.fold("root", {
    kind: "result_ready",
    subagent_id: "agent",
    text: "first",
  });
  const resumed = reader.fold("root", {
    kind: "attempt_admitted",
    subagent_id: "agent",
    attempt_ref: { task_id: "second-task" },
    child_completion_contract: { parent_run_stream: { id: "second-turn" } },
  });
  expect(resumed?.params?.item).toMatchObject({
    subagentId: "agent",
    childSessionId: "child",
    itemId: "second-task",
    turnId: "second-turn",
    status: "inProgress",
  });
  expect(resumed?.params?.item.result).toBeUndefined();
});
