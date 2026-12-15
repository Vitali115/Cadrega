import { person } from "../../shared/src/processes";
import { signalProcessTree } from "../../shared/src/process-tree";
import { holdTree, identify, ownerChat } from "../../terminal/src/held";
import type { ProcessIdentity } from "../../terminal/src/processes";
import { reportLeftovers } from "../../terminal/src/leftovers";
import { launchArgs, launchEnv, programLaunch, type ProgramLaunch } from "./windows-shim";
import { z } from "zod";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
export interface RpcMessage {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { message: string; code?: number; data?: unknown };
}
/** Preserve the native error's structured evidence without changing its message. */
export class RpcRequestError extends Error {
  constructor(readonly code: number | undefined, message: string, readonly data?: unknown) {
    super(message);
    this.name = "RpcRequestError";
  }
}
const rpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0").optional(), id: z.union([z.number().finite(), z.string()]).optional(),
  method: z.string().min(1).optional(), params: z.unknown().optional(), result: z.unknown().optional(),
  error: z.object({ message: z.string(), code: z.number().optional(), data: z.unknown().optional() }).optional(),
}).refine(message => message.id !== undefined || message.method !== undefined, "RPC frame has no identity");
const MAX_OUTBOUND_BYTES = 64 * 1024 * 1024;
/**
 * The largest line a provider may send, in bytes. One number for every kind of frame, and why:
 * - a notification or a server request carries at most one item, and the largest legitimate
 *   item is an inline image (a screenshot in a tool result, a generated image): the widest line
 *   in the person's Grok sessions is 1.3 MB, Codex cuts a command's output near 67 KB
 *   (measured 26 Nov 2026, docs/limits.md › «Frame dei provider»);
 * - an answer to a resume or a load is small once the history stays out of it: Codex's
 *   `thread/resume` with `excludeTurns` answered 14 KB for a thread whose full answer was
 *   18.8 MB; ACP replays a session one update per line;
 * - a line this big is held once as bytes and once as text, and parsed on the core's one loop
 *   that serves every chat: the 18.8 MB answer parsed in 26 ms.
 * A line over it is read past without being kept (`ProviderFrameTooLarge`).
 */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** The longest `id` or `method` token kept whole while a line is read past its limit. */
const IDENTITY_TOKEN_BYTES = 256;
/**
 * A provider's line over its limit, read past without being kept: only the request it answered
 * fails with it, or the one notification is dropped; the channel goes on.
 */
export class ProviderFrameTooLarge extends Error {
  constructor(
    /** The request it answered, or the notification's or server request's own method. */
    readonly method: string | undefined,
    readonly bytes: number,
    readonly limit: number,
    readonly kind: "response" | "notification" | "request" | "unknown",
  ) {
    super(`Provider protocol frame${method ? ` (${method})` : ""} of ${megabytes(bytes)} exceeded the ${megabytes(limit)} limit`);
    this.name = "ProviderFrameTooLarge";
  }
}
const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
/**
 * What a provider's process is started with beyond its stdio. macOS and Linux, as always: a process
 * group of its own when it is ended by its group (`detached`), nothing otherwise. Windows: never
 * `detached` (there it would open a console of its own) and no window shown (`windowsHide`); its
 * tree is ended by taskkill (shared/src/process-tree.ts), which needs no group.
 */
export function providerSpawnOptions(processGroup: boolean | undefined, platform: NodeJS.Platform = process.platform): { detached?: true; windowsHide?: true } {
  if (platform === "win32") return { windowsHide: true };
  return processGroup ? { detached: true } : {};
}
/** A line read past its limit and dropped: who it was, as far as its own bytes say it exactly. */
export interface OversizedFrame {
  kind: ProviderFrameTooLarge["kind"];
  id?: number | string;
  method?: string;
  bytes: number;
  limit: number;
  /** A server request the error reply could not be queued for: the provider waits on it until its own timeout. */
  unanswered?: true;
}
/** Keys of a JSON-RPC frame's first level that say what it is. */
const FRAME_KEYS = new Set(["id", "method", "params", "result", "error"]);
/**
 * Reads a line as its bytes come, keeping only what says whose it is: the frame keys it meets at
 * the root object's first level, and the whole tokens of the `id` and `method` values there, each
 * decoded by `JSON.parse` of its own complete token (`1e1` is 10, a key written `"\u0069d"` is
 * `id`), wherever they sit in the line. Strings and escapes are followed and nesting is counted, so
 * nothing nested or quoted is taken for them. A token longer than 256 bytes, or not complete, is not
 * known. Memory: the two tokens, whatever the line's size.
 */
