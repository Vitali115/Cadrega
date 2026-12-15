import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createZstdDecompress } from "node:zlib";
import type { RpcMessage } from "../../../../providers/src/json-rpc";
import type { ReadReport, SourceImage, SourceTurn } from "../source";
import { firstRecord, rolloutLines, type RolloutFile } from "./files";
import { activatedThreads, injectedContext, legacyCall, liveItem, userMessage } from "./items";

/**
 * One thread's records in order (docs/import.md). Codex keeps a thread's
 * history paginated: each file after the first starts with a `session_meta`
 * whose `history_base` names the records before it (the same thread's
 * earlier file up to an ordinal, or for a fork, its parent's), so a thread is
 * its base's records below that ordinal, then its own files, each up to where
 * the next one takes over.
 */
export async function* threadRecords(
  files: Map<string, RolloutFile[]>,
  threadId: string,
  bound = Number.POSITIVE_INFINITY,
  depth = 0,
): AsyncGenerator<{ record: any; inherited: boolean; key: string }> {
  const own = files.get(threadId);
  if (!own?.length || depth > 16) return;
  // A record's identity is what it is (docs/import.md, «Il journal»): see `contentKey`.
  const seen = new Map<string, number>();
  const metas = await Promise.all(own.map((f) => firstRecord(f.path)));
  // A sub-agent's rollout may begin with a copy of its parent's history, which Codex marks:
  // below that ordinal the records are the parent's context, not the child's work.
  const copiedBelow = Number(metas[0]?.payload?.subagent_history_start_ordinal ?? Number.NEGATIVE_INFINITY);
  const base = metas[0]?.payload?.history_base;
  if (base && typeof base.thread_id === "string" && base.thread_id !== threadId)
    for await (const r of threadRecords(files, base.thread_id, Math.min(bound, Number(base.end_ordinal_exclusive ?? Infinity)), depth + 1))
      yield { record: r.record, inherited: true, key: r.key };
  for (const [i, file] of own.entries()) {
    const next = metas[i + 1]?.payload?.history_base;
    const limit = Math.min(bound, next?.thread_id === threadId ? Number(next.end_ordinal_exclusive ?? Infinity) : Infinity);
    const { lines, close } = rolloutLines(file.path);
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue; // a line Codex was still writing
        }
        if (typeof record.ordinal === "number" && record.ordinal >= limit) break;
        const copied = typeof record.ordinal === "number" && record.ordinal < copiedBelow && record.type !== "session_meta";
        yield { record, inherited: depth > 0 || copied, key: contentKey(threadId, record, seen) };
      }
    } finally {
      close();
    }
  }
}

/**
 * A digest of what a value is, never of how it was written: objects with their keys sorted at
 * every depth, arrays in their order. A file rewritten with its properties in another order
 * keeps every key and every fingerprint.
 */
