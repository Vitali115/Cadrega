// Fixed synthetic archives are compared with outcomes recorded independently on the legacy
// schema. Startup and SQL fingerprints include the report identifiers written by the current
// format. On-demand results come from the legacy reader on the resulting archive.
import { LegacyArchive } from "./fixtures/legacy-archive";
import references from "./fixtures/mixed-starts.json";
// @ts-expect-error Wire 4's declared departure, shared with the oracle's generator (plain JavaScript).
import { LAUNCH_ELSEWHERE_SQL, LAUNCH_HERE_SQL, LAUNCH_INDEX_SQL, pairlessJson, pairlessRow, wire4Occasions, wire4Statement, withoutPair } from "../../../scripts/archive-oracle/wire4.mjs";
// @ts-expect-error The byte-exact editor, shared with wire 4's mask (plain JavaScript).
import { editAt as editAtShared } from "../../../scripts/archive-oracle/edit-at.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, findSourceMap, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
// @ts-expect-error Plain JavaScript, shared with the recorder.
import { fieldMarker, mixedArchive, mixedMarker } from "../../../scripts/archive-oracle/mixed.mjs";
// @ts-expect-error Plain JavaScript seam on node:sqlite, shared by every build in this process.
import { startTrace, stopTrace, isDiagnostic, untraced } from "../../../scripts/archive-oracle/trace.mjs";
import { Engine } from "../../core/src/engine";
import { startWithStorage } from "../../core/src/startup-read";
import { Storage } from "./client";
import { Database, LAUNCH_ELSEWHERE, LAUNCH_HERE, LAUNCH_INDEX, PLAN_TABLE_PROBE_SQL } from "./database";
import { physicalLabel } from "./decode";
import { REASONS } from "./start-words";
import { DatabaseSync } from "node:sqlite";

const scratch = mkdtempSync(join(tmpdir(), "archive-differential-"));
/** The product's worker, entered after one harness module that fixes the worker thread's clock. */
async function workerBundle(root: string, name: string) {
  const clock = join(scratch, "clock.cjs"), entry = join(scratch, name + "-entry.mjs"), file = join(scratch, name + "-worker.cjs");
  writeFileSync(clock, "const { appendFileSync } = require(\"node:fs\");\nconst { workerData } = require(\"node:worker_threads\");\n// The worker's own stderr, kept beside the archive: what the product's worker writes, directly.\nif (workerData && workerData.path) { const write = process.stderr.write.bind(process.stderr); process.stderr.write = (chunk, ...rest) => { try { appendFileSync(workerData.path + \".stderr\", String(chunk)); } catch {} return write(chunk, ...rest); }; }\nDate.now = () => 1000;\nlet minted = 0;\n// Every identity it mints is listed beside the archive: only those are renamed in a comparison.\nconst mint = () => { const id = \"00000000-0000-4000-9000-\" + String(++minted).padStart(12, \"0\"); if (workerData && workerData.path) { try { appendFileSync(workerData.path + \".minted\", id + \"\\n\"); } catch {} } return id; };\nrequire(\"node:crypto\").randomUUID = mint;\nglobalThis.crypto.randomUUID = mint;\n");
  // The statement trace seam in the worker too, writing the worker's trace beside the archive.
  const seam = join(scratch, "trace-entry.mjs");
  writeFileSync(seam, `import { workerData } from "node:worker_threads";\nimport { traceTo } from ${JSON.stringify(join(process.cwd(), "scripts/archive-oracle/trace.mjs"))};\nif (workerData && workerData.path) traceTo(workerData.path + ".trace");\n`);
  writeFileSync(entry, `import ${JSON.stringify(clock)};\nimport ${JSON.stringify(seam)};\nimport ${JSON.stringify(join(root, "packages/persistence/src/worker.ts"))};\n`);
  await build({ entryPoints: [entry], outfile: file, bundle: true, platform: "node", format: "cjs", logLevel: "silent",
    alias: { "@cadrega/contracts": join(root, "packages/contracts/src/index.ts") }, nodePaths: [join(process.cwd(), "node_modules")] });
  return file;
}
let currentWorker: string;

beforeAll(async () => {
  process.env.CADREGA_JOURNAL_FOLD = "0";
  currentWorker = await workerBundle(process.cwd(), "current");
}, 120_000);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A typed, lossless text form: every string is tagged, so no stored string can be mistaken for an
 * encoded value; undefined, negative zero, non-finite numbers, BigInts, BLOBs, Maps and Sets stay
 * distinct, and objects keep their key order. */
function typed(v: unknown): unknown {
  if (v === undefined) return { u: 1 };
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "string") return "s" + v;
  if (typeof v === "number") return Number.isFinite(v) && !Object.is(v, -0) ? v : { n: Object.is(v, -0) ? "-0" : String(v) };
  if (typeof v === "bigint") return { b: String(v) };
  if (v instanceof Uint8Array) return { x: Buffer.from(v).toString("hex") };
  if (v instanceof Map) return { m: [...v].map(typed) };
  if (v instanceof Set) return { t: [...v].map(typed) };
  if (Array.isArray(v)) return v.map(typed);
  if (typeof v === "object") return { o: Object.entries(v).map(([k, x]) => [k, typed(x)]) };
  return { f: typeof v };
}
const json = (value: unknown) => JSON.stringify(typed(value));
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/** Identities a run minted (events, runs, activations: in-process `00000000-0000-4000-8000-…`,
 * in a worker `…-9000-…`) renamed by first appearance. Only an identity the harness minted
 * (`minted`) is renamed: stored text shaped like one, in any namespace, stays as it is. */
function canonical(texts: string[]) {
  const names = new Map<string, string>();
  return texts.map(text => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => {
    if (!minted.has(id)) return id;
    if (!names.has(id)) names.set(id, "minted#" + names.size);
    return names.get(id)!;
  }));
}
/** Every identity the harness minted: in process (`mint`), in a worker (its `.minted` file). */
const minted = new Set<string>();
function durable(sql: import("node:sqlite").DatabaseSync) {
  const tables: Record<string, unknown[]> = {};
  for (const t of sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'item_search%' ORDER BY name").all()) {
    const read = sql.prepare(`SELECT * FROM "${String(t.name)}" ORDER BY rowid`);
    read.setReadBigInts(true);
    // Wire 4's declared departure (scripts/archive-oracle/wire4.mjs): a chat's record without its pair.
    tables[String(t.name)] = read.all().map(pairlessRow);
  }
  return tables;
}

/** Fingerprint the archive handed back to a legacy reader. Include schema version,
 * schema definitions and raw application rows, including fields masked for startup parity. */
function downgradeImage(path: string) {
  const sql = new DatabaseSync(path, { readOnly: true });
  try {
    const schema = sql.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all();
    const tables = schema.filter(row => row.type === "table" && !String(row.name).startsWith("item_search"));
    const image: unknown[] = [sql.prepare("PRAGMA user_version").get(), schema];
    for (const { name } of tables) {
      const rows = sql.prepare(`SELECT * FROM "${String(name).replaceAll('"', '""')}" ORDER BY rowid`);
      rows.setReadBigInts(true);
      image.push([name, rows.all()]);
    }
    return hash(canonical([json(image)])[0]!);
  } finally { sql.close(); }
}

/** C's admitted paths removed from a conversation: orchestra.live.order, orchestra.pending.order, scores[].order. */
function admittedOff(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const c = structuredClone(value) as { orchestra?: Record<string, unknown>; scores?: unknown };
  if (c.orchestra && typeof c.orchestra === "object")
    for (const entry of ["live", "pending"]) {
      const held = c.orchestra[entry];
      if (held && typeof held === "object" && !Array.isArray(held)) delete (held as Record<string, unknown>).order;
    }
  if (Array.isArray(c.scores)) for (const score of c.scores) if (score && typeof score === "object") delete (score as Record<string, unknown>).order;
  return c;
}
/** Where the start stores why something did not go on (a score task skipped, a fork's chat not
 * copied): closed words in D by decision (P1), the error's own message in the base and installed.
 * A comparison masks the string there only where the start changed it (its place held another value
 * in the source, or none): those places must be the same in both builds, D's words are checked
 * apart, and a reason the archive held before the start is compared as stored. The places:
 * `scores[].tasks[].error`, `orchestraForked.chats[].error`. */
