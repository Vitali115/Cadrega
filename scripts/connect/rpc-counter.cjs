// What a core of a check was asked (scripts/connect/guscio-check.mjs): loaded with `--require` in
// the scene's throwaway installations only, it writes one JSON line per `/rpc` command and per
// `/events` request the core's HTTP server receives, to `$CADREGA_RPC_COUNT/<pid>.jsonl`: the
// command, the ids it names, and which credential asked (a short hash of the bearer, never the
// bearer). It reads a body as the server reads it (a copy of each chunk the parser pushes) and
// changes nothing of the request. In any process that is not a core it does nothing.
"use strict";
const folder = process.env.CADREGA_RPC_COUNT;
if (folder && process.argv.some((a) => /dist\/core\/core\.mjs$/.test(a))) {
  const http = require("node:http");
  const { appendFileSync, mkdirSync } = require("node:fs");
  const { createHash } = require("node:crypto");
  const { join } = require("node:path");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${process.pid}.jsonl`);
  const said = (record) => {
    try {
      appendFileSync(file, JSON.stringify({ at: Date.now(), ...record }) + "\n");
    } catch {}
  };
  const who = (headers, url) => {
    const bearer = /^Bearer (.+)$/i.exec(headers.authorization ?? "")?.[1] ?? url.searchParams.get("token") ?? "";
    return bearer ? createHash("sha256").update(bearer).digest("hex").slice(0, 12) : "";
  };
  // Every string of the command that looks like an id or a path, wherever it is: what it names.
  const named = (value, out = new Set(), depth = 0) => {
    if (depth > 6 || value === null || value === undefined) return out;
    if (typeof value === "string") {
      if (value.length <= 2048) out.add(value);
    } else if (Array.isArray(value)) value.forEach((v) => named(v, out, depth + 1));
    else if (typeof value === "object") Object.values(value).forEach((v) => named(v, out, depth + 1));
    return out;
  };
  const push = http.IncomingMessage.prototype.push;
  http.IncomingMessage.prototype.push = function (chunk, encoding) {
    if (this.__counted && chunk) this.__counted.push(Buffer.from(chunk));
    return push.call(this, chunk, encoding);
  };
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, request, ...rest) {
    if (event === "request" && request?.url) {
      let url;
      try {
        url = new URL(request.url, "http://core");
      } catch {}
      if (url?.pathname === "/rpc" && request.method === "POST") {
        request.__counted = [];
        const by = who(request.headers, url);
        request.once("end", () => {
          let body;
          try {
            body = JSON.parse(Buffer.concat(request.__counted).toString("utf8"));
          } catch {}
          request.__counted = undefined;
          if (process.env.CADREGA_GUSCIO_FAULTS) request.guscioRpc = body;
          said({ kind: "rpc", method: body?.method ?? "?", by, names: [...named({ ...(body ?? {}), method: undefined })] });
        });
      } else if (url?.pathname === "/events") {
        said({ kind: "events", by: who(request.headers, url), query: Object.fromEntries([...url.searchParams].filter(([k]) => k !== "token")) });
      }
    }
    if (event === "upgrade" && request?.url) {
      try {
        const url = new URL(request.url, "http://core");
        if (url.pathname === "/events") said({ kind: "events", upgrade: true, by: who(request.headers, url), query: Object.fromEntries([...url.searchParams].filter(([k]) => k !== "token")) });
      } catch {}
    }
    return emit.call(this, event, request, ...rest);
  };
}
