// Wire 4's one declared departure from the installed build's start (the stage 3 design,
// «Letta su entrambi i Mac»; docs/archive-compatibility.md): a chat's record may carry `outcome` and
// `seen`, its «letta» pair, counted in the transaction that makes each end durable (a turn the
// engine ends, or one the recovery closes). The installed build never wrote them. The archive
// comparisons read a chat's record without these two keys, on both sides; nothing else of any row
// may differ. The keys go by the differential's byte-exact editor (edit-at.mjs): every other byte
// of the record stays as stored (duplicate keys, number spellings, escapes, spaces, an own
// `__proto__` key).
import { editAt } from "./edit-at.mjs";

const PAIR = ["outcome", "seen"];

const isChat = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  typeof value.id === "string" && typeof value.provider === "string" && typeof value.state === "string" && "cwd" in value && "title" in value;

/**
 * A chat's record (an object, as the engine holds it) without its pair; anything else as it is (the
 * same object when nothing goes). The copy has the same prototype and every other own key, defined
 * as it was (an own `__proto__` key stays a key).
 */
export function withoutPair(value) {
  if (!isChat(value) || !PAIR.some((key) => Object.prototype.hasOwnProperty.call(value, key))) return value;
  const copy = Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value))
    if (!PAIR.includes(key)) Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(value, key));
  return copy;
}

/**
 * A stored JSON text (a `conversations.data`, or an `events.data` of a «conversation» event)
 * without the pair: the same text when it holds none; else the same bytes with the two members
 * taken out, by the byte-exact editor. Either key is the pair's: an archive may hold one alone
 * (a hostile record), which this build rewrites with both and the installed build keeps.
 */
export function pairlessJson(text) {
  if (typeof text !== "string" || !(text.includes('"outcome"') || text.includes('"seen"'))) return text;
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return text;
  }
  if (isChat(body)) return PAIR.some((key) => Object.prototype.hasOwnProperty.call(body, key)) ? editAt(text, PAIR.map((key) => [key]), []) : text;
  if (body && body.type === "conversation" && isChat(body.conversation))
    return PAIR.some((key) => Object.prototype.hasOwnProperty.call(body.conversation, key)) ? editAt(text, PAIR.map((key) => ["conversation", key]), []) : text;
  return text;
}

/**
 * A row read from a table: its `data` column without the pair. The same row when it holds none;
 * else a copy of the same prototype (node:sqlite's rows have none), so a digest reads it as the
 * installed build's row.
 */
export function pairlessRow(row) {
  if (!row || typeof row.data !== "string") return row;
  const data = pairlessJson(row.data);
  return data === row.data ? row : Object.assign(Object.create(Object.getPrototypeOf(row)), row, { data });
}

/**
 * Wire 4's statements beside the installed ones (docs/archive-compatibility.md, «Wire 4»), each by
 * its whole text (the same as packages/persistence/src/database.ts's `LAUNCH_INDEX`,
 * `LAUNCH_ELSEWHERE`, `LAUNCH_HERE`: a test compares them), the methods it runs with, and its
 * occasion (`wire4Occasions`): the launch index once per open, as the constructor's last statement;
 * one of the two reads of a launch exactly where the journal writes a chat's record whose launch is
 * its own, prepared and run once, just before that write. The statement comparisons read a trace
 * without them, on both sides, once their occasions hold; the read-site table lists them with no
 * installed line.
 */
