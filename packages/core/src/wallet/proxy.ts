import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { WalletActivity, WalletConnectionRecord } from "@cadrega/contracts";
import type { WalletOAuth } from "./oauth";
import { canonicalBody, fillUrl, hasInexactNumber, parseMessages, readsTwoWays, resultIn, rpcError, toolResultError, withoutBlockedTools, type RpcMessage } from "./protocol";
import type { WalletStdioPool } from "./stdio";
import type { WalletStore } from "./store";

/** Who holds a token: fixed when it is issued, never read from what the caller sends. */
export type WalletOwner = {
  conversationId: string;
  cwd: string;
  /** The connections this session was given. */
  connections: Set<string>;
  /** It was given `cadrega_apps` too, which is not every session: not a Bot's. */
  apps?: boolean;
  /** Cadrega's other own servers on this port it was given (`/routines`). */
  own?: string[];
  /** Which provider's agent, for the apps meant for some of them. */
  provider?: string;
  /** The Wallet itself reading a tool list: sees what the person blocked, so they can unblock it. */
  internal?: boolean;
};

export type UiCallHook = (conversationId: string, connection: WalletConnectionRecord, tool: string, args: unknown, result: unknown) => Promise<void>;
export type WalletRoute = (owner: WalletOwner, req: IncomingMessage, res: ServerResponse) => Promise<void>;

const MAX_BODY = 16_000_000;
/** What may reach the server besides the credentials. Cookies and the provider's own token stop here. */
const REQUEST_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id", "mcp-method", "mcp-name"];
/** `www-authenticate` stays out on purpose: a provider that read it would start a sign-in of its own against this proxy. */
const RESPONSE_HEADERS = ["content-type", "mcp-session-id", "cache-control", "retry-after"];

export type WalletProxyDeps = {
  store: WalletStore;
  oauth: WalletOAuth;
  stdio: WalletStdioPool;
  /** The sign-in or the key stopped working: the card must say so. */
  onCredentialLost(connectionId: string, message: string): void;
  /** The sign-in works, but one action wants more: the next sign-in asks for it too. */
  onScopeNeeded(connectionId: string, scope: string | undefined): void;
  /** Cadrega's own server on this port (`/apps`), answering with the session's token. */
  appsRoute?: () => WalletRoute | undefined;
  /** Cadrega's other own servers on this port, by path (`/routines`), answering with the session's token. */
  ownRoutes?: () => Record<string, WalletRoute>;
  /** An agent called a tool with a page: keep the call for the chat it came from. The answer goes on unchanged. */
  onUiCall?: UiCallHook;
  fetchFn?: typeof fetch;
};

const signInWords = (connection: WalletConnectionRecord) =>
  connection.auth === "oauth"
    ? `${connection.label} needs a new sign-in. Ask the person to open Connect (in the sidebar); do not ask them for credentials.`
    : `${connection.label} rejected its key. Ask the person to update it in Connect (in the sidebar); do not ask them for it.`;

/**
 * Every wallet server a provider sees, on one loopback port. The provider holds a
 * token for its session and the proxy swaps it for the real credential on the way
 * out, so a provider process never has one (it also never learns a token rotated).
 * A shell in that session can read the session's token and call this proxy, which
 * is why what the person blocked is enforced here and not left to the provider.
 */