/** A conversation's reasons with their place (a score's task, a fork's chat) and their path. */
function reasonsAt(c: any): { place: string; path: (string | number)[]; value: unknown }[] {
  const out: { place: string; path: (string | number)[]; value: unknown }[] = [];
  if (!c || typeof c !== "object") return out;
  if (Array.isArray(c.scores)) c.scores.forEach((score: any, i: number) => {
    if (score && typeof score === "object" && Array.isArray(score.tasks)) score.tasks.forEach((task: any, j: number) => {
      if (task && typeof task === "object" && "error" in task) out.push({ place: "score\u0000" + JSON.stringify(score.id) + "\u0000" + JSON.stringify(task.id), path: ["scores", i, "tasks", j, "error"], value: task.error });
    });
  });
  if (c.orchestraForked && typeof c.orchestraForked === "object" && Array.isArray(c.orchestraForked.chats)) c.orchestraForked.chats.forEach((chat: any, i: number) => {
    if (chat && typeof chat === "object" && "error" in chat) out.push({ place: "forked\u0000" + JSON.stringify(chat.id), path: ["orchestraForked", "chats", i, "error"], value: chat.error });
  });
  return out;
}
/** A recovered approval by its value: the question and how it is recovered, and its checkpoint. */
const approvalsOf = (engine: any) => [...(engine.approvals ?? new Map())].map(([id, entry]: [string, any]) => [id, entry?.data, entry?.checkpoint]);
/** The source's reasons, by conversation id and place. */
type Places = Map<string, Map<string, unknown>>;
function reasonPlaces(tables: Record<string, unknown[]>): Places {
  const places: Places = new Map();
  for (const row of tables.conversations ?? []) {
    let c: any;
    try { c = JSON.parse(String((row as { data?: unknown }).data)); } catch { continue; }
    if (!c || typeof c !== "object") continue;
    const of = places.get(JSON.stringify(c.id)) ?? new Map<string, unknown>();
    for (const r of reasonsAt(c)) of.set(r.place, r.value);
    places.set(JSON.stringify(c.id), of);
  }
  return places;
}
/** The paths of the reasons the start produced in a conversation (strings whose place held another
 * value in the source, or none). Without the source's places, none. */
function producedPaths(c: any, places?: Places): (string | number)[][] {
  if (!places || !c || typeof c !== "object") return [];
  const before = places.get(JSON.stringify(c.id));
  return reasonsAt(c).filter(r => typeof r.value === "string" && (!before?.has(r.place) || before.get(r.place) !== r.value)).map(r => r.path);
}
const RANK_PATHS = [["orchestra", "live", "order"], ["orchestra", "pending", "order"], ["scores", "*", "order"]];
/** C5: a resumed turn's start time, admitted only where the archive has its trigger. */
const START_PATHS = [["orchestra", "live", "startedAt"]];
/** The same masking on a structured conversation (the recovered state). */
function reasonsMasked(value: unknown, places?: Places): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const c = structuredClone(value) as Record<string, any>;
  for (const path of producedPaths(c, places)) {
    let at: any = c;
    for (const step of path.slice(0, -1)) at = at?.[step];
    if (at && typeof at === "object") at[path.at(-1)!] = "‹reason›";
  }
  return c;
}
/** The byte-exact editor (scripts/archive-oracle/edit-at.mjs): members at `remove` taken out, strings at `mask` replaced, every other byte as stored. */
const editAt = editAtShared as (text: string, remove: (string | number)[][], mask: (string | number)[][]) => string;
/** The durable rows with C's rank paths removed (`ranks`; with `started`, C5's too) and the reasons
 * the start produced masked (given the source's `places`), by exact bytes. */
function withoutAdmitted(tables: Record<string, unknown[]>, ranks = true, started = false, places?: Places) {
  const removed = [...(ranks ? RANK_PATHS : []), ...(started ? START_PATHS : [])];
  const edit = (text: unknown, prefix: string[]) => {
    if (typeof text !== "string") return text;
    let mask: (string | number)[][] = [];
    try { const v = JSON.parse(text); mask = producedPaths(prefix.length ? v?.conversation : v, places).map(p => [...prefix, ...p]); } catch { /* not JSON: nothing to mask */ }
    return editAt(text, removed.map(p => [...prefix, ...p]), mask);
  };
  // A journal or ingress event carries a conversation's snapshot only as `conversation` of its own type.
  const snapshot = (row: any) => { try { const e = JSON.parse(String(row.data)); return !!e && e.type === "conversation"; } catch { return false; } };
  return {
    ...tables,
    conversations: (tables.conversations ?? []).map((row: any) => ({ ...row, data: edit(row.data, []) })),
    events: (tables.events ?? []).map((row: any) => snapshot(row) ? { ...row, data: edit(row.data, ["conversation"]) } : row),
    event_ingress: (tables.event_ingress ?? []).map((row: any) => snapshot(row) ? { ...row, data: edit(row.data, ["conversation"]) } : row),
  };
}

/**
 * E, the cards of the messages between chats (docs/timeline.md, «Carte», 30 Nov 2026), which the
 * base never writes: a row the start writes with a card carries `botMessage`'s optional `kind`,
 * `cut`, `rest`, `joined` and `call` (a started chat's turn opened with the words it waited with, an
 * answer told to its starter), and a delegation row (an agent row standing for a started chat, as a
 * score task's start writes it) carries the whole sent message, `botMessage` with direction "out".
 * Taken out by path only (a journal's or an ingress's `item.start`, an item's detail, the same in a
 * statement's arguments), every other byte as stored: anything else still shows.
 */
const CARD_FIELDS = ["kind", "cut", "rest", "joined", "call"];
/** E's paths in one JSON text, `prefix` leading to the item (["item"] in an event, [] in a detail). */
function cardPaths(text: string, prefix: string[]): (string | number)[][] {
  if (!text.includes('"botMessage"')) return [];
  let at: any;
  try { const v = JSON.parse(text); at = prefix.length ? v?.[prefix[0]!] : v; } catch { return []; }
  if (!at || typeof at !== "object" || !at.botMessage || typeof at.botMessage !== "object") return [];
  if (at.activity?.kind === "agent" && at.botMessage.direction === "out") return [[...prefix, "botMessage"]];
  return CARD_FIELDS.map(f => [...prefix, "botMessage", f]);
}
/** E in a statement's argument: an event (`item.start`) or an item's detail. */
const cardArg = (text: string) => { try { const v = JSON.parse(text); return v?.type === "item.start" ? cardPaths(text, ["item"]) : cardPaths(text, []); } catch { return []; } };
function withoutCards(tables: Record<string, unknown[]>) {
  let count = 0;
  const edit = (text: unknown, prefix: string[]) => {
    if (typeof text !== "string") return text;
    const paths = cardPaths(text, prefix);
    if (!paths.length) return text;
    const out = editAt(text, paths, []);
    if (out !== text) count++;
    return out;
  };
  const started = (row: any) => { try { return JSON.parse(String(row.data))?.type === "item.start"; } catch { return false; } };
  const cut = {
    ...tables,
    events: (tables.events ?? []).map((row: any) => started(row) ? { ...row, data: edit(row.data, ["item"]) } : row),
    event_ingress: (tables.event_ingress ?? []).map((row: any) => started(row) ? { ...row, data: edit(row.data, ["item"]) } : row),
    items: (tables.items ?? []).map((row: any) => ({ ...row, detail: edit(row.detail, []) })),
  };
  return { tables: cut, count };
}

