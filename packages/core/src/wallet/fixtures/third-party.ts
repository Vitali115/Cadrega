import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const read = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};
const b64 = (value: Buffer) => value.toString("base64url");

/** A service with its own OAuth server and a stateful MCP endpoint, for the Wallet to sign in to. */
export async function thirdParty(options: { accessMs?: number; dcr?: boolean; issuerParam?: "ok" | "wrong" | "none"; jsonResponse?: boolean; open?: boolean; pkce?: boolean; oidcOnly?: boolean; revocationEndpoint?: string | null; resourceExtra?: Record<string, unknown>; consentAt?: string } = {}) {
  const state = {
    origin: "",
    /** Where the authorization server lives on this origin: moving it changes the issuer. */
    asPath: "",
    /** The issuer its metadata claims, when it lies. */
    claimedIssuer: undefined as string | undefined,
    /** PRM names the server with a final slash, as Google's does. */
    finalSlash: false,
    tokenDelayMs: 0,
    /** The consent page answers with this OAuth error. */
    refuseWith: undefined as string | undefined,
    revokeStatus: 200,
    get issuer() {
      return this.claimedIssuer ?? `${this.origin}${this.asPath}`;
    },
    registrations: [] as { client_id: string; redirect_uris: string[]; client_name: string }[],
    authorizations: [] as Record<string, string | null>[],
    tokenRequests: [] as Record<string, string | null>[],
    access: new Map<string, { expires: number; generation: number; scope: string }>(),
    refresh: new Set<string>(),
    generation: 0,
    revoked: false,
    revocations: 0,
    received: [] as { method: string; authorization: string; tool?: string; contentType?: string; mcpMethod?: string; mcpName?: string; raw?: string }[],
    allTokens: new Set<string>(),
    sessions: new Map<string, StreamableHTTPServerTransport>(),
    needsScope: undefined as string | undefined,
    codes: new Map<string, { challenge: string; resource: string | null; scope: string }>(),
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", state.origin);
    const json = (code: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json(200, { resource: `${state.origin}/mcp`, authorization_servers: [`${state.origin}${state.asPath}${state.finalSlash ? "/" : ""}`], scopes_supported: ["read"], ...options.resourceExtra });
    if (url.pathname === `/.well-known/${options.oidcOnly ? "openid-configuration" : "oauth-authorization-server"}${state.asPath}`)
      return json(200, {
        issuer: state.issuer,
        authorization_endpoint: options.consentAt ?? `${state.origin}/authorize`,
        token_endpoint: `${state.origin}/token`,
        ...(options.revocationEndpoint === null ? {} : { revocation_endpoint: options.revocationEndpoint ?? `${state.origin}/revoke` }),
        ...(options.dcr === false ? {} : { registration_endpoint: `${state.origin}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        ...(options.pkce === false ? {} : { code_challenge_methods_supported: ["S256"] }),
        token_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
        scopes_supported: ["read", "write", "offline_access"],
        ...(options.oidcOnly ? { jwks_uri: `${state.origin}/jwks`, subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] } : {}),
      });
    if (url.pathname === "/register") {
      const body = JSON.parse((await read(req)).toString());
      const client_id = `client-${randomUUID()}`;
      state.registrations.push({ ...body, client_id });
      return json(201, { ...body, client_id });
    }
    if (url.pathname === "/authorize") {
      state.authorizations.push(Object.fromEntries(url.searchParams));
      const code = randomUUID();
      state.codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", resource: url.searchParams.get("resource"), scope: url.searchParams.get("scope") ?? "" });
      const back = new URL(url.searchParams.get("redirect_uri")!);
      if (state.refuseWith) back.searchParams.set("error", state.refuseWith);
      else back.searchParams.set("code", code);
      if (options.issuerParam !== "none") back.searchParams.set("iss", options.issuerParam === "wrong" ? "https://evil.example" : state.issuer);
      if (url.searchParams.get("state")) back.searchParams.set("state", url.searchParams.get("state")!);
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (url.pathname === "/token") {
      const params = new URLSearchParams((await read(req)).toString());
      state.tokenRequests.push(Object.fromEntries(params));
      if (state.tokenDelayMs) await new Promise((resolve) => setTimeout(resolve, state.tokenDelayMs));
      let scope = "read";
      if (params.get("grant_type") === "authorization_code") {
        const code = state.codes.get(params.get("code") ?? "");
        const hash = b64(createHash("sha256").update(params.get("code_verifier") ?? "").digest());
        if (!code || hash !== code.challenge || params.get("resource") !== `${state.origin}/mcp`) return json(400, { error: "invalid_grant" });
        state.codes.delete(params.get("code")!);
        scope = code.scope;
      } else if (state.revoked || !state.refresh.delete(params.get("refresh_token") ?? "")) return json(400, { error: "invalid_grant" });
      const access = `access-${randomBytes(16).toString("hex")}`;
      const refresh = `refresh-${randomBytes(16).toString("hex")}`;
      state.generation++;
      state.access.set(access, { expires: Date.now() + (options.accessMs ?? 60_000), generation: state.generation, scope });
      state.refresh.add(refresh);
      state.allTokens.add(access);
      state.allTokens.add(refresh);
      return json(200, { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: Math.ceil((options.accessMs ?? 60_000) / 1000), scope });
    }
    if (url.pathname === "/revoke") {
      state.revocations++;
      await read(req);
      res.writeHead(state.revokeStatus);
      return res.end();
    }
    if (url.pathname !== "/mcp") return json(404, {});
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const held = state.access.get(token);
    if (!options.open && (!held || held.expires < Date.now()))
      return json(401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${state.origin}/.well-known/oauth-protected-resource/mcp", scope="read"` });
    const raw = req.method === "POST" ? await read(req) : undefined;
    const body = raw ? JSON.parse(raw.toString()) : undefined;
    state.received.push({
      method: body?.method ?? req.method ?? "",
      authorization: req.headers.authorization ?? "",
      ...(body?.params?.name ? { tool: body.params.name } : {}),
      ...(req.headers["content-type"] ? { contentType: req.headers["content-type"] } : {}),
      ...(typeof req.headers["mcp-method"] === "string" ? { mcpMethod: req.headers["mcp-method"] } : {}),
      ...(typeof req.headers["mcp-name"] === "string" ? { mcpName: req.headers["mcp-name"] } : {}),
      ...(raw ? { raw: raw.toString() } : {}),
    });
    if (state.needsScope && body?.method === "tools/call")
      return json(403, { error: "insufficient_scope" }, { "www-authenticate": `Bearer error="insufficient_scope", scope="${state.needsScope}"` });
    const sessionId = req.headers["mcp-session-id"];
    let transport = typeof sessionId === "string" ? state.sessions.get(sessionId) : undefined;
    if (!transport) {
      if (sessionId || body?.method !== "initialize") return json(400, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Session required" } });
      const mcp = new McpServer({ name: "third-party", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
      mcp.registerTool("read_thing", { description: "Reads something", annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text", text: `read by generation ${state.generation}` }] }));
      mcp.registerTool("write_thing", { description: "Writes something" }, async () => ({ content: [{ type: "text", text: "written" }] }));
      mcp.registerTool("poke", { description: "Announces a tool list change" }, async () => {
        mcp.sendToolListChanged();
        return { content: [{ type: "text", text: "poked" }] };
      });
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        ...(options.jsonResponse ? { enableJsonResponse: true } : {}),
        onsessioninitialized: (id) => void state.sessions.set(id, created),
      });
      transport = created;
      await mcp.connect(created);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    state,
    url: `${state.origin}/mcp`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
