import { expect, it } from "vitest";
import type { Event } from "@cadrega/contracts";
import { ClaudeNormalizer } from "./claude-normalizer";
import { TurnEmitter, type EmitHow, type ProviderContext } from "./types";

/**
 * A beat (types.ts `TurnEmitter.beat`): what only re-times a running tool or agent is emitted as
 * always, with `{ beat: true }` beside it, so the core does not count it as the turn heard
 * (packages/core/src/silence.ts). Everything else is emitted with the event alone, as before.
 */
function emitter() {
  const seen: Array<{ event: Event; args: number; beat: boolean }> = [];
  const c = {
    conversationId: "c",
    turnId: "t",
    emit: (...args: [Event, EmitHow?]) => void seen.push({ event: args[0], args: args.length, beat: args[1]?.beat === true }),
  } as unknown as ProviderContext;
  return { e: new TurnEmitter(c), seen };
}

it("marks only what runs inside beat, nested or thrown, and passes the event alone otherwise", () => {
  const { e, seen } = emitter();
  e.start("k", "tool", "Build", "");
  e.beat(() => {
    e.update("k", { activity: { kind: "command", elapsedMs: 1000 } });
    e.beat(() => e.update("k", { activity: { kind: "command", elapsedMs: 2000 } }));
    e.update("k", { activity: { kind: "command", elapsedMs: 3000 } });
  });
  expect(() => e.beat(() => { throw new Error("boom"); })).toThrow("boom");
  e.delta("k", "output");
  expect(seen.map((s) => [s.event.type, s.beat, s.args])).toEqual([
    ["item.start", false, 1],
    ["item.update", true, 2],
    ["item.update", true, 2],
    ["item.update", true, 2],
    ["item.part", false, 1],
  ]);
});

it("Claude's tool_progress, heartbeat or not, is a beat; the tool's start, output and end are not", () => {
  const { e, seen } = emitter();
  const n = new ClaudeNormalizer(e);
  n.accept({ type: "assistant", uuid: "u1", message: { id: "m1", content: [{ type: "tool_use", id: "toolu_bash", name: "Bash", input: { command: "pnpm build" } }] } } as never);
  n.accept({ type: "assistant", uuid: "u2", message: { id: "m2", content: [{ type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "Ricerca", prompt: "cerca" } }] } } as never);
  const started = seen.length;
  n.accept({ type: "tool_progress", uuid: "p1", tool_use_id: "toolu_bash", tool_name: "Bash", elapsed_time_seconds: 5 } as never);
  n.accept({ type: "tool_progress", uuid: "p2", tool_use_id: "toolu_agent-heartbeat-0", parent_tool_use_id: "toolu_agent", tool_name: "Agent", elapsed_time_seconds: 30, heartbeat: true } as never);
  const beats = seen.slice(started);
  expect(beats.length).toBeGreaterThanOrEqual(2);
  expect(beats.every((s) => s.beat)).toBe(true);
  expect(seen.slice(0, started).some((s) => s.beat)).toBe(false);
  const progressed = seen.length;
  n.accept({ type: "user", uuid: "u3", message: { content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "done" }] } } as never);
  const after = seen.slice(progressed);
  expect(after.length).toBeGreaterThan(0);
  expect(after.some((s) => s.beat)).toBe(false);
});
