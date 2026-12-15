import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { setImmediate as immediate } from "node:timers/promises";
import { cpus, totalmem } from "node:os";
import { Storage } from "../packages/persistence/src/client";
import { Engine } from "../packages/core/src/engine";
import { TurnEmitter, type Adapter } from "../packages/providers/src/types";
import { Client } from "../packages/client/src/index";
import type { Conversation, Transport } from "../packages/contracts/src/index";
export async function benchmark(path: string, worker: string) {
  const storage = new Storage(path, worker);
  const adapter: Adapter = async (c) => {
    const out = new TurnEmitter(c);
    out.start("tool", "tool", "Synthetic output");
    for (let i = 0; i < 5000; i++) {
      out.delta("tool", "0123456789abcdef".repeat(8) + "\n");
      if (i % 50 === 0) await immediate();
    }
    out.complete("tool");
  };
  const engine = new Engine(
    storage,
    { demo: adapter },
    {
      maxRuns: 6,
      defaultCwd: "/tmp",
      history: () => ({ instruction: "test", env: {}, revoke: () => {} }),
    },
  );
  await engine.init();
  const transport: Transport = {
    request: async <T>(command) => (await engine.request(command)) as T,
    subscribe: (fn) => {
      engine.listeners.add(fn);
      return () => {
        engine.listeners.delete(fn);
      };
    },
  };
  const client = new Client(transport, (fn) => setImmediate(fn));
  const conversations = (await Promise.all(
    Array.from({ length: 6 }, () =>
      engine.request({
        method: "conversation.create",
        cwd: "/tmp",
        provider: "demo",
      }),
    ),
  )) as Conversation[];
  await client.select(conversations[0]!.id);
  let batches = 0,
    maxBatchBytes = 0;
  engine.listeners.add((p) => {
    if (p.type === "events") {
      batches++;
      maxBatchBytes = Math.max(maxBatchBytes, JSON.stringify(p).length);
    }
  });
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const started = performance.now();
  await Promise.all(
    conversations.map((c) =>
      engine.request({
        method: "run.start",
        conversationId: c.id,
        text: "Synthetic benchmark",
      }),
    ),
  );
  await Promise.all([...engine.runs.values()].map((r) => r.done));
  await engine.flush();
  await immediate();
  const elapsedMs = performance.now() - started;
  lag.disable();
  const pages = await Promise.all(conversations.map((c) => storage.page(c.id)));
  const lengths = pages.map(
    (p) => p.items.find((i) => i.kind === "tool")?.length,
  );
  const result = {
    date: new Date().toISOString(),
    hardware: {
      cpu: cpus()[0]?.model,
      cores: cpus().length,
      memoryGiB: Math.round(totalmem() / 1024 ** 3),
    },
    scenario:
      "6 simultaneous turns × 5,000 tool deltas × 129 characters; SQLite worker persistence plus one active bounded client store. Synthetic, no browser frame timing.",
    elapsedMs: Math.round(elapsedMs),
    deltas: 30000,
    batches,
    maxBatchBytes,
    coreEventLoopP99Ms: Number((lag.percentile(99) / 1e6).toFixed(2)),
    clientResidentItems: client.items.size,
    clientLargestText: Math.max(
      ...[...client.items.values()].map((c) => c.get().text.length),
    ),
    durableToolLengths: lengths,
    allCompleted: [...engine.conversations.values()].every(
      (c) => c.state === "completed",
    ),
  };
  client.dispose();
  await engine.close();
  await storage.close();
  if (!result.allCompleted || lengths.some((n) => n !== 645000))
    throw new Error(
      "Benchmark lost data or failed a run: " + JSON.stringify(result),
    );
  return result;
}
