import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { build } from "esbuild";
import ts from "typescript";
import { Engine } from "./engine";
import { pushReaches } from "./request-actor";
import { startWithStorage } from "./startup-read";
import { Storage } from "../../persistence/src/client";
import { Database } from "../../persistence/src/database";
import type { Conversation } from "@cadrega/contracts";
import { journalEvent } from "../../contracts/src/journal";

let root: string;
let worker: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "coda-riga-review-"));
  worker = join(root, "worker.cjs");
  await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: worker, bundle: true, platform: "node" });
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function brokenArchive(seed: (file: string) => { key: string; secret: string }, logPath = join(root, "core.log")) {
  const path = join(root, randomUUID() + ".sqlite");
  new Database(path).close();
  const { key, secret } = seed(path);
  const storage = new Storage(path, worker);
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await startWithStorage(engine, storage, path, logPath);
    const notice = engine.storageFailure!.message;
    const logged = log.mock.calls.flat().map(String).join("\n");
    expect(engine.sharedState()).toEqual([{ type: "reset", error: notice }]);
    await expect(engine.request({ method: "bootstrap" })).rejects.toThrow(notice);
    return { notice, logged, key, secret };
  } finally {
    await engine.close().catch(() => {});
    await storage.close().catch(() => {});
    log.mockRestore();
  }
}

it("names the ingress primary key when JSON parses but the required conversation field is missing", async () => {
  const { notice, key } = await brokenArchive(file => {
    const db = new DatabaseSync(file);
    const id = randomUUID();
    try {
      const row = db.prepare("INSERT INTO event_ingress (event_id,data) VALUES (?,?)")
        .run(id, JSON.stringify({ eventId: id, schemaVersion: 2, occurredAt: 1, type: "conversation" }));
      return { key: String(row.lastInsertRowid), secret: "" };
    } finally { db.close(); }
  });
  expect(notice).toContain(`tabella event_ingress, riga "${key}"`);
  expect(notice).toContain("campo conversation");
});

it("identifies a malformed committed event during ingress replay without quoting any JSON bytes", async () => {
  const { notice, logged, key, secret } = await brokenArchive(file => {
    const id = randomUUID();
    const conversation: Conversation = {
      id, title: "fixture", cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1,
    };
    const event = journalEvent({ type: "conversation", conversation });
    const db = new Database(file);
    try { db.append([event]); } finally { db.close(); }
    const fixture = new DatabaseSync(file);
    try {
      const key = String(fixture.prepare("SELECT seq FROM events WHERE event_id=?").get(event.eventId)!.seq);
      const secret = "SYNTH_SECRET";
      fixture.prepare("UPDATE events SET data=? WHERE seq=?").run(secret, key);
      fixture.prepare("INSERT INTO event_ingress (event_id,data) VALUES (?,?)").run(event.eventId, JSON.stringify(event));
      return { key, secret };
    } finally { fixture.close(); }
  });
  expect({ leaksText: (notice + logged).includes(secret), namesRow: notice.includes(`tabella events, riga "${key}"`) })
    .toEqual({ leaksText: false, namesRow: true });
});

it("reports an invalid observation without copying a rejected record key from the row", async () => {
  const { notice, logged, key, secret } = await brokenArchive(file => {
    const db = new DatabaseSync(file), eventId = randomUUID(), secret = "unrecognised-fixture-category";
    try {
      const event = {
        schemaVersion: 2, occurredAt: 1, eventId, type: "context.updated", conversationId: "chat",
        observation: {
          status: "observed", source: "provider", method: "codex-last-request", measuredAt: 1,
          nativeSessionId: "s", model: null, used: 1, capacity: 10, effectiveLimit: null,
          autoCompactThreshold: null, autoCompactEnabled: null, categories: { [secret]: 1 },
        },
      };
      const row = db.prepare("INSERT INTO event_ingress(event_id,data) VALUES(?,?)").run(eventId, JSON.stringify(event));
      return { key: String(row.lastInsertRowid), secret };
    } finally { db.close(); }
  });
  expect(notice).toContain(`tabella event_ingress, riga "${key}"`);
  expect(notice).toContain("campo observation");
  expect(notice + logged).not.toContain(secret);
});

it("does not advertise core.log as a readable log when the resident launcher had to discard its output", async () => {
  const logPath = join(root, "core.log");
  // A directory at core.log causes the resident launcher's write-open to fail.
  await mkdir(logPath);
  const { notice } = await brokenArchive(file => {
    const db = new DatabaseSync(file);
    const key = randomUUID();
    try {
      db.prepare("INSERT INTO pending_questions VALUES (?,?)").run(key, "{}");
      return { key, secret: "" };
    } finally { db.close(); }
  }, logPath);
  expect(notice).not.toContain(logPath);
});

it("omits an old regular log when diagnostics are actually going elsewhere", async () => {
  const path = join(root, "old.log");
  await writeFile(path, "");
  const { notice } = await brokenArchive(file => {
    const db = new DatabaseSync(file), key = randomUUID();
    try {
      db.prepare("INSERT INTO pending_questions VALUES (?,?)").run(key, "{}");
      return { key, secret: "" };
    } finally { db.close(); }
  }, path);
  expect(notice).not.toContain(path);
});

