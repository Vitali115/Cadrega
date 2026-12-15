import { afterEach, beforeEach, expect, it } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grokProcess, initializeGrok } from "./grok-protocol";
import { MAX_FRAME_BYTES, type JsonRpcProcess, type OversizedFrame } from "./json-rpc";

// An ACP session/load replays the session one update per line before it answers
// (docs/limits.md › «Frame dei provider»). The person's largest Grok session held 2,332 lines,
// 9.4 MB in all, its widest line 1.3 MB (26 Nov 2026). Here a fake Grok replays 2,000 updates
// of about 4 KB, with one update in the middle past the limit (an image too large to read):
// the load completes, every other update arrives in order, the big one is said, the channel lives.
const FAKE = String.raw`
const w = (s) => new Promise((d) => (process.stdout.write(s) ? d() : process.stdout.once("drain", d)));
const say = (m) => w(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return say({ id: m.id, result: { protocolVersion: 1, authMethods: [{ id: "cached_token" }], agentCapabilities: { loadSession: true } } });
  if (m.method === "session/load") {
    const text = "parola è ".repeat(450);
    for (let n = 0; n < 2000; n++) {
      if (n === 1000) {
        // An image past the limit, streamed: nobody holds it whole.
        await w('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"' + m.params.sessionId + '","update":{"sessionUpdate":"tool_call_update","content":[{"type":"image","data":"');
        const piece = "A".repeat(1 << 20);
        for (let sent = 0; sent < Number(process.env.FAKE_IMAGE_BYTES); sent += piece.length) await w(piece);
        await w('"}]}}}\n');
      }
      await say({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: n + " " + text } }, _meta: { isReplay: true } } });
    }
    return say({ id: m.id, result: { models: { currentModelId: "grok-fake", availableModels: [] } } });
  }
  if (m.id !== undefined) return say({ id: m.id, result: {} });
});
`;
let dir: string;
let rpc: JsonRpcProcess | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "acp-load-"));
  writeFileSync(join(dir, "grok"), `#!${process.execPath}\n${FAKE}`);
  chmodSync(join(dir, "grok"), 0o755);
});
afterEach(async () => {
  await rpc?.dispose();
  rpc = undefined;
  rmSync(dir, { recursive: true, force: true });
});

it("loads a long ACP session whose replay holds an update past the limit: the others arrive in order and the channel goes on", async () => {
  const env = { PATH: process.env.PATH ?? "", HOME: dir, CADREGA_GROK_BINARY: join(dir, "grok"), FAKE_IMAGE_BYTES: String(MAX_FRAME_BYTES + (1 << 20)) };
  rpc = grokProcess(dir, env);
  const replayed: number[] = [];
  const dropped: OversizedFrame[] = [];
  rpc.onMessage = (m) => replayed.push(Number(String(m.params?.update?.content?.text).split(" ")[0]));
  rpc.onOversized = (frame) => dropped.push(frame);
  await initializeGrok(rpc, env);
  const loaded = await rpc.request("session/load", { sessionId: "native", cwd: dir, mcpServers: [] }, 60_000);
  expect(loaded.models.currentModelId).toBe("grok-fake");
  expect(replayed).toEqual(Array.from({ length: 2000 }, (_, n) => n));
  expect(dropped).toHaveLength(1);
  expect(dropped[0]).toMatchObject({ kind: "notification", method: "session/update", limit: MAX_FRAME_BYTES });
  expect(dropped[0]!.bytes).toBeGreaterThan(MAX_FRAME_BYTES + (1 << 20));
  expect(await rpc.request("session/prompt", { sessionId: "native", prompt: [] })).toEqual({});
}, 30_000);