class FrameScanner {
  bytes = 0;
  private depth = 0;
  private root: "none" | "object" | "other" = "none";
  private inString = false;
  private escape = false;
  /** Where the root object's first level stands. */
  private phase: "key" | "colon" | "value" | "after" = "key";
  private capture: "key" | "value" | null = null;
  private token: number[] = [];
  private tooLong = false;
  private key: string | undefined;
  readonly keys = new Set<string>();
  readonly values = new Map<"id" | "method", { value: unknown } | null>();
  last = -1;
  feed(chunk: Buffer) {
    this.bytes += chunk.length;
    const n = chunk.length;
    if (n) this.last = chunk[n - 1]!;
    let i = 0;
    while (i < n) {
      // A root that is no object, or one already closed, says nothing more.
      if (this.root === "other" || (this.root === "object" && this.depth === 0)) return;
      if (this.inString) {
        if (this.escape) {
          // The byte an escape names, whatever it is.
          if (this.capture) this.push(chunk[i]!);
          this.escape = false;
          i++;
          continue;
        }
        if (this.capture) {
          const b = chunk[i++]!;
          this.push(b);
          if (b === 0x5c) this.escape = true;
          else if (b === 0x22) {
            this.inString = false;
            this.end();
          }
          continue;
        }
        // A string nobody keeps: run to its closing quote, an escape skipping the byte after it.
        let j = i;
        for (const stop = Math.min(n, i + 64); j < stop; ) {
          const b = chunk[j]!;
          if (b === 0x22) break;
          j += b === 0x5c ? 2 : 1;
        }
        if (j >= i + 64) {
          // A long one: the next quote with no backslash before it ends it; else byte by byte.
          const quote = chunk.indexOf(0x22, j);
          const slash = chunk.indexOf(0x5c, j);
          if (quote >= 0 && (slash < 0 || slash > quote)) j = quote;
          else
            while (j < n) {
              const b = chunk[j]!;
              if (b === 0x22) break;
              j += b === 0x5c ? 2 : 1;
            }
        }
        if (j >= n) {
          // The string goes on in the next chunk; an escape cut at the edge names its first byte.
          this.escape = j > n;
          i = n;
          continue;
        }
        this.inString = false;
        i = j + 1;
        continue;
      }
      if (this.depth >= 2 && !this.capture) {
        // Deeper than the first level only strings and brackets matter, until it comes back to it.
        for (; i < n; i++) {
          const b = chunk[i]!;
          if (b === 0x22) {
            this.inString = true;
            i++;
            break;
          }
          if (b === 0x7b || b === 0x5b) this.depth++;
          else if ((b === 0x7d || b === 0x5d) && --this.depth === 1) {
            i++;
            break;
          }
        }
        continue;
      }
      const b = chunk[i++]!;
      const space = b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
      if (this.capture === "value") {
        // A number, true, false or null ends at a delimiter, which then counts as itself.
        if (!space && b !== 0x2c && b !== 0x7d && b !== 0x5d) {
          this.push(b);
          continue;
        }
        this.end();
      }
      if (space) continue;
      if (this.root === "none") {
        this.root = b === 0x7b ? "object" : "other";
        if (b === 0x7b) this.depth = 1;
        continue;
      }
      if (this.root !== "object" || this.depth === 0) continue;
      if (b === 0x22) {
        this.inString = true;
        if (this.depth === 1 && this.phase === "key") this.begin("key", b);
        else if (this.depth === 1 && this.phase === "value") this.value(b);
      } else if (b === 0x7b || b === 0x5b) {
        if (this.depth === 1 && this.phase === "value") this.value(-1);
        this.depth++;
      } else if (b === 0x7d || b === 0x5d) this.depth--;
      else if (this.depth === 1) {
        if (b === 0x3a && this.phase === "colon") this.phase = "value";
        else if (b === 0x2c && this.phase === "after") this.phase = "key";
        else if (this.phase === "value") this.value(b);
      }
    }
  }
  /** A member's value starts at the first level: its key is noted, an `id` or `method` kept whole. */
  private value(b: number) {
    this.phase = "after";
    const key = this.key;
    this.key = undefined;
    if (key === undefined || !FRAME_KEYS.has(key)) return;
    this.keys.add(key);
    if (key !== "id" && key !== "method") return;
    if (b < 0) this.values.set(key, null); // an object or an array: no valid identity
    else {
      this.values.delete(key);
      this.key = key;
      this.begin("value", b);
    }
  }
  private begin(kind: "key" | "value", b: number) {
    this.capture = kind;
    this.token = [b];
    this.tooLong = false;
  }
  private push(b: number) {
    if (this.token.length < IDENTITY_TOKEN_BYTES) this.token.push(b);
    else this.tooLong = true;
  }
  private end() {
    const kind = this.capture;
    this.capture = null;
    let parsed: { value: unknown } | null = null;
    if (!this.tooLong)
      try { parsed = { value: JSON.parse(Buffer.from(this.token).toString("utf8")) }; } catch { parsed = null; }
    this.token = [];
    if (kind === "key") {
      this.key = typeof parsed?.value === "string" ? parsed.value : undefined;
      this.phase = "colon";
    } else if (this.key === "id" || this.key === "method") {
      this.values.set(this.key, parsed);
      this.key = undefined;
    }
  }
  /** What the bytes read so far say, exactly; a token not yet complete is not known. */
  identity() {
    const id = this.values.get("id")?.value, method = this.values.get("method")?.value;
    return {
      ...((typeof id === "number" && Number.isFinite(id)) || typeof id === "string" ? { id: id as number | string } : {}),
      ...(typeof method === "string" && method ? { method } : {}),
      answer: this.keys.has("result") || this.keys.has("error"),
      known: this.keys.size > 0,
      hasId: this.keys.has("id"),
      hasMethod: this.keys.has("method"),
    };
  }
}
/**
 * The identity of a JSON-RPC text, exactly (`FrameScanner`): its top-level `id` and `method`, and
 * whether it is an answer. `tail` is read as the text's continuation.
 */
