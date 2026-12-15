import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Conversation } from "@cadrega/contracts";
import { Routines, type RoutinesHost } from "./routines";
import { ROUTINE_TOOLS, routinesInstruction, routinesRoute } from "./mcp";

let server: Server | undefined;
afterEach(() => void server?.close());

async function connect(conversationId: string) {
  const chats = new Map<string, Conversation>([[conversationId, { id: conversationId, title: "Segretario", provider: "claude", cwd: "/tmp" } as unknown as Conversation]]);
  const host: RoutinesHost = {
    get: (id) => chats.get(id),
    all: () => chats.values(),
    write: (c) => void chats.set(c.id, c),
    busy: () => true,
    open: () => false,
    notice: () => {},
    timeZone: () => "Europe/Rome",
    computerName: () => "Mac mini",
    closing: () => false,
  };
  const routines = new Routines(host);
  const route = routinesRoute({ routines, currentTurn: () => "turn-1", author: (id) => ({ kind: "agent", conversationId: id }), timeZone: () => "Europe/Rome", computerName: () => "Mac mini" });
  server = createServer((req, res) => void route({ conversationId, cwd: "/tmp", connections: new Set() }, req, res));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const client = new Client({ name: "test", version: "1" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/routines`)));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { error: !!result.isError, value: JSON.parse(result.content[0]!.text) };
  };
  return { client, call, routines, chats };
}

it("lists its tools with JSON schemas an agent can fill, trigger ids optional", async () => {
  const { client } = await connect("c1");
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(ROUTINE_TOOLS.map((t) => t.name));
  const create = tools.find((t) => t.name === "routines_create")!;
  expect(create.inputSchema.required).toEqual(expect.arrayContaining(["name", "instruction", "triggers"]));
  const trigger = JSON.stringify(create.inputSchema);
  expect(trigger).toContain("chat-turn");
  expect(trigger).not.toMatch(/"required":\["id"/);
});

it("creates, lists, changes on the revision read, and refuses routine_finish outside a run", async () => {
  const { call } = await connect("c1");
  const made = await call("routines_create", { name: "Buongiorno", instruction: "Dimmi cosa conta oggi.", triggers: [{ kind: "schedule", cron: "0 9 * * 1-5", timeZone: "Europe/Rome", window: 10 }] });
  expect(made.error).toBe(false);
  expect(made.value.created).toMatchObject({ name: "Buongiorno", revision: 1, words: ["Giorni feriali verso le 9:00"] });
  expect(made.value.created.nextThree).toHaveLength(3);
  const id = made.value.created.id;
  const list = await call("routines_list");
  expect(list.value).toEqual([expect.objectContaining({ id, enabled: true })]);
  const stale = await call("routines_update", { id, expectedRevision: 5, patch: { name: "x" } });
  expect(stale.error).toBe(true);
  expect(stale.value).toMatchObject({ error: "stale", current: { revision: 1 } });
  const changed = await call("routines_update", { id, expectedRevision: 1, patch: { triggers: [{ kind: "schedule", cron: "30 8 * * 1-5", timeZone: "Europe/Rome", window: 10 }] } });
  expect(changed.value.changes).toEqual(["Giorni feriali verso le 9:00 → Giorni feriali verso le 8:30"]);
  const finish = await call("routine_finish", { outcome: "silent" });
  expect(finish.error).toBe(true);
  expect(finish.value.error).toBe("not-routine-turn");
  const bad = await call("routines_create", { name: "Rotta", instruction: "x", triggers: [{ kind: "every", minutes: 1 }] });
  expect(bad.error).toBe(true);
  const preview = await call("routines_preview", { definition: { name: "p", instruction: "p", triggers: [{ kind: "every", minutes: 30 }] } });
  expect(preview.value.words).toEqual(["Ogni 30 minuti"]);
});

it("tells every agent what the chat's routines are, in one line", () => {
  expect(routinesInstruction([{ id: "rt_1", name: "Buongiorno", revision: 2, enabled: false } as never], "Europe/Rome")).toContain("«Buongiorno» (rt_1, rev 2, paused)");
});
