// A seeded generator of whole synthetic archives for the start differential (docs/archive-compatibility.md,
// "Seeded differential"). Each seed mixes, in one SQLite file, the features the start reads:
// physical keys of every SQLite storage class, JSON, JSON5 and malformed payloads, duplicate keys,
// deep or large unused values, primitives as whole payloads, numbers that overflow, round or are
// negative zero, interrupted runs, Orchestra links, outbox rows, questions, admitted ingress, forks
// still copying and live workspace diffs, and often several bad rows at once. Only synthetic text:
// every stored string carries `mixedMarker`, so a test can prove none of it reaches an output.
// Fields the start may compose into a reason (a provider, a model, an effort, an account, a stored
// error) carry `fieldMarker` instead: no refusal, status, note, notice or log the start produces
// may hold either marker (docs/archive-compatibility.md, "Closed words").
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const mixedMarker = "zz_mixed_marker";
export const fieldMarker = "zz_field_marker";

function prng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { next, int, chance: (p) => next() < p, pick: (list) => list[int(list.length)] };
}

const chat = (id, extra = {}) => ({ id, title: mixedMarker, model: "", provider: "demo", createdAt: 1, updatedAt: 1, cwd: "/fixture", state: "idle", runId: null, ...extra });
const withRaw = (value, tail) => JSON.stringify(value).slice(0, -1) + tail + "}";

/**
 * Wire 4's second day (docs/archive-compatibility.md, «Wire 4»), on its own stream `w` so every
 * other feature of a seed stays as it was: chats that already hold a «letta» pair, some of them
 * hostile («"3"», -1, 1.5, `seen` past `outcome`, one key alone, 1e400, a duplicate key); dates the
 * pair is read from that are not numbers; a chat's own launch, a copy that keeps another chat's
 * launch (a dead field), a launch of no shape; a Bot's chat with words read or not, or none (a
 * silent completed turn). Every launch id is the chat's own: no two chats of one launch. Returns a
 * raw tail for the values JSON cannot make (written only on a plain payload).
 */
function wireFour(w, extra, id, seed, i, features) {
  let tail = "";
  if (w.chance(0.12)) {
    Object.assign(extra, w.pick([{ outcome: 2, seen: 1 }, { outcome: 0, seen: 0 }, { outcome: 3, seen: 3 }, { outcome: 1 }, { seen: 1 }]));
    features.add("wire 4 pair");
  } else if (w.chance(0.07)) {
    const pair = w.pick([{ outcome: "3", seen: 0 }, { outcome: -1, seen: 0 }, { outcome: 1.5, seen: 1 }, { outcome: 1, seen: 4 }, { outcome: null, seen: null }, { outcome: 2, seen: "1" }, "overflow", "duplicate"]);
    if (pair === "overflow") tail = ',"outcome":1e400,"seen":0';
    else if (pair === "duplicate") tail = ',"outcome":2,"seen":1,"outcome":5';
    else { Object.assign(extra, pair); features.add("wire 4 hostile pair"); }
  }
  if (w.chance(0.06)) {
    extra[w.pick(["turnEndedAt", "readAt"])] = w.pick([{ toString: 1, valueOf: 1 }, "5", -1, null, true, [3]]);
    if (w.chance(0.5)) extra.preview = { text: mixedMarker, at: w.pick([{ toString: 1, valueOf: 1 }, "7", null]) };
    features.add("wire 4 date that is not a number");
  }
  if (w.chance(0.07)) {
    const subject = { cwd: "/fixture", nameHint: "", title: mixedMarker, provider: "demo", providerInstanceId: null, selection: null, permissions: null };
    const kind = w.next();
    if (kind < 0.6) { extra.launch = { id: `launch-${seed}-${i}-${mixedMarker}`, chat: id, subject }; features.add("wire 4 own launch"); }
    else if (kind < 0.85) { extra.launch = { id: `launch-copy-${seed}-${i}-${mixedMarker}`, chat: "source-" + mixedMarker, subject }; features.add("wire 4 copy with a dead launch"); }
    else { extra.launch = w.pick([{ id: 7, chat: id }, mixedMarker, { chat: id }]); features.add("wire 4 launch of no shape"); }
  }
  if (w.chance(0.04)) {
    extra.bot = { instructions: mixedMarker };
    // Words, read or not; or none: a Bot whose completed turn said nothing.
    if (w.chance(0.7)) extra.preview = { text: mixedMarker, at: 5 };
    const readAt = w.pick([3, 7, undefined]);
    if (readAt !== undefined) extra.readAt = readAt;
    features.add("wire 4 Bot's read state");
  }
  return tail;
}