// Never reused across starts: a later start on the same file must not mint an earlier identity.
let uuid = 0;
const mint = () => { const id = `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`; minted.add(id); return id; };
/** The identities a worker run minted, read from beside its archive. */
function mintedBy(path: string) {
  if (existsSync(path + ".minted")) for (const id of readFileSync(path + ".minted", "utf8").split("\n")) if (id) minted.add(id);
}
// node:crypto as the bundles require it; its ESM namespace is synced after each change.
const nodeCrypto = createRequire(import.meta.url)("node:crypto") as typeof import("node:crypto");
type Entry = { sql: string; options: Record<string, unknown>; method: string; args: unknown[]; steps?: number; done?: boolean; failed?: string; stack?: string };
type Outcome = { cards: number; folded?: string; removed: number; places: Places; labels: Set<string>; warnings: number; trace: Entry[]; path: string; status: string; phase: string; recovered?: string; after: string; diagnosis?: unknown; said: string; refusals: string[]; shown: string; produced: { words: string[]; all: string[] } };
/**
 * The reasons a start leaves in durable rows: `words`, where a score task or a fork's chat did not
 * go on (P1's paths); `all`, those and a report's reason and a fork operation's error. Only what
 * the start produced: a value is counted where its place (the conversation's own id, the score's
 * and the task's, the fork's chat, the operation) held another value, or nothing, in the source.
 */
function producedReasons(before: Record<string, unknown[]>, after: Record<string, unknown[]>) {
  const parse = (text: unknown) => { try { return JSON.parse(String(text)); } catch { return undefined; } };
  const read = (tables: Record<string, unknown[]>) => {
    const words = new Map<string, string>(), other = new Map<string, string>();
    for (const row of tables.conversations ?? []) {
      const c = parse((row as { data?: unknown }).data);
      if (!c || typeof c !== "object") continue;
      const id = JSON.stringify(c.id);
      for (const score of Array.isArray(c.scores) ? c.scores : []) for (const task of Array.isArray(score?.tasks) ? score.tasks : [])
        if (typeof task?.error === "string") words.set(json([id, "score", score.id, task.id]), task.error);
      for (const chat of Array.isArray(c.orchestraForked?.chats) ? c.orchestraForked.chats : [])
        if (typeof chat?.error === "string") words.set(json([id, "forked", chat.id]), chat.error);
      if (typeof c.orchestra?.report?.reason === "string") other.set(json([id, "report"]), c.orchestra.report.reason);
    }
    for (const row of tables.fork_operations ?? []) {
      const op = parse((row as { data?: unknown }).data);
      if (typeof op?.error === "string") other.set(json(["fork", (row as { id?: unknown }).id]), op.error);
    }
    return { words, other };
  };
  const changed = (now: Map<string, string>, was: Map<string, string>) => [...now].filter(([place, value]) => was.get(place) !== value).map(([, value]) => value);
  const was = read(before), now = read(after);
  const words = changed(now.words, was.words);
  return { words, all: [...words, ...changed(now.other, was.other)] };
}
const WORKER_METHODS: Record<string, string> = { append: "ingest" };
async function start(source: string, folder: string, stacks = false): Promise<Outcome> {
  const path = join(folder, randomUUID() + ".sqlite");
  copyFileSync(source, path);
  const original = new DatabaseSync(source, { readOnly: true });
  const before = durable(original);
  const places = reasonPlaces(before);
  const labels = physicalLabels(before);
  original.close();
  startTrace(stacks);
  const db = new Database(path) as any;
  let phase = "ingress", status = "completed", diagnosis: unknown, last: { method: string; error: unknown } | undefined;
  const said: string[] = [];
  const spies = [
    vi.spyOn(crypto, "randomUUID").mockImplementation(mint),
    vi.spyOn(nodeCrypto, "randomUUID").mockImplementation(mint),
    vi.spyOn(Date, "now").mockReturnValue(1_000),
    ...(["warn", "error", "log", "info"] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { said.push(args.map(a => a instanceof Error ? a.message + String(a.cause ?? "") : typeof a === "string" ? a : json(a)).join(" ")); })),
  ];
  syncBuiltinESMExports();
  const seen = new Set<string>();
  const storage = new Proxy({}, { get(_t, name) {
    if (typeof name !== "string") return undefined;
    const target = WORKER_METHODS[name] ?? name;
    if (typeof db[target] !== "function") return undefined;
    return async (...args: unknown[]) => {
      try {
        if (name === "inventoryPage") {
          const token = json(args[0]);
          if (seen.has(token)) { status = "repeated page"; throw new Error("repeated inventory page"); }
          seen.add(token);
        }
        return db[target](...args);
      } catch (error) { last = { method: name, error }; throw error; }
    };
  } });
  let engine: any, recovered: string | undefined, state: unknown;
  try {
    db.replayIngress(false);
    phase = "recovery";
    db.recover();
    phase = "engine";
    // A provider that starts and waits: a drained inbox or a resumed chat opens a live turn.
    const pause = async ({ signal }: { signal: AbortSignal }) => {
      if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
    };
    // The product always supplies the Bot roots; here they lead nowhere, so nothing is moved.
    engine = new Engine(storage as never, { demo: pause } as never, { defaultCwd: "/fixture", history: () => ({ instruction: "", env: {}, revoke() {} }), botsRoot: join(folder, "no-bots"), legacyBotsRoot: join(folder, "no-legacy-bots") } as never);
    await engine.init();
    state = [[...engine.conversations].map(([id, c]) => [id, withoutPair(c)]), [...engine.lastTurns], approvalsOf(engine), engine.outbox.list()];
  } catch (error: any) {
    if (status !== "repeated page") status = "threw";
    if (last && last.error === error) phase = last.method;
    diagnosis = error?.details ?? error?.cause?.details;
  }
  // How the connection was opened (`connect`) is recorded where node:sqlite is reached through
  // require: the installed and base bundles, every real worker. D in process is loaded by vitest,
  // whose module interop keeps node:sqlite's original class, so its opens are not seen here: the
  // in-process traces leave them out alike, and the real-worker runs check D's (below), beside the
  // source rule of start-words.test.ts.
  const trace = (stopTrace() as Entry[]).filter(entry => entry.method !== "connect");
  const warnings = engine?.startupWarnings?.size ?? 0;
  // What the start keeps and shows as a reason: the refusals of admissions, and the notes the
  // queue shows for every chat still waiting (`queueNote`, as orchestra_list reads it).
  // A note may name other chats by their own title or key, quoted: the person's content shown as
  // what it is (docs/archive-compatibility.md, "Closed words"); those names are taken out first.
  const refusals: string[] = [], notes: string[] = [];
  const orchestra = engine?.orchestra;
  if (orchestra) {
    for (const reason of orchestra.refusals?.values?.() ?? []) refusals.push(String(reason));
    const names = new Set<string>();
    for (const c of engine.conversations?.values?.() ?? []) {
      if (typeof c?.title === "string") names.add(c.title);
      if (typeof c?.orchestra?.key === "string") names.add(c.orchestra.key);
    }
    const unnamed = (text: string) => [...names].sort((x, y) => y.length - x.length).reduce((t, name) => t.split(`"${name}"`).join('"‹name›"'), text);
    for (const c of engine.conversations?.values?.() ?? [])
      if (c?.orchestra?.pending) try { const note = orchestra.queueNote(c)?.note; if (typeof note === "string") notes.push(unnamed(note)); } catch { /* not in this build */ }
  }
  said.push(...[...(engine?.startupWarnings?.values?.() ?? [])].map(String));
  try { await engine?.close(); } catch { /* The latched start failure, already recorded. */ }
  // E: the cards' optional fields out, by path (`withoutCards`); how many D wrote is counted.
  const { tables, count: cards } = withoutCards(durable(db.db));
  const produced = producedReasons(before, tables);
  // P1's reasons are masked in every comparison (their presence stays): D's words are checked apart.
  const masked = state === undefined ? null : (state as unknown[][]).map((part, i) => i === 0 ? (part as [string, unknown][]).map(([id, c]) => [id, reasonsMasked(c, places)]) : part);
  const [rows, held] = canonical([json(withoutAdmitted(tables, false, false, places)), json(masked)]);
  const after = hash(rows!);
  if (state !== undefined) recovered = hash(held!);
  // Journal folding, as the worker runs it some seconds after the start (worker.ts `fold`): on a
  // start that completes, the whole journal, then every table again.
  let folded: string | undefined, removed = 0;
  if (status === "completed") {
    let rounds = 0, failures = 0;
    for (; rounds < 10_000; rounds++) {
      try { const step = db.foldJournal(1e9, 1000); removed += step.removed; if (!step.more) break; }
      catch { failures++; /* a turn it cannot fold stays as it was, and the next one is folded */ }
    }
    const [foldedRows] = canonical([json(withoutAdmitted(withoutCards(durable(db.db)).tables, false, false, places))]);
    folded = hash(foldedRows! + ":" + failures);
  }
  db.close();
  for (const spy of spies) spy.mockRestore();
  syncBuiltinESMExports();
  return { warnings, trace, path, status, phase, recovered, after, folded, removed, places, labels, diagnosis, said: said.join("\n"), refusals, shown: notes.join("\n"), produced, cards };

}

