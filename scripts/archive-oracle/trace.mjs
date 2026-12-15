// The statement trace of a start (docs/archive-compatibility.md, "Statements of the start"): every
// statement prepared and executed through node:sqlite in this thread, in order. One seam for every
// build loaded in the process (they all use the same node:sqlite classes), and loaded in the
// harness's worker bundles too, where it writes the worker's trace beside the archive.
//
// An entry: the statement's text, its options, the method (`prepare`, `get`, `all`, `run`,
// `iterate`, `exec`, `function` for an SQL function registered on the connection), its bound
// values; `failed` with the failure's bounded code when the call threw (a failure boundary); for
// `iterate`, how many rows the caller took (`steps`) and whether it reached the end (`done`).
// Not recorded: the rows a statement returns (the durable and recovered-state comparisons cover
// what they lead to) and the options a connection is opened with.
// A statement D runs only to name a failure begins with DIAGNOSTIC; its entry keeps its stack.
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync, StatementSync } from "node:sqlite";

export const DIAGNOSTIC = "/* cadrega:diagnostic */";
let recording = null;
const meta = new WeakMap();
const diagnostic = (sql) => String(sql).startsWith(DIAGNOSTIC);
/** A failure's bounded code: SQLite's result code, an OS or Node code, its class. Never its message. */
function codeOf(error) {
  if (typeof error?.errcode === "number") return "SQLITE_" + (error.errcode & 255);
  if (typeof error?.code === "string") return error.code;
  return typeof error?.name === "string" ? error.name : "UNKNOWN";
}
function record(entry) {
  if (!recording) return entry;
  if (recording.stacks || diagnostic(entry.sql)) entry.stack = new Error().stack;
  recording.push(entry);
  recording.sink?.(entry, recording.length - 1);
  return entry;
}
/** A change to an entry already written (an iterator's steps, a failure): the sink hears it again. */
function changed(entry) {
  if (!recording?.sink) return;
  const at = recording.lastIndexOf(entry);
  if (at >= 0) recording.sink(entry, at);
}

const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  let statement;
  try {
    statement = prepare.call(this, sql, ...rest);
  } catch (error) {
    record({ sql: String(sql), options: {}, method: "prepare", args: [], failed: codeOf(error) });
    throw error;
  }
  meta.set(statement, { sql: String(sql), options: {} });
  record({ sql: String(sql), options: {}, method: "prepare", args: [] });
  return statement;
};
for (const option of ["setReadBigInts", "setReturnArrays", "setAllowBareNamedParameters", "setAllowUnknownNamedParameters"]) {
  const original = StatementSync.prototype[option];
  if (typeof original !== "function") continue;
  StatementSync.prototype[option] = function (value) {
    const known = meta.get(this);
    if (known) known.options[option] = value;
    return original.call(this, value);
  };
}
for (const method of ["all", "get", "run"]) {
  const original = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    const known = meta.get(this);
    const entry = recording ? record({ sql: known?.sql ?? this.sourceSQL, options: { ...(known?.options ?? {}) }, method, args }) : undefined;
    try {
      return original.apply(this, args);
    } catch (error) {
      if (entry) { entry.failed = codeOf(error); changed(entry); }
      throw error;
    }
  };
}
const iterate = StatementSync.prototype.iterate;
StatementSync.prototype.iterate = function (...args) {
  const known = meta.get(this);
  const entry = recording ? record({ sql: known?.sql ?? this.sourceSQL, options: { ...(known?.options ?? {}) }, method: "iterate", args, steps: 0, done: false }) : undefined;
  let rows;
  try {
    rows = iterate.apply(this, args);
  } catch (error) {
    if (entry) { entry.failed = codeOf(error); changed(entry); }
    throw error;
  }
  if (!entry) return rows;
  // The cursor as the caller consumes it: each row it takes, its end, a failure on the way.
  const cursor = {
    next(...more) {
      try {
        const step = rows.next(...more);
        if (step.done) entry.done = true;
        else entry.steps++;
        changed(entry);
        return step;
      } catch (error) {
        entry.failed = codeOf(error);
        changed(entry);
        throw error;
      }
    },
    return(value) {
      return typeof rows.return === "function" ? rows.return(value) : { done: true, value };
    },
    [Symbol.iterator]() { return this; },
  };
  return cursor;
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const entry = recording ? record({ sql: String(sql), options: {}, method: "exec", args: [] }) : undefined;
  try {
    return exec.call(this, sql);
  } catch (error) {
    if (entry) { entry.failed = codeOf(error); changed(entry); }
    throw error;
  }
};
const fn = DatabaseSync.prototype.function;
if (typeof fn === "function")
  DatabaseSync.prototype.function = function (name, options, ...rest) {
    record({ sql: String(name), options: options && typeof options === "object" ? { ...options } : {}, method: "function", args: [] });
    return fn.call(this, name, options, ...rest);
  };

