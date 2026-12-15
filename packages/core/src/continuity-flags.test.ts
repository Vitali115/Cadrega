// Wire 4, pin and archive (the stage 3 design, «Fissata, archiviata, di nuovo raggiungibile»): each
// gesture an absolute value, the last one the core admits wins; a pin of an archived chat is
// refused, local pages included; at 500 pins or 5,000 archived the addition is refused with both
// flags left as they were; a value already there is a success with nothing written.
import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { applySidebarOp, sidebarStateSchema, type Conversation, type SidebarOp, type SidebarState } from "@cadrega/contracts";
import { Engine } from "./engine";
import { sidebarDocument } from "./shared-documents";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";

const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; door: string; request: { ops: SidebarOp[] } & Record<string, unknown>; refusal?: string }>;
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;

const CHAT = "chat-1";
async function core(saved: Partial<SidebarState> = {}) {
  const db = new Database(":memory:");
  // A chat of this Computer, there before the core starts, so an arrangement can name it.
  db.append([{ type: "conversation", conversation: { id: CHAT, title: "Uno", cwd: root, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, createdAt: 1 } }]);
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const file = { doc: sidebarStateSchema.parse(saved) as SidebarState, writes: 0 };
  const sidebar = sidebarDocument({ get: async () => file.doc, save: async (next) => { file.doc = next; file.writes++; } });
  const engine = new Engine(storage, {}, { defaultCwd: root, sidebar, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => { await engine.close().catch(() => {}); db.close(); });
  return { engine, file, chat: engine.conversations.get(CHAT) as Conversation };
}
const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; name?: string }) => (e?.name === "SubjectRefusal" ? e.code : `other: ${String(e)}`));
const revision = async (e: Engine) => ((await e.request({ method: "sidebar.get" })) as { revision: number }).revision;

it("the fixture's pin and archive cases, through the core: refused with their reason and nothing written", async () => {
  const others = (n: number) => Array.from({ length: n }, (_, i) => `other-${i}`);
  const given = (chat: string): Record<string, Partial<SidebarState>> => ({
    "pin.ok": {},
    "pin.already": { pinned: [chat] },
    "pin.archived": { archived: [chat] },
    "pin.full": { pinned: others(500) },
    "archive.ok": { pinned: [chat] },
    "archive.full": { pinned: [chat], archived: others(5000) },
    "archive.restore": { archived: [chat] },
  });
  for (const c of fixture.cases.filter((c) => c.request.method === "sidebar.apply" && c.door === "admitted")) {
    const { engine, file, chat } = await core(given(CHAT)[c.name]!);
    const before = JSON.stringify(file.doc), was = await revision(engine);
    const request = { ...c.request, ops: c.request.ops.map((op) => ({ ...op, id: chat.id })) };
    if (c.refusal) {
      expect(await refusal(engine.request(request)), c.name).toBe(c.refusal);
      expect([JSON.stringify(file.doc), await revision(engine), file.writes], c.name).toEqual([before, was, 0]);
    } else {
      const answer = (await engine.request(request)) as { revision: number };
      const op = request.ops[0]!;
      expect(JSON.stringify(file.doc), c.name).toBe(JSON.stringify(applySidebarOp(JSON.parse(before), op)));
      // A value already there: success, nothing written.
      if (c.name === "pin.already") expect([answer.revision, file.writes]).toEqual([was, 0]);
      else expect(answer.revision, c.name).toBe(was + 1);
    }
  }
});

it("a late pin does not survive while the chat is archived, nor after its restore, from a local page's batch too", async () => {
  const { engine, file, chat } = await core();
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.archive", id: chat.id, archived: true }], clientId: "page", seq: 1 });
  // A local batch with the late pin among other ops: refused whole, nothing of it written.
  const late = engine.request({ method: "sidebar.apply", ops: [{ type: "width.set", width: 300 }, { type: "chat.pin", id: chat.id, pinned: true }], clientId: "page", seq: 2 });
  expect(await refusal(late)).toBe("pin_archived");
  expect([file.doc.pinned, file.doc.archived, file.doc.width]).toEqual([[], [chat.id], undefined]);
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.archive", id: chat.id, archived: false }] });
  expect([file.doc.pinned, file.doc.archived]).toEqual([[], []]);
});

it("archiving unpins in one write; a pin or an archive of a chat this Computer has not is refused, taking one away is not", async () => {
  const { engine, file, chat } = await core();
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: chat.id, pinned: true }] });
  const writes = file.writes;
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.archive", id: chat.id, archived: true }] });
  expect([file.doc.pinned, file.doc.archived, file.writes - writes]).toEqual([[], [chat.id], 1]);
  expect(await refusal(engine.request({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: "nowhere", pinned: true }] }))).toBe("wrong_chat");
  expect(await refusal(engine.request({ method: "sidebar.apply", ops: [{ type: "chat.archive", id: "nowhere", archived: true }] }))).toBe("wrong_chat");
  await expect(engine.request({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: "nowhere", pinned: false }] })).resolves.toMatchObject({ revision: expect.any(Number) });
});