/**
 * A fixed battery of on-demand reads, on one build, against a copy of an archive a start has left:
 * the chat list and a chat by id; timeline pages backward and forward across page boundaries (two
 * records a page), a page in the root lane and one of whole runs; the history's turns, stats, a
 * search, an item and a part; a chat's turns through its fork chain, with and without a cursor; its
 * chapters, media, visuals, attached chats and history scope; a fork point at its last turn (the
 * generator gives a chat a checkpointed turn); its workspace diff; the workspace branches; the usage
 * attribution; a fork's history; an outbox entry and the questions. Each read's result, or, where it
 * fails, that it failed and the table its failure names (none if unnamed). Bounded: at most five
 * conversations, five pages each way.
 */
function battery(file: string, folder: string): unknown[][] {
  const copy = join(folder, randomUUID() + "-battery.sqlite");
  copyFileSync(file, copy);
  const clock = vi.spyOn(Date, "now").mockReturnValue(2_000);
  const out: unknown[][] = [];
  const db = new Database(copy) as any;
  try {
    const read = (label: string, work: () => unknown) => {
      try { out.push([label, json(work())]); }
      catch (error) { out.push([label, "threw", typeof (error as { table?: unknown })?.table === "string" ? (error as { table: string }).table : null]); }
    };
    const ids = (sql: string) => untraced(() => db.db.prepare(sql).all()).map((row: { id: unknown }) => row.id);
    const chats = [
      ...ids("SELECT conversation_id AS id FROM items GROUP BY conversation_id ORDER BY count(*) DESC, conversation_id LIMIT 3"),
      ...ids("SELECT conversation_id AS id FROM turns GROUP BY conversation_id ORDER BY conversation_id LIMIT 1"),
      ...ids("SELECT id FROM conversations WHERE id LIKE 'zzzz-fork-source-%' LIMIT 1"),
    ].filter((id: unknown, i: number, all: unknown[]) => typeof id === "string" && all.indexOf(id) === i) as string[];
    read("list", () => db.list());
    read("workspace branches", () => db.workspaceBranches());
    read("usage attribution", () => db.usageAttribution());
    for (const id of chats) {
      read("conversation", () => db.conversation(id));
      let before: number | null = Number.MAX_SAFE_INTEGER;
      let item: string | undefined;
      for (let n = 0; n < 5 && before !== null; n++) {
        let page: { before: number | null; items?: { id: string }[] } | undefined;
        read(`page back ${n}`, () => (page = db.page(id, before, 2)));
        item ??= page?.items?.[0]?.id;
        before = page ? page.before : null;
      }
      let after: number | null | undefined = 0;
      for (let n = 0; n < 5 && after !== null && after !== undefined; n++) {
        let page: { after?: number | null } | undefined;
        read(`page forward ${n}`, () => (page = db.page(id, Number.MAX_SAFE_INTEGER, 2, after!)));
        after = page ? page.after : null;
      }
      read("page in the root lane", () => db.page(id, Number.MAX_SAFE_INTEGER, 2, undefined, "root"));
      read("page of whole runs", () => db.page(id, Number.MAX_SAFE_INTEGER, 2, undefined, undefined, true));
      // Only the five additive history columns postdate the recorded reader.
      // Check them outside read(), which deliberately catches archive failures.
      let contents: Record<string, unknown>[] = [];
      read("history turns", () => {
        contents = db.history(id, "turns", "", "", 0, 5);
        return contents.map(({ ordinal, startSeq, endSeq, askId, answerId, ...legacy }) => legacy);
      });
      for (const { ordinal, startSeq, endSeq, askId, answerId } of contents) {
        expect(Number.isInteger(ordinal)).toBe(true);
        if (startSeq !== undefined) expect(Number.isInteger(startSeq)).toBe(true);
        if (endSeq != null) expect(Number.isInteger(endSeq)).toBe(true);
        if (askId !== undefined) expect(typeof askId).toBe("string");
        if (answerId !== undefined) expect(typeof answerId).toBe("string");
      }
      read("history stats", () => db.history(id, "stats"));
      read("history search", () => db.history(id, "search", "zz", "", 0, 5));
      if (item) {
        read("history item", () => db.history(id, "show", "", item, 0, 5));
        read("history part", () => db.history(id, "show", "", item, 0, 5, 0, undefined, "input"));
      }
      let turns: { id: string; runId: string; startSeq?: number }[] = [];
      read("turns", () => (turns = db.turns(id)));
      if (turns.length > 1) read("turns before a cursor", () => db.turns(id, turns.at(-1)!.startSeq ?? Number.MAX_SAFE_INTEGER, 1));
      read("chapters", () => db.chapters(id));
      read("media", () => db.media(id));
      read("visuals", () => db.visuals([id]));
      read("attached chats", () => db.attachedChats(id));
      read("history scope", () => db.historyScope(id));
      if (turns.length) {
        read("fork point", () => db.forkPoint(id, turns.at(-1)!.id, "chat"));
        read("workspace diff", () => db.workspaceDiff(id, turns.at(-1)!.runId));
      }
    }
    const op = ids("SELECT id FROM fork_operations ORDER BY rowid LIMIT 1")[0];
    if (typeof op === "string") {
      let found: unknown;
      read("fork operation", () => (found = db.forkOperation(op)));
      if (found) read("fork history", () => db.forkHistory(found, Infinity, true));
    }
    let outbox: { id: string }[] = [];
    read("outbox", () => (outbox = db.outbox()));
    if (outbox[0]) read("outbox entry", () => db.outbox(outbox[0]!.id));
    read("questions", () => db.questions());
  } finally {
    db.close();
    clock.mockRestore();
  }
  return out;
}
/** A real start: the product's Storage client and SQLite worker, the Engine, for D the notice the
 * window would show. The 60 s request deadline is not a parameter of the client: a reply the core
 * cannot deserialize (`messageerror`) is the outcome itself, and the worker is stopped. */
