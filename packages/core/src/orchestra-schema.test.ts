import { expect, it } from "vitest";
import {
  ORCHESTRA_TOOL_DEFINITIONS,
  orchestraInstruction,
  parseOrchestraCall,
  serveOrchestraMcp,
  type OrchestraToolName,
} from "./orchestra-mcp";
import { PAGE_BYTES } from "./orchestra-pages";

const required: Record<OrchestraToolName, string[]> = {
  orchestra_catalog: [],
  orchestra_start: ["key", "title", "prompt"],
  orchestra_send: ["to", "text"],
  orchestra_wait: [],
  orchestra_list: [],
  orchestra_stop: ["of"],
  orchestra_score: ["key", "title", "tasks"],
  orchestra_answer: ["to", "answers"],
  orchestra_note: ["text"],
  orchestra_set: [],
};

it("publishes flat input objects with the same required fields and no role length ceiling", () => {
  expect(ORCHESTRA_TOOL_DEFINITIONS.map(t => t.name).sort()).toEqual(Object.keys(required).sort());
  for (const { name, inputSchema } of ORCHESTRA_TOOL_DEFINITIONS) {
    expect(inputSchema.type).toBe("object");
    expect(inputSchema).not.toHaveProperty("anyOf");
    expect(inputSchema.required ?? [], name).toEqual(required[name as OrchestraToolName]);
    if (name !== "orchestra_start" && name !== "orchestra_score") continue;
    const schema = name === "orchestra_start" ? inputSchema :
      (inputSchema.properties as { tasks: { items: typeof inputSchema } }).tasks.items;
    if (name === "orchestra_score") expect(schema.required).toEqual(["id", "title", "prompt"]);
    expect(schema).toMatchObject({ properties: {
      role: { type: "string" }, computer: { minLength: 1, maxLength: 128 },
      project: { minLength: 1, maxLength: 4096 }, handoff: { enum: ["off", "prefer", "required"] },
    } });
    expect(schema).not.toHaveProperty("properties.role.maxLength");
  }
});

const start = { key: "t", title: "Test", prompt: "Check" };
const score = (fields: object) => ({ key: "s", title: "Score", tasks: [{ id: "t", title: "Test", prompt: "Check", ...fields }] });
const parse = (name: OrchestraToolName, fields: object) => parseOrchestraCall(name, fields).args;

it("passes long roles intact to normalization and accepts worktrees independent of fork", () => {
  for (const fields of [
    { workspace: "worktree", role: "🧪".repeat(100) },
    ...["off", "prefer", "required"].map(handoff => ({ handoff, computer: "M".repeat(128), project: "/".repeat(4096) })),
  ]) {
    expect(parse("orchestra_start", { ...start, ...fields })).toMatchObject(fields);
    expect(parse("orchestra_score", score(fields))).toMatchObject({ tasks: [fields] });
  }
  for (const fields of [
    { role: 42 }, { handoff: "yes" }, { computer: " " }, { computer: "M".repeat(129) },
    { project: "/repo" }, { computer: "Mini", project: "" }, { computer: "Mini", project: "/".repeat(4097) },
  ]) {
    expect(() => parse("orchestra_start", { ...start, ...fields })).toThrow();
    expect(() => parse("orchestra_score", score(fields))).toThrow();
  }
});