export async function serveWalletProxy(deps: WalletProxyDeps) {
  const { store, oauth, stdio, onCredentialLost, onScopeNeeded } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const tokens = new Map<string, WalletOwner>();
  let closed = false;

  const ownerOf = (header: string | undefined) => {
    const supplied = Buffer.from(header ?? "");
    for (const [token, owner] of tokens) {
      const expected = Buffer.from(`Bearer ${token}`);
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) return owner;
    }
    return undefined;
  };

  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  /** An answer of our own to what could not go through, in a shape the agent can read and repeat. */
  const answerLocally = (req: IncomingMessage, res: ServerResponse, messages: RpcMessage[], text: string) => {
    if (req.method !== "POST") return sendJson(res, 503, { error: text });
    const asked = messages.filter((message) => message.id !== undefined && message.method);
    if (!asked.length) return void res.writeHead(202).end();
    const answers = asked.map((message) => (message.method === "tools/call" ? toolResultError(message.id, text) : rpcError(message.id, -32001, text)));
    sendJson(res, 200, answers.length === 1 ? answers[0] : answers);
  };
  const isCall = (message: RpcMessage) => message.method === "tools/call";

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      console.error("Wallet proxy failed", error instanceof Error ? error.name : "error");
      if (!res.headersSent) sendJson(res, 502, { error: "The wallet could not reach this server." });
      else res.destroy();
    });
  });
  // A tool may take long; these only bound how the request itself arrives.
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  server.timeout = 0;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const address = server.address();
    const host = typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
    const owner = ownerOf(req.headers.authorization);
    if (closed || req.headers.host !== host || req.headers.origin || !owner) return sendJson(res, 403, { error: "Denied" });
    const own = req.url && req.url !== "/apps" ? deps.ownRoutes?.()[req.url] : undefined;
    if (own) return owner.own?.includes(req.url!) ? own(owner, req, res) : sendJson(res, 404, { error: "Unknown server" });
    if (req.url === "/apps") {
      const route = owner.apps ? deps.appsRoute?.() : undefined;
      if (route) return route(owner, req, res);
      return sendJson(res, 404, { error: "Unknown server" });
    }
    const slug = /^\/c\/([a-z0-9_]+)$/.exec(req.url ?? "")?.[1];
    const connection = slug ? store.bySlug(slug) : undefined;
    if (!connection || (!owner.internal && !owner.connections.has(connection.id))) return sendJson(res, 404, { error: "Unknown server" });
    if (!["POST", "GET", "DELETE"].includes(req.method ?? "")) return sendJson(res, 405, { error: "Method not allowed" });

    let body: Buffer<ArrayBuffer> | undefined;
    let messages: RpcMessage[] = [];
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) return sendJson(res, 413, { error: "Request too large" });
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
      const parsed = parseMessages(body);
      if (!parsed) return sendJson(res, 400, rpcError(null, -32700, "Not a JSON-RPC message"));
      messages = parsed;
    }
    const called = messages.find((message) => isCall(message) && typeof message.params?.name === "string")?.params.name as string | undefined;
    const record = (outcome: WalletActivity["outcome"]) => {
      if (called) store.recordUse({ at: Date.now(), connectionId: connection.id, tool: called.slice(0, 200), conversationId: owner.conversationId, outcome });
    };
    if (!owner.internal && !connection.enabled) {
      record("blocked");
      return answerLocally(req, res, messages, `${connection.label} is turned off in Connect (in the sidebar).`);
    }
    /** What this session may not call. "Only read tools" is a rule, so a write tool added later is out too. */
    const blockedNow = (): { has(name: string): boolean; size: number } => {
      if (owner.internal) return new Set<string>();
      const current = store.get(connection.id);
      const list = new Set(current?.blockedTools ?? []);
      // A tool without "model" belongs to the page: MCP Apps says no agent may list it.
      for (const tool of current?.tools ?? []) if (tool.ui?.visibility && !tool.ui.visibility.includes("model")) list.add(tool.name);
      if (!current?.onlyRead) return list;
      const read = new Set((current.tools ?? []).filter((tool) => tool.readOnly).map((tool) => tool.name));
      return { size: 1, has: (name) => list.has(name) || !read.has(name) };
    };
    const blocked = blockedNow();
    if (messages.some((message) => isCall(message) && typeof message.params?.name !== "string"))
      return answerLocally(req, res, messages, "A tool call needs a tool name.");
    if (blocked.size) {
      if (messages.some(readsTwoWays)) return sendJson(res, 400, rpcError(null, -32600, "Ambiguous request"));
      const refused = messages.filter((message) => isCall(message) && blocked.has(message.params.name));
      if (refused.length) {
        record("blocked");
        // A batch goes through whole or not at all: half of it may depend on the other half.
        return answerLocally(req, res, messages, `The person blocked ${refused[0]!.params.name} on ${connection.label}. Do not try to reach it another way.`);
      }
      // With a policy to hold, the server reads exactly what was checked.
      if (body) body = Buffer.from(canonicalBody(body.toString("utf8")));
    }

    if (connection.transport.kind === "stdio") {
      if (body && hasInexactNumber(body.toString("utf8"))) return answerLocally(req, res, messages, "This call holds a number too large to pass to a local server exactly, so it was not sent.");
      record("ok");
      await stdio.handle(connection, owner.cwd, req, res, body ? JSON.parse(body.toString("utf8")) : undefined, blockedNow, owner.internal || !deps.onUiCall ? undefined : (...call) => deps.onUiCall!(owner.conversationId, ...call));
      return;
    }

    const { values } = await store.secrets(connection.id);
    const headers: Record<string, string> = {};
    for (const name of REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    if (blocked.size && body) {
      // A declared charset (utf-7) could make the server decode a call the policy read as a
      // harmless string, and these two headers name a call of their own.
      headers["content-type"] = "application/json";
      const only = messages.length === 1 ? messages[0]! : undefined;
      for (const [name, value] of [["mcp-method", only?.method], ["mcp-name", only?.params?.name ?? only?.params?.uri]] as const) {
        if (!headers[name]) continue;
        if (typeof value === "string") headers[name] = value;
        else delete headers[name];
      }
    }
    for (const [name, value] of Object.entries(values ?? {}))
      // A sign-in brings its own Authorization: both would reach the server as one bad header.
      if (name.startsWith("header:") && !(connection.auth === "oauth" && name.toLowerCase() === "header:authorization")) headers[name.slice(7)] = value;
    const url = fillUrl(connection.transport.url, values);

    const aborted = new AbortController();
    res.once("close", () => aborted.abort());
    const call = (token: string | undefined) =>
      fetchFn(url, {
        method: req.method!,
        headers: token ? { ...headers, authorization: `Bearer ${token}` } : headers,
        ...(body ? { body } : {}),
        redirect: "error",
        signal: aborted.signal,
      });
    const lost = (message: string) => {
      onCredentialLost(connection.id, message);
      record("needs-login");
      answerLocally(req, res, messages, signInWords(connection));
    };

    let token: string | undefined;
    if (connection.auth === "oauth") {
      token = await oauth.accessToken(connection.id);
      if (!token) return lost("The sign-in has ended.");
    }
    let reply = await call(token);
    if (reply.status === 401) {
      await reply.body?.cancel().catch(() => {});
      if (connection.auth !== "oauth") return lost("The service rejected this key.");
      const outcome = await oauth.refresh(connection.id);
      if (outcome === "needs-login") return lost("The sign-in has ended.");
      if (outcome === "unavailable") {
        record("error");
        return answerLocally(req, res, messages, `${connection.label} could not renew its sign-in right now. Try again in a moment.`);
      }
      reply = await call(await oauth.accessToken(connection.id));
      if (reply.status === 401) {
        await reply.body?.cancel().catch(() => {});
        return lost("The sign-in has ended.");
      }
    }
    const challenge = reply.status === 403 ? (reply.headers.get("www-authenticate") ?? "") : "";
    if (/insufficient_scope/.test(challenge)) {
      // The sign-in still works for everything else: only this action waits.
      await reply.body?.cancel().catch(() => {});
      onScopeNeeded(connection.id, /scope="([^"]*)"/.exec(challenge)?.[1]);
      record("needs-login");
      return answerLocally(req, res, messages, `This action on ${connection.label} needs more permissions. Ask the person to sign in again in Connect (in the sidebar).`);
    }

    record(reply.status < 400 ? "ok" : "error");
    const out: Record<string, string> = {};
    for (const name of RESPONSE_HEADERS) {
      const value = reply.headers.get(name);
      if (value) out[name] = value;
    }
    const listing = messages.length === 1 && messages[0]!.method === "tools/list" ? messages[0]! : undefined;
    if (listing && blocked.size && reply.status === 200) {
      const rewritten = withoutBlockedTools(await reply.text(), out["content-type"] ?? "", listing.id, blocked);
      res.writeHead(200, out);
      res.end(rewritten);
      return;
    }
    // A tool with a page, called by an agent: the answer is read whole, to keep it for the page.
    const single = messages.length === 1 && isCall(messages[0]!) ? messages[0]! : undefined;
    const paged = single && !owner.internal ? store.get(connection.id)?.tools.find((tool) => tool.name === single.params?.name)?.ui?.resourceUri : undefined;
    if (paged && reply.status === 200 && deps.onUiCall) {
      const text = await reply.text();
      await deps.onUiCall(owner.conversationId, connection, single!.params.name, single!.params.arguments, resultIn(text, out["content-type"] ?? "", single!.id)).catch(() => {});
      res.writeHead(200, out);
      res.end(text);
      return;
    }
    res.writeHead(reply.status, out);
    if (reply.body) await pipeline(Readable.fromWeb(reply.body as import("node:stream/web").ReadableStream), res);
    else res.end();
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Wallet proxy did not bind");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    urlOf: (slug: string) => `${origin}/c/${slug}`,
    /** A token for one provider session. It lives as long as that session. */
    issue(owner: WalletOwner) {
      const token = randomBytes(32).toString("base64url");
      tokens.set(token, owner);
      return { token, revoke: () => void tokens.delete(token) };
    },
    diagnostics: () => ({ tokens: tokens.size }),
    async close() {
      closed = true;
      tokens.clear();
      const done = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await done;
    },
  };
}
export type WalletProxy = Awaited<ReturnType<typeof serveWalletProxy>>;