type WorkerOutcome = { status: string; recovered?: string; after: string; said: string; diagnosis?: unknown; trace: Entry[]; warnings: number };
/** The worker's statement trace, from its lines beside the archive (a later line for the same entry replaces it). */
function workerTrace(path: string): Entry[] {
  if (!existsSync(path + ".trace")) return [];
  const entries: Entry[] = [];
  const untyped = (_key: string, value: unknown) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1
    ? ("b" in value ? BigInt((value as { b: string }).b) : "x" in value ? Uint8Array.from(Buffer.from((value as { x: string }).x, "hex")) : value) : value;
  for (const line of readFileSync(path + ".trace", "utf8").split("\n")) {
    if (!line) continue;
    try { const [at, entry] = JSON.parse(line, untyped) as [number, Entry]; entries[at] = entry; } catch { /* a line cut by the worker's end */ }
  }
  return entries.filter(Boolean);
}
async function workerStart(source: string, folder: string): Promise<WorkerOutcome> {
  const path = join(folder, randomUUID() + ".sqlite");
  copyFileSync(source, path);
  const said: string[] = [];
  const spies = [
    vi.spyOn(Date, "now").mockReturnValue(1_000),
    vi.spyOn(crypto, "randomUUID").mockImplementation(mint),
    vi.spyOn(nodeCrypto, "randomUUID").mockImplementation(mint),
    ...(["warn", "error", "log", "info"] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      said.push(args.map(a => a instanceof Error ? a.message + " " + String((a.cause as Error | undefined)?.message ?? "") : typeof a === "string" ? a : json(a)).join(" "));
    })),
  ];
  syncBuiltinESMExports();
  const storage = new Storage(path, currentWorker);
  const worker = (storage as unknown as { worker: import("node:worker_threads").Worker }).worker;
  let transport = false, repeated = false;
  worker.once("messageerror", () => { transport = true; void worker.terminate(); });
  const page = storage.inventoryPage.bind(storage), seen = new Set<string>();
  (storage as unknown as Record<string, unknown>).inventoryPage = (...args: unknown[]) => {
    const token = json(args[0]);
    if (seen.has(token)) { repeated = true; void worker.terminate(); return Promise.reject(new Error("repeated inventory page")); }
    seen.add(token);
    return (page as (...a: unknown[]) => Promise<unknown>)(...args);
  };
  const pause = async ({ signal }: { signal: AbortSignal }) => {
    if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
  };
  const engine = new Engine(storage as never, { demo: pause } as never, { defaultCwd: "/fixture", history: () => ({ instruction: "", env: {}, revoke() {} }), botsRoot: join(folder, "no-bots"), legacyBotsRoot: join(folder, "no-legacy-bots") } as never) as any;
  let status = "completed", state: unknown, failure: any;
  try {
    await startWithStorage(engine, storage, path);
    if (engine.storageFailure) throw engine.storageFailure;
    state = [[...engine.conversations].map(([id, c]) => [id, withoutPair(c)]), [...engine.lastTurns], approvalsOf(engine), engine.outbox.list()];
  } catch (error) {
    failure = error;
    status = transport ? "messageerror" : repeated ? "repeated page" : "threw";
  }
  try { await engine.close(); } catch { /* The latched failure. */ }
  try { await storage.close(); } catch { /* The same latched failure. */ }
  for (const spy of spies) spy.mockRestore();
  syncBuiltinESMExports();
  const sql = new DatabaseSync(path, { readOnly: true });
  const tables = durable(sql);
  mintedBy(path);
  const original = new DatabaseSync(source, { readOnly: true });
  const places = reasonPlaces(durable(original));
  original.close();
  const masked = state === undefined ? null : (state as unknown[][]).map((part, i) => i === 0 ? (part as [string, unknown][]).map(([id, c]) => [id, reasonsMasked(c, places)]) : part);
  const [rows, held] = canonical([json(withoutAdmitted(tables, false, false, places)), json(masked)]);
  sql.close();
  const stderr = existsSync(path + ".stderr") ? readFileSync(path + ".stderr", "utf8") : "";
  const text = [said.join("\n"), stderr, failure?.message, failure?.cause?.message, ...(engine.startupWarnings ?? [])].join("\n");
  return { status, after: hash(rows!), ...(state !== undefined ? { recovered: hash(held!) } : {}), said: text, diagnosis: failure?.cause?.details ?? failure?.details, trace: workerTrace(path), warnings: engine.startupWarnings?.size ?? 0 };
}
/** Turns that open during the start (a drained inbox, a pending admission, a score's task that
 * starts: Orchestra moves scores on without waiting) keep running beside it:
 * whether one has failed before Orchestra's start looks at it, and what it has written when the
 * Engine's close aborts it, depend on timing, through a worker as in process, in either build.
 * There the real starts are compared by outcome; elsewhere also by recovered state, row by row. */
const CONCURRENT = ["persisted inbox on a started chat", "pending Orchestra admission", "score tasks at the start"];
let concurrent = false;
const onWorker = ({ status, recovered, after }: { status: string; recovered?: string; after: string }) =>
  concurrent ? { status } : { status, recovered, after };

/** The checker's verdict on the untouched source, by the contract of docs/archive-compatibility.md. */
function checkerAgrees(source: string, start: Outcome, where: string) {
  const result = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--demo=1", source], { encoding: "utf8", timeout: 120_000 });
  expect(result.stdout + result.stderr, where).not.toContain(mixedMarker);
  expect(result.stdout + result.stderr, where).not.toContain(fieldMarker);
  expect([0, 1], where + " " + result.stderr).toContain(result.status);
  const records = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  // Independently of SQLite (whose JSON1 cannot read past its nesting limit): every conversation
  // whose decoded payload id is not its physical key must be diagnosed as a conflicting address.
  const archive = new DatabaseSync(source, { readOnly: true });
  try {
    const rows = archive.prepare("SELECT id,data FROM conversations");
    rows.setReadBigInts(true);
    for (const row of rows.iterate()) {
      let value: unknown;
      try { value = JSON.parse(String(row.data)); } catch { continue; }
      if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "id")) continue;
      const id = (value as { id: unknown }).id, key = typeof row.id === "bigint" && row.id <= BigInt(Number.MAX_SAFE_INTEGER) && row.id >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(row.id) : row.id;
      if (id === undefined || id === key) continue;
      expect(records, "copied address diagnosed: " + where).toContainEqual(expect.objectContaining({ kind: "diagnosis", table: "conversations", key: physicalLabel("conversations", row.id), field: "id" }));
    }
  } finally { archive.close(); }
  const stops = records.some(r => r.effect === "stops the start");
  for (const r of records) {
    if (r.kind !== "diagnosis" && r.kind !== "lint") continue;
    expect(r.start, where + json(r)).toBe(stops ? "stops" : "completes");
    const said = String(r.effect);
    expect(said === "stops the start" || said.startsWith(stops ? "the start stops at another row; independently, " : "the start completes, but "), where + json(r)).toBe(true);
  }
  expect(stops, "the start throws exactly when a record says it stops: " + where).toBe(start.status === "threw");
  expect(result.status, "exit 0 exactly when nothing rejects: " + where).toBe(records.some(r => r.kind === "diagnosis") ? 1 : 0);
  return records;
}

/** The one statement that writes a chat's row (wire4.mjs reads its occasions around it). */
const CHAT_WRITE = "INSERT INTO conversations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at";
/** The inventory paging statements: the one place D's statements may differ (departure B). */
const paging = (entry: Entry) => /LIMIT 256 OFFSET \?|AS position,|^SELECT typeof\(id\) AS kind|FROM conversations c (WHERE c\.id > \? )?ORDER BY c\.id LIMIT 256/.test(entry.sql);
/** P1's reason strings in a written value (a conversation, or a journal event carrying one), masked as in the rows. */
/** The reasons a start produced, masked in a written value as in the rows: a conversation, or a
 * journal event carrying one. */
function producedArgs(arg: string, places?: Places): (string | number)[][] {
  try { const v = JSON.parse(arg); return [...producedPaths(v, places), ...producedPaths(v?.conversation, places).map(p => ["conversation", ...p])]; }
  catch { return []; }
}
/** The read-only startup check for mixed-plan tables (never creates DDL on legacy archives). */
const planProbeStatement = (entry: Entry) =>
  entry.sql === PLAN_TABLE_PROBE_SQL && (entry.method === "prepare" || entry.method === "get");
