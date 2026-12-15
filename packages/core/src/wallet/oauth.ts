import { randomBytes } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  selectResourceURL,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { WALLET_CALLBACK_PORT, type WalletConnectionRecord, type WalletProbe } from "@cadrega/contracts";
import { INITIALIZE_BODY } from "./protocol";
import type { WalletOAuthState, WalletStore } from "./store";

type FetchLike = typeof fetch;

/** What a server wants, read the way any MCP client reads it before signing in. */
export type Challenge = { status: number; scope?: string; resourceMetadataUrl?: URL };

const POST_INITIALIZE: RequestInit = {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: INITIALIZE_BODY,
};

export async function readChallenge(url: string, fetchFn: FetchLike = fetch): Promise<Challenge> {
  const response = await fetchFn(url, { ...POST_INITIALIZE, signal: AbortSignal.timeout(10_000), redirect: "follow" });
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
  await response.body?.cancel().catch(() => {});
  return { status: response.status, ...(scope ? { scope } : {}), ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}) };
}

/** Credentials only ever go over https, or to this machine. */
export function credentialSafeUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
}

export async function probeServer(url: string, fetchFn: FetchLike = fetch): Promise<WalletProbe> {
  if (!credentialSafeUrl(url))
    return { url, reachable: false, access: "unknown", detail: "Cadrega only sends credentials over https or to this computer." };
  let challenge: Challenge;
  try {
    challenge = await readChallenge(url, fetchFn);
  } catch {
    return { url, reachable: false, access: "unknown", detail: "The server did not answer." };
  }
  const open = challenge.status >= 200 && challenge.status < 300;
  // A server may answer the handshake and want a sign-in for its tools only (Google's), so
  // its metadata counts even when it said 200.
  try {
    const info = await discoverOAuthServerInfo(url, {
      ...(challenge.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
      fetchFn,
    });
    if (open && !info.resourceMetadata) return { url, reachable: true, access: "none" };
    const metadata = info.authorizationServerMetadata;
    if (metadata)
      return {
        url,
        reachable: true,
        access: metadata.registration_endpoint ? "signin" : "own-client",
        issuer: metadata.issuer,
      };
  } catch {
    /* No OAuth to read: what the status says stands. */
  }
  if (open) return { url, reachable: true, access: "none" };
  if (challenge.status === 401 || challenge.status === 403) return { url, reachable: true, access: "token" };
  return { url, reachable: true, access: "unknown", detail: `The server answered ${challenge.status}.` };
}

/** A failure the person can act on, said in their words. */
export class WalletSignInError extends Error {
  constructor(
    message: string,
    readonly code: "needs-client" | "restricted" | "no-oauth" | "failed",
  ) {
    super(message);
  }
}

type Flow = {
  connectionId: string;
  state: string;
  verifier: string;
  issuer: string;
  issuerSupported: boolean;
  redirectUri: string;
  oauth: WalletOAuthState & { client: NonNullable<WalletOAuthState["client"]> };
  timer: NodeJS.Timeout;
};

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px -apple-system,system-ui,sans-serif;background:#141414;color:#eee;display:grid;place-items:center;height:100vh;margin:0}main{max-width:420px;text-align:center}h1{font-size:20px;font-weight:600}p{opacity:.65}</style><main><h1>${title}</h1><p>${body}</p></main>`;

const SIGN_IN_WINDOW_MS = 10 * 60_000;
/** Refreshed ahead of expiry, so a call does not spend a round trip finding out. */
const REFRESH_AHEAD_MS = 30_000;
/** Answers that mean the sign-in itself is over, not that the network failed. */
const SIGN_IN_OVER = new Set(["invalid_grant", "invalid_client", "unauthorized_client", "unsupported_grant_type"]);

export type RefreshOutcome = "refreshed" | "needs-login" | "unavailable";

/**
 * Signing in, on the SDK's primitives rather than its `auth()`: the Wallet has to
 * tell a dead sign-in from a network failure, and to check what the SDK does not.
 * Spec 2026-07-28 (docs/wallet.md): the issuer is compared before the code goes
 * anywhere (RFC 9207), a client stays bound to the issuer that registered it, and
 * `resource` goes on every request.
 */
export class WalletOAuth {
  private flows = new Map<string, Flow>();
  private refreshing = new Map<string, Promise<RefreshOutcome>>();
  private callback?: HttpServer;
  private callbackPort?: number;

  constructor(
    private store: WalletStore,
    private options: {
      open(url: string): Promise<void>;
      onSignedIn(connectionId: string, issuer: string, scope: string | undefined): Promise<void>;
      onFailed(connectionId: string, message: string): Promise<void>;
      fetchFn?: FetchLike;
      /** Where the browser returns: fixed by default, free in tests. */
      port?: number;
      /** A published client metadata document, for servers that read one (CIMD). */
      clientMetadataUrl?: string;
    },
  ) {}

  private get fetchFn() {
    return this.options.fetchFn ?? fetch;
  }
  signingIn(connectionId: string) {
    return [...this.flows.values()].some((flow) => flow.connectionId === connectionId);
  }

  private async listen() {
    if (this.callback?.listening) return this.callbackPort!;
    const server = createServer((req, res) => void this.onCallback(req.url ?? "/", res));
    server.keepAliveTimeout = 500;
    const bind = (port: number) =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    const port = this.options.port ?? WALLET_CALLBACK_PORT;
    await bind(port).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") throw error;
      // Another instance is signing in: a registered client can wait, a fresh one takes any port.
      await bind(0);
    });
    this.callback = server;
    this.callbackPort = (server.address() as { port: number }).port;
    return this.callbackPort;
  }
  private stopListening() {
    if (this.flows.size || !this.callback) return;
    const server = this.callback;
    this.callback = undefined;
    server.close();
    server.closeAllConnections();
  }

  private async onCallback(address: string, res: import("node:http").ServerResponse) {
    const answer = (status: number, title: string, body: string) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(PAGE(title, body));
    };
    const url = new URL(address, "http://127.0.0.1");
    if (url.pathname !== "/callback") return answer(404, "Nothing here", "This address is only for signing in.");
    const flow = this.flows.get(url.searchParams.get("state") ?? "");
    if (!flow) return answer(400, "This sign-in has ended", "Go back to Cadrega and start it again.");
    // One use, at once. The listener stays until this page has been sent.
    clearTimeout(flow.timer);
    this.flows.delete(flow.state);
    res.once("close", () => this.stopListening());
    try {
      // RFC 9207: before anything else, and a mismatch shows nothing the response said.
      const issuer = url.searchParams.get("iss");
      if (issuer !== null ? issuer !== flow.issuer : flow.issuerSupported) {
        await this.options.onFailed(flow.connectionId, "The sign-in came back from a different service, so Cadrega refused it.");
        return answer(400, "Sign-in refused", "The answer came from a different service than the one you asked.");
      }
      const refused = url.searchParams.get("error");
      if (refused) {
        await this.options.onFailed(flow.connectionId, refused === "access_denied" ? "The sign-in was declined." : `The service refused the sign-in (${refused.slice(0, 80)}).`);
        return answer(400, "Sign-in not completed", "You can close this page and try again from Cadrega.");
      }
      const code = url.searchParams.get("code");
      if (!code) throw new Error("no code");
      const tokens = await exchangeAuthorization(flow.oauth.authorizationServerUrl, {
        metadata: flow.oauth.metadata as never,
        clientInformation: flow.oauth.client as never,
        authorizationCode: code,
        codeVerifier: flow.verifier,
        redirectUri: flow.redirectUri,
        ...(flow.oauth.resource ? { resource: flow.oauth.resource as never } : {}),
        fetchFn: this.fetchFn,
      });
      await this.store.changeSecrets(flow.connectionId, (secrets) => ({ ...secrets, oauth: { ...flow.oauth, tokens: heldTokens(tokens) } }));
      await this.options.onSignedIn(flow.connectionId, flow.issuer, tokens.scope);
      answer(200, "You are signed in", "You can close this page and go back to Cadrega.");
    } catch (error) {
      console.error("Wallet sign-in failed", describeFailure(error));
      await this.options.onFailed(flow.connectionId, "The service did not complete the sign-in.").catch(() => {});
      answer(502, "Sign-in not completed", "You can close this page and try again from Cadrega.");
    }
  }

  private endFlow(flow: Flow) {
    clearTimeout(flow.timer);
    this.flows.delete(flow.state);
    this.stopListening();
  }
  cancel(connectionId: string) {
    for (const flow of [...this.flows.values()]) if (flow.connectionId === connectionId) this.endFlow(flow);
  }

  /** Opens the consent page; the answer comes back on the loopback callback. */
  async begin(connection: WalletConnectionRecord, ownClient?: { clientId: string; clientSecret?: string | undefined }) {
    if (connection.transport.kind !== "http") throw new WalletSignInError("Only a server on the network signs in.", "no-oauth");
    const url = connection.transport.url;
    if (!credentialSafeUrl(url)) throw new WalletSignInError("Cadrega only sends credentials over https or to this computer.", "failed");
    this.cancel(connection.id);
    const challenge = await readChallenge(url, this.fetchFn);
    // The SDK's OIDC schema drops fields it does not name, and two of them matter here. Only
    // the authorization server's own document counts: the MCP server's is read first, and
    // what it says about revocation would decide where a refresh token goes.
    const read: { url: URL; body: Record<string, unknown> }[] = [];
    const reading: FetchLike = async (input, init) => {
      const response = await this.fetchFn(input, init);
      const url = new URL(String(input));
      if (response.ok && /\/\.well-known\/(?:oauth-authorization-server|openid-configuration)/.test(url.pathname))
        read.push({ url, body: await response.clone().json().catch(() => ({})) });
      return response;
    };
    const info = await discoverOAuthServerInfo(url, {
      ...(challenge.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
      fetchFn: reading,
    });
    const metadata = info.authorizationServerMetadata;
    if (!metadata) throw new WalletSignInError("This server does not say how to sign in. A token may work instead.", "no-oauth");
    // RFC 8414: metadata names the server it was read from. Without this, a hostile MCP
    // server could publish a real service's issuer and consent page with its own token
    // endpoint, and the code would go there. Only a final slash may differ (Google's).
    if (!sameIssuer(metadata.issuer, info.authorizationServerUrl))
      throw new WalletSignInError("This server's sign-in names a different service than the one it points to, so Cadrega refused it.", "failed");
    // A hostile server can also publish its own issuer with a real service's consent page
    // and its own token endpoint; where the real service sends no `iss`, nothing else would
    // catch it. The person's consent is for the issuer, so the page must be on its site. The
    // token endpoint may live elsewhere: Dropbox's and Google's do, and the document naming
    // it has just been proved to be the issuer's own.
    if (siteOf(metadata.authorization_endpoint) !== siteOf(metadata.issuer))
      throw new WalletSignInError("This server's sign-in names a different service than the one it points to, so Cadrega refused it.", "failed");
    // These come from the server's own answer, and a code and a client secret go there.
    if (!credentialSafeUrl(metadata.token_endpoint) || !credentialSafeUrl(metadata.authorization_endpoint))
      throw new WalletSignInError("This service's sign-in does not use https, so Cadrega refused it.", "failed");
    // The spec: no advertised S256 means no PKCE, and the client must not go on.
    if (!metadata.code_challenge_methods_supported?.includes("S256"))
      throw new WalletSignInError("This service's sign-in does not protect the exchange with PKCE, so Cadrega refused it.", "failed");
    const server = new URL(info.authorizationServerUrl).origin;
    const raw = read.find((entry) => entry.url.origin === server && entry.body.issuer === metadata.issuer)?.body ?? {};
    const issuer = metadata.issuer;
    const saved = (await this.store.secrets(connection.id)).oauth;
    const port = await this.listen();
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    try {
      const client = await this.client(metadata, info.authorizationServerUrl, redirectUri, ownClient, saved?.issuer === issuer ? saved : undefined);
      // Checks that the metadata belongs to this server; then its own words are what goes
      // out, because a URL object would add a slash that exact-match servers refuse.
      await selectResourceURL(url, {} as never, info.resourceMetadata);
      const resource = info.resourceMetadata?.resource ?? canonicalResource(url);
      const granted = saved?.issuer === issuer ? saved?.tokens?.scope : undefined;
      const scope = chooseScope(challenge.scope, info.resourceMetadata?.scopes_supported, metadata.scopes_supported, [granted, connection.wantedScope].filter(Boolean).join(" ") || undefined);
      const state = randomBytes(24).toString("base64url");
      const { authorizationUrl, codeVerifier } = await startAuthorization(info.authorizationServerUrl, {
        metadata,
        clientInformation: client.information as never,
        redirectUrl: redirectUri,
        state,
        resource: resource as never,
        ...(scope ? { scope } : {}),
      });
      const flow: Flow = {
        connectionId: connection.id,
        state,
        verifier: codeVerifier,
        issuer,
        issuerSupported: raw.authorization_response_iss_parameter_supported === true,
        redirectUri,
        oauth: {
          authorizationServerUrl: info.authorizationServerUrl,
          issuer,
          metadata: { ...raw, ...metadata } as Record<string, unknown>,
          client: client.information,
          ...(client.own ? { ownClient: true } : {}),
          resource,
        },
        timer: setTimeout(() => {
          this.endFlow(flow);
          void this.options.onFailed(connection.id, "The sign-in timed out.").catch(() => {});
        }, SIGN_IN_WINDOW_MS),
      };
      flow.timer.unref();
      this.flows.set(state, flow);
      try {
        await this.options.open(authorizationUrl.href);
      } catch (error) {
        this.endFlow(flow);
        throw error;
      }
      return { authorizationUrl: authorizationUrl.href };
    } catch (error) {
      this.stopListening();
      throw error;
    }
  }

  private async client(
    metadata: NonNullable<Awaited<ReturnType<typeof discoverOAuthServerInfo>>["authorizationServerMetadata"]>,
    authorizationServerUrl: string,
    redirectUri: string,
    own: { clientId: string; clientSecret?: string | undefined } | undefined,
    saved: WalletOAuthState | undefined,
  ) {
    if (own)
      return {
        own: true,
        information: {
          client_id: own.clientId,
          ...(own.clientSecret ? { client_secret: own.clientSecret } : {}),
          redirect_uris: [redirectUri],
        },
      };
    if (saved?.client && saved.ownClient) return { own: true, information: saved.client };
    if (saved?.client && (saved.client.redirect_uris as string[] | undefined)?.includes(redirectUri))
      return { own: false, information: saved.client };
    // The spec's order: a metadata document first; dynamic registration only where there is none.
    if (this.options.clientMetadataUrl && metadata.client_id_metadata_document_supported)
      return { own: false, information: { client_id: this.options.clientMetadataUrl, redirect_uris: [redirectUri] } };
    if (!metadata.registration_endpoint)
      throw new WalletSignInError("This service does not let apps register by themselves. It needs an OAuth client of yours, or a token.", "needs-client");
    try {
      const registered = await registerClient(authorizationServerUrl, {
        metadata,
        clientMetadata: {
          client_name: "Cadrega",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        fetchFn: this.fetchFn,
      });
      return { own: false, information: registered as unknown as Record<string, unknown> & { client_id: string } };
    } catch (error) {
      console.error("Wallet client registration failed", describeFailure(error));
      throw new WalletSignInError("This service refused to register Cadrega. It may only admit clients it approved.", "restricted");
    }
  }

  /** The token to send now, refreshed first when it is about to run out. */
  async accessToken(connectionId: string) {
    const oauth = (await this.store.secrets(connectionId)).oauth;
    const tokens = oauth?.tokens;
    if (!tokens) return undefined;
    if (tokens.refreshAt && Date.now() >= tokens.refreshAt && tokens.refresh_token) {
      const outcome = await this.refresh(connectionId);
      if (outcome === "needs-login") return undefined;
      return (await this.store.secrets(connectionId)).oauth?.tokens?.access_token;
    }
    return tokens.access_token;
  }

  /** One at a time per connection: refresh tokens rotate, and a second use of the old one can kill the sign-in. */
  refresh(connectionId: string) {
    const running = this.refreshing.get(connectionId);
    if (running) return running;
    const work = this.doRefresh(connectionId).finally(() => this.refreshing.delete(connectionId));
    this.refreshing.set(connectionId, work);
    return work;
  }
  private async doRefresh(connectionId: string): Promise<RefreshOutcome> {
    const oauth = (await this.store.secrets(connectionId)).oauth;
    const used = oauth?.tokens?.refresh_token;
    if (!oauth || !used || !oauth.client) return "needs-login";
    try {
      const tokens = await refreshAuthorization(oauth.authorizationServerUrl, {
        metadata: oauth.metadata as never,
        clientInformation: oauth.client as never,
        refreshToken: used,
        ...(oauth.resource ? { resource: oauth.resource as never } : {}),
        fetchFn: this.fetchFn,
      });
      // The person may have signed out or removed the card while this was on the network.
      const kept = await this.store.changeSecrets(connectionId, (secrets) =>
        secrets.oauth?.tokens?.refresh_token === used ? { ...secrets, oauth: { ...secrets.oauth, tokens: heldTokens(tokens) } } : undefined,
      );
      return kept ? "refreshed" : await this.afterStaleRefresh(connectionId);
    } catch (error) {
      const code = (error as { errorCode?: string }).errorCode;
      if (code && SIGN_IN_OVER.has(code)) {
        const current = (await this.store.secrets(connectionId)).oauth?.tokens?.refresh_token;
        return current && current !== used ? "refreshed" : "needs-login";
      }
      console.error("Wallet token refresh failed", describeFailure(error));
      return "unavailable";
    }
  }
  /** What this refresh held is no longer what is kept: a new sign-in may have landed, and then all is well. */
  private async afterStaleRefresh(connectionId: string): Promise<RefreshOutcome> {
    return (await this.store.secrets(connectionId)).oauth?.tokens ? "refreshed" : "needs-login";
  }

  /**
   * Forgets the tokens, then tells the service where it offers a way. The client stays for
   * the next sign-in. Says whether the service failed to confirm: its token may still work.
   */
  async signOut(connectionId: string) {
    this.cancel(connectionId);
    let revoking: { endpoint: string; body: URLSearchParams } | undefined;
    await this.store.changeSecrets(connectionId, (secrets) => {
      const oauth = secrets.oauth;
      if (!oauth?.tokens) return undefined;
      const endpoint = oauth.metadata.revocation_endpoint;
      // A refresh token and a client secret go there: the same rule as every other credential.
      if (typeof endpoint === "string" && credentialSafeUrl(endpoint) && oauth.client) {
        const body = new URLSearchParams({ token: oauth.tokens.refresh_token ?? oauth.tokens.access_token, client_id: oauth.client.client_id });
        if (typeof oauth.client.client_secret === "string") body.set("client_secret", oauth.client.client_secret);
        revoking = { endpoint, body };
      }
      const { tokens: _gone, ...kept } = oauth;
      return { ...secrets, oauth: kept };
    });
    const request = revoking as { endpoint: string; body: URLSearchParams } | undefined;
    if (!request) return { unconfirmed: false };
    const answer = await this.fetchFn(request.endpoint, { method: "POST", body: request.body, signal: AbortSignal.timeout(5000), redirect: "error" }).catch(() => undefined);
    await answer?.body?.cancel().catch(() => {});
    return { unconfirmed: !answer?.ok };
  }

  close() {
    for (const flow of [...this.flows.values()]) this.endFlow(flow);
    this.stopListening();
  }
}

function heldTokens(tokens: { access_token: string; refresh_token?: string | undefined; token_type?: string; scope?: string | undefined; expires_in?: number | undefined }) {
  return {
    access_token: tokens.access_token,
    ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
    ...(tokens.token_type ? { token_type: tokens.token_type } : {}),
    ...(tokens.scope ? { scope: tokens.scope } : {}),
    // Half its life for a token that lives less than a minute, or every call would renew it.
    ...(tokens.expires_in ? { refreshAt: Date.now() + Math.max(tokens.expires_in * 1000 - REFRESH_AHEAD_MS, (tokens.expires_in * 1000) / 2) } : {}),
  };
}

/**
 * The spec's order: what the server just asked for, else its minimal set. What was
 * granted before stays asked (a step-up must not lose it), and offline_access is
 * only asked where the authorization server lists it.
 */
export function chooseScope(
  challenged: string | undefined,
  supportedByResource: string[] | undefined,
  supportedByServer: string[] | undefined,
  granted: string | undefined,
) {
  const words = new Set<string>();
  for (const word of (challenged ?? supportedByResource?.join(" ") ?? "").split(/\s+/)) if (word) words.add(word);
  for (const word of (granted ?? "").split(/\s+/)) if (word) words.add(word);
  if (supportedByServer?.includes("offline_access")) words.add("offline_access");
  return words.size ? [...words].join(" ") : undefined;
}

const sameIssuer = (issuer: string, server: string) => issuer.replace(/\/$/, "") === server.replace(/\/$/, "");
/** The last two labels of a host, three under a country's second level: near enough to "the same company". */
export function siteOf(url: string) {
  // A final dot names the same host, and would make every address end in the same "site".
  const host = new URL(url).hostname.replace(/\.+$/, "");
  if (/^[\d.]+$|^\[/.test(host)) return host;
  const labels = host.split(".");
  return labels.length > 2 && labels.at(-1)!.length === 2 && labels.at(-2)!.length <= 3 ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}
/** The server's address as a resource: no fragment, and no final slash where there is no path (RFC 8707). */
export function canonicalResource(url: string) {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.pathname === "/" ? `${parsed.origin}${parsed.search}` : parsed.href;
}

/** For the log: what went wrong, never a token. */
function describeFailure(error: unknown) {
  const code = (error as { errorCode?: string }).errorCode;
  return code ?? (error instanceof Error ? error.name : "error");
}