it("validates paging, filters, time changes and live question ids without adding v1 defaults", () => {
  expect(parse("orchestra_list", {})).toEqual({ answers: false, tail: false });
  expect(parse("orchestra_catalog", {})).toEqual({});
  for (const tool of ["orchestra_catalog", "orchestra_list"] as const) {
    for (const opts of [{ cursor: "c", view: "compact" }, { cursor: "x".repeat(256), view: "full" }])
      expect(parse(tool, opts)).toMatchObject(opts);
    for (const opts of [{ cursor: "" }, { cursor: "x".repeat(257) }, { view: "tiny" }])
      expect(() => parse(tool, opts)).toThrow();
  }
  for (const state of ["all", "active", "unread", "failed"]) {
    const opts = { state, unread: true, limit: 50 };
    expect(parse("orchestra_list", opts)).toMatchObject(opts);
  }
  expect(parse("orchestra_list", { unread: false, limit: 1 })).toMatchObject({ unread: false, limit: 1 });
  for (const opts of [{ state: "bad" }, { unread: 0 }, { limit: 0 }, { limit: 1.5 }, { limit: 51 }])
    expect(() => parse("orchestra_list", opts)).toThrow();
  for (const add_minutes of [1, 600])
    expect(parse("orchestra_set", { of: ["t"], add_minutes })).toMatchObject({ add_minutes });
  for (const add_minutes of [0, 0.5, 601])
    expect(() => parse("orchestra_set", { of: ["t"], add_minutes })).toThrow();
  const answer = { to: "t", answers: ["ok"] };
  expect(parse("orchestra_answer", answer)).toEqual(answer);
  expect(parse("orchestra_answer", { ...answer, request_id: "r" })).toMatchObject({ request_id: "r" });
  expect(() => parse("orchestra_answer", { ...answer, request_id: 1 })).toThrow();
});

it("omits history commands when History is off", () => {
  expect(orchestraInstruction(false)).toContain("history CLI");
  for (const started of [true, false])
    expect(orchestraInstruction(started, true, false)).not.toMatch(/history|--chat/i);
  expect(JSON.stringify(ORCHESTRA_TOOL_DEFINITIONS)).not.toMatch(/history CLI|cadrega-history|--chat/i);
});

it("forwards the raw call and bounds responses through the actual Orchestra MCP authority", async () => {
  const server = await serveOrchestraMcp();
  try {
    const owner = { conversationId: "c", listVersion: 2 as const };
    const { access } = server.issue(owner);
    const calls: unknown[] = [];
    server.bind(async (caller, name, args, _signal, call) => {
      calls.push({ caller, name, args, raw: call?.raw, id: call?.requestId });
      return { chats: ["x".repeat(PAGE_BYTES)] };
    });
    const raw = { cursor: "page2", answers: false };
    const response = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "orchestra_list", arguments: raw } }),
    });
    expect(response.status).toBe(200);
    const rpc = await response.json();
    expect(calls).toEqual([{ caller: owner, name: "orchestra_list", args: { ...raw, tail: false }, raw, id: 7 }]);
    expect(JSON.parse(rpc.result.content[0].text)).toMatchObject({ done: true, result_too_large: { limit: PAGE_BYTES } });
  } finally { await server.close(); }
});

it("does not require toolSummary, strips client-injected extra fields, and keeps validation errors compact", async () => {
  for (const def of ORCHESTRA_TOOL_DEFINITIONS) {
    expect(def.inputSchema.properties).not.toHaveProperty("toolSummary");
    expect(def.inputSchema.required ?? []).not.toContain("toolSummary");
  }
  const parsed = parse("orchestra_start", { ...start, toolSummary: "Start helper chat" });
  expect(parsed).toMatchObject(start);
  expect(parsed).not.toHaveProperty("toolSummary");

  const server = await serveOrchestraMcp();
  try {
    const { access } = server.issue({ conversationId: "c", listVersion: 2, provider: "antigravity" });
    server.bind(async () => ({ ok: true }));
    const response = await fetch(access.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "orchestra_start", arguments: { key: "k" } } }),
    });
    expect(response.status).toBe(200);
    const rpc = await response.json();
    expect(rpc.result.isError).toBe(true);
    const message: string = rpc.result.content[0].text;
    expect(message).toMatch(/^invalid_input:/);
    expect(message).toContain("title");
    expect(message).toContain("prompt");
    expect(message).not.toContain("toolSummary");
  } finally { await server.close(); }
});
