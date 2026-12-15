// GPT-6.2 Sol's reading of the grant's dispatch lane (codex/coda-workspace af81f2fd), as written:
// a retired retry never clears the new lane's timer, and a watch aborted after it reached the core
// is followed by the explicit unwatch the window wants, under the same grant or a fresh one.
import { expect, it, vi } from "vitest";
import type { Command, Push } from "@cadrega/contracts";
import { Client } from "./index";

const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";

function harness(handle: (command: Command, signal?: AbortSignal) => Promise<void>) {
  let push!: (p: Push) => void;
  let link!: (up: boolean) => void;
  const client = new Client({
    clientId: "fixture", streamLeases: true,
    subscribe: listener => { push = listener; return () => {}; },
    onLink: listener => { link = listener; return () => {}; },
    request: async <T>(command: Command, signal?: AbortSignal) => { await handle(command, signal); return {} as T; },
  });
  return { client, grant: (leaseId: string) => push({ type: "workspace.lease", leaseId }), down: () => link(false) };
}

it("an already-running old retry cannot clear a new lane's pending retry", async () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  let release!: () => void;
  const oldRetry = new Promise<void>(resolve => { release = resolve; });
  const { client, grant } = harness(async command => {
    if (command.method !== "workspace.watch") return;
    const id = command.leaseId!;
    sent.push(id);
    if (sent.filter(grant => grant === id).length === 1) throw new Error("lost receipt");
    if (id === first) await oldRetry;
  });
  try {
    client.watchFolder("/fixture", () => {});
    grant(first);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toEqual([first, first]);
    grant(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([first, first, second]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toEqual([first, first, second, second]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { client.dispose(); release(); vi.useRealTimers(); }
});

it.each([first, second])("replays an explicit unwatch even when the aborted watch reached the core (%s)", async returningGrant => {
  vi.useFakeTimers();
  let hooked = false, highest = 0;
  const requests: string[] = [];
  const { client, grant, down } = harness(async (command, signal) => {
    if (command.method !== "workspace.watch" && command.method !== "workspace.unwatch") return;
    expect(command.revision).toBeGreaterThan(highest);
    highest = command.revision!;
    requests.push(command.method);
    hooked = command.method === "workspace.watch";
    if (hooked) await new Promise<void>((_, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
  });
  try {
    const stop = client.watchFolder("/fixture", () => {});
    grant(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(hooked).toBe(true);
    down();
    stop();
    if (returningGrant !== first) hooked = false; // The old grant expired at the core.
    grant(returningGrant);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual(["workspace.watch", "workspace.unwatch"]);
    expect(hooked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally { client.dispose(); vi.useRealTimers(); }
});