const OWN = "json_valid(data) AND json_type(data,'$.id')='text' AND json_type(data,'$.launch.id')='text' AND json_type(data,'$.launch.chat')='text' AND json_extract(data,'$.launch.chat')=json_extract(data,'$.id') AND id=json_extract(data,'$.id')";
export const LAUNCH_INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS conversations_chat_launch ON conversations(json_extract(data,'$.launch.id')) WHERE ${OWN}`;
export const LAUNCH_ELSEWHERE_SQL = `/* cadrega:launch */ SELECT 1 FROM conversations WHERE ${OWN} AND json_extract(data,'$.launch.id')=? AND id<>? LIMIT 1`;
export const LAUNCH_HERE_SQL = `/* cadrega:launch */ SELECT 1 FROM conversations WHERE id=? AND ${OWN} AND json_extract(data,'$.launch.id')=?`;
/** The one statement that writes a chat's row (database.ts, the «conversation» event's projection). */
const CHAT_WRITE = "INSERT INTO conversations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at";
const READS = [LAUNCH_ELSEWHERE_SQL, LAUNCH_HERE_SQL];

/** One of wire 4's statements: its whole text, with a method it is run with. */
export function wire4Statement(entry) {
  if (!entry || typeof entry.sql !== "string") return false;
  if (entry.sql === LAUNCH_INDEX_SQL) return entry.method === "exec";
  return READS.includes(entry.sql) && (entry.method === "prepare" || entry.method === "get");
}

/** A chat's own launch, as the accessor reads it (contracts `launchOf`), from a stored text. */
function ownLaunch(text) {
  let c;
  try { c = JSON.parse(text); } catch { return undefined; }
  const launch = c && typeof c === "object" ? c.launch : undefined;
  return launch && typeof launch === "object" && typeof launch.id === "string" && typeof c.id === "string" && launch.chat === c.id ? launch.id : undefined;
}

/**
 * Where wire 4's statements ran in a trace of this build's start, against where they may: what does
 * not hold, empty when all does. `opens`: the archives the trace opened (one per start).
 * - The index: `opens` times, each right after `PRAGMA user_version=15` (the constructor's end).
 * - A read: prepared, run at once with a launch and a chat, then that chat's record written with
 *   that launch as its own (or the batch rolled back, when the read refused it); never elsewhere,
 *   never twice for one write.
 * - Every write of a record whose launch is its own: right after one such read.
 * Anything that resembles them but is not one of them by text and method is no declared statement.
 */
export function wire4Occasions(trace, opens = 1) {
  const wrong = [];
  const executed = (from, step) => { for (let i = from; i >= 0 && i < trace.length; i += step) if (trace[i].method !== "prepare") return i; return -1; };
  let indexes = 0;
  for (const [i, entry] of trace.entries()) {
    const sql = typeof entry.sql === "string" ? entry.sql : "";
    if (!wire4Statement(entry)) {
      if (sql.includes("cadrega:launch") || sql.includes("conversations_chat_launch")) wrong.push(`${i}: ${entry.method} of a statement that only resembles wire 4's`);
      if (entry.method === "run" && sql === CHAT_WRITE && typeof entry.args?.[1] === "string" && ownLaunch(entry.args[1]) !== undefined) {
        const before = executed(i - 1, -1);
        const read = before >= 0 ? trace[before] : undefined;
        if (!read || read.method !== "get" || !READS.includes(read.sql)) wrong.push(`${i}: a launched chat's record written without its read`);
      }
      continue;
    }
    if (sql === LAUNCH_INDEX_SQL) {
      indexes++;
      if (trace[i - 1]?.method !== "exec" || trace[i - 1]?.sql !== "PRAGMA user_version=15") wrong.push(`${i}: the index outside the open's end`);
      continue;
    }
    if (entry.method === "prepare") {
      const next = trace[i + 1];
      if (!next || next.method !== "get" || next.sql !== sql) wrong.push(`${i}: a read prepared and not run at once`);
      continue;
    }
    // A get: its launch and chat, then the write of that chat's record with that launch as its own.
    if (trace[i - 1]?.method !== "prepare" || trace[i - 1]?.sql !== sql) wrong.push(`${i}: a read run without its own preparation`);
    const [launch, chat] = sql === LAUNCH_ELSEWHERE_SQL ? entry.args : [entry.args?.[1], entry.args?.[0]];
    const after = executed(i + 1, 1);
    const write = after >= 0 ? trace[after] : undefined;
    const rolledBack = write?.method === "exec" && write.sql === "ROLLBACK";
    if (!rolledBack && !(write?.method === "run" && write.sql === CHAT_WRITE && write.args?.[0] === chat && typeof write.args?.[1] === "string" && ownLaunch(write.args[1]) === launch))
      wrong.push(`${i}: a read not followed by the write of its chat's own launch`);
  }
  if (indexes !== opens) wrong.push(`the index ran ${indexes} times for ${opens} opens`);
  return wrong;
}
