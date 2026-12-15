import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HistoryChatEntry, HistoryContents, HistoryDisk, HistoryMapEntry } from "@cadrega/contracts";

/** A family's squares are not worth drawing past this many: the rest count as one. */
const MAX_LEAVES = 40;
/** A copy has to be long enough for the same start and length to mean the same text. */
const MIN_COPY = 64;
/** Which family of tools a record's title belongs to. Providers name the same tool differently. */
export function toolFamily(title: string): [family: string, tool: string] {
  if (title === "Bash" || title === "Terminal" || title === "Shell" || /^(\/bin\/)?(zsh|bash|sh)\b/.test(title)) return ["Shell", "Shell"];
  if (/^(Read|View|Glob|Grep|LS)$/.test(title)) return ["Files read", title];
  if (/^(Write|Edit|MultiEdit|File changes|Turn diff|NotebookEdit)$/.test(title)) return ["Files changed", title];
  if (title.startsWith("mcp__")) {
    const [, server = "", tool = ""] = title.split("__");
    return [mcpName(server), tool || server];
  }
  if (title.includes(" · ")) {
    const [server = "", tool = ""] = title.split(" · ");
    return [mcpName(server), tool];
  }
  if (/^(WebFetch|WebSearch|Web search|Browser)/i.test(title)) return ["Web", title];
  if (/image/i.test(title)) return ["Images", title];
  if (/^(Agent|Task|Subagent)/i.test(title)) return ["Subagents launched", title];
  return ["Other tools", title.length > 40 ? "Commands" : title || "Unnamed"];
}
const mcpName = (server: string) => `${server.replace(/^cadrega_/, "")} tools`;
interface Tally {
  bytes: number;
  records: number;
  uniqueBytes: number;
  uniqueRecords: number;
  children: Map<string, Tally>;
}
const tally = (): Tally => ({ bytes: 0, records: 0, uniqueBytes: 0, uniqueRecords: 0, children: new Map() });
function entries(from: Map<string, Tally>): HistoryMapEntry[] {
  const sorted = [...from].sort((a, b) => b[1].bytes - a[1].bytes);
  const shown = sorted.slice(0, MAX_LEAVES);
  const rest = sorted.slice(MAX_LEAVES);
  if (rest.length) {
    const others = tally();
    for (const [, one] of rest) {
      others.bytes += one.bytes;
      others.records += one.records;
      others.uniqueBytes += one.uniqueBytes;
      others.uniqueRecords += one.uniqueRecords;
    }
    shown.push([`${rest.length} others`, others]);
  }
  return shown.map(([name, { children, ...weights }]) => ({
    name,
    ...weights,
    // A box holding one box of its own name says nothing more.
    ...(children.size && !(children.size === 1 && children.has(name)) ? { children: entries(children) } : {}),
  }));
}
/** Agents' reads, from the receipts: how they search, and whether they open what they find. */
function readsOf(db: DatabaseSync, providerOf: (chat: string) => string): HistoryContents["reads"] {
  const reads: HistoryContents["reads"] = { total: 0, searches: 0, empty: 0, opened: 0, medianRank: 0, providers: {} };
  const searches = new Map<string, { ids: string[]; opened: boolean }[]>();
  const ranks: number[] = [];
  for (const row of db.prepare("SELECT conversation_id,data FROM history_reads ORDER BY seq").iterate()) {
    const read = JSON.parse(String(row.data)) as { action: string; access?: { runId?: string }; reads: { itemId: string; kind: string }[] };
    reads.total++;
    const provider = providerOf(String(row.conversation_id));
    reads.providers[provider] = (reads.providers[provider] ?? 0) + 1;
    const run = read.access?.runId ?? "";
    if (read.action === "search") {
      reads.searches++;
      if (!read.reads.length) reads.empty++;
      searches.set(run, [...(searches.get(run) ?? []), { ids: read.reads.map((one) => one.itemId), opened: false }]);
    } else if (read.action === "show") {
      for (const one of read.reads.filter((r) => r.kind === "content")) {
        for (const search of [...(searches.get(run) ?? [])].reverse()) {
          const at = search.ids.indexOf(one.itemId);
          if (at < 0) continue;
          if (!search.opened) {
            search.opened = true;
            reads.opened++;
            ranks.push(at + 1);
          }
          break;
        }
      }
    }
  }
  ranks.sort((a, b) => a - b);
  reads.medianRank = ranks[ranks.length >> 1] ?? 0;
  return reads;
}
/**
 * Every record's size and start, once. `octet_length` reads the record's header,
 * not its text; the start is what tells a copy from an original. Slow on a long
 * history, so it runs in a process of its own at the lowest priority.
 */
