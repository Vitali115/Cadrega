/**
 * The core's routes: ONE registry, which the core dispatches from (packages/core/src/server.ts)
 * and the Connect forwarder allows from (packages/connect/src/client.ts). A handler that is not
 * here does not exist on either side: the core finds a request's route here and runs the handler
 * of that route's id (a switch TypeScript holds exhaustive), and the forwarder sends a Computer
 * only what matches here, with a method listed here (docs/connect.md, «Cosa passa e dove si
 * controlla»).
 *
 * A path is a whole pattern, its parameters included (a document's id is a UUID, a board's
 * source one segment): a new handler under a known prefix (`/documents/new-admin-operation`) is
 * not an existing route with an odd parameter, it is no route at all, until it is written here.
 * Everything that matches no route is a page, this Mac's own (the core serves its renderer's
 * files; a window on a Computer serves its own build).
 */
export const CONNECT_PROOF_PATH = "/connect-proof";

/** What a request must carry: the core's token, an agent's scoped token, the token or the boards' read key, or nothing. */
export type CoreRouteAuth = "token" | "scope" | "token-or-asset-key" | "token-or-device-ticket" | "none";

export interface CoreRoute<Id extends string = string> {
  readonly id: Id;
  /** The whole path, parameters as named groups. */
  readonly path: RegExp;
  readonly methods: readonly string[];
  readonly auth: CoreRouteAuth;
  /** A window on another Computer may send it: data. The others are this Mac's own, and the core
   * refuses them to the remote credential (request-actor.ts) as the forwarder never sends them. */
  readonly remote: boolean;
}

const UUID = "[0-9a-f-]{36}";
/** One path segment, as encodeURIComponent writes a name. */
const SEGMENT = "[^/]+";
const route = <Id extends string>(id: Id, path: string, methods: readonly string[], auth: CoreRouteAuth, remote = true): CoreRoute<Id> => ({
  id,
  path: new RegExp(`^${path}$`),
  methods,
  auth,
  remote,
});

export const CORE_ROUTES = [
  // The Connect host's question before it trusts core.json: answered without a token, never forwarded.
  route("connect.proof", CONNECT_PROOF_PATH, ["GET"], "none", false),
  route("rpc", "/rpc", ["POST"], "token"),
  route("events", "/events", ["GET"], "token"),
  // Delivery 3 (browser-door.ts): a page's own stream, an upgrade the Connect host makes for a window
  // on a paired Computer (CONNECT `page`), with the remote credential alone; never a request.
  route("browser.page", "/browser-page", ["GET"], "token"),
  // Delivery 4 (contracts/src/peer.ts): the road between two cores, FENCED: one call of the peer's
  // link, and that peer's stream of pushes; the remote credential with the host's x-cadrega-peer only.
  route("peer.call", "/peer", ["POST"], "token"),
  route("peer.pushes", "/peer/pushes", ["GET"], "token"),
  // An agent's own routes, with the scoped token the core gave it on this Mac: a window on another
  // Mac has none, and the host puts its own credential on whatever it forwards (host.ts toCore).
  route("history", "/history", ["POST"], "scope", false),
  route("environment", "/environment", ["POST"], "scope", false),
  route("attachments.upload", "/attachments", ["POST"], "token"),
  // A file by its path on the core's Mac: only this Mac's own pages. A window on another Mac sends
  // the file's bytes (attachments.upload): the file is on that window's Mac anyway.
  route("attachments.import", "/attachments/import", ["POST"], "token", false),
  route("attachments.inline", `/attachments/(?<id>${UUID})/inline`, ["PUT"], "token"),
  route("attachments.thumb", `/attachments/(?<id>${UUID})/thumb`, ["GET"], "token"),
  route("attachments.file", `/attachments/(?<id>${UUID})`, ["GET"], "token"),
  route("voice.transcribe", "/voice/transcribe", ["POST"], "token"),
  route("voice.clean", "/voice/clean", ["POST"], "token"),
  route("files", "/files", ["POST"], "token"),
  route("documents", `/documents/(?<id>${UUID})`, ["GET", "PUT"], "token"),
  route("canvas.previews", `/canvas/(?<id>${UUID})/previews/(?<name>${SEGMENT})`, ["GET"], "token-or-asset-key"),
  route("canvas.posters", `/canvas/(?<id>${UUID})/posters/(?<name>${SEGMENT})`, ["GET"], "token-or-asset-key"),
  route("canvas.assets", `/canvas/(?<id>${UUID})/assets/(?<name>${SEGMENT})`, ["GET", "PUT", "DELETE"], "token-or-asset-key"),
  // Artefatti v3: a canvas as a zip and a Spazio page as Markdown, to download: this Mac's own pages only.
  // A page's export takes the token alone: the boards' key, which sandboxed board and widget pages hold, never needed it.
  route("canvas.export", `/canvas/(?<id>${UUID})/export\\.zip`, ["GET"], "token-or-asset-key", false),
  route("spazio.export", "/spazio/(?<id>[A-Za-z0-9_-]{1,64})/export\\.md", ["GET"], "token", false),
  route("widgets.stream", `/widgets/stream/(?<name>${SEGMENT})`, ["GET"], "token-or-asset-key"),
  route("widgets.page", "/widgets/(?<name>[a-f0-9]{64}\\.html)", ["GET"], "token-or-asset-key"),
  route("widgets.poster", `/widgets/posters/(?<name>${SEGMENT})`, ["GET"], "token-or-asset-key"),
  // Dispositivo: a simulator's stream, config, screenshot and input socket on this Mac only, with
  // the core's token or a short-lived ticket for that simulator (core/src/device/DeviceHubProxy.ts
  // checks the raw path against its own allowlist again).
  route("device.proxy", "/api/device/proxy(?<rest>/.*)", ["GET", "HEAD"], "token-or-device-ticket", false),
  // An app's page in its sandboxed frame: the address opens that page and nothing else.
  route("app-views", `/app-views/(?<id>${UUID})(?<rest>/.*)?`, ["GET"], "none"),
  // Store media/icons of installed or built apps: served read-only with the core's token.
  route("app-store.asset", "/app-store/(?<id>[a-z0-9.-]+)/(?<version>[a-f0-9]+)(?<rest>/.*)", ["GET"], "token"),
] as const;

export type CoreRouteId = (typeof CORE_ROUTES)[number]["id"];

export interface CoreRouteMatch {
  readonly route: CoreRoute<CoreRouteId>;
  /** The route's parameters, decoded. */
  readonly params: Readonly<Record<string, string>>;
}

/** The route a path is, with its parameters; none is a page. A parameter that does not decode is no route. */
export function coreRoute(pathname: string): CoreRouteMatch | undefined {
  for (const candidate of CORE_ROUTES) {
    const found = candidate.path.exec(pathname);
    if (!found) continue;
    const params: Record<string, string> = {};
    try {
      for (const [name, value] of Object.entries(found.groups ?? {})) if (value !== undefined) params[name] = decodeURIComponent(value);
    } catch {
      return undefined;
    }
    return { route: candidate, params };
  }
  return undefined;
}

/** Whether a route takes this method (a GET route also takes nothing else, HEAD included). */
export const allowsMethod = (route: CoreRoute, method: string | undefined) => route.methods.includes(method ?? "");