/** A trace as compared: every prepare and call with its options and bound values, how far each
 * cursor was taken, each failure boundary; SQL functions registered on the connection apart. */
const statementText = (trace: Entry[], places?: Places) => canonical(trace.filter(entry => !paging(entry) && !wire4Statement(entry) && !planProbeStatement(entry) && entry.method !== "function").map(entry =>
  json([entry.method, entry.options, entry.sql.replace(/\s+/g, " ").trim(), entry.args.map(arg => typeof arg === "string" ? ((text: string) => editAt(text, cardArg(text), producedArgs(text, places)))(pairlessJson(arg)) : arg),
    ...(entry.method === "iterate" ? [entry.steps, entry.done] : []), ...(entry.failed ? [entry.failed] : [])])));
/** Every physical row of the source by its label, as an address may name it. */
const KEYS: Record<string, string> = { conversations: "id", turns: "id", outbox: "id", pending_questions: "id", session_bindings: "id", fork_operations: "id", workspace_diffs: "run_id", event_ingress: "sequence", events: "seq" };
function physicalLabels(tables: Record<string, unknown[]>) {
  const labels = new Set<string>();
  for (const [table, column] of Object.entries(KEYS))
    for (const row of tables[table] ?? []) labels.add(table + "\u0000" + physicalLabel(table, (row as Record<string, unknown>)[column]));
  return labels;
}
/** Closed words by their structure, in the harness's own terms (not the product's): one reason of
 * the list, each parameter from its set, and at most one address naming a row the source holds.
 * Nothing open-ended: no tail of any text is accepted. */
const SETS: Record<string, string> = { provider: "(?:codex|claude|grok|meta|antigravity|opencode|mistral|demo|an unknown provider)", count: "(?:-?\\d+|\\?)", code: "[A-Z][A-Za-z0-9_]{1,40}", operation: "[a-z][A-Za-z]{1,40}" };
const SHAPES = REASONS.map(reason => new RegExp("^" + reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{(provider|count|code|operation)\\\}/g, (_, name: string) => SETS[name]!) + "$"));
function closedWords(text: string, labels: Set<string>): boolean {
  const address = / \(tabella ([a-z_]+), riga "([^"]*)"\)$/.exec(text);
  if (address && !labels.has(address[1] + "\u0000" + address[2])) return false;
  const body = address ? text.slice(0, address.index) : text;
  return SHAPES.some(shape => shape.test(body));
}
/** The closed set of statements D may run to name a failure, each marked and read-only. */
const DIAGNOSTIC_SHAPES = [
  /^\/\* cadrega:diagnostic \*\/ SELECT (id|run_id|sequence) AS cadrega_key,data FROM (outbox|pending_questions|session_bindings|fork_operations|event_ingress|turns|workspace_diffs|conversations)\b/,
  /^\/\* cadrega:diagnostic \*\/ SELECT (id|run_id|sequence) AS cadrega_key,conversation_id,data FROM fork_operations$/,
  /^\/\* cadrega:diagnostic \*\/ SELECT id AS cadrega_key,data FROM \(SELECT \* FROM \(SELECT id,data,start_seq,end_seq FROM turns WHERE/,
  /^\/\* cadrega:diagnostic \*\/ SELECT base_id,cutoff FROM lineage WHERE conversation_id=\?$/,
  /^\/\* cadrega:diagnostic \*\/ SELECT json_extract\(\?,\?\) AS value$/,
  /^\/\* cadrega:diagnostic \*\/ SELECT id FROM turns WHERE cadrega_archive_field\('turns',id,'data',data,'\$\.inputQueueId'\)=\? LIMIT 1$/,
  /^\/\* cadrega:diagnostic \*\/ SELECT cadrega_archive_field\('fork_operations',id,'data',data,'\$\.sourceConversationId'\) FROM fork_operations WHERE conversation_id=\? ORDER BY rowid DESC LIMIT 1$/,
  /^\/\* cadrega:diagnostic \*\/ SELECT CAST\(c\.rowid AS TEXT\) AS position,/,
  /^\/\* cadrega:diagnostic \*\/ SELECT e\.\*,/,
];
/** Where a diagnostic statement may run from: a failure being named (an InvalidStorageRow's
 * address, `explainFailure`), the core asking where the row it failed on is (`locate`). */
const FAILURE_PATH = /\b(resolveAddress|Database\.locate|Database\.located)\b/;
/** Decision 1's diagnostics: of the closed set, read-only, and each tied to its failure: a failure
 * boundary before it in the trace (a statement that threw), or a failure path in its own stack. */
function checkDiagnostics(trace: Entry[], clean: boolean, where: string) {
  const diagnostics = trace.filter(isDiagnostic);
  // Only after a failure: one that stops the start, or an optional read that is skipped.
  if (clean) expect(diagnostics.map(e => e.sql), "no diagnostic statement on a start without a failure: " + where).toEqual([]);
  for (const [i, entry] of trace.entries()) {
    if (!isDiagnostic(entry)) continue;
    const text = entry.sql.replace(/\s+/g, " ");
    expect(["prepare", "all", "get", "iterate"], where).toContain(entry.method);
    expect(text, "a diagnostic statement writes nothing: " + where).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM)\b/i);
    expect(DIAGNOSTIC_SHAPES.some(shape => shape.test(text)), "a diagnostic statement of the closed set: " + text.slice(0, 200)).toBe(true);
    const follows = trace.slice(0, i).some(e => e.failed !== undefined && !isDiagnostic(e));
    expect(follows || FAILURE_PATH.test(entry.stack ?? ""), "a diagnostic statement follows its failure: " + where + "\n" + text.slice(0, 120) + "\n" + entry.stack).toBe(true);
  }
}
/** SQL functions D registers on its connection beside the base's (none runs at a start that does
 * not fail: one names a failed row, the other serves page reads of frozen rows). */
const D_FUNCTIONS = ["cadrega_archive_field", "cadrega_frozen_input", "cadrega_heartbeat_row"];
process.setSourceMapsEnabled(true);
const sites = new Set<string>();
function siteOf(stack: string | undefined) {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    // A frame of a bundle (installed, base): its inline source map gives the original line.
    const bundled = /\(?(\/[^()\s]+\.cjs):(\d+):(\d+)\)?$/.exec(line.trim());
    if (bundled) {
      const entry = findSourceMap(bundled[1]!)?.findEntry(Number(bundled[2]) - 1, Number(bundled[3]) - 1) as { originalSource?: string; originalLine?: number } | undefined;
      const original = entry?.originalSource && /(packages\/(?:persistence|core)\/src\/[\w./-]+\.ts)$/.exec(entry.originalSource);
      if (original) return `${original[1]}:${(entry!.originalLine ?? 0) + 1}`;
      continue;
    }
    const at = /(packages\/(?:persistence|core)\/src\/[\w./-]+\.ts):(\d+)/.exec(line);
    if (at && !/\.test\.ts$/.test(at[1]!)) return `${at[1]}:${at[2]}`;
  }
  return "(no product frame)";
}
const shape = (sql: string) => sql.replace(/\s+/g, " ").trim().replace(/(\?,)+\?/g, "?…").replace(/( UNION ALL SELECT \* FROM \(.*?\))+/g, " UNION ALL …").slice(0, 240);
function recordSites(trace: Entry[]) {
  for (const entry of trace) {
    if (paging(entry) || entry.method === "prepare" || entry.method === "function") continue;
    const sql = shape(entry.sql);
    sites.add(isDiagnostic(entry) ? "diagnostic: " + sql.replace("/* cadrega:diagnostic */ ", "") : siteOf(entry.stack) + " · " + sql.slice(0, 60).trimEnd());
  }
}