const digest = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : canonical(value)).digest("hex").slice(0, 16);
const canonical = (value: unknown) =>
  JSON.stringify(value ?? null, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
/**
 * A record's identity, from what it is and never from where it sits: its thread, then the
 * item's id, the call's id, the turn's id or (for the words older rollouts keep without an
 * id) its kind and a digest of its text; and, for the rare record whose identity repeats in
 * the thread, how many came before it. A file Codex rewrites or migrates (a record inserted,
 * ordinals added, timestamps written another way, compressed or not) keeps every key.
 */
function contentKey(owner: string, record: any, seen: Map<string, number>) {
  const p = record.payload ?? {};
  let base: string;
  if (record.type === "event_msg") {
    if (p.type === "item_completed" && typeof p.item?.id === "string" && p.item.id) base = `item:${p.item.id}`;
    else if (typeof p.turn_id === "string" && /^(task_started|task_complete|turn_aborted)$/.test(String(p.type))) base = `${p.type}:${p.turn_id}`;
    else base = `${p.type}:${digest(p.message ?? p.text ?? p.item ?? p)}`;
  } else if (record.type === "response_item") {
    const call = typeof p.call_id === "string" ? p.call_id : "";
    if (call && /^(function_call|custom_tool_call|local_shell_call)$/.test(String(p.type))) base = `call:${call}`;
    else if (call && /_output$/.test(String(p.type))) base = `output:${call}`;
    else if (typeof p.id === "string" && p.id) base = `ri:${p.type}:${p.id}`;
    else base = `ri:${p.type}:${p.role ?? ""}:${digest(p.content ?? p.summary ?? p.action ?? p)}`;
  } else base = `${record.type}:${digest(p)}`;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return `${owner}:${base}${n ? `~${n}` : ""}`;
}

const time = (value: unknown, fallback: number) => {
  if (typeof value === "number" && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (!Number.isNaN(t)) return t;
  }
  return fallback;
};

/** `print`: a digest of the content of the record the key names, to see that it changed under the same key. */
type Frame = { at: number; key: string; print?: string; message: RpcMessage };
type Message = { text: string; at: number; images: SourceImage[]; key: string; print?: string };
interface Building {
  id: string;
  startedAt: number;
  last: number;
  model?: string;
  effort?: string;
  cwd?: string;
  /** Opened by a person's message in an older rollout, with no `task_started`. */
  legacy: boolean;
  inherited: boolean;
  /** What the modern lifecycle carries: `item_completed`. */
  messages: Message[];
  frames: Frame[];
  /** What older rollouts carry: `user_message`, `agent_message`, response items. */
  legacyMessages: Message[];
  responseMessages: Message[];
  legacyFrames: (Frame & { from: "event" | "response" | "tool"; role?: "assistant" | "reasoning" })[];
  calls: Map<string, { at: number; key: string; print: string; call: any }>;
  /** It has `item_completed` rows: its older shapes are copies, no longer kept. */
  modern: boolean;
}


const QUIET_MS = 10 * 60_000;

/**
 * The turns of a thread, assembled from its records (docs/import.md, «I turni»).
 *
 * - Modern rollouts: `task_started` opens a turn, `item_completed` fills it,
 *   `task_complete` or `turn_aborted` closes it.
 * - Older ones (Codex up to about 0.99 persisted neither the start nor the end
 *   of a turn): a person's `user_message` opens one and the next closes it;
 *   `agent_message`, `agent_reasoning` and the response items' tool calls fill
 *   it. A thread continued after an upgrade has both, one after the other; a
 *   turn that has both shapes is read from the modern one only.
 * - `thread_rolled_back` takes the last turns away, as Codex does: they are
 *   resolved before any turn is given.
 * - A turn with no end yet is given with `final: false` once the thread has
 *   been quiet for ten minutes: the importer shows it and reads it again.
 *
 * With `children`, the turns of the sub-agents it started are folded into the
 * parent's turns as their frames, by time. Turns before `after` are read the
 * same way, sub-agents included, and only not given: a resumed reading gives
 * the same frames as a whole one.
 */
export async function* threadTurns(
  files: Map<string, RolloutFile[]>,
  threadId: string,
  options: { after?: string | null; children?: boolean; now?: number; cut: { chars: number }; report?: ReadReport; own?: boolean },
): AsyncGenerator<SourceTurn> {
  const report = options.report ?? { dropped: [], afterFound: false, legacyTurns: 0, unplaced: 0, records: 0, words: 0 };
  const now = options.now ?? Date.now();
  const lastWrite = Math.max(0, ...(files.get(threadId) ?? []).map((f) => f.mtime));
  const dropped = await rolledBack(files, threadId);
  report.dropped = [...dropped];
  let skipping = !!options.after;
  report.afterFound = !options.after;
  const assembler = new Assembler(threadId, options.cut);
  const children = new Map<string, ChildReader>();
  const fold = async (into: Building, t: number, closing: boolean) => {
    for (const child of children.values())
      for (let next = await child.peek(); next && (closing ? next.startedAt <= t : next.endedAt <= t); next = await child.peek()) {
        into.frames.push(...child.frames(next));
        child.advance();
      }
  };
  assembler.beforeItem = options.children ? fold : undefined;
  assembler.activated = options.children
    ? (child) => {
        if (!children.has(child) && files.has(child)) children.set(child, new ChildReader(files, child, options.cut));
      }
    : undefined;
  const give = async (done: Building | null, status: SourceTurn["status"], at: number, final: boolean): Promise<SourceTurn | null> => {
    if (!done) return null;
    // A turn still open keeps its sub-agents' later work for when it is read again.
    if (options.children) await fold(done, Math.max(at, done.last), final);
    const turn = assembler.finish(done, status, at, final);
    if (done.legacy) report.legacyTurns++;
    if (skipping) {
      if (done.id === options.after) {
        skipping = false;
        report.afterFound = true;
      }
      return null;
    }
    if (dropped.has(done.id)) return null;
    return turn;
  };
  try {
    for await (const { record, inherited, key } of threadRecords(files, threadId)) {
      // A sub-agent read beside its parent is its own work only: the context it inherited
      // (its parent's records, by history_base or copied below its start) is the parent's.
      if (options.own && inherited) continue;
      report.records++;
      const closed = await assembler.record(record, key, inherited);
      for (const c of closed) {
        const t = await give(c.turn, c.status, c.at, true);
        if (t) yield t;
      }
    }
    const open = assembler.open;
    if (open && now - lastWrite >= QUIET_MS) {
      // An older rollout never wrote ends: its last turn ends with the file. A modern
      // turn without its end may still be at work: it is given, but not as final.
      const t = await give(assembler.take(), open.legacy ? "completed" : "interrupted", open.last, open.legacy);
      if (t) yield t;
    }
    report.unplaced += assembler.unplaced;
    report.words += assembler.words;
  } finally {
    for (const child of children.values()) await child.close();
  }
}

/** The ids of the turns a `thread_rolled_back` took away, read before any turn is given. */
async function rolledBack(files: Map<string, RolloutFile[]>, threadId: string): Promise<Set<string>> {
  // Most threads never rolled back: one look at the raw bytes says so, remembered per file.
  let any = false;
  for (const file of await chainFiles(files, threadId)) {
    const key = `${file.path}:${file.mtime}:${file.bytes}`;
    let found = rollbacks.get(key);
    if (found === undefined) {
      found = await contains(file.path, '"thread_rolled_back"');
      if (rollbacks.size > 10_000) rollbacks.clear();
      rollbacks.set(key, found);
    }
    if ((any = found)) break;
  }
  const dropped = new Set<string>();
  if (!any) return dropped;
  const assembler = new Assembler(threadId, { chars: 0 }, true);
  const order: string[] = [];
  for await (const { record, inherited, key } of threadRecords(files, threadId)) {
    const isRollback = record.type === "event_msg" && record.payload?.type === "thread_rolled_back";
    if (isRollback) {
      const open = assembler.take();
      if (open) order.push(open.id);
      const n = Math.max(0, Number(record.payload.num_turns ?? 0));
      for (let i = 0, k = order.length - 1; i < n && k >= 0; k--) {
        if (dropped.has(order[k]!)) continue;
        dropped.add(order[k]!);
        i++;
      }
      continue;
    }
    for (const c of await assembler.record(record, key, inherited)) order.push(c.turn.id);
  }
  return dropped;
}

const rollbacks = new Map<string, boolean>();
/** Whether a rollout's bytes (decompressed) hold `needle`, without splitting them into lines. */
async function contains(path: string, needle: string) {
  const file = createReadStream(path, { flags: "r", highWaterMark: 1 << 20 });
  const input = path.endsWith(".zst") ? file.pipe(createZstdDecompress()) : file;
  file.on("error", (error) => input.destroy(error));
  const target = Buffer.from(needle);
  let carry: Buffer = Buffer.alloc(0);
  try {
    for await (const chunk of input as AsyncIterable<Buffer>) {
      const joined = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      if (joined.includes(target)) return true;
      carry = joined.subarray(Math.max(0, joined.length - target.length + 1));
    }
    return false;
  } catch {
    return false;
  } finally {
    file.destroy();
    if (input !== file) input.destroy();
  }
}

/** The files a thread is read from, its bases' included. */
async function chainFiles(files: Map<string, RolloutFile[]>, threadId: string, seen = new Set<string>()): Promise<RolloutFile[]> {
  if (seen.has(threadId) || seen.size > 16) return [];
  seen.add(threadId);
  const own = files.get(threadId) ?? [];
  const base = own.length ? (await firstRecord(own[0]!.path))?.payload?.history_base : undefined;
  const parent = base && typeof base.thread_id === "string" && base.thread_id !== threadId ? await chainFiles(files, base.thread_id, seen) : [];
  return [...parent, ...own];
}

/**
 * The state machine of a thread's records: one record in, the turns it closed
 * out. The same machine reads the rollbacks first (`light`, no rows) and the
 * turns after, so both agree on every turn and its id.
 */
class Assembler {
  open: Building | null = null;
  private context: { id?: string; model?: string; effort?: string; cwd?: string } = {};
  /** Turns already closed: a record that names one again never opens it twice. */
  private closed = new Set<string>();
  /** Turns a `task_started` opened: an item naming any other turn is no turn of its own. */
  private started = new Set<string>();
  /** Words of an agent that came with no turn open: counted, said by the importer. */
  unplaced = 0;
  /** Records of a person's words seen, in any shape. */
  words = 0;
  beforeItem?: (into: Building, t: number, closing: boolean) => Promise<void>;
  activated?: (thread: string) => void;
  /** The record being read, and the digest of its content, made only for one that gives rows. */
  private payload: unknown;
  private printed: string | undefined;
  private get print() {
    return (this.printed ??= digest(this.payload));
  }
  constructor(
    private threadId: string,
    private cut: { chars: number },
    private light = false,
  ) {}

  private start(id: string, at: number, inherited: boolean, legacy: boolean): Building {
    const turn: Building = {
      id,
      startedAt: at,
      last: at,
      ...(this.context.id === id || (legacy && !this.context.id) ? { model: this.context.model, effort: this.context.effort, cwd: this.context.cwd } : {}),
      legacy,
      inherited,
      messages: [],
      frames: [],
      legacyMessages: [],
      responseMessages: [],
      legacyFrames: [],
      calls: new Map(),
      modern: false,
    };
    this.open = turn;
    return turn;
  }
  take() {
    const open = this.open;
    this.open = null;
    if (open) this.closed.add(open.id);
    return open;
  }
  private end(status: SourceTurn["status"], at: number) {
    const turn = this.take();
    return turn ? [{ turn, status, at }] : [];
  }

  async record(record: any, key: string, inherited: boolean): Promise<{ turn: Building; status: SourceTurn["status"]; at: number }[]> {
    const p = record.payload ?? {};
    // A record's content is its payload: a timestamp written another way, or an ordinal added, is the same record.
    this.payload = p;
    this.printed = undefined;
    const at = time(record.timestamp, this.open?.last ?? 0);
    const out: { turn: Building; status: SourceTurn["status"]; at: number }[] = [];
    if (record.type === "turn_context") {
      this.context = { id: p.turn_id, model: p.model, effort: p.effort, cwd: p.cwd };
      const t = this.open;
      if (t && (t.id === p.turn_id || (!p.turn_id && t.legacy))) Object.assign(t, { model: p.model ?? t.model, effort: p.effort ?? t.effort, cwd: p.cwd ?? t.cwd });
      return out;
    }
    if (record.type === "response_item") {
      this.response(p, at, key);
      return out;
    }
    if (record.type !== "event_msg") return out;
    switch (p.type) {
      case "task_started": {
        if (typeof p.turn_id !== "string" || this.closed.has(p.turn_id)) return out;
        this.started.add(p.turn_id);
        if (this.open && this.open.id !== p.turn_id) out.push(...this.end(this.open.legacy ? "completed" : "interrupted", this.open.last));
        if (!this.open) this.start(p.turn_id, time(p.started_at, at), inherited, false);
        return out;
      }
      case "task_complete":
      case "turn_aborted": {
        const t = this.open;
        if (!t) return out;
        if (p.turn_id && p.turn_id !== t.id && !t.legacy) return out;
        // An older Codex wrote `turn_aborted` with no turn id: it ends the turn under way.
        out.push(...this.end(p.type === "task_complete" ? "completed" : "interrupted", time(p.completed_at, at)));
        return out;
      }
      case "thread_rolled_back": {
        if (this.open) out.push(...this.end(this.open.legacy ? "completed" : "interrupted", this.open.last));
        return out;
      }
      case "user_message": {
        const message = { text: String(p.message ?? ""), at, images: legacyImages(p), key, print: this.print };
        if (!message.text.trim() && !message.images.length) return out;
        this.words++;
        if (this.open && !this.open.legacy) {
          this.open.legacyMessages.push(message);
          this.open.last = Math.max(this.open.last, at);
          return out;
        }
        // An older rollout: the person's message is where a turn begins.
        if (this.open) out.push(...this.end("completed", this.open.last));
        const t = this.start(`legacy:${key}`, at, inherited, true);
        t.legacyMessages.push(message);
        return out;
      }
      case "agent_message":
      case "agent_reasoning": {
        const words = String(p.message ?? p.text ?? "");
        if (!words.trim()) return out;
        const t = this.open ?? (this.unplaced++, null);
        if (!t || this.light || t.modern) return out;
        t.last = Math.max(t.last, at);
        const item = p.type === "agent_message" ? { type: "agentMessage", id: `legacy-agent:${key}`, text: words, ...(p.phase ? { phase: p.phase } : {}) } : { type: "reasoning", id: `legacy-reasoning:${key}`, summary: [words], content: [] };
        t.legacyFrames.push({ at, key, print: this.print, from: "event", role: p.type === "agent_message" ? "assistant" : "reasoning", message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item } } });
        return out;
      }
      case "error": {
        if (this.open && !this.light) this.open.frames.push({ at, key, print: this.print, message: { method: "error", params: { threadId: this.threadId, turnId: this.open.id, error: { message: String(p.message ?? "Errore") } } } });
        return out;
      }
      case "item_completed":
        break;
      default:
        return out;
    }
    if (!p.item) return out;
    let t = this.open;
    // An item that comes after its turn ended (Codex writes one now and then) joins the turn under way.
    if (typeof p.turn_id === "string" && this.closed.has(p.turn_id) && (!t || t.id !== p.turn_id)) {
      if (!t) return out;
    } else if (t?.legacy && !(typeof p.turn_id === "string" && this.started.has(p.turn_id))) {
      // An older rollout's turn has no start of its own: an item naming a turn no
      // `task_started` opened (Codex 0.99 kept item_completed only for plans) is part of it.
    } else if (!t || (typeof p.turn_id === "string" && p.turn_id !== t.id)) {
      // An item of a turn whose start the file does not hold: it opens one.
      if (t) out.push(...this.end(t.legacy ? "completed" : "interrupted", t.last));
      t = this.start(String(p.turn_id ?? `${this.threadId}:${key}`), at, inherited, false);
    }
    const itemAt = time(p.started_at_ms, at);
    t.last = Math.max(t.last, time(p.completed_at_ms, at));
    if (this.light) return out;
    // A turn's shape is its own lifecycle: one a `task_started` opened is modern from its first
    // item, a plan included (Codex's plan mode keeps the raw answer only as a response item, which
    // the plan already shows). In an older turn, opened by a person's message, a plan is the one
    // item that Codex 0.99 also kept: it changes nothing of the turn's shape.
    if (!t.modern && (p.item.type !== "Plan" || !t.legacy)) {
      // From here the turn's response items only repeat its rows: they are not kept.
      t.modern = true;
      t.legacyFrames = [];
      t.calls.clear();
      t.responseMessages = [];
    }
    if (p.item.type === "UserMessage") {
      this.words++;
      const message = userMessage(p.item);
      if (message.text.trim() || message.images.length) t.messages.push({ ...message, at: itemAt, key, print: this.print });
      return out;
    }
    await this.beforeItem?.(t, itemAt, false);
    const item = liveItem(p.item, this.cut);
    if (item) t.frames.push({ at: itemAt, key, print: this.print, message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item } } });
    for (const child of activatedThreads(p.item)) this.activated?.(child);
    return out;
  }

  /** Response items: in a modern turn a copy of what `item_completed` says; in an older one, its tools and its words. */
  private response(p: any, at: number, key: string) {
    const t = this.open;
    if (!t || this.light || t.modern) return;
    t.last = Math.max(t.last, at);
    switch (p.type) {
      case "message": {
        const words = (Array.isArray(p.content) ? p.content : []).map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
        if (!words.trim()) return;
        if (p.role === "user") {
          if (!injectedContext(words)) t.responseMessages.push({ text: words, at, images: [], key, print: this.print });
        } else if (p.role === "assistant")
          t.legacyFrames.push({ at, key, print: this.print, from: "response", role: "assistant", message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item: { type: "agentMessage", id: `legacy-response:${key}`, text: words, ...(p.phase ? { phase: p.phase } : {}) } } } });
        return;
      }
      case "reasoning": {
        const summary = (Array.isArray(p.summary) ? p.summary : []).map((s: any) => String(s?.text ?? "")).filter((s: string) => s.trim());
        if (summary.length) t.legacyFrames.push({ at, key, print: this.print, from: "response", role: "reasoning", message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item: { type: "reasoning", id: `legacy-summary:${key}`, summary, content: [] } } } });
        return;
      }
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call": {
        const id = String(p.call_id ?? p.id ?? `call:${key}`);
        t.calls.set(id, { at, key, print: this.print, call: { ...p, id } });
        return;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const id = String(p.call_id ?? "");
        const call = t.calls.get(id);
        if (!call) return;
        t.calls.delete(id);
        const item = legacyCall(call.call, p.output ?? "", this.cut);
        // The row is the call's: its content is the call's record.
        if (item) t.legacyFrames.push({ at: call.at, key: call.key, print: call.print, from: "tool", message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item } } });
        return;
      }
      case "web_search_call": {
        const item = legacyCall({ ...p, id: String(p.id ?? `search:${key}`) }, "", this.cut);
        if (item) t.legacyFrames.push({ at, key, print: this.print, from: "tool", message: { method: "item/completed", params: { threadId: this.threadId, turnId: t.id, item } } });
        return;
      }
    }
  }

  /** The turn as given: modern rows where it has them, otherwise its older shapes, never both. */
  finish(done: Building, status: SourceTurn["status"], at: number, final: boolean): SourceTurn {
    // Its shape is what it has: rows of a modern turn (a plan alone is not one), or the person's modern message.
    const modern = done.modern || done.messages.length > 0;
    let frames = done.frames;
    if (!modern) {
      // Calls whose output never came: shown, interrupted.
      for (const { at: callAt, key, print, call } of done.calls.values()) {
        const item = legacyCall(call, undefined, this.cut);
        if (item) done.legacyFrames.push({ at: callAt, key, print, from: "tool", message: { method: "item/completed", params: { threadId: this.threadId, turnId: done.id, item } } });
      }
      const has = (role: "assistant" | "reasoning") => done.legacyFrames.some((f) => f.from === "event" && f.role === role);
      // A plan Codex kept as an item comes with no event of its own: its raw copy is in the
      // answer, between <proposed_plan> tags. That copy goes; the rest of the answer stays.
      const plans = done.frames.filter((f) => f.message.params?.item?.type === "plan").map((f) => String(f.message.params.item.text ?? "").trim());
      const legacy = done.legacyFrames
        .filter((f) => f.from !== "response" || !has(f.role!))
        .flatMap((f) => (f.role === "assistant" && plans.length ? withoutPlan(f, plans) : [f]))
        .sort((a, b) => a.at - b.at);
      frames = [...done.frames, ...legacy.map(({ at: frameAt, key, print, message }) => ({ at: frameAt, key, print, message }))].sort((a, b) => a.at - b.at);
    }
    const messages = done.messages.length ? done.messages : done.legacyMessages.length ? done.legacyMessages : done.responseMessages;
    return {
      id: done.id,
      startedAt: done.startedAt,
      endedAt: Math.max(at, done.startedAt),
      status,
      final,
      ...(done.legacy || !modern ? { legacy: true } : {}),
      ...(done.model ? { model: done.model } : {}),
      ...(done.effort ? { effort: done.effort } : {}),
      ...(done.cwd ? { cwd: done.cwd } : {}),
      messages,
      frames,
      cut: 0,
      ...(done.inherited ? { inherited: true } : {}),
    };
  }
}