export function measureContents(db: DatabaseSync, now = Date.now()): HistoryContents {
  const started = performance.now();
  const chats = new Map<string, HistoryChatEntry>();
  let copied = 0,
    shared = 0;
  const projects = new Set<string>();
  for (const row of db.prepare("SELECT id,data FROM conversations").iterate()) {
    const data = JSON.parse(String(row.data));
    const isCopy = !!data.forkOperationId && !data.base;
    if (isCopy) copied++;
    if (data.base) shared++;
    const folder = basename(String(data.cwd ?? ""));
    const project = data.projectless || /^[0-9a-f]{8}-[0-9a-f]{4}/.test(folder) || !folder ? "Recents" : folder;
    if (project !== "Recents") projects.add(project);
    chats.set(String(row.id), {
      id: String(row.id),
      title: String(data.title ?? "").slice(0, 80) || "Untitled",
      provider: String(data.provider ?? ""),
      project,
      copied: isCopy,
      bytes: 0,
      records: 0,
      tools: 0,
      subagents: 0,
      dialogue: 0,
      thinking: 0,
    });
  }
  const root = tally();
  const messages = new Map<string, number[]>();
  const seen = new Set<string>();
  const dialogueSeen = new Set<string>();
  let records = 0,
    bytes = 0,
    copyBytes = 0,
    copyRecords = 0,
    dialogueMessages = 0,
    dialogueBytes = 0;
  const add = (path: string[], size: number, copy: boolean) => {
    let at = root;
    for (const name of path) {
      let next = at.children.get(name);
      if (!next) at.children.set(name, (next = tally()));
      next.bytes += size;
      next.records++;
      if (!copy) {
        next.uniqueBytes += size;
        next.uniqueRecords++;
      }
      at = next;
    }
  };
  for (const row of db
    .prepare("SELECT conversation_id AS chat,kind,title,ord,scope_id='root' AS main,octet_length(text) AS size,substr(text,1,48) AS head FROM items")
    .iterate()) {
    const size = Number(row.size);
    const kind = String(row.kind);
    const main = !!row.main;
    records++;
    bytes += size;
    const key = `${kind}\0${size}\0${row.head}\0${row.title}`;
    const copy = size >= MIN_COPY && seen.has(key);
    if (copy) {
      copyBytes += size;
      copyRecords++;
    } else seen.add(key);
    const chat = chats.get(String(row.chat));
    if (chat) {
      chat.records++;
      chat.bytes += size;
      if (kind === "reasoning") chat.thinking += size;
      else if (!main) chat.subagents += size;
      else if (kind === "tool") chat.tools += size;
      else chat.dialogue += size;
    }
    if (kind === "tool") {
      const [family, tool] = toolFamily(String(row.title));
      add([main ? "Tools" : "Subagents", family, tool], size, copy);
    } else if (kind === "user") add(["Dialogue", "You"], size, copy);
    else if (kind === "assistant") add(main ? ["Dialogue", "Agents"] : ["Subagents", "Their answers"], size, copy);
    else if (kind === "reasoning") add(["Thinking", main ? "Agents" : "Subagents"], size, copy);
    else add(["Other", kind], size, copy);
    if (main && (kind === "user" || kind === "assistant") && size >= 30) {
      // Every row counts for the mosaic, copies too: Vector covers them with the same vector.
      const list = messages.get(String(row.chat));
      if (list) list.push(Number(row.ord));
      else messages.set(String(row.chat), [Number(row.ord)]);
      if (!dialogueSeen.has(key)) {
        dialogueSeen.add(key);
        dialogueMessages++;
        dialogueBytes += size;
      }
    }
  }
  const providerOf = (id: string) => chats.get(id)?.provider ?? "";
  return {
    at: now,
    seconds: (performance.now() - started) / 1000,
    chats: chats.size,
    projects: projects.size,
    forks: { copied, shared },
    records,
    bytes,
    copies: { bytes: copyBytes, records: copyRecords },
    dialogue: { messages: dialogueMessages, bytes: dialogueBytes },
    made: entries(root.children),
    perChat: [...chats.values()].filter((chat) => chat.records),
    mosaic: [...messages].flatMap(([id, ords]) => {
      const chat = chats.get(id);
      if (!chat) return [];
      ords.sort((a, b) => a - b);
      return [{ id, title: chat.title, project: chat.project, provider: chat.provider, steps: ords.map((ord, i) => ord - (ords[i - 1] ?? 0)) }];
    }),
    reads: readsOf(db, providerOf),
  };
}
/**
 * Where the file's space goes: the database's own account of its tables, and how
 * much of the journal belongs to forks that copied their parent. A walk of the
 * whole file, a minute or more: asked for only when someone looks.
 */