/** The archive of one seed. `features` names what it holds, for the classification of differences. */
export function mixedArchive(Db, seed) {
  const r = prng(seed);
  // The marker fields' own stream: the features of every seed stay what they were without them.
  const m = prng(seed ^ 0x5f1e1d);
  // Wire 4's second day, on its own stream too (`wireFour`).
  const w = prng(seed ^ 0x3c4f11);
  const folder = mkdtempSync(join(tmpdir(), "archive-mixed-"));
  const source = join(folder, "source.sqlite");
  const db = new Db(source);
  const sql = db.db;
  const features = new Set();
  const bad = (what) => features.add("bad:" + what);
  // Half the archives hold no row the start must refuse, so the start's later reads are compared
  // too; the other half usually hold several. `h(p)` is a refusing feature's chance.
  const hostile = r.chance(0.5);
  const h = (p) => (hostile ? p : 0);
  // Some archives hold turns nested past what a worker reply can carry to the core.
  const deepTurns = r.chance(0.15);
  try {
    sql.exec("BEGIN");
    // The product's schema keeps TEXT affinity (NULL, TEXT and BLOB keys); an archive whose
    // table lost it holds all five classes. Both are read by the same installed SQL.
    // Some large archives hold a clean forward alias at the page boundary: TEXT keys only, no
    // other copied id, so the installed cursor skips one physical row and still ends (B, terminating).
    const alias = r.chance(0.12);
    const untyped = !alias && r.chance(0.2);
    if (untyped) {
      features.add("untyped keys");
      sql.exec("DROP TABLE conversations; CREATE TABLE conversations(id PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL)");
    }
    const putChat = sql.prepare("INSERT OR IGNORE INTO conversations VALUES(?,?,1)");
    const putEvent = sql.prepare("INSERT INTO events(conversation_id,event_id,data) VALUES(?,?,?)");
    // Columns that are not a row's physical key carry the marker too: a foreign reference, an event
    // identity, a run, a workspace. Only a physical key may be named in an output.
    const ref = (value) => (r.chance(0.3) ? value + "-" + mixedMarker : value);
    const putTurn = sql.prepare("INSERT OR IGNORE INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,session_binding_id,data) VALUES(?,?,?,?,?,?,?,?)");
    const putBinding = sql.prepare("INSERT OR IGNORE INTO session_bindings VALUES(?,?,'demo','demo:default',?,1,1,?)");
    const putItem = sql.prepare("INSERT OR IGNORE INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq,detail) VALUES(?,?,?,'tool',?,?,'running','demo',?,?,?)");
    // Many archives cross the 256-row inventory page; the generator keeps most small.
    const size = alias ? 258 + r.int(20) : r.chance(0.25) ? 250 + r.int(30) : r.int(24);
    const textual = [];
    let ord = 1;
    for (let i = 0; i < size; i++) {
      const name = "c" + String(i).padStart(4, "0");
      let key = name;
      const keyKind = r.next();
      if (alias) { /* TEXT keys only */ }
      else if (keyKind < 0.06) { key = null; features.add("null key"); }
      else if (keyKind < 0.12) { key = Uint8Array.of(i >>> 8, i & 255, 0x41); features.add("blob key"); }
      else if (untyped && keyKind < 0.2) { key = r.pick([i, -i - 1, 2 ** 53 + i * 2, 9007199254740993n + BigInt(i)]); features.add("integer key"); }
      else if (untyped && keyKind < 0.26) { key = r.pick([i + 0.5, -0, 1e300 * (i + 1)]); features.add("real key"); }
      const textKey = typeof key === "string";
      let id = textKey ? key : name;
      // A copied id: the payload names another conversation, before or after its physical key.
      // A copied id is stored content: it carries the marker, so naming a row by it would show.
      if (!alias && r.chance(0.04)) { id = r.pick(["zz_forward_", "aa_back_"]) + i + "_" + mixedMarker; features.add("copied id"); }
      if (!alias && i === 255 && size > 256 && r.chance(0.5)) { id = "zz_forward_page_" + mixedMarker; features.add("copied id at page boundary"); }
      const extra = {};
      let data;
      const shape = r.next();
      if (shape < 0.08) { extra.createdAt = undefined; features.add("createdAt from first event"); }
      else if (shape < 0.11) { extra.createdAt = null; features.add("createdAt null"); }
      if (r.chance(0.04)) { extra.group = { members: [], provider: "demo" }; features.add("group without budget"); }
      if (r.chance(0.04)) { extra.bot = { instructions: mixedMarker }; features.add("bot without labels"); }
      // Scores: ended or open, a rank near the ceiling, or (refused) a container that is not a list.
      // (A rank near the ceiling makes the base compact every rank, adding journal events: C2, which
      // cannot be admitted by path, is checked by its own tests, not mixed in here.)
      if (r.chance(0.04)) {
        const open = !r.chance(0.6);
        // An open score's tasks: one whose chat is gone (it failed), one that needed it (skipped at
        // the start, with a reason), one ready to start on a provider, model and effort that are
        // stored values (it starts, or is skipped with a reason).
        const gone = "task-gone-" + mixedMarker, tasks = open && m.chance(0.6) ? [
          { id: gone, title: mixedMarker, prompt: mixedMarker, needs: [], state: "started", chat: "missing-" + mixedMarker },
          { id: "task-after-" + mixedMarker, title: mixedMarker, prompt: mixedMarker, needs: [gone], state: "blocked" },
          { id: "task-ready-" + mixedMarker, title: mixedMarker, prompt: mixedMarker, needs: [], state: "blocked", provider: m.pick(["demo", fieldMarker]), model: fieldMarker, effort: fieldMarker, ...(m.chance(0.3) ? { account: fieldMarker } : {}) },
          ...(m.chance(0.3) ? [{ id: "task-old-" + mixedMarker, title: mixedMarker, prompt: mixedMarker, needs: [], state: "skipped", error: fieldMarker }] : []),
        ] : [];
        extra.scores = [{ id: "score" + i, title: mixedMarker, tasks, createdAt: 2, onFailure: tasks.length ? m.pick(["continue", "stop"]) : "continue", tell: "end", ...(open ? {} : { endedAt: 8 }) }];
        features.add("score");
        if (tasks.length) features.add("score tasks at the start");
      } else if (r.chance(h(0.02))) { extra.scores = {}; features.add("malformed queue container"); }
      if (r.chance(0.05) && textual.length) {
        const parent = r.pick(textual);
        // A started chat on a provider, model or effort that is a stored value: its admission is
        // refused (the provider is unknown), and the refusal is kept and shown.
        if (m.chance(0.3)) { extra.provider = fieldMarker; features.add("unknown provider"); }
        if (m.chance(0.3)) extra.model = fieldMarker;
        if (m.chance(0.3)) extra.effort = fieldMarker;
        extra.orchestra = { parent, root: parent, key: mixedMarker + i, depth: 1, context: mixedMarker,
          ...(r.chance(0.3) ? { pending: { text: mixedMarker, at: 2 } } : {}),
          // A chat left working at the quit: its cut turn is resumed or reported at the start.
          ...(r.chance(0.2) ? { live: { runId: "live-run-" + i, turnId: "live-turn-" + i, startedAt: 3, by: "starter" } } : {}) };
        features.add("orchestra child");
        if (extra.orchestra.pending) features.add("pending Orchestra admission");
        if (extra.orchestra.live) features.add("live Orchestra turn at the quit");
        // C5: a cut turn whose archived start time is missing, beside a wait for its own chats that
        // has one (held). Taken up again at the start, from the quit or from a deferred admission.
        if (m.chance(0.35)) {
          const at = extra.orchestra.live ?? (extra.orchestra.pending && m.chance(0.5) ? (extra.orchestra.pending.resume = { runId: "back-run-" + i, turnId: "back-turn-" + i, startedAt: 3, by: "starter" }) : undefined);
          if (at) {
            extra.orchestra.held = { startedAt: 123 };
            if (m.chance(0.7)) { at.startedAt = null; features.add("resumed turn without its start time"); }
          }
        }

        if (r.chance(0.25)) { extra.inbox = [{ id: "inbox" + i, text: mixedMarker, from: parent, at: 2, hop: 1 }]; features.add("persisted inbox on a started chat"); }
      }
      const interrupted = r.chance(0.06);
      if (interrupted) { extra.runId = "run-" + i; features.add("interrupted run"); }
      if (r.chance(h(0.02))) { extra.cwd = 7; features.add("numeric cwd"); }
      const wireTail = wireFour(w, extra, id, seed, i, features);
      const value = chat(id, extra);
      const payload = r.next();
      if (payload < h(0.025)) { data = "{" + mixedMarker; bad("malformed conversation"); }
      else if (payload < h(0.04)) { data = `{id:'${id}',title:'${mixedMarker}',}`; bad("JSON5 conversation"); }
      else if (payload < h(0.05)) { data = r.pick(["42", '"' + mixedMarker + '"', "true", "[]"]); features.add("primitive conversation"); }
      else if (payload < h(0.055)) { data = "null"; bad("null conversation"); }
      else if (payload < 0.065) { const depth = hostile ? r.pick([900, 1200, 12000]) : 900; data = withRaw(value, ',"unused":' + "[".repeat(depth) + "0" + "]".repeat(depth)); features.add("deep unused value"); }
      else if (payload < 0.075) { data = withRaw(value, ',"unused":"' + mixedMarker.repeat(1 + r.int(4000)) + '"'); features.add("large unused value"); }
      else if (payload < 0.085) { data = withRaw(value, ',"updatedAt":' + r.pick(["1e400", "-0", "9007199254740993", "-1e400", "1e-400"])); features.add("numeric edge"); }
      else if (payload < 0.09) { data = withRaw(value, ',"id":1e400'); features.add("overflowed id"); }
      else if (payload < 0.1) { data = withRaw(value, ',"createdAt":null'); features.add("duplicate createdAt"); }
      else if (wireTail) { data = withRaw(value, wireTail); features.add("wire 4 hostile pair"); }
      else data = JSON.stringify(value);
      putChat.run(key, data);
      if (textKey) textual.push(key);
      const owner = textKey ? key : id;
      // The first event dates a conversation without createdAt.
      if (r.chance(0.3)) {
        const first = r.pick([
          JSON.stringify({ conversation: { updatedAt: 10 + i } }),
          `{conversation:{updatedAt:${20 + i},},}`,
          `{"conversation":{"updatedAt":31,"updatedAt":29}}`,
          `{"conversation":{"updatedAt":1e400}}`,
          ...(hostile ? ["{" + mixedMarker] : []),
          "null",
        ]);
        putEvent.run(owner, ref("first-" + i), first);
        features.add("first event");
      }
      // Recent turns, a session for the last one, running items of an interrupted run.
      for (let t = 0, n = r.int(3); t < n; t++) {
        const status = interrupted && t === n - 1 ? "running" : r.pick(["completed", "interrupted", "failed"]);
        const turn = { id: `t${i}-${t}`, conversationId: owner, runId: `run-${i}-${t}`, status, workspace: "/fixture", providerInstanceId: "demo:default",
          selection: r.chance(0.2) ? { provider: "demo" } : { provider: "demo", model: "m", effort: "", fast: false },
          sessionBindingId: `b${i}`, native: {}, startSeq: t + 1, endSeq: status === "running" ? null : t + 1, ...(r.chance(0.3) ? { effectiveModel: "m" } : {}), unused: mixedMarker };
        let turnData = JSON.stringify(turn);
        const kind = r.next();
        if (kind < h(0.03)) { turnData = "42"; features.add("primitive turn"); }
        else if (kind < h(0.05)) { turnData = "{" + mixedMarker; bad("malformed turn"); }
        else if (kind < h(0.07)) { turnData = JSON.stringify({ ...turn, selection: null }); features.add("turn without selection"); }
        else if (deepTurns && kind < 0.1) { turnData = withRaw(turn, ',"extra":' + "[".repeat(12000) + "0" + "]".repeat(12000)); features.add("deep unused value in a turn"); }
        putTurn.run(turn.id, owner, ref(turn.runId), status, t + 1, status === "running" ? null : t + 1, ref(`b${i}`), turnData);
      }
      if (r.chance(0.2)) putBinding.run(`b${i}`, owner, ref("/fixture"), JSON.stringify({ bindingId: `b${i}`, conversationId: owner, provider: "demo", unused: mixedMarker }));
      if (interrupted) for (let k = 0, n = r.int(3); k < n; k++) {
        const detail = r.pick([
          JSON.stringify({ userInput: { delivery: "pending", text: mixedMarker } }),
          JSON.stringify({ activity: { kind: "agent", agentId: "a" } }),
          JSON.stringify({ activity: { kind: "approval", decision: "pending" } }),
          ...(hostile ? ["{" + mixedMarker] : []),
        ]);
        if (detail.startsWith("{zz")) bad("malformed running item");
        putItem.run(`item-${i}-${k}`, owner, ref(extra.runId), mixedMarker, mixedMarker, ord++, ord, detail);
      }
    }
    // Rows the recovery reads whole.
    const putOutbox = sql.prepare("INSERT INTO outbox VALUES(?,?,?)");
    for (let i = 0, n = r.chance(0.3) ? r.int(4) : 0; i < n; i++) {
      const owner = textual.length ? r.pick(textual) : "missing";
      const state = r.pick(["queued", "sending", "uncertain", "sent"]);
      const message = JSON.stringify({ id: "o" + i, conversationId: owner, state, revision: 1, text: mixedMarker });
      const data = hostile ? r.pick([message, message, "null", "{" + mixedMarker, "7"]) : message;
      if (data !== message) bad("outbox row");
      putOutbox.run("o" + i, state, data);
    }
    const putQuestion = sql.prepare("INSERT INTO pending_questions VALUES(?,?)");
    for (let i = 0, n = r.chance(0.2) ? r.int(3) : 0; i < n; i++) {
      const owner = textual.length ? r.pick(textual) : "missing";
      const question = JSON.stringify({ approval: { id: "q" + i, conversationId: owner, questions: [{ question: mixedMarker }] } });
      let data = hostile ? r.pick([question, question, "null", "{" + mixedMarker, "[]"]) : question;
      // A question whose approval names another id than its row: refused with a dotted field
      // (approval.id), which must cross the worker as itself.
      if (hostile && data === question && m.chance(0.3)) data = JSON.stringify({ approval: { id: "other-" + i, conversationId: owner, questions: [{ question: mixedMarker }] } });
      if (data !== question) bad("question row");
      putQuestion.run("q" + i, data);
    }
    const putIngress = sql.prepare("INSERT INTO event_ingress(sequence,event_id,data) VALUES(?,?,?)");
    for (let i = 0, n = r.chance(0.2) ? r.int(4) : 0; i < n; i++) {
      // An admitted conversation, or an outbox update the projection checks against the stored row
      // (an empty id takes the installed falsy branch: the first active row).
      const owner = textual.length ? r.pick(textual) : "ingress-" + i;
      const event = r.chance(0.35)
        ? JSON.stringify({ type: "outbox.updated", conversationId: owner, message: { id: r.pick(["", "o0", "fresh" + i]), conversationId: owner, revision: r.pick([1, 2]), state: "queued", text: mixedMarker }, schemaVersion: 2, occurredAt: 1, eventId: "ingress-" + i })
        : JSON.stringify({ type: "conversation", conversation: chat("ingress-" + i), schemaVersion: 2, occurredAt: 1, eventId: "ingress-" + i });
      if (event.includes("outbox.updated")) features.add("admitted outbox update");
      // An admitted item event of a turn that has since ended: the replay drops it, with a warning.
      if (r.chance(0.3) && textual.length) {
        const owner = r.pick(textual), turn = "stale-turn-" + i;
        sql.prepare("INSERT OR IGNORE INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,?,?,?,1,1,?)")
          .run(turn, owner, "stale-run-" + i, "completed-" + mixedMarker, JSON.stringify({ id: turn, conversationId: owner, runId: "stale-run-" + i, status: "completed", selection: { provider: "demo" }, startSeq: 1, endSeq: 1 }));
        putIngress.run(100 + i, "stale-" + i, JSON.stringify({ type: "item.delta", conversationId: owner, itemId: "stale-item-" + i, context: { turnId: turn, runId: "stale-run-" + i }, text: mixedMarker, schemaVersion: 2, occurredAt: 1, eventId: "stale-" + i }));
        features.add("stale admitted event");
      }
      const data = hostile ? r.pick([event, event, "null", "{" + mixedMarker, "4"]) : event;
      if (data !== event) bad("ingress row");
      putIngress.run(i === 0 && r.chance(0.3) ? 0 : i + 1, ref("ingress-" + i), data);
    }
    const putFork = sql.prepare("INSERT INTO fork_operations VALUES(?,?,?)");
    for (let i = 0, n = r.chance(0.1) ? r.int(3) : 0; i < n; i++) {
      const owner = r.chance(0.3) ? Uint8Array.of(65 + i) : textual.length ? r.pick(textual) : "missing";
      let data = r.pick([JSON.stringify({ id: "f" + i, history: { copied: 0, total: 1 } }), JSON.stringify({ id: "f" + i }), ...(hostile ? ["{" + mixedMarker, "null"] : [])]);
      // A stored error on a fork operation: kept as it is, never composed into a reason.
      if (data === JSON.stringify({ id: "f" + i }) && m.chance(0.5)) data = JSON.stringify({ id: "f" + i, phase: "ready", error: fieldMarker });
      if (data.startsWith("{zz") || data === "null") bad("fork operation");
      putFork.run("f" + i, typeof owner === "string" ? ref(owner) : owner, data);
    }
    const putDiff = sql.prepare("INSERT INTO workspace_diffs VALUES(?,?,?,?)");
    for (let i = 0, n = r.chance(0.1) ? r.int(3) : 0; i < n; i++) {
      const owner = r.chance(0.3) ? String(65 + i) : textual.length ? r.pick(textual) : "missing";
      const diff = JSON.stringify({ runId: "w" + i, conversationId: owner, turnId: "t", state: r.pick(["live", "reconciling", "done"]), revision: 1 });
      const data = hostile ? r.pick([diff, diff, "{" + mixedMarker]) : diff;
      if (data !== diff) bad("workspace diff");
      putDiff.run("w" + i, ref(owner), ref("t"), data);
    }
    // A finished turn whose journal holds runs of appends to one part (what the worker folds some
    // seconds after the start): an item started, a part given text, then appends that follow each
    // other's revision, in one run or two. The turn brackets those events' sequence numbers.
    if (textual.length && m.chance(0.4)) {
      const owner = m.pick(textual), turn = "fold-turn-" + seed, item = "fold-item-" + seed;
      const put = sql.prepare("INSERT INTO events(conversation_id,event_id,data) VALUES(?,?,?) RETURNING seq");
      const at = (n, data) => Number(put.get(owner, `fold-${seed}-${n}`, JSON.stringify({ ...data, conversationId: owner, context: { turnId: turn, runId: "fold-run" }, schemaVersion: 2, eventId: `fold-${seed}-${n}`, occurredAt: n }))?.seq);
      const first = at(0, { type: "item.start", item: { id: item, conversationId: owner, runId: "fold-run", kind: "tool", title: mixedMarker, text: "", status: "running", provider: "demo" } });
      let last = first, revision = 0;
      for (let run = 0, runs = 1 + m.int(2); run < runs; run++) {
        for (let k = 0, n = 2 + m.int(4); k < n; k++) {
          last = at(10 + run * 10 + k, { type: "item.part", itemId: item, part: { id: "input", kind: "input", format: "json" }, operation: "append", baseRevision: revision, revision: revision + 1, text: mixedMarker.slice(0, 2 + k) });
          revision++;
        }
        // Between runs, an update of the row ends the first run.
        if (run + 1 < runs) last = at(10 + run * 10 + 9, { type: "item.update", itemId: item, patch: { status: "running" } });
      }
      last = at(99, { type: "item.complete", itemId: item, status: "completed" });
      const data = { id: turn, conversationId: owner, runId: "fold-run", status: "completed", workspace: "/fixture", providerInstanceId: "demo:default", selection: { provider: "demo", model: "m", effort: "", fast: false }, sessionBindingId: null, native: {}, startSeq: first, endSeq: last };
      putTurn.run(turn, owner, "fold-run", "completed", first, last, null, JSON.stringify(data));
      features.add("journal to fold");
      // The turn's timeline: enough finished records to read in several pages, both ways.
      const putDone = sql.prepare("INSERT OR IGNORE INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq,detail) VALUES(?,?,'fold-run',?,?,?,'completed','demo',?,?,?)");
      for (let k = 0, n = 5 + m.int(4); k < n; k++)
        putDone.run(`fold-record-${seed}-${k}`, owner, m.pick(["assistant", "tool", "user"]), mixedMarker, mixedMarker + k, ord++, last, JSON.stringify({}));
      features.add("timeline in pages");
    }
    // A chat whose last turn has a native checkpoint: a fork point can be read from it (the
    // on-demand battery). Its key sorts after every other, so no page boundary moves.
    if (m.chance(0.5)) {
      const id = "zzzz-fork-source-" + seed, turn = "fork-turn-" + seed;
      putChat.run(id, JSON.stringify(chat(id, { provider: "codex", model: "m" })));
      const data = { id: turn, conversationId: id, runId: "fork-run-" + seed, status: "completed", workspace: "/fixture", providerInstanceId: "codex:default", selection: { provider: "codex", model: "m", effort: "", fast: false }, sessionBindingId: null, native: { sessionId: "session-" + seed }, checkpoint: { kind: "codex-turn" }, startSeq: 1, endSeq: 2 };
      putTurn.run(turn, id, "fork-run-" + seed, "completed", 1, 2, null, JSON.stringify(data));
      features.add("fork point to read");
    }
    // A forward alias at the page boundary, by physical sort position: the 256th row names a chat
    // just after the 257th row's key, so the installed cursor skips one row and still ends.
    if (alias) {
      const at = (n) => sql.prepare("SELECT rowid AS r,id,data FROM conversations ORDER BY id,rowid LIMIT 1 OFFSET ?").get(n);
      const last = at(255), next = at(256);
      let payload;
      try { payload = last && JSON.parse(String(last.data)); } catch { payload = undefined; }
      if (next && typeof next.id === "string" && payload && typeof payload === "object" && !Array.isArray(payload)) {
        payload.id = next.id + "~" + mixedMarker;
        let text;
        try { text = JSON.stringify(payload); } catch { text = undefined; } // a value too deep to write back
        if (text !== undefined) {
          sql.prepare("UPDATE conversations SET data=? WHERE rowid=?").run(text, last.r);
          features.add("forward alias at the page boundary");
        }
      }
    }
    sql.exec("COMMIT");
  } finally {
    db.close();
  }
  if (hostile) features.add("hostile");
  return { source, folder, features: [...features].sort(), clean: () => rmSync(folder, { recursive: true, force: true }) };
}
