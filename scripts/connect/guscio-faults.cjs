// Preloaded only by the isolated review scene. Drives a real catalog SSE response and records
// authenticated HTTP/2 PING acknowledgements without touching any request's credentials.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { syncBuiltinESMExports } = require("node:module");

const dir = process.env.CADREGA_GUSCIO_FAULTS;
const role = process.argv[1]?.endsWith("/dist/core/core.mjs") ? "core" :
  process.argv[1]?.endsWith("/dist/connect/connect.mjs") && process.argv[2] === "broker" ? "broker" : undefined;
if (dir && role) {
  const trace = path.join(dir, "trace.jsonl");
  const flag = path.join(dir, "command.json");
  const log = (kind, fields = {}) => fs.appendFileSync(trace, JSON.stringify({ kind, role, pid: process.pid, at: Date.now(), ...fields }) + "\n");
  log("boot");
  async function replay(target, write, line, frames, nonce) {
    try {
      for (let n = 0; n < frames; n++) {
        if (target.destroyed || command.nonce !== nonce) return;
        if (!write.call(target, line)) await once(target, "drain", { signal: AbortSignal.timeout(4000) });
      }
      log("burst", { nonce, frames, bytes: Buffer.byteLength(line) * frames });
    } catch {
      log("burst-interrupted", { nonce });
    }
  }
  let command = {};
  let last = null;
  let changed;
  setInterval(() => {
    let next;
    try { next = JSON.parse(fs.readFileSync(flag, "utf8")); }
    catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    if (next?.nonce === last) return;
    last = next?.nonce;
    command = next ?? {};
    changed?.(command);
  }, 40).unref();

  if (role === "core") {
    const { ServerResponse } = require("node:http");
    const realWrite = ServerResponse.prototype.write;
    const streams = new Set();
    const readers = new Map();
    const heldBaseline = new WeakMap();
    const lastBaseline = new WeakMap();
    let nextStream = 0;
    let trip = 0;
    let beating;
    const pending = [];
    let summaryHeld = false;
    const realEnd = ServerResponse.prototype.end;
    const { createHash } = require("node:crypto");
    ServerResponse.prototype.end = function (...args) {
      const auth = this.req?.headers.authorization?.replace(/^Bearer /, "") ?? "";
      const fromReader = this.req?.url === "/rpc" &&
        createHash("sha256").update(auth).digest("hex").slice(0, 12) === command.remote;
      if (fromReader && this.req?.guscioRpc?.method === "review.summary") {
        let result;
        try { result = JSON.parse(String(args[0] ?? "")).result; } catch {}
        log("summary-result", { chat: this.req.guscioRpc.scope?.conversationId, ok: !!result, files: result?.files?.length ?? 0 });
      }
      if (fromReader && command.mode === "hold-first-summary" && this.req?.guscioRpc?.method === "review.summary" &&
          this.req.guscioRpc.scope?.conversationId === command.chat && !summaryHeld) {
        summaryHeld = true;
        pending.push({ response: this, args });
        log("summary-held", { chat: command.chat });
        return this;
      }
      if (fromReader && command.mode === "hold-rpc" && this.req?.guscioRpc?.method === "chapters.list") {
        pending.push({ response: this, args });
        log("rpc-held", { count: pending.length });
        return this;
      }
      return realEnd.apply(this, args);
    };
    ServerResponse.prototype.write = function (chunk, ...args) {
      const url = this.req?.url && new URL(this.req.url, "http://core");
      if (!url || url.pathname !== "/events") return realWrite.call(this, chunk, ...args);
      if (!url.searchParams.has("catalog")) {
        const chat = url.searchParams.get("conversationId");
        if (chat && url.searchParams.get("client")?.startsWith("lease-") && readers.get(chat) !== this) {
          readers.set(chat, this);
          this.once("close", () => {
            if (readers.get(chat) === this) readers.delete(chat);
          });
        }
        return realWrite.call(this, chunk, ...args);
      }
      if (!this.guscioStream) {
        const stream = ++nextStream;
        this.guscioStream = stream;
        streams.add(this);
        log("catalog-open", { stream });
        this.once("close", () => {
          streams.delete(this);
          log("catalog-end", { stream });
        });
      }
      const body = typeof chunk === "string" && /^data: (\{.*\})\n\n$/.exec(chunk)?.[1];
      const initial = body?.startsWith('{"type":"catalog",');
      if (initial) lastBaseline.set(this, JSON.parse(body));
      if (command.mode === "before-baseline" && initial && ++trip <= 3) {
        this.flushHeaders();
        if (trip <= 2) {
          realWrite.call(this, 'data: {"type":"reset"}\n\n');
        } else {
          const response = this;
          const beat = () => {
            realWrite.call(response, ": baseline not supplied\n\n");
            log("baseline-heartbeat", { stream: response.guscioStream });
          };
          beat();
          beating = setInterval(beat, 4500).unref();
          this.once("close", () => clearInterval(beating));
        }
        log("baseline-trial", { attempt: trip, stream: this.guscioStream });
        return true;
      }
      if (command.mode === "silent" || command.mode === "reset") {
        this.flushHeaders();
        const type = typeof chunk === "string" && /^data: {"type":"([^"]+)"/.exec(chunk)?.[1];
        if (type === "catalog") heldBaseline.set(this, chunk);
        log("catalog-held", { stream: this.guscioStream, type: type || "comment" });
        return true;
      }
      return realWrite.call(this, chunk, ...args);
    };
    changed = ({ mode, nonce, chat, heartbeat }) => {
      if (mode === "before-baseline") trip = 0;
      if (mode === "overlap") {
        for (const response of streams) {
          const old = lastBaseline.get(response);
          if (!old?.rows.length) continue;
          const [row] = old.rows;
          const frame = { type: "catalog.rows", upsert: [{ ...row, title: "NON APPLICARE" }], remove: [row.id], total: old.total };
          realWrite.call(response, `data: ${JSON.stringify(frame)}\n\n`);
          log("overlap-sent", { nonce, stream: response.guscioStream, id: row.id });
        }
      }
      if (mode === "normal") {
        for (const { response, args } of pending.splice(0)) realEnd.apply(response, args);
      }
      // Put a known last frame just before the deliberate silence, so the deadline is measured
      // from a heartbeat rather than from whatever catalog frame happened to arrive last.
      if (mode === "silent" && heartbeat) {
        for (const response of streams) realWrite.call(response, ": silence probe starts here\n\n");
      }
      if (mode === "reader-burst") {
        const reader = readers.get(chat);
        if (!reader) return log("burst-missing", { nonce });
        const line = `data: ${JSON.stringify({ type: "executions", conversationId: chat, executions: [] })}

`;
        return void replay(reader, realWrite, line, 2400, nonce);
      }
      if (mode === "reset") {
        for (const response of streams) {
          realWrite.call(response, 'data: {"type":"reset"}\n\n');
          log("catalog-reset", { nonce, stream: response.guscioStream });
        }
      }
      if (mode === "normal") {
        for (const response of streams) {
          const baseline = heldBaseline.get(response);
          if (baseline) realWrite.call(response, baseline);
          heldBaseline.delete(response);
        }
      }
      log("catalog-mode", { mode, nonce, streams: [...streams].map((s) => s.guscioStream) });
    };
  } else {
    const http2 = require("node:http2");
    const connect = http2.connect;
    let nextSession = 0;
    http2.connect = function (...args) {
      const connection = connect.apply(this, args);
      const session = ++nextSession;
      const request = connection.request;
      connection.request = function (headers, ...options) {
        if (headers?.[":path"] === "/events?conversationId=&catalog=1") log("directory-request", { session });
        return request.call(this, headers, ...options);
      };
      const ping = connection.ping;
      connection.ping = function (...pingArgs) {
        const index = pingArgs.length - 1;
        const callback = pingArgs[index];
        pingArgs[index] = function (error, elapsed, payload) {
          if (!error) log("ping-ack", { session, elapsed });
          return callback(error, elapsed, payload);
        };
        return ping.apply(this, pingArgs);
      };
      return connection;
    };
    syncBuiltinESMExports();

    const { ServerResponse } = require("node:http");
    const writeResponse = ServerResponse.prototype.write;
    const readerDoors = new Map();
    let cycles;
    const cycle = (door, chat) => {
      if (cycles?.chat !== chat || cycles.remaining === 0 || door.destroyed || door.guscioCycle === cycles) return;
      const selected = cycles;
      door.guscioCycle = selected;
      const index = ++selected.index;
      selected.remaining--;
      setTimeout(() => {
        if (cycles !== selected || door.destroyed) return;
        log("reader-cycle-lost", { nonce: selected.nonce, index });
        door.destroy();
      }, 45).unref();
    };
    ServerResponse.prototype.write = function (chunk, ...args) {
      const url = this.req?.url && new URL(this.req.url, "http://reader");
      if (url?.pathname === "/events" && url.searchParams.get("client")?.startsWith("lease-")) {
        const type = /^data: {"type":"([^"]+)"/.exec(String(chunk))?.[1];
        if (type) log("reader-push", { type });
        const chat = url.searchParams.get("conversationId");
        if (chat && readerDoors.get(chat) !== this) {
          readerDoors.set(chat, this);
          this.once("close", () => { if (readerDoors.get(chat) === this) readerDoors.delete(chat); });
          if (cycles?.chat === chat) log("reader-cycle-open", { nonce: cycles.nonce });
          cycle(this, chat);
        }
      }
      return writeResponse.call(this, chunk, ...args);
    };

    // A deterministic finite replay of valid deltas over this broker's actual shell socket.
    // Ordinary traffic is left intact. The next directory.watch serves the real baseline.
    const { Socket } = require("node:net");
    const write = Socket.prototype.write;
    const catalogs = new Map();
    const deltas = new Map();
    let control;
    const leases = new Map();
    Socket.prototype.write = function (chunk, ...args) {
      if (typeof chunk === "string") {
        if (chunk.startsWith('{"type":"catalog",')) {
          const { type, rows, live, ...catalog } = JSON.parse(chunk);
          log("control-catalog", { pin: catalog.computer, generation: catalog.generation, live, rows: rows.length });
          control = this;
          catalogs.set(catalog.computer, { catalog, live, rows: new Map(rows.map((row) => [row.id, row])) });
        } else if (chunk.startsWith('{"type":"lease",')) {
          const { id, computer, lease, url, token } = JSON.parse(chunk);
          if (command.mode === "refuse-lease") {
            log("fixture-lease-refused", { id, computer, why: "limit" });
            return write.call(this, JSON.stringify({ type: "lease.refused", id, why: "limit" }) + "\n", ...args);
          }
          leases.set(computer, { lease, url, token });
        } else if (chunk.startsWith('{"type":"lease.ended",')) {
          log("control-ended", { why: JSON.parse(chunk).why });
        } else if (chunk.startsWith('{"type":"rows",')) {
          const rows = JSON.parse(chunk);
          for (const row of rows.upsert ?? []) {
            if (row.title?.startsWith("Scena Unicode ")) log("wire-title", { id: row.id, title: row.title, total: rows.total });
            if (row.title === "NON APPLICARE") log("invalid-delta-forwarded", { id: row.id });
          }
          const count = deltas.get(rows.computer) ?? { frames: 0, bytes: 0 };
          count.frames++;
          count.bytes += Buffer.byteLength(chunk);
          deltas.set(rows.computer, count);
          const entry = catalogs.get(rows.computer);
          if (entry) {
            entry.catalog.total = rows.total;
            for (const id of rows.remove ?? []) entry.rows.delete(id);
            for (const row of rows.upsert) entry.rows.set(row.id, row);
          }
        }
      }
      return write.call(this, chunk, ...args);
    };
    changed = ({ mode, nonce, pin, chat }) => {
      if (mode === "reader-cycles") {
        cycles = { chat, nonce, remaining: 8, index: 0 };
        const door = readerDoors.get(chat);
        if (!door) return log("reader-cycle-missing", { nonce, chat });
        cycle(door, chat);
        return;
      }
      if (mode === "rpc-four" || mode === "rpc-fifth") {
        const source = leases.get(pin);
        if (!source) return log("rpc-no-lease", { nonce });
        const send = () => fetch(source.url + "/rpc", {
          method: "POST",
          headers: { authorization: `Bearer ${source.token}`, "content-type": "application/json" },
          body: JSON.stringify({ method: "chapters.list", conversationId: chat }),
          signal: AbortSignal.timeout(20_000),
        }).then((reply) => reply.status).catch(() => 0);
        const slots = mode === "rpc-four" ? 4 : 1;
        void Promise.all(Array.from({ length: slots }, send)).then((statuses) => log("rpc-status", { nonce, statuses }));
        return;
      }
      if (mode === "shell-overlap") {
        const entry = catalogs.get(pin);
        const old = entry?.rows.values().next().value;
        if (!control || !old) return log("overlap-missing", { nonce });
        const { computer, incarnation, generation, total } = entry.catalog;
        write.call(control, JSON.stringify({ type: "rows", computer, incarnation, generation, total, upsert: [old], remove: [old.id] }) + "\n");
        return log("shell-overlap-sent", { nonce, pin });
      }
      if (mode === "measure") return log("deltas", { nonce, counts: Object.fromEntries(deltas) });
      if (mode !== "burst") return;
      const target = control;
      const entry = catalogs.get(pin);
      if (!target || !entry?.live || !entry.rows.size) return log("burst-missing", { nonce });
      const { computer, incarnation, generation, total } = entry.catalog;
      const line = JSON.stringify({ type: "rows", computer, incarnation, generation, total, upsert: [...entry.rows.values()] }) + "\n";
      const bytes = Buffer.byteLength(line);
      // Over the byte bound; the cap also lets a tiny catalog test the frame bound.
      const frames = Math.min(1200, Math.ceil((5 * 1024 * 1024) / bytes));
      void replay(target, write, line, frames, nonce);
    };
  }
}