export function measureDisk(db: DatabaseSync, file: string, now = Date.now()): HistoryDisk {
  const started = performance.now();
  const sizes = new Map<string, number>();
  for (const row of db.prepare("SELECT name,sum(pgsize) AS bytes FROM dbstat GROUP BY name").iterate()) sizes.set(String(row.name), Number(row.bytes));
  const take = (test: (name: string) => boolean) => {
    let sum = 0;
    for (const [name, bytes] of sizes)
      if (test(name)) {
        sum += bytes;
        sizes.delete(name);
      }
    return sum;
  };
  const copiedChats = new Set<string>();
  for (const row of db.prepare("SELECT id,data FROM conversations").iterate()) {
    const data = JSON.parse(String(row.data));
    if (data.forkOperationId && !data.base) copiedChats.add(String(row.id));
  }
  let journal = 0,
    copiedJournal = 0;
  for (const row of db.prepare("SELECT conversation_id AS chat,sum(octet_length(data)) AS bytes FROM events GROUP BY 1").iterate()) {
    journal += Number(row.bytes);
    if (copiedChats.has(String(row.chat))) copiedJournal += Number(row.bytes);
  }
  const events = take((name) => name === "events");
  const eventIndexes = take((name) => name.startsWith("events_") || name === "sqlite_sequence");
  const copiedShare = journal ? copiedJournal / journal : 0;
  const words = take((name) => name.startsWith("item_search"));
  const partsIndexes = take((name) => name === "item_parts_order" || name === "sqlite_autoindex_item_parts_1");
  const parts = take((name) => name === "item_parts");
  const itemIndexes = take((name) => name.startsWith("items_") || name === "sqlite_autoindex_items_1");
  const items = take((name) => name === "items");
  const rest = take(() => true);
  return {
    at: now,
    seconds: (performance.now() - started) / 1000,
    file: fileSize(file) + fileSize(`${file}-wal`),
    groups: [
      {
        name: "Journal",
        parts: [
          { name: "Copied by old forks", bytes: Math.round(events * copiedShare), note: `${copiedChats.size} forks that copied their parent's events` },
          { name: "Your chats", bytes: Math.round(events * (1 - copiedShare)), note: "every event as it happened" },
          { name: "Its indexes", bytes: eventIndexes, note: "to find events by chat and identity" },
        ],
      },
      { name: "Records", parts: [{ name: "Text of records", bytes: items, note: "what a chat shows" }, { name: "Their indexes", bytes: itemIndexes }] },
      { name: "Parts", parts: [{ name: "Parts of records", bytes: parts, note: "each record's output, input and diff" }, { name: "Their indexes", bytes: partsIndexes }] },
      { name: "Search by words", parts: [{ name: "Word index", bytes: words }] },
      { name: "Everything else", parts: [{ name: "Turns, diffs and more", bytes: rest }] },
    ],
  };
}
function fileSize(path: string) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
if (process.argv[1]?.endsWith("history-measure.mjs")) {
  const { database, out, what } = JSON.parse(process.argv[2]!) as { database: string; out: string; what: "contents" | "disk" };
  const db = new DatabaseSync(database, { readOnly: true });
  const result = what === "disk" ? measureDisk(db, database) : measureContents(db);
  db.close();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(`${out}.tmp`, JSON.stringify(result), { mode: 0o600 });
  renameSync(`${out}.tmp`, out);
}