/** An older answer without the copy of a plan already kept as a plan item; nothing when that was all of it. */
function withoutPlan<T extends { message: RpcMessage }>(frame: T, plans: string[]): T[] {
  const item = frame.message.params?.item;
  const text = String(item?.text ?? "");
  const rest = text
    .replace(/<proposed_plan>([\s\S]*?)<\/proposed_plan>/g, (block, inner: string) => (plans.includes(inner.trim()) ? "" : block))
    .trim();
  if (!rest || plans.includes(rest)) return [];
  if (rest === text.trim()) return [frame];
  return [{ ...frame, message: { ...frame.message, params: { ...frame.message.params, item: { ...item, text: rest } } } }];
}

/** The images an older `user_message` carried: data URLs, or files by path. */
function legacyImages(p: any): SourceImage[] {
  const out: SourceImage[] = [];
  for (const [i, url] of (Array.isArray(p.images) ? p.images : []).entries()) {
    const m = typeof url === "string" ? /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(url) : null;
    if (m) out.push({ kind: "data", data: Buffer.from(m[2]!, "base64"), name: `immagine-${i + 1}.${m[1]!.split("/")[1]!.replace("jpeg", "jpg")}` });
  }
  for (const path of Array.isArray(p.local_images) ? p.local_images : []) if (typeof path === "string") out.push({ kind: "file", path });
  return out;
}