export function frameIdentity(head: string, tail = ""): { id?: number | string; method?: string; answer: boolean; known: boolean } {
  const scanner = new FrameScanner();
  scanner.feed(Buffer.from(head + tail));
  const { hasId: _id, hasMethod: _method, ...identity } = scanner.identity();
  return identity;
}
export class JsonRpcProcess {
  readonly child: ChildProcessWithoutNullStreams;
  private next = 0;
  private pending = new Map<
    number,
    {
      method: string;
      resolve: (v: any) => void;
      reject: (e: Error) => void;
      timer?: NodeJS.Timeout;
    }
  >();
  /** The line being read, as the bytes that came: decoded once, when its newline arrives. */
  private chunks: Buffer[] = [];
  private lineBytes = 0;
  /** A line past its limit: its bytes go through the scanner as they come, and none is kept. */
  private skipping?: FrameScanner;
  private readonly maxFrameBytes: number;
  private closed = false;
  private output: Array<{ frame: string; id?: number | string }> = [];
  private outputBytes = 0;
  private blocked = false;
  private drainTimer?: NodeJS.Timeout;
  private disposing?: Promise<void>;
  /** The chat whose provider this is (`<namespace>:<chat>`, CADREGA_PROCESS_OWNER), when it is one. */
  private readonly owner?: string;
  /** The core began ending it: what it holds is ended with it (held.ts), not reported as left by itself. */
  private ending = false;
  /** A chat's CLI as `ps` read it just after its spawn (held.ts): without it, no rule A. */
  private identity: Promise<ProcessIdentity | undefined> = Promise.resolve(undefined);
  onMessage: (message: RpcMessage) => void = () => {};
  onExit: (error: Error) => void = () => {};
  /** A line read past its limit and dropped, its request not failed; the channel goes on. */
  onOversized: (frame: OversizedFrame) => void = (frame) =>
    console.warn(`${new ProviderFrameTooLarge(frame.method, frame.bytes, frame.limit, frame.kind).message}: dropped`);
  constructor(
    binary: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    private protocol: "codex" | "acp" = "codex",
    private options: {
      diagnosticLine?: (line: string) => boolean;
      processGroup?: boolean;
      maxFrameBytes?: number;
      /** Tests: the platform its start and its end follow (`process.platform`). */
      platform?: NodeJS.Platform;
      /** Tests: what ends its tree (process-tree.ts `signalProcessTree`). */
      signalTree?: (pid: number, signal: NodeJS.Signals) => void;
      /** Tests: how its program is found (windows-shim.ts `programLaunch`, on the child's whole environment). */
      launch?: (binary: string, env: NodeJS.ProcessEnv) => ProgramLaunch;
    } = {},
  ) {
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.owner = typeof env.CADREGA_PROCESS_OWNER === "string" ? env.CADREGA_PROCESS_OWNER : undefined;
    // macOS and Linux: the binary as given (Node's own lookup). Windows: its .exe, or the Node script
    // of its npm/pnpm .cmd shim started by node.exe, never through cmd (windows-shim.ts); a shim
    // that cannot be read so throws WindowsShimError here, as Node's own EINVAL for a .cmd would.
    const launch = (options.launch ?? ((program, whole) => programLaunch(program, whole, { platform: options.platform, cwd })))(binary, person.env(env));
    this.child = person.spawn(launch.command, launchArgs(launch, args), {
      cwd,
      // A provider's command line tool: the person's (processes.ts `person`), with what its caller adds.
      env: launchEnv(launch, env),
      stdio: ["pipe", "pipe", "pipe"],
      ...providerSpawnOptions(options.processGroup, options.platform),
    });
    let stderr = "";
    this.child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    this.child.stdout.on("data", (chunk: Buffer) => {
      try {
        // Only the new bytes are searched for the newline: a long line costs its length once,
        // never once per chunk, and its text is made once (2026-11-26: the whole pending
        // string was searched again at every chunk, and a 15 MB line took +302 MB of memory).
        for (let start = 0; start < chunk.length && !this.closed; ) {
          const nl = chunk.indexOf(10, start);
          this.take(chunk.subarray(start, nl < 0 ? chunk.length : nl));
          if (nl < 0) break;
          this.endLine();
          start = nl + 1;
        }
      } catch (e) {
        this.fail(e instanceof Error ? e : new Error(String(e)));
        // Ended by the core: as any close, with what it holds (TERM, KILL at 2 s).
        void this.dispose();
      }
    });
    this.child.stdin.on("drain", () => {
      this.blocked = false;
      clearTimeout(this.drainTimer);
      this.drainTimer = undefined;
      this.flushOutput();
    });
    this.child.stdin.on("error", (e) => this.fail(e));
    this.child.stdout.on("error", (e) => this.fail(e));
    this.child.on("error", (e) => this.fail(e));
    this.child.on("exit", (code, signal) => {
      // Ended by itself: its children are launchd's now, held or detached nobody can say. They
      // are written to the log and counted, never ended (leftovers.ts, rule B).
      if (!this.ending && this.owner) {
        const namespace = this.owner.slice(0, this.owner.indexOf(":"));
        void reportLeftovers(namespace, "left by a session that ended by itself", { conversationId: ownerChat({ CADREGA_PROCESS_OWNER: this.owner }) }).catch(() => {});
      }
      this.fail(new Error(`Provider exited (${signal ?? code}). ${stderr}`));
    });
    if (this.owner) this.identity = identify(this.child.pid, () => !this.exited());
  }
  /** Reaped: from then on its pid may be another process's. Until then it is this one's, alive or not. */
  private exited() {
    return this.child.exitCode !== null || this.child.signalCode !== null;
  }
  /** Bytes of the line being read, up to its newline (excluded). */
  private take(piece: Buffer) {
    if (!piece.length) return;
    if (this.skipping) {
      this.skipping.feed(piece);
      return;
    }
    // One byte past the limit is kept for the CR of a CRLF ending, which is the delimiter's (`endLine`).
    if (this.lineBytes + piece.length <= this.maxFrameBytes + 1) {
      this.chunks.push(piece);
      this.lineBytes += piece.length;
      return;
    }
    // Past the limit: from here its bytes only go through the scanner, which says whose it is.
    const scanner = new FrameScanner();
    for (const part of this.chunks) scanner.feed(part);
    scanner.feed(piece);
    this.skipping = scanner;
    this.chunks = [];
    this.lineBytes = 0;
  }
  /** A newline: the line read is dispatched, or, read past its limit, said. */
  private endLine() {
    const skipping = this.skipping;
    const chunks = this.chunks;
    const lineBytes = this.lineBytes;
    this.skipping = undefined;
    this.chunks = [];
    this.lineBytes = 0;
    if (skipping) return this.oversized(skipping);
    if (!chunks.length) return;
    const last = chunks.at(-1)!;
    if (lineBytes - (last[last.length - 1] === 0x0d ? 1 : 0) > this.maxFrameBytes) {
      // The one byte kept past the limit was not a CR: over it after all.
      const scanner = new FrameScanner();
      for (const part of chunks) scanner.feed(part);
      return this.oversized(scanner);
    }
    // The newline is one byte that never occurs inside a multibyte UTF-8 character: a line's
    // bytes decode whole, wherever its chunks were cut.
    const line = (chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)).toString("utf8");
    if (!line.trim()) return;
    // Some ACP runtimes emit a documented sign-in line before JSON-RPC.
    // Only an explicit caller-owned diagnostic handler may consume it.
    if (this.options.diagnosticLine?.(line)) return;
    const m: RpcMessage = rpcMessageSchema.parse(JSON.parse(line));
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(Number(m.id));
      if (p) {
        clearTimeout(p.timer);
        this.pending.delete(Number(m.id));
        m.error
          ? p.reject(new RpcRequestError(m.error.code, m.error.message, m.error.data))
          : p.resolve(m.result);
      }
    } else this.onMessage(m);
  }
  /**
   * A line read past its limit, whose identity its own bytes told exactly (`FrameScanner`). An answer
   * fails only the request whose id it carries; a server request is answered with an error, so the
   * provider does not wait on it; a notification is dropped. Whatever is not known exactly (an id too
   * long, an answer with no readable id, a line that is no JSON object) fails nobody: it is dropped
   * and said, and the channel goes on.
   */
  private oversized(scanner: FrameScanner) {
    const who = scanner.identity();
    const limit = this.maxFrameBytes;
    const bytes = scanner.bytes - (scanner.last === 0x0d ? 1 : 0);
    const said = (kind: OversizedFrame["kind"], more: Partial<OversizedFrame> = {}) =>
      this.onOversized({ kind, ...(who.id !== undefined ? { id: who.id } : {}), ...(who.method !== undefined ? { method: who.method } : {}), bytes, limit, ...more });
    if (who.hasMethod) {
      if (!who.hasId) return said("notification");
      if (who.id === undefined || who.method === undefined) return said("request", { unanswered: true });
      try {
        this.send({ id: who.id, error: { code: -32600, message: new ProviderFrameTooLarge(who.method, bytes, limit, "request").message } });
      } catch {
        // A reply of ours is never what closes the channel: the provider's own timeout ends its wait.
        return said("request", { unanswered: true });
      }
      return said("request");
    }
    if (who.answer && who.id !== undefined) {
      const p = this.pending.get(Number(who.id));
      if (!p) return; // The answer to a request that already ended (timed out): nobody waits on it.
      clearTimeout(p.timer);
      this.pending.delete(Number(who.id));
      p.reject(new ProviderFrameTooLarge(p.method, bytes, limit, "response"));
      return;
    }
    said(who.answer ? "response" : "unknown");
  }
  private fail(e: Error) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.drainTimer);
    this.output = [];
    this.outputBytes = 0;
    // A closed channel reads nothing more: the line it was reading goes now, not with the object.
    this.chunks = [];
    this.lineBytes = 0;
    this.skipping = undefined;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    this.onExit(e);
  }
  private flushOutput() {
    if (this.closed || this.blocked) return;
    while (this.output.length) {
      const { frame } = this.output.shift()!;
      this.outputBytes -= Buffer.byteLength(frame);
      let accepted: boolean;
      try { accepted = this.child.stdin.write(frame); }
      catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        this.child.kill();
        return;
      }
      if (!accepted) {
        this.blocked = true;
        this.drainTimer = setTimeout(() => {
          this.fail(new Error("Provider stopped reading its input"));
          this.child.kill();
        }, 45_000);
        this.drainTimer.unref();
        return;
      }
    }
  }
  send(message: RpcMessage) {
    if (this.closed) throw new Error("Provider is closed");
    const frame = JSON.stringify(this.protocol === "acp" ? { jsonrpc: "2.0", ...message } : message) + "\n";
    const bytes = Buffer.byteLength(frame);
    if (bytes + this.outputBytes + this.child.stdin.writableLength > MAX_OUTBOUND_BYTES)
      throw new Error("Provider input queue exceeded 64 MB");
    this.output.push({ frame, id: message.id });
    this.outputBytes += bytes;
    this.flushOutput();
    if (this.closed) throw new Error("Provider input failed");
  }
  request<T = any>(method: string, params: unknown, timeoutMs = 45_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Provider is closed"));
    if (this.pending.size >= 128)
      return Promise.reject(new Error("Provider request queue is full"));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        const queued = this.output.findIndex(frame => frame.id === id);
        if (queued >= 0) this.outputBytes -= Buffer.byteLength(this.output.splice(queued, 1)[0]!.frame);
        reject(new Error(`${method} timed out`));
      }, timeoutMs) : undefined;
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.send({ id, method, params }); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  async dispose() {
    this.ending = true;
    return (this.disposing ??= this.end());
  }
  /**
   * TERM, KILL at 2 s, and no longer waiting for an exit that is not reported. A chat's CLI: its
   * tree recorded first, only while it is still this core's child with the identity read at its
   * spawn, and what is still alive of it ended once it has gone (held.ts, rule A). A CLI already
   * gone is neither recorded nor signalled, in either way of ending it.
   */
  private async end() {
    const pid = this.child.pid;
    if (!pid || this.exited()) return;
    const identity = this.owner ? await this.identity : undefined;
    const release = identity
      ? await holdTree(pid, ownerChat({ CADREGA_PROCESS_OWNER: this.owner }), {}, { alive: () => !this.exited(), identity })
      : undefined;
    if (this.exited()) {
      // Gone meanwhile, the record taken while it was alive: what it held still goes.
      void release?.(Promise.resolve());
      return;
    }
    // A chat's CLI never by its group: the group's listeners are spared one by one (rule A). Not a
    // chat's: by its group (POSIX) or its tree (Windows, taskkill), never the leader alone.
    const ended = this.options.processGroup && !this.owner ? this.endGroup(pid) : this.endOne();
    void release?.(ended);
    return ended;
  }
  private endOne() {
    return new Promise<void>((resolve) => {
      let killing: ReturnType<typeof setTimeout> | undefined, giving: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(killing);
        clearTimeout(giving);
        this.child.off("exit", done);
        resolve();
      };
      this.child.once("exit", done);
      killing = setTimeout(() => {
        if (!this.exited()) this.child.kill("SIGKILL");
        // Never reported (a process stuck in the kernel, a stand-in): not waited for for ever.
        if (this.options.processGroup) done();
        else giving = setTimeout(done, 1000);
      }, 2000);
      this.child.kill("SIGTERM");
    });
  }
  /**
   * Not a chat's (a sign-in, a probe): by its group, the leader checked alive at each signal. POSIX:
   * `process.kill(-pid, …)`, as always (process-tree.ts). Windows: taskkill ends the tree (forced,
   * as Node's own kill is there), started and not waited for; should the leader still run at the
   * second step, it is ended by itself too.
   */
  private endGroup(pid: number) {
    const platform = this.options.platform ?? process.platform;
    const tree = this.options.signalTree ?? ((leader: number, value: NodeJS.Signals) => void signalProcessTree(leader, value, { platform }));
    const signal = (value: NodeJS.Signals) => {
      // Unreaped, the leader's pid and so its group are still this process's.
      if (this.exited()) return;
      try { tree(pid, value); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    };
    return new Promise<void>((resolve) => {
      let killing: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(killing);
        this.child.off("exit", done);
        resolve();
      };
      this.child.once("exit", done);
      killing = setTimeout(() => {
        try { signal("SIGKILL"); } catch { /* reported by the exit, or not at all */ }
        if (platform === "win32" && !this.exited()) this.child.kill("SIGKILL");
        done();
      }, 2000);
      try { signal("SIGTERM"); } catch { done(); }
    });
  }
}
