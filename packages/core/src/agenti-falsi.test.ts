/**
 * A started chat running ONE sub-agent whose journal also holds the rows an older normalizer
 * made of that agent's progress heartbeats (Claude Code 2.1.321, 2026-11-16: twenty «Agent ·
 * Running · 30s…» rows under the owner's chat, each counted and drawn as a sub-agent). Its
 * starter's presence counts one. Real engine, a fake adapter writing such a journal.
 */
import { expect, it } from "vitest";
import { TurnEmitter } from "../../providers/src/types";
import { part } from "../../providers/src/activity";
import { chat, children, held, idle, say, setup, task, until } from "./orchestra.harness";

it("counts a started chat's one sub-agent once, though its journal holds rows made of that agent's heartbeats", async () => {
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Ricerca", prompt: "compito r" });
      return say(c, "ok", "Avviata.");
    }
    if (task(c) !== "compito r") return say(c, "x", "Ricevuto.");
    const e = new TurnEmitter(c);
    const call = "toolu_01EREFxEAaguD3J3AhzmjV3o";
    e.start(`tool:${call}`, "tool", "Native shell surfaces", "", { itemId: call }, { activity: { kind: "agent", agentStatus: "running", taskId: "a1", background: true } });
    e.snapshot(`tool:${call}`, part("input", "input", "json"), '{"description":"Native shell surfaces"}');
    const agent = e.items.get(`tool:${call}`)!;
    for (let n = 0; n < 5; n++) {
      const key = `tool:${call}-heartbeat-${n}`;
      e.start(key, "tool", "Agent", "", { itemId: `${call}-heartbeat-${n}` }, {
        agent: { id: agent.id, activationId: agent.id, name: agent.title },
        parentItemId: agent.id,
        activity: { kind: "agent", agentStatus: "running", elapsedMs: (n + 1) * 30_000 },
      });
      e.snapshot(key, part("progress", "progress"), `Running · ${(n + 1) * 30}s`);
    }
    await held(c, gates, "r").catch(() => {});
    e.seal("completed");
  });
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("r"), "the started chat at work");
  const child = children(engine, parent.id)[0]!;
  const presence = async () =>
    ((await engine.request({ method: "orchestra.chats", conversationId: parent.id })) as { chats: Array<{ id: string; running?: unknown[]; agents?: number; agentsTotal?: number }> }).chats.find((x) => x.id === child.id);
  const seen = await until(async () => {
    const p = await presence();
    return p?.running?.length ? p : undefined;
  }, "its running work counted");
  expect(seen.running).toEqual([expect.objectContaining({ kind: "agent", name: "Native shell surfaces" })]);
  expect(seen.agents).toBe(1);
  expect(seen.agentsTotal).toBe(1);
  const executions = (await engine.request({ method: "executions.list", conversationId: child.id })) as Array<{ kind: string }>;
  expect(executions.filter((x) => x.kind === "agent")).toHaveLength(1);
  gates.get("r")!();
  await idle(engine);
});
