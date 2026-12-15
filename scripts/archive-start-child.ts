// The archive checker runs this program in a fresh Node process against its held clone.
// The SQLite worker, Engine.init and its resumed work are the product entry points.
import { deserialize, getHeapStatistics, serialize } from "node:v8";
import { join } from "node:path";
import { appendFileSync, writeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { words } from "../packages/persistence/src/start-words";
import { Engine } from "../packages/core/src/engine";
import { startWithStorage } from "../packages/core/src/startup-read";
import { Storage } from "../packages/persistence/src/client";
import { InvalidStorageRow, unclonable, valueDigest } from "../packages/persistence/src/decode";
import { Database, forkLinks } from "../packages/persistence/src/database";
import { replySources } from "../packages/persistence/src/row-source";
import type { Adapter } from "../packages/providers/src/types";
import type { UnprovenMove } from "../packages/core/src/bot-workspace";

type Options = { demo: boolean; botsRoot?: string; legacyBotsRoot?: string; dataDirUnknown?: boolean };
/** The installed inventory's coverage: the omitted rows are streamed to `<archive>.omitted.jsonl`
 * beside the clone, one record a line; the receipt carries their count. */
type Inventory = { ends: boolean; position?: string; omitted: number } | undefined;

async function checkStart() {
  const [archive,folder,ceiling,optionText] = process.argv.slice(2) as [string,string,string,string];
  const options = JSON.parse(optionText) as Options;
  if (getHeapStatistics().heap_size_limit>Number(ceiling)*1048576) {
    writeSync(3,JSON.stringify({ceilingMismatch:true}));
    return;
  }
  let receipt: Record<string, unknown> | undefined;
  // What the Bot relocation's dry run could not establish without doing it (bot-workspace.ts),
  // streamed to `<archive>.unproven.jsonl`; the receipt carries the count.
  const unproven = new Set<string>();
  const send = (fields: Record<string, unknown>) => {
    if (receipt) return;
    receipt = { ...fields, unproven: unproven.size, peakKiB:process.resourceUsage().maxRSS, heapMiB:getHeapStatistics().heap_size_limit / 1048576,
      // The runtime the start ran on (the checker's own Node, or the one named with --runtime).
      node: process.version, arch: process.arch, v8: process.versions.v8 };
    // fd 3 is a private result channel. Product log output is not a checker record.
    writeSync(3, JSON.stringify(receipt));
  };
  // An error nobody handles during the start ends the product's core: the start stops.
  const stray = () => { send({ error: { table:"archivio", key:"sconosciuta", problem: words("Avvio non riuscito: errore interno") }, inventory }); process.exit(0); };
  process.on("unhandledRejection", stray);
  process.on("uncaughtException", stray);
  const storage = new Storage(archive, join(folder,"worker.cjs"));
  const pause: Adapter = async ({ signal }) => {
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once:true }));
  };
  // The product's configuration: its providers (present, waiting: no network), Demo only when the
  // owner's launcher sets it, the Bot roots it always supplies. A Bot relocation is decided as the
  // product decides it, reading what exists, and performs nothing outside the clone.
  const engine = new Engine(storage, {
    codex:pause, claude:pause, grok:pause, meta:pause, antigravity:pause, ...(options.demo ? { demo:pause } : {}),
  }, { defaultCwd:folder, history:() => ({instruction:"",env:{},revoke(){}}),
    // The relocation's dry run, on the very Bots the start sees: it tells what it could not
    // establish, a spelling the disk contradicts, and, without the data folder, every Bot the
    // product would move under some data folder.
    ...(options.botsRoot && options.legacyBotsRoot ? { botsRoot: options.botsRoot, legacyBotsRoot: options.legacyBotsRoot, botsDryRun: { dataDirUnknown: !!options.dataDirUnknown, tell: (step: UnprovenMove) => {
      // A pair of paths to compare stays in the private folder: the checker reads it, never prints it.
      const line = JSON.stringify({ key: new InvalidStorageRow("conversations", step.key, "").key, what: step.what, ...(step.paths ? { paths: step.paths } : {}) });
      if (!unproven.has(line)) { unproven.add(line); appendFileSync(archive + ".unproven.jsonl", line + "\n"); }
    } } } : {}) } as ConstructorParameters<typeof Engine>[2]);
  let exhausted=false;
  let error: {table:string; key:string; problem:string} | undefined;
  let inventory: Inventory;
  // A reply the core cannot deserialize never settles its request: the product waits for the
  // 60 s request deadline, then the archive fails and the start stops. Here the event itself is
  // the outcome: the worker is stopped and the same read, repeated in process, names its row.
  let outstanding: {method:string; args:unknown[]} | undefined;
  let inventoried = false;
  for (const method of ["inventoryPage","turns","session","questions","outbox","executions","forkOperation"] as const) {
    const call = (storage as unknown as Record<string,(...args:unknown[])=>Promise<unknown>>)[method]!.bind(storage);
    (storage as unknown as Record<string,unknown>)[method] = (...args:unknown[]) => {
      // The installed inventory, simulated on the archive as the worker leaves it after its replay
      // and recovery (done before it answers anything: a first answer is awaited), before the
      // Engine's first inventory request.
      if (method === "inventoryPage" && !inventoried) {
        inventoried = true;
        return storage.locate("ready", [], 0).then(() => {
          inventory = installedInventory(archive);
          outstanding = {method,args};
          return call(...args);
        });
      }
      outstanding = {method,args};
      return call(...args);
    };
  }
  const worker = (storage as unknown as {worker: import("node:worker_threads").Worker}).worker;
  worker.on("error", (cause: Error & { code?: string }) => { if (cause.code === "ERR_WORKER_OUT_OF_MEMORY") exhausted = true; });
  worker.once("messageerror", () => {
    void worker.terminate().finally(() => {
      send({ error: unreadable(archive,outstanding), transport: true, inventory });
      process.exit(0);
    });
  });
  try {
    await startWithStorage(engine, storage, archive);
    if (engine.storageFailure) throw engine.storageFailure;
  } catch (caught) {
    const row = caught instanceof Error && caught.cause instanceof InvalidStorageRow ? caught.cause : caught;
    exhausted ||= row instanceof Error && /Worker terminated due to reaching memory limit|JS heap out of memory/i.test(row.message);
    error = row instanceof InvalidStorageRow ? row.details :
      {table:"archivio",key:"sconosciuta",problem:words("Avvio non riuscito: errore interno")};
  } finally {
    try { await engine.close(); } catch (cause) { if (!error) throw cause; }
    try { await storage.close(); } catch (cause) { if (!error) throw cause; }
  }
  send({ error, exhausted, inventory });
}