it.each(["late", "attached"] as const)("keeps the detailed storage diagnosis inside this Mac's %s event clients", when => {
  // Run production attachment and fanout without starting the app, Electron, or a Core server.
  const server = readFileSync("packages/core/src/server.ts", "utf8");
  const streamSource = server.slice(server.indexOf("const attach = "), server.indexOf("const respond = "));
  const fn = new Function("engine", "clients", "releases", "catalogs", "pushReaches", ts.transpile(streamSource + "\nreturn attach;", { target: ts.ScriptTarget.ES2022 }));
  const localPath = "/Users/fixture/Library/Application Support/Cadrega/cadrega.sqlite";
  const notice = `Cadrega non può aprire l'archivio. Archivio: ${localPath}.`;
  const fault = { type: "reset", error: notice };
  const listeners = new Set<(push: typeof fault) => void>();
  const attach = fn({ sharedState: () => when === "late" ? [fault] : [], listeners }, new Map(), new Map(), { push() {} }, pushReaches);
  const local: string[] = [], remote: string[] = [];
  const url = new URL("http://127.0.0.1/events");
  attach({ send: (message: string) => local.push(message) }, url, "local");
  attach({ send: (message: string) => remote.push(message) }, url, "remote");
  if (when === "attached") listeners.forEach(send => send(fault));
  expect(local.join()).toContain(localPath);
  expect(remote.join()).not.toContain(localPath);
});

it("gates the native critical prompt on the local window, independently of the stream payload", () => {
  const shell = readFileSync("apps/shell/src/shell.rs", "utf8");
  const connection = shell.slice(shell.indexOf("    fn connect("), shell.indexOf("    fn refresh_snapshot("));
  const prompt = connection.indexOf('gpui::PromptLevel::Critical, cadrega_i18n::t("shell.launcher.cadregaStorage")');
  expect(prompt).toBeGreaterThan(0);
  expect(JSON.parse(readFileSync("packages/i18n/locales/it/shell.json", "utf8"))["shell.launcher.cadregaStorage"]).toBe("Archivio di Cadrega");
  expect(connection.slice(0, prompt)).toMatch(/crate::core::window\(\)\.is_none\(\)/);
});

it("keeps the engine and an independently admitted write alive when a chat's on-demand read fails", async () => {
  const path = join(root, randomUUID() + ".sqlite");
  const chat: Conversation = { id: "bad", title: "First", cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1 };
  const good = { ...chat, id: "good" };
  const sql = new DatabaseSync(path);
  const db = new Database(sql);
  db.append([{ type: "conversation", conversation: chat }, { type: "conversation", conversation: good },
    { type: "item.start", item: { id:"child", conversationId:chat.id, runId:"r", kind:"tool", title:"Child", text:"", status:"completed", provider:"demo", activity:{kind:"agent"} } }]);
  const damaged = sql.prepare("UPDATE executions SET data=? WHERE conversation_id=?").run("private-syntax-error", chat.id);
  expect(damaged.changes).toBe(1);
  db.close();
  const storage = new Storage(path,worker);
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({instruction:"",env:{},revoke(){}}) });
  try {
    await engine.init();
    const [read, write] = await Promise.allSettled([
      engine.request({method:"executions.list",conversationId:chat.id}),
      storage.append([journalEvent({type:"conversation",conversation:{...good,title:"Saved"}})]),
    ]);
    expect(read).toMatchObject({status:"rejected",reason:{table:"executions",key:JSON.stringify(["bad","child"])}});
    expect(write.status).toBe("fulfilled");
    expect((await storage.conversation(good.id))?.title).toBe("Saved");
    expect(engine.storageFailure).toBeFalsy();
  } finally { await engine.close(); await storage.close(); }
});

it("retains the physical turn key in a native startup notice across the real persistence worker", async () => {
  const {notice, logged, key, secret} = await brokenArchive(file => {
    const sql = new DatabaseSync(file);
    const key = "physical-turn", secret = "PRIVATE_TURN_ID_CONTENT";
    try {
      sql.prepare("INSERT INTO conversations VALUES('chat',?,1)").run(JSON.stringify({
        id:"chat", cwd:"/fixture", title:"Chat", updatedAt:1, provider:"demo", runId:null, state:"idle",
      }));
      sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,'chat','run','completed',1,1,?)")
        .run(key, JSON.stringify({id:[{note:secret}], conversationId:"chat", runId:"run", selection:null}));
    } finally { sql.close(); }
    return {key, secret};
  });
  for (const text of [notice, logged]) {
    expect(text).toContain("turns");
    expect(text).toContain(key);
    expect(text).not.toContain(secret);
  }
});

it("returns the row diagnosis on a local RPC and only the damaged-record explanation to a paired Computer", () => {
  const server = readFileSync("packages/core/src/server.ts", "utf8");
  const source = ts.createSourceFile("server.ts",server,ts.ScriptTarget.Latest,true);
  const declaration = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "archiveMessage")!;
  const archiveMessage = new Function(ts.transpile(declaration.getText(source)) + "\nreturn archiveMessage;")();
  const detail = 'tabella turns, riga "private-row"';
  expect(archiveMessage("local",detail,true)).toBe(detail);
  for (const actor of ["remote",undefined])
    expect(archiveMessage(actor,detail,true)).toBe("L’archivio del Computer collegato contiene un record danneggiato.");
});