const comparable = ({ status, phase, recovered, after, diagnosis }: Outcome) => ({ status, phase, recovered, after, diagnosis: diagnosis ?? null });
type Reference = {
  seed: number; status: string; phase: string; after: string; recovered?: string; folded?: string;
  statements: string; reads?: string; skippedRows: boolean;
  workerStatements?: string; cards: number; removed: number;
  downgradeImage?: string; restart?: { status: string; phase: string; after: string; recovered?: string }; worker?: string;
};
const bySeed = new Map<number, Reference>(references.map(row => [row.seed, row]));

it("replays generated archives against recorded starts, SQL traces and durable rows", async () => {
  const count = Number(process.env.ARCHIVE_CHECK_MIXED_CASES ?? 150);
  const first = Number(process.env.ARCHIVE_CHECK_MIXED_SEED ?? 0x5eed);
  const every = Number(process.env.ARCHIVE_CHECK_MIXED_DEEP_EVERY ?? 10);
  const fixed = count === 150 && first === 0x5eed;
  if (fixed) expect(bySeed.size).toBe(count);
  for (let i = 0; i < count; i++) {
    const seed = (first + i * 7919) >>> 0;
    const input = mixedArchive(LegacyArchive, seed);
    const ref = bySeed.get(seed);
    const where = `seed ${seed}: ${input.features.join(", ")}`;
    try {
      if (fixed) expect(ref, where).toBeDefined();
      const now = await start(input.source, input.folder, fixed);
      if (fixed) recordSites(now.trace);
      const statements = statementText(now.trace.filter(e => !isDiagnostic(e)), now.places);
      if (ref) {
        expect([now.status, now.phase, now.after, now.recovered, now.folded], where).toEqual([
          ref.status, ref.phase, ref.after, ref.recovered, ref.folded,
        ]);
        expect(hash(JSON.stringify(statements)), where).toBe(ref.statements);
        expect([now.cards, now.removed], where).toEqual([ref.cards, ref.removed]);
      }
      expect(now.trace.filter(e => e.method === "function").map(e => e.sql).sort(), where).toEqual([...D_FUNCTIONS].sort());
      expect(wire4Occasions(now.trace), where).toEqual([]);
      expect(now.trace.filter(e => e.sql === PLAN_TABLE_PROBE_SQL && e.method === "get").length, where).toBeLessThanOrEqual(1);
      expect(now.trace.some(e => typeof e.sql === "string" && e.sql.includes("orchestra_mixed_plans") && !planProbeStatement(e)), where).toBe(false);
      checkDiagnostics(now.trace, now.status === "completed" && !now.warnings, where);
      const output = [now.said, json(now.diagnosis), ...now.refusals, now.shown, ...now.produced.all].join("\n");
      for (const marker of [mixedMarker, fieldMarker]) expect(output, where).not.toContain(marker);
      for (const reason of [...now.refusals, ...now.produced.words]) expect(closedWords(reason, now.labels), where).toBe(true);
      if (now.status === "threw") expect(now.diagnosis, where).toBeDefined();
      if (now.status === "completed") {
        const reads = battery(now.path, input.folder);
        const digest = hash(canonical([JSON.stringify(reads.map(([label, result]) => [label, result]))])[0]!);
        if (ref) expect(digest, where).toBe(ref.reads);
        if (ref?.restart) {
          expect(downgradeImage(now.path), where).toBe(ref.downgradeImage);
          const restarted = await start(now.path, input.folder);
          expect(restarted, where).toMatchObject(ref.restart);
        }
      }
      const deep = i % every === 0;
      if (deep || input.features.some((f: string) => f.startsWith("deep unused value"))) {
        concurrent = input.features.some((f: string) => CONCURRENT.includes(f));
        const worker = await workerStart(input.source, input.folder);
        if (ref?.worker) expect(worker.status, where).toBe(ref.worker);
        for (const marker of [mixedMarker, fieldMarker]) expect(worker.said + json(worker.diagnosis), where).not.toContain(marker);
        if (worker.status !== "messageerror") {
          expect(onWorker(worker), where).toEqual(onWorker(now));
          if (ref?.workerStatements) {
            const calls = statementText(worker.trace.filter(e => !isDiagnostic(e)), now.places);
            expect(hash(JSON.stringify(calls)), where).toBe(ref.workerStatements);
          }
          expect(worker.diagnosis, where).toEqual(now.diagnosis);
          expect(wire4Occasions(worker.trace), where).toEqual([]);
          const connections = worker.trace.filter(e => e.method === "connect");
          expect(connections.length, where).toBeGreaterThan(0);
          for (const e of connections) expect([e.options, e.args], where).toEqual([{}, [1]]);
          checkDiagnostics(worker.trace, worker.status === "completed" && !worker.warnings, where);
        }
        if (deep) {
          const records = checkerAgrees(input.source, { ...now, status: worker.status === "messageerror" ? "threw" : now.status }, where);
          if (ref?.skippedRows) expect(records.some(r => r.kind === "inventory-notice"), where).toBe(true);
          if (worker.status === "messageerror") expect(records.filter(r => r.effect === "stops the start"), where).toEqual([expect.objectContaining({ reason: expect.stringContaining("worker") })]);
        }
      }
    } finally { input.clean(); }
  }
  if (fixed) {
    const listed = readFileSync(new URL("./fixtures/archive-read-sites.txt", import.meta.url), "utf8").trimEnd().split("\n");
    expect([...sites].sort()).toEqual(listed.sort());
  }
}, Math.max(600_000, Number(process.env.ARCHIVE_CHECK_MIXED_CASES ?? 0) * 700));

it("compares typed values: a stored string shaped like an encoded value stays a string", () => {
  expect(json([undefined])).not.toBe(json(["∅undefined"]));
  expect(json([undefined])).not.toBe(json([{ u: 1 }]));
  expect(json([-0])).not.toBe(json([0]));
  expect(json([1n])).not.toBe(json(["1"]));
});

it("renames only identities a run minted, never stored content shaped like one", () => {
  expect(canonical([json({ title: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" })])).not.toEqual(canonical([json({ title: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" })]));
  // Stored text in the harness's own namespaces is not renamed unless the harness minted it.
  expect(canonical([json({ id: "00000000-0000-4000-9000-999999999998" })])).not.toEqual(canonical([json({ id: "00000000-0000-4000-9000-999999999997" })]));
  const one = mint(), other = mint();
  expect(canonical([json({ id: one })])).toEqual(canonical([json({ id: other })]));
});

it("compares durable rows by exact bytes outside the admitted paths", () => {
  const rows = (data: string) => ({ conversations: [{ id: "c", data }], events: [], event_ingress: [] });
  // A duplicate key, a number's spelling, spacing: all compared.
  expect(withoutAdmitted(rows('{"a":1,"a":2}'))).not.toEqual(withoutAdmitted(rows('{"a":2}')));
  expect(withoutAdmitted(rows('{"a":1.0}'))).not.toEqual(withoutAdmitted(rows('{"a":1}')));
  // Only the rank members and the reasons the start produced (their place held nothing before), at their paths.
  const none = reasonPlaces(rows('{"id":"c"}'));
  expect(withoutAdmitted(rows('{"id":"c","orchestra":{"live":{"runId":"r","order":5}},"scores":[{"id":"s","order":3,"tasks":[{"id":"t","error":"raw"}]}]}'), true, false, none))
    .toEqual(withoutAdmitted(rows('{"id":"c","orchestra":{"live":{"runId":"r"}},"scores":[{"id":"s","tasks":[{"id":"t","error":"It could not start (Error)"}]}]}'), true, false, none));
  // A reason the source held, kept by one build and rewritten by the other, shows.
  const stored = reasonPlaces(rows('{"id":"c","scores":[{"id":"s","tasks":[{"id":"t","error":"stored before"}]}]}'));
  expect(withoutAdmitted(rows('{"id":"c","scores":[{"id":"s","tasks":[{"id":"t","error":"stored before"}]}]}'), true, false, stored))
    .not.toEqual(withoutAdmitted(rows('{"id":"c","scores":[{"id":"s","tasks":[{"id":"t","error":"A task it needs did not complete"}]}]}'), true, false, stored));
  expect(withoutAdmitted(rows('{"meta":{"order":1}}'))).not.toEqual(withoutAdmitted(rows('{"meta":{"order":2}}')));
  // A reason that is there and one that is not differ.
  expect(withoutAdmitted(rows('{"id":"c","scores":[{"tasks":[{"error":"x"}]}]}'), true, false, none)).not.toEqual(withoutAdmitted(rows('{"id":"c","scores":[{"tasks":[{}]}]}'), true, false, none));
  // The harness's own check of closed words: no open tail.
  const labels = new Set(["conversations\u0000k"]);
  expect(closedWords("It is working", labels)).toBe(true);
  expect(closedWords('It is working (tabella conversations, riga "k")', labels)).toBe(true);
  expect(closedWords('It is working (tabella conversations, riga "elsewhere")', labels)).toBe(false);
  expect(closedWords('Unknown turn: tabella turns, riga "k": anything', labels)).toBe(false);
  expect(closedWords("an unknown provider is not available", labels)).toBe(true);
  expect(closedWords("zz is not available", labels)).toBe(false);
  // Not JSON: as stored.
  expect(withoutAdmitted(rows("{order:1,}")).conversations).toEqual([{ id: "c", data: "{order:1,}" }]);
});