/** The installed inventory's traversal (0a455ac9 inventory.ts and database.ts `inventoryPage`):
 * its SQL page with its own projection (the creation time from the first event, the fork links
 * from fork_operations), every row decoded as it decodes it, the next cursor the last decoded
 * payload's id. A request repeated with the same cursor is a loop; otherwise the physical rows it
 * never returned are omitted. No claim when any of its own steps fails (the installed start stops). */
function installedInventory(path: string): Inventory {
  let sql: DatabaseSync | undefined;
  try {
    sql = new DatabaseSync(path, { readOnly: true });
    const read = (clause: string) => sql!.prepare(`SELECT CAST(c.rowid AS TEXT) AS cadrega_position, c.data, CASE WHEN json_extract(c.data,'$.createdAt') IS NULL THEN
          (SELECT json_extract(e.data,'$.conversation.updatedAt') FROM events e
           WHERE e.conversation_id=c.id ORDER BY e.seq LIMIT 1)
         END AS created_at FROM conversations c ${clause}`);
    const first = read("ORDER BY c.id LIMIT 256"), next = read("WHERE c.id > ? ORDER BY c.id LIMIT 256");
    const source = sql.prepare("SELECT json_extract(data,'$.sourceConversationId') AS source FROM fork_operations WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1");
    const sourceOf = (id: string) => source.get(id)?.source as string | undefined;
    const visited = new Set<string>(), cursors = new Set<string>();
    let after: unknown, ends = true, position: string | undefined;
    for (;;) {
      const token = typeof after + ":" + String(after);
      if (cursors.has(token)) { ends = false; break; }
      cursors.add(token);
      const rows = after === undefined ? first.all() : next.all(after as string);
      if (!rows.length) break;
      const page = rows.map(r => {
        const c = JSON.parse(String(r.data));
        const dated = c.createdAt === undefined && r.created_at != null ? { ...c, createdAt: Number(r.created_at) } : c;
        return forkLinks(dated, sourceOf);
      });
      for (const row of rows) { visited.add(String(row.cadrega_position)); position = String(row.cadrega_position); }
      after = page[page.length - 1]!.id;
    }
    let omitted = 0;
    if (ends) {
      const all = sql.prepare("SELECT CAST(rowid AS TEXT) AS r,id FROM conversations ORDER BY id,rowid");
      all.setReadBigInts(true);
      const out = path + ".omitted.jsonl";
      let chunk = "";
      for (const row of all.iterate()) {
        if (visited.has(String(row.r))) continue;
        omitted++;
        chunk += JSON.stringify({ key: new InvalidStorageRow("conversations", row.id, "").key, position: String(row.r) }) + "\n";
        if (chunk.length > 65536) { appendFileSync(out, chunk); chunk = ""; }
      }
      if (chunk) appendFileSync(out, chunk);
    }
    return { ends, ...(ends ? {} : { position }), omitted };
  } catch {
    return undefined;
  } finally {
    sql?.close();
  }
}
const tables: Record<string,string> = {inventoryPage:"conversations",turns:"turns",session:"session_bindings",questions:"pending_questions",outbox:"outbox",executions:"executions",forkOperation:"fork_operations"};
function unreadable(archive:string, read:{method:string; args:unknown[]} | undefined) {
  const table = read ? tables[read.method] ?? "archivio" : "archivio";
  let key = "sconosciuta";
  if (read) try {
    const db = new Database(archive, () => {});
    try {
      const result = (db as unknown as Record<string,(...args:unknown[])=>unknown>)[read.method]!(...read.args);
      const rows = Array.isArray(result) ? result : (result as {conversations?: unknown[]} | null)?.conversations ?? [result];
      const at = rows.findIndex(row => { try { deserialize(serialize(row)); return false; } catch { return true; } });
      // The inventory's pages carry their keys; any other read, singletons included, is located.
      const physical = at < 0 ? undefined : read.method === "inventoryPage" ? replySources(result)[at] : db.locate(read.method, read.args, at, valueDigest(rows[at]));
      if (physical !== undefined) key = new InvalidStorageRow(table, physical, "").key;
    } finally { db.close(); }
  } catch { /* The row stays unnamed; the outcome does not change. */ }
  return {table, key, problem: unclonable("data")};
}
void checkStart().catch(() => {process.exitCode = 2;});
