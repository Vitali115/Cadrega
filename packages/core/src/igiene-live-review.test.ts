// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-live.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { createServer, get, Agent, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { streamClient, type LiveClient } from "./live-socket";
import { packCanvas, esbuildService } from "./canvas-pack";

const es = vi.hoisted(() => ({build: vi.fn(), stop: vi.fn()}));
vi.mock("esbuild", () => es);

it("a build starting just before the quiet deadline cancels stop until it completes", async () => {
  const root = await mkdtemp(join(tmpdir(), "igiene-esbuild-"));
  const file = join(root, "index.html");
  const old = esbuildService.idleMs;
  const result = {outputFiles: [{path: "/built/stdin.js", contents: Buffer.from("export {};")}]};
  let complete!: (output: typeof result) => void;
  es.build.mockResolvedValueOnce(result).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce(result);
  try {
    await writeFile(file, '<script type="module">export {};</script>');
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "Date"]});
    esbuildService.idleMs = 60_000;
    expect((await packCanvas(file)).diagnostics).toEqual([]);
    await vi.advanceTimersByTimeAsync(59_999);
    const second = packCanvas(file);
    // Wait for the filesystem work to reach esbuild without advancing its quiet timer.
    for (let turn = 0; turn < 5000 && es.build.mock.calls.length < 2; turn++) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    expect(es.build).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(es.stop).not.toHaveBeenCalled();
    complete(result);
    expect((await second).diagnostics).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(es.stop).toHaveBeenCalledOnce();
    expect((await packCanvas(file)).diagnostics).toEqual([]);
    expect(es.build).toHaveBeenCalledTimes(3);
  } finally {
    esbuildService.idleMs = old;
    vi.useRealTimers();
    await rm(root, {recursive: true, force: true});
  }
});

it.each(["peer", "server-end", "server-destroy"] as const)("removes an SSE client after %s closes, even with guarded writes", async how => {
  let receive!: (value: {client: LiveClient; res: ServerResponse; removed: Promise<void>}) => void;
  const accepted = new Promise<{client: LiveClient; res: ServerResponse; removed: Promise<void>}>(resolve => { receive = resolve; });
  const clients = new Set<LiveClient>();
  const server = createServer((req, res) => {
    const client = streamClient(res);
    clients.add(client);
    // The subscription lifecycle used by server.ts /events.
    const removed = new Promise<void>(resolve => req.on("close", () => { clients.delete(client); resolve(); }));
    receive({client, res, removed});
  });
  const agent = new Agent({keepAlive: true});
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const page = get({host: "127.0.0.1", port, path: "/events", agent});
    const response = once(page, "response");
    const {client, res, removed} = await accepted;
    const [incoming] = await response;
    incoming.resume();
    if (how === "peer") page.destroy();
    if (how === "server-end") client.end();
    if (how === "server-destroy") res.destroy();
    client.beat();
    client.send("late");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([removed, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("SSE client remained attached")), 1000);
      })]);
      expect(clients.size).toBe(0);
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    agent.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