// Every other way node:sqlite runs SQL or changes a connection is recorded too, as its own method:
// a tag store's statements (`tag.get`, `tag.all`, `tag.run`, `tag.iterate`, the SQL with `?` for
// each value), an aggregate registered, a session, a changeset applied, extensions, a database
// serialized or replaced, an authorizer, a connection opened again, a backup. The product uses
// none of them (a source rule in start-words.test.ts forbids them in packages/persistence); a
// build that did would show as a difference in its trace.
const tagStore = DatabaseSync.prototype.createTagStore;
if (typeof tagStore === "function")
  DatabaseSync.prototype.createTagStore = function (...rest) {
    record({ sql: "", options: {}, method: "createTagStore", args: rest.filter((v) => typeof v !== "function") });
    const store = tagStore.apply(this, rest);
    for (const method of ["get", "all", "run", "iterate"]) {
      const original = store[method];
      if (typeof original !== "function") continue;
      store[method] = function (strings, ...values) {
        const entry = recording ? record({ sql: Array.isArray(strings) ? strings.join("?") : String(strings), options: {}, method: "tag." + method, args: values }) : undefined;
        try {
          return original.call(this, strings, ...values);
        } catch (error) {
          if (entry) { entry.failed = codeOf(error); changed(entry); }
          throw error;
        }
      };
    }
    return store;
  };
for (const method of ["aggregate", "createSession", "applyChangeset", "enableLoadExtension", "enableDefensive", "loadExtension", "serialize", "deserialize", "setAuthorizer", "open"]) {
  const original = DatabaseSync.prototype[method];
  if (typeof original !== "function") continue;
  DatabaseSync.prototype[method] = function (...args) {
    const named = method === "aggregate" ? String(args[0]) : "";
    record({ sql: named, options: method === "aggregate" && args[1] && typeof args[1] === "object" ? { ...args[1], start: undefined, step: undefined, result: undefined, inverse: undefined } : {}, method, args: method === "aggregate" ? [] : args.filter((v) => typeof v !== "function" && !(v instanceof Uint8Array) && typeof v !== "object") });
    return original.apply(this, args);
  };
}
// The module object itself (also inside a CommonJS bundle, where import.meta has no url).
const sqlite = process.getBuiltinModule("node:sqlite");
if (typeof sqlite.backup === "function") {
  const backup = sqlite.backup;
  sqlite.backup = function (...args) {
    record({ sql: "", options: {}, method: "backup", args: args.filter((v) => typeof v === "string") });
    return backup.apply(this, args);
  };
  syncBuiltinESMExports();
}

// How a connection is opened: the options given to `new DatabaseSync` (a busy timeout, lax string
// literals, read-only…), as an entry of its own (`connect`, with the number of arguments; the path
// itself differs from run to run). The class is replaced on the module by a subclass that records
// and then opens as the original does; the prototype's wrapped members are inherited.
const Opened = class DatabaseSync extends sqlite.DatabaseSync {
  constructor(...args) {
    record({ sql: "", options: args[1] && typeof args[1] === "object" ? { ...args[1] } : {}, method: "connect", args: [args.length] });
    super(...args);
  }
};
sqlite.DatabaseSync = Opened;
syncBuiltinESMExports();

/** Start recording; `stacks` keeps where each statement ran (for the read-site table); `sink`
 * hears each entry as it is written and again as it changes. */
export function startTrace(stacks = false, sink) {
  recording = [];
  recording.stacks = stacks;
  recording.sink = sink;
}
export function stopTrace() {
  const trace = recording ?? [];
  recording = null;
  // The entries alone (an iterator still open goes on counting its steps in them).
  return Array.from(trace);
}
export const isDiagnostic = (entry) => diagnostic(entry.sql);
/** Run harness statements without recording them. */
export function untraced(work) {
  const saved = recording;
  recording = null;
  try { return work(); } finally { recording = saved; }
}
/** In a worker: every entry, as JSON lines `[index, entry]` appended to `file` (bound values typed:
 * a BigInt as {b}, a BLOB as {x}); a later line with the same index replaces the earlier. */
export function traceTo(file, stacks = false) {
  const typed = (_key, value) => typeof value === "bigint" ? { b: String(value) } : value instanceof Uint8Array ? { x: Buffer.from(value).toString("hex") } : value;
  startTrace(stacks, (entry, at) => { try { appendFileSync(file, JSON.stringify([at, entry], typed) + "\n"); } catch { /* the harness reads what is there */ } });
}
