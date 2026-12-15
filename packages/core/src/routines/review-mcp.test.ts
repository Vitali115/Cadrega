import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ROUTINES_PATH, ROUTINES_SERVER, type Conversation } from "@cadrega/contracts";
import { afterEach, expect, it } from "vitest";
import { WalletService } from "../wallet/service";
import { noSealer } from "../wallet/seal";
import { routinesRoute } from "./mcp";
import { Routines } from "./routines";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "routine-mcp-"));
  cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const wallet = await WalletService.open({ directory: cwd, sealer: noSealer, open: async () => {}, callbackPort: 0 });
  cleanup.push(() => wallet.close());
  const chats = new Map(["a", "b"].map((id) => [id, { id, cwd, title: id, provider: "claude" } as Conversation]));
  const routines = new Routines({
    get: (id) => chats.get(id),
    all: () => chats.values(),
    write: (c) => void chats.set(c.id, c),
    busy: () => false,
    open: (_c, input) => {
      input.commit("test-turn");
      return true;
    },
    notice: () => {},
    timeZone: () => "UTC",
    computerName: () => "Test Mac",
    closing: () => false,
  });
  wallet.ownRoutes[ROUTINES_PATH] = routinesRoute({
    routines,
    currentTurn: () => "test-turn",
    author: (conversationId) => ({ kind: "agent", conversationId }),
    timeZone: () => "UTC",
    computerName: () => "Test Mac",
  });
  wallet.appsRoute = async (_owner, _req, res) => void res.writeHead(204).end();
  const own = { name: ROUTINES_SERVER, label: "Routine", path: ROUTINES_PATH };
  const owner = (conversationId: string) => ({ conversationId, cwd, bot: true, provider: "claude" });
  async function connect(conversationId: string) {
    const { access, revoke } = wallet.issue(owner(conversationId), [own])!;
    cleanup.push(revoke);
    const client = new Client({ name: "routine-review", version: "1" }, { capabilities: {} });
    cleanup.push(() => client.close());
    const url = new URL(access.servers[0]!.url);
    const headers = { Authorization: `Bearer ${access.token}` };
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    return { call, headers, url };
  }
  const create = (chat = "a") => routines.create(chat, {
    name: "Test routine",
    instruction: "Summarize the day",
    triggers: [{ id: "t", kind: "every", minutes: 30 }],
  }, { kind: "person" });
  function appsOnly() {
    const { access, revoke } = wallet.issue({ ...owner("b"), bot: false }, [{ name: "cadrega_apps", label: "Apps", path: "/apps" }])!;
    cleanup.push(revoke);
    return { headers: { Authorization: `Bearer ${access.token}` }, url: new URL(access.servers[0]!.url) };
  }
  return { routines, connect, create, appsOnly };
}

it.each([["missing", undefined], ["string", "true"]])("set_enabled rejects a %s boolean without changing state", async (_label, enabled) => {
  const h = await fixture();
  const routine = h.create();
  const { call } = await h.connect("a");
  const result = await call("routines_set_enabled", { id: routine.id, ...(enabled === undefined ? {} : { enabled }) });
  expect({ error: result.isError === true, enabled: h.routines.get("a", routine.id).enabled }).toEqual({ error: true, enabled: true });
});

it.each([["missing patch", { expectedRevision: 1 }], ["string revision", { expectedRevision: "1", patch: { name: "Changed" } }]])(
  "update rejects a %s without incrementing the revision", async (_label, args) => {
    const h = await fixture();
    const routine = h.create();
    const { call } = await h.connect("a");
    const result = await call("routines_update", { id: routine.id, ...args });
    expect({ error: result.isError === true, revision: h.routines.get("a", routine.id).revision }).toEqual({ error: true, revision: 1 });
  },
);

it("finish rejects an unknown outcome inside a running routine", async () => {
  const h = await fixture();
  const routine = h.create();
  const { call } = await h.connect("a");
  h.routines.runNow("a", routine.id, { kind: "person" });
  expect(h.routines.get("a", routine.id).runs?.at(-1)?.state).toBe("waiting");
  h.routines.startWaiting("a");
  const result = await call("routine_finish", { outcome: "unknown" });
  expect(result.isError).toBe(true);
});

it("preview rejects an invalid cron just as create does", async () => {
  const h = await fixture();
  const { call } = await h.connect("a");
  const definition = {
    name: "Invalid",
    instruction: "Summarize the day",
    triggers: [{ kind: "schedule", cron: "garbage", timeZone: "UTC" }],
  };
  expect((await call("routines_create", definition)).isError).toBe(true);
  expect((await call("routines_preview", { definition })).isError).toBe(true);
});

it("isolates routine ids by the real Wallet token and keeps own routes separate", async () => {
  const h = await fixture();
  const { id } = h.create("b");
  const { call, headers, url } = await h.connect("a");
  for (const tool of ["routines_get", "routines_history", "routines_update", "routines_delete", "routines_restore", "routines_run", "routines_set_enabled"]) {
    const args = { id, ...(tool === "routines_update" ? { expectedRevision: 1, patch: { name: "Other" } } : {}),
      ...(tool === "routines_set_enabled" ? { enabled: false } : {}) };
    expect((await call(tool, args)).isError, tool).toBe(true);
  }
  expect(h.routines.get("b", id)).toMatchObject({ revision: 1, enabled: true, runs: [] });
  expect((await fetch(new URL("/apps", url), { headers })).status).toBe(404);
  expect((await fetch(url)).status).toBe(403);
  expect((await fetch(new URL("/c/unissued", url), { headers })).status).toBe(404);
  const apps = h.appsOnly();
  expect((await fetch(apps.url, { headers: apps.headers })).status).toBe(204);
  expect((await fetch(new URL(ROUTINES_PATH, apps.url), { headers: apps.headers })).status).toBe(404);
});
