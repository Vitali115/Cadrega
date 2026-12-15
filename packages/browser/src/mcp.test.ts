import { it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serveBrowser } from "./mcp";
import { BrowserLease, abortable } from "./lifetime";

it("exposes validated browser actions through the real MCP SDK and closes every authority", async () => {
  const lease = new BrowserLease();
  let calls = 0;
  const server = await serveBrowser(lease, async () => {
    calls++;
    return { content: [{ type: "text", text: "ok" }] };
  });
  const client = new Client({ name: "test", version: "1" });
  try {
    expect((await fetch(server.access.url, { method: "POST" })).status).toBe(
      403,
    );
    expect(
      (
        await fetch(server.access.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${server.access.token}`,
            Origin: "https://evil.example",
          },
        })
      ).status,
    ).toBe(403);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.access.url), {
        requestInit: {
          headers: { Authorization: `Bearer ${server.access.token}` },
        },
      }),
    );
    expect((await client.listTools()).tools[0].inputSchema.type).toBe("object");
    expect((await client.listTools()).tools[0].inputSchema).not.toHaveProperty(
      "anyOf",
    );
    expect(
      (
        await client.callTool({
          name: "browser",
          arguments: { action: "tabs" },
        })
      ).isError,
    ).toBeFalsy();
    expect(
      (
        await client.callTool({
          name: "browser",
          arguments: { action: "navigate", tabId: "x" },
        })
      ).isError,
    ).toBe(true);
    const invalid = await client.callTool({
      name: "browser",
      arguments: { action: "navigate", tabId: "x" },
    });
    const envelope = JSON.parse(
      (invalid.content as { text: string }[])[0]!.text,
    );
    expect(envelope.error).toMatchObject({
      code: "InvalidArguments",
      retryable: false,
      effectMayHaveCommitted: false,
    });
    expect(envelope.error.message).toContain("url");
    expect(calls).toBe(1);
    await server.close();
    expect(server.diagnostics()).toEqual({
      requests: 0,
      transports: 0,
      pending: 0,
      queues: 0,
      revoked: true,
    });
    await expect(fetch(server.access.url)).rejects.toThrow();
  } finally {
    await client.close();
    await server.close();
  }
});

it("ends an in-flight MCP call on release without delivering the next queued mutation", async () => {
  const lease = new BrowserLease();
  let count = 0;
  const server = await serveBrowser(lease, async (_action, signal) => {
    count++;
    await abortable(new Promise<void>(() => {}), signal);
    return { content: [] };
  });
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.access.url), {
        requestInit: {
          headers: { Authorization: `Bearer ${server.access.token}` },
        },
      }),
    );
    const call = client.callTool({
      name: "browser",
      arguments: { action: "reload", tabId: "one" },
    });
    const outcome = call.catch(() => null);
    await expect.poll(() => count).toBe(1);
    await server.close();
    await outcome;
    expect(server.diagnostics().pending).toBe(0);
  } finally {
    await client.close();
    await server.close();
  }
});

it("names the page before queueing: a name, the page's ID or no tab at all queue on the same page", async () => {
  const lease = new BrowserLease();
  const seen: unknown[] = [];
  const ids: Record<string, string> = { t1: "page-1", "": "page-1", "page-1": "page-1" };
  let running = 0,
    overlap = false;
  const server = await serveBrowser(
    lease,
    async (action) => {
      seen.push("tabId" in action ? action.tabId : action.action);
      overlap ||= ++running > 1;
      await new Promise((r) => setTimeout(r, 30));
      running--;
      return { content: [{ type: "text", text: "ok" }] };
    },
    (action) => ("tabId" in action ? { ...action, tabId: ids[action.tabId] ?? action.tabId } : action),
  );
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.access.url), {
        requestInit: { headers: { Authorization: `Bearer ${server.access.token}` } },
      }),
    );
    await Promise.all(
      [{ tabId: "t1" }, {}, { tabId: "page-1" }].map((tab) =>
        client.callTool({ name: "browser", arguments: { action: "snapshot", ...tab } }),
      ),
    );
    expect(seen).toEqual(["page-1", "page-1", "page-1"]);
    expect(overlap).toBe(false);
    // tabs and open name no page: nothing is filled in for them.
    await client.callTool({ name: "browser", arguments: { action: "tabs" } });
    expect(seen.at(-1)).toBe("tabs");
  } finally {
    await client.close();
    await server.close();
    await lease.close();
  }
});