/** A sub-agent's thread, read a turn at a time beside its parent's. */
class ChildReader {
  private source: AsyncGenerator<SourceTurn>;
  private next: SourceTurn | null | undefined;
  constructor(files: Map<string, RolloutFile[]>, private threadId: string, cut: { chars: number }) {
    // A sub-agent's own sub-agents stay in their own thread: one level is folded.
    this.source = threadTurns(files, threadId, { children: false, own: true, now: Number.POSITIVE_INFINITY, cut });
  }
  async peek() {
    if (this.next === undefined) this.next = (await this.source.next()).value ?? null;
    return this.next;
  }
  advance() {
    this.next = undefined;
  }
  frames(turn: SourceTurn): Frame[] {
    const threadId = this.threadId;
    // A child turn's start and its end (by how it ended): an end seen open, then whole, is two.
    return [
      { at: turn.startedAt, key: `${threadId}:mark:${turn.id}:start`, message: { method: "turn/started", params: { threadId, turn: { id: turn.id } } } },
      ...turn.frames.map((f) => ({ at: f.at, key: f.key, print: f.print, message: { ...f.message, params: { ...f.message.params, threadId } } })),
      { at: turn.endedAt, key: `${threadId}:mark:${turn.id}:end:${turn.final ? turn.status : "open"}`, message: { method: "turn/completed", params: { threadId, turn: { id: turn.id, status: turn.status === "completed" ? "completed" : turn.status } } } },
    ];
  }
  async close() {
    await this.source.return(undefined);
  }
}