it("takes wire 4's pair out of a chat's record byte by byte: every other byte stays as stored", () => {
  const chat = (rest: string) => `{"id":"c","provider":"p","state":"idle","cwd":null,"title":"t",${rest}}`;
  // A duplicate key, a number's spellings, an escape, spaces and an own `__proto__` key survive the mask.
  const kept = '"a":1,"a":2,"b":1.0,"c":1e400,"d":"\\u0041", "e" : [ 1 ],"__proto__":{"x":1}';
  expect(pairlessJson(chat(`${kept},"outcome":3,"seen":2`))).toBe(chat(kept));
  expect(pairlessJson(chat(`"outcome":3,${kept},"seen":2`))).toBe(chat(kept));
  // Inside a «conversation» event too; a nested pair, and a record that is not a chat, are left as they are.
  const event = (body: string) => `{"type":"conversation","conversation":${body},"at":1.0}`;
  expect(pairlessJson(event(chat(`${kept},"outcome":3,"seen":2`)))).toBe(event(chat(kept)));
  expect(pairlessJson(chat(`"meta":{"outcome":1,"seen":1}`))).toBe(chat(`"meta":{"outcome":1,"seen":1}`));
  expect(pairlessJson('{"id":"c","outcome":1,"seen":1}')).toBe('{"id":"c","outcome":1,"seen":1}');
  // Either key alone is the pair's (a hostile record of the second day), byte by byte too.
  expect(pairlessJson(chat(`${kept},"seen":4`))).toBe(chat(kept));
  expect(pairlessJson(chat(`"outcome":"3",${kept}`))).toBe(chat(kept));
  // The engine's held chat: the copy keeps an own `__proto__` key and the prototype.
  const held = JSON.parse(chat(`"__proto__":{"x":1},"outcome":3,"seen":2`)) as object;
  const copy = withoutPair(held) as Record<string, unknown>;
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  expect(Reflect.ownKeys(copy)).toEqual(["id", "provider", "state", "cwd", "title", "__proto__"]);
  expect(Object.getOwnPropertyDescriptor(copy, "__proto__")?.value).toEqual({ x: 1 });
});

it("declares wire 4's statements by their whole text, method and occasion, and nothing that only resembles them", () => {
  expect([LAUNCH_INDEX_SQL, LAUNCH_ELSEWHERE_SQL, LAUNCH_HERE_SQL]).toEqual([LAUNCH_INDEX, LAUNCH_ELSEWHERE, LAUNCH_HERE]);
  expect(wire4Statement({ method: "exec", sql: LAUNCH_INDEX })).toBe(true);
  for (const sql of [LAUNCH_ELSEWHERE, LAUNCH_HERE]) for (const method of ["prepare", "get"]) expect(wire4Statement({ method, sql }), method).toBe(true);
  // Another index, the same text run otherwise, a read by another method, a marked statement of
  // another text (a prefix, a tail added), an installed read: compared as always.
  const marked = "/* cadrega:launch */ SELECT 1 FROM conversations WHERE ";
  for (const entry of [
    { method: "exec", sql: LAUNCH_INDEX.replace("conversations_chat_launch", "conversations_launch") },
    { method: "prepare", sql: LAUNCH_INDEX },
    { method: "all", sql: LAUNCH_ELSEWHERE },
    { method: "run", sql: LAUNCH_HERE },
    { method: "prepare", sql: marked + "id=?" },
    { method: "get", sql: LAUNCH_ELSEWHERE + "; DELETE FROM conversations" },
    { method: "get", sql: "SELECT 1 FROM conversations WHERE id=?" },
  ]) expect(wire4Statement(entry), JSON.stringify(entry).slice(0, 120)).toBe(false);
  // Their occasions, on a trace as a start of this build makes it.
  const own = (id: string, launch: string) => JSON.stringify({ id, title: "t", launch: { id: launch, chat: id } });
  const write = (id: string, data: string) => [{ method: "prepare", sql: CHAT_WRITE, args: [] }, { method: "run", sql: CHAT_WRITE, args: [id, data, 1] }];
  const read = (launch: string, id: string) => [{ method: "prepare", sql: LAUNCH_ELSEWHERE, args: [] }, { method: "get", sql: LAUNCH_ELSEWHERE, args: [launch, id] }];
  const open = [{ method: "exec", sql: "PRAGMA user_version=15", args: [] }, { method: "exec", sql: LAUNCH_INDEX, args: [] }];
  const good = [...open, ...read("L", "a"), ...write("a", own("a", "L")), ...write("b", JSON.stringify({ id: "b", title: "t" }))];
  expect(wire4Occasions(good)).toEqual([]);
  // The reviewer's mutation: the read run on every chat's write.
  expect(wire4Occasions([...open, ...read("L", "b"), ...write("b", JSON.stringify({ id: "b", title: "t" }))])).toEqual(["3: a read not followed by the write of its chat's own launch"]);
  // A launched chat written without its read; the read twice; the index twice, or not at the open's end.
  expect(wire4Occasions([...open, ...write("a", own("a", "L"))])).toEqual(["3: a launched chat's record written without its read"]);
  expect(wire4Occasions([...open, ...read("L", "a"), ...read("L", "a"), ...write("a", own("a", "L"))])).toEqual(["3: a read not followed by the write of its chat's own launch"]);
  expect(wire4Occasions([...open, ...open])).toEqual(["the index ran 2 times for 1 opens"]);
  expect(wire4Occasions([{ method: "exec", sql: LAUNCH_INDEX, args: [] }])).toEqual(["0: the index outside the open's end"]);
  // A marked statement of another text is no declared statement: said, and compared.
  expect(wire4Occasions([...open, { method: "get", sql: marked + "id=?", args: ["a"] }])).toEqual(["2: get of a statement that only resembles wire 4's"]);
});

it("tells apart two failures in the same phase by their physical row", () => {
  const rest = { status: "threw", phase: "recovery", after: "same" } as Outcome;
  expect(comparable({ ...rest, diagnosis: { table: "outbox", key: "first" } })).not.toEqual(comparable({ ...rest, diagnosis: { table: "outbox", key: "second" } }));
});

it("admits C by path only: no rank-shaped field elsewhere is removed", () => {
  expect(json(admittedOff({ itemMetadata: { order: 1 } }))).not.toBe(json(admittedOff({ itemMetadata: { order: 2 } })));
  expect(admittedOff({ orchestra: { live: { order: 1, runId: "r" }, pending: { order: 2 } }, scores: [{ id: "s", order: 3 }] }))
    .toEqual({ orchestra: { live: { runId: "r" }, pending: {} }, scores: [{ id: "s" }] });
});
