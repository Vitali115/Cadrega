import { own } from "../../shared/src/processes";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import type { Duplex } from "node:stream";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { socketClient, streamClient } from "./live-socket";
import { pushReaches } from "./request-actor";

it("caches only Vite assets on the running Core's renderer origin", async () => {
  const root = await mkdtemp(join(tmpdir(), "core-server-test-"));
  try {
    // Keep the entire Core under the temporary root, with access to external dependencies.
    await symlink(resolve("node_modules"), join(root, "node_modules"), "junction");
    const { buildCore } = await import(resolve("scripts/build-core.mjs"));
    await buildCore(join(root, "dist"), { sourcemap: false });
    const renderer = join(root, "dist/renderer");
    await mkdir(join(renderer, "assets"), { recursive: true });
    await writeFile(join(renderer, "index.html"), "<html><head></head></html>");
    await writeFile(join(renderer, "assets/app-abc_1234.js"), "export {}");
    await writeFile(join(renderer, "assets/plain.js"), "export {}");
    const child = own("smoke").fork(join(root, "dist/core/core.mjs"), [], {
      cwd: root, silent: true,
      env: {
        HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin", CADREGA_DATA_DIR: join(root, "data"),
        CADREGA_BENCH_STARTUP: "1", CADREGA_WORKSPACE: root, CADREGA_DEMO: "1", CADREGA_LOGIN_SHELL: "0",
        CADREGA_USAGE: "0", CADREGA_IMPORT: "0", CADREGA_PULL_REQUESTS: "0",
        CADREGA_PROVIDER_VERSIONS: "0", CADREGA_DESKTOP_BROWSER: "0",
      },
    });
    let stderr = "";
    child.stderr!.on("data", chunk => stderr += chunk);
    const exited = once(child, "exit");
    try {
      expect(child.spawnargs).toContain("--max-semi-space-size=8");
      const [ready] = await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(10000) }),
        exited.then(() => { throw new Error(stderr); }),
      ]);
      expect(ready.type).toBe("ready");
      const check = async (path: string, status: number, cache: string) => {
        const response = await fetch(ready.url + path, { signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        expect(response.status, path).toBe(status);
        expect(response.headers.get("cache-control"), path).toBe(cache);
      };
      await check("/assets/app-abc_1234.js?v=1", 200, "private, max-age=31536000, immutable");
      for (const path of ["/", "/index.html", "/assets/..%2findex.html", "/assets/plain.js"])
        await check(path, 200, "no-store");
      await check("/rpc", 401, "no-store");
      const timings = stderr.split("\n").filter(line => line.startsWith("avvio: core"));
      expect(timings).toHaveLength(1);
      expect(timings[0]).toMatch(/^avvio: core \(ms\) server=\d+ storage=\d+ layout=\d+ inventory=\d+ queue=\d+ orchestra=\d+ jobs=\d+ listen=\d+ ready=\d+$/);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
      await exited;
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

it("shares only identical broadcasts across WS and SSE, respecting scopes, actors, leases and backlog", async () => {
  // Exercise the real listener without starting a second Core (as in storage-notice.test.ts).
  const source = await readFile(new URL("./server.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("const attach = "), source.indexOf("const respond = "));
  const register = new Function("engine", "clients", "releases", "catalogs", "pushReaches",
    ts.transpile(body, { target: ts.ScriptTarget.ES2022 }));
  const clients = new Map();
  const listeners = new Set<(push: unknown) => void>();
  const watching = (id: string) => id === "watcher";
  register({ listeners, watching }, clients, new Map(), { push() {} }, pushReaches);
  const [send] = [...listeners];
  const request = { method: "GET", headers: {
    upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": Buffer.alloc(16).toString("base64"),
  } } as IncomingMessage;
  function page(actor: "local" | "remote", conversationId: string, scope?: string, backlog = 0, clientId = "") {
    const sent: Buffer[] = [];
    const socket = Object.assign(new EventEmitter(), {
      writable: true, writableLength: backlog, destroy: vi.fn(),
      write(value: string | Buffer) { if (Buffer.isBuffer(value)) sent.push(value); return false; },
    });
    const client = socketClient(request, socket as unknown as Duplex, () => {})!;
    clients.set(client, { actor, conversationId, clientId, scopes: new Set(scope ? [scope] : []) });
    return { client, socket, sent };
  }
  const root = page("local", "a", undefined, 1_000_000, "watcher");
  const remote = page("remote", "a");
  const child = page("local", "a", "child");
  const other = page("local", "b");
  const slow = page("local", "a", undefined, 1_000_001);
  const sse: string[] = [];
  const stream = streamClient({ writeHead() {}, write(text: string) { sse.push(text); } } as unknown as ServerResponse);
  clients.set(stream, { actor: "remote", conversationId: "a", scopes: new Set() });
  const json = (data: Buffer) => JSON.parse(data.toString("utf8", data[1] === 127 ? 10 : data[1] === 126 ? 4 : 2));
  const token = { type: "item.delta", conversationId: "a", text: "è".repeat(36_000) };
  const privateToken = { ...token, context: { scope: "child" }, text: "child only" };
  const visible = { type: "conversation", conversation: { id: "b" } };
  const serialize = vi.fn(() => visible);
  send({ type: "events", events: [token, privateToken, { toJSON: serialize, ...visible }] });
  expect(serialize).toHaveBeenCalledTimes(3); // root, child, other
  expect(remote.sent[0]).toBe(root.sent[0]);
  expect(json(root.sent[0]!).events).toEqual([token, visible]);
  expect(json(child.sent[0]!).events).toEqual([token, privateToken, visible]);
  expect(json(other.sent[0]!).events).toEqual([visible]);
  expect(sse.at(-1)).toBe(`data: ${root.sent[0]!.toString("utf8", 10)}\n\n`);
  expect(slow.socket.destroy).toHaveBeenCalledOnce();
  expect(clients.has(slow.client)).toBe(false);
  expect(slow.sent).toHaveLength(0);
  send({ type: "reset", error: "local path" });
  expect(json(root.sent[1]!).error).toBe("local path");
  expect(root.sent[1]).toBe(child.sent[1]);
  expect(json(remote.sent[1]!).error).not.toContain("local path");
  expect(sse.at(-1)).not.toContain("local path");
  send({ type: "device" });
  send({ type: "artifacts" });
  send({ type: "workspace.changed", cwd: "/tmp" });
  send({ type: "executions", conversationId: "b" });
  expect(remote.sent).toHaveLength(2);
  expect(root.sent.slice(2).map(b => json(b).type)).toEqual(["device", "artifacts", "workspace.changed"]);
  expect(other.sent.slice(2).map(b => json(b).type)).toEqual(["device", "artifacts", "executions"]);
  remote.socket.writable = false;
  send({ type: "reset" });
  expect(remote.sent).toHaveLength(2);
  expect(json(root.sent.at(-1)!)).toEqual({ type: "reset" });
});
