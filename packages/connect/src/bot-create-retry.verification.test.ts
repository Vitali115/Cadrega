import { afterEach, expect, it } from "vitest";
import {
  buildBotCreatePayload, loadVisitAttempt, runBotCreateAttempt,
} from "../../../apps/renderer/src/bots/botCreateAttempt";
import { call } from "./fake-core";
import { stage } from "./rig";
import { forgetDevice } from "./trust";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { rig } = stage(cleanup);

it("a real Connect host trust 403 cannot settle the Bot creation whose first reply was lost", async () => {
  const payload = buildBotCreatePayload({
    createId: "11111111-2222-4333-8444-555555555555",
    name: "Ada", shape: "star", color: "cyan",
    selection: { provider: "codex", model: "synthetic", effort: "", fast: false },
  });
  const committed = new Set<string>();
  const { start, hostDir, clientIdentity } = await rig({
    client: { helper: true },
    // Deterministically send during the interval before the watch would cut the carrier.
    hostInternals: { watchTrust: false },
    host: { ping: { every: 600_000, within: 10_000 } },
    core: { rpc(entry, response) {
      const received = JSON.parse(entry.body);
      committed.add(received.createId);
      response.destroy();
    } },
  });
  const client = await start();
  const statuses: Array<{ status: number; error: string }> = [];
  const request = async (command: typeof payload): Promise<{ id: string }> => {
    const answer = await call(client.origin, "/rpc", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command),
    });
    const data = JSON.parse(answer.body);
    statuses.push({ status: answer.status, error: data.error });
    if (answer.status !== 200) throw Object.assign(new Error(data.error), { status: answer.status });
    return data.result;
  };
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
  const computer = "M".repeat(43);
  const computerName = "Mac mini";
  const visit = 42;
  const options = { request, payload, computer, computerName, visit, remote: true, storage };
  const first = await runBotCreateAttempt(options);
  expect(first.state).toBe("unknown");
  expect(statuses[0]?.status).toBe(502);
  expect(committed.has(payload.createId)).toBe(true);

  await forgetDevice(hostDir, clientIdentity.fingerprint);
  const retry = await runBotCreateAttempt({ ...options, retryingUnknown: true });
  expect(statuses[1]).toEqual({
    status: 403, error: "This computer is no longer in the other computer's trust list",
  });
  expect(committed.size).toBe(1);
  expect({
    state: retry.state,
    refusal: retry.refusalCode,
    stored: loadVisitAttempt(visit, computer, computerName, storage)?.createId,
  }).toEqual({ state: "unknown", refusal: null, stored: payload.createId });
});
