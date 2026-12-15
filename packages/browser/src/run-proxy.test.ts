import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CoreLink, SocketLink, type DesktopLink } from "../../shared/src/desktop-link";
import { browserCoreBridge } from "./core-bridge";
import { BrowserLease } from "./lifetime";
import { serveBrowser } from "./mcp";

const folders: string[] = [];
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
async function listen(wait: number) {
  const folder = mkdtempSync("/tmp/cadrega-proxy-");
  folders.push(folder);
  const link = await SocketLink.listen(join(folder, "core.sock"), { wait });
  closing.push(() => link.close());
  return link;
}

/**
 * A desktop as the helper's browser host is: a run's endpoint of its own on `bind`, the
 * real MCP server, whose `tabs` says which desktop answered.
 */
async function desktop(link: SocketLink, name: string) {
  const runs = new Map<string, Awaited<ReturnType<typeof serveBrowser>>>();
  const asked: string[] = [];
  const core = await CoreLink.connect(link.path, link.token);
  core.on("message", async (message: any) => {
    if (message?.type !== "browser.request") return;
    asked.push(`${message.operation} ${message.owner.runId}`);
    if (message.operation === "bind") {
      const server = await serveBrowser(new BrowserLease(), async (action) => ({
        content: [{ type: "text", text: JSON.stringify(action.action === "tabs" ? [{ id: name }] : {}) }],
      }));
      runs.set(message.owner.runId, server);
      core.send({ type: "browser.reply", id: message.id, result: server.access });
    } else {
      await runs.get(message.owner.runId)?.close();
      runs.delete(message.owner.runId);
      core.send({ type: "browser.reply", id: message.id });
    }
  });
  await link.whenUp();
  const crash = async () => {
    core.close();
    await Promise.all([...runs.values()].map((run) => run.close()));
    while (link.up) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  closing.push(crash);
  return { asked, crash };
}

async function agent(access: { url: string; token: string }) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }));
  closing.push(() => client.close());
  const tabs = async () => {
    const result = await client.callTool({ name: "browser", arguments: { action: "tabs" } });
    return { error: !!result.isError, text: (result.content as { text: string }[])[0]!.text };
  };
  return { tabs, client };
}

const owner = { conversationId: "c", runId: "r1", cwd: "/tmp" };

it("keeps a turn's browser address across a desktop that restarts, binding the run again in the new one", async () => {
  const link = await listen(3000);
  const bridge = browserCoreBridge(link);
  const first = await desktop(link, "first");
  const run = await bridge(owner, new AbortController().signal);
  // The turn's address is the core's, not the desktop's.
  expect(new URL(run.access.url).host).toMatch(/^127\.0\.0\.1:\d+$/);
  expect(first.asked).toEqual(["bind r1"]);
  const { tabs } = await agent(run.access);
  expect(await tabs()).toEqual({ error: false, text: JSON.stringify([{ id: "first" }]) });

  await first.crash();
  // Asked while the desktop is away: it waits, and the desktop that comes answers.
  const waiting = tabs();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const second = await desktop(link, "second");
  expect(await waiting).toEqual({ error: false, text: JSON.stringify([{ id: "second" }]) });
  expect(second.asked).toEqual(["bind r1"]);
  expect(await tabs()).toEqual({ error: false, text: JSON.stringify([{ id: "second" }]) });

  // The turn ends: the desktop that holds the run lets it go, and the address closes.
  await run.close();
  expect(second.asked).toEqual(["bind r1", "release r1"]);
  const after = await fetch(run.access.url, { method: "POST", headers: { Authorization: `Bearer ${run.access.token}` }, body: "{}" });
  expect(after.status).toBe(403);
});

it("answers with the browser tool's own error when no desktop comes in time", async () => {
  const link = await listen(300);
  const bridge = browserCoreBridge(link);
  const first = await desktop(link, "first");
  const run = await bridge(owner, new AbortController().signal);
  const { tabs } = await agent(run.access);
  await first.crash();
  const answer = await tabs();
  expect(answer.error).toBe(true);
  expect(JSON.parse(answer.text).error).toMatchObject({ code: "SurfaceUnavailable", retryable: true, effectMayHaveCommitted: false });
  // A run whose desktop went is not released anywhere: no desktop knows it.
  await run.close();
});

it("starts a turn while the desktop is away, and binds it when one comes", async () => {
  const link = await listen(3000);
  const bridge = browserCoreBridge(link);
  const run = await bridge(owner, new AbortController().signal);
  const wake = vi.spyOn(link, "whenUp");
  const { tabs, client } = await agent(run.access);
  expect((await client.listTools()).tools[0]?.name).toBe("browser");
  await client.ping();
  expect(wake).not.toHaveBeenCalled();
  const waiting = tabs();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  const late = await desktop(link, "late");
  expect(await waiting).toEqual({ error: false, text: JSON.stringify([{ id: "late" }]) });
  expect(late.asked).toEqual(["bind r1"]);
  await run.close();
  expect(late.asked).toEqual(["bind r1", "release r1"]);
});

it("over the fork's IPC hands out the desktop's own endpoint, as before", async () => {
  const listeners: ((message: any) => void)[] = [];
  const upstream = { url: "http://127.0.0.1:9/mcp", token: "u" };
  const sent: any[] = [];
  const fork: DesktopLink = {
    up: true,
    reconnects: false,
    generation: 1,
    async send(message: any) {
      sent.push(message);
      queueMicrotask(() => listeners.forEach((listener) => listener({ type: "browser.reply", id: message.id, result: message.operation === "bind" ? upstream : undefined })));
    },
    post() {},
    onMessage: (listener) => void listeners.push(listener),
    onDown() {},
    whenUp: async () => {},
  };
  const run = await browserCoreBridge(fork)(owner, new AbortController().signal);
  expect(run.access).toEqual(upstream);
  await run.close();
  expect(sent.map((m) => m.operation)).toEqual(["bind", "release"]);
});
