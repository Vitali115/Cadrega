import { timingSafeEqual } from "node:crypto";
import type { CoreRoute } from "../../shared/src/core-routes";
import { mobileOpaqueIdSchema } from "../../contracts/src/mobile";
import { MOBILE_ACTORS, mobileSource } from "./remote-commands";
import type { RequestActor } from "./folder-rule";

export interface PresentedCredentials {
  /** The bearer the request carries (`Authorization: Bearer`, or `?token=` where a header cannot go). */
  readonly credential: string | null | undefined;
  /** The core's token: this Mac's own pages. */
  readonly token: string;
  /** The remote credential (remote-credential.ts): a window on another Mac, through the Connect host. */
  readonly remote: string;
  /** The credential is an agent's scoped token, for a `scope` route. */
  readonly scoped: boolean;
  /** A GET with the boards' read key, for a `token-or-asset-key` route. */
  readonly assetRead: boolean;
  /** A short-lived device stream ticket, for a `token-or-device-ticket` route. */
  readonly deviceTicket?: boolean;
}

const same = (presented: string | null | undefined, expected: string) => {
  if (typeof presented !== "string") return false;
  const a = Buffer.from(presented), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Who a request to one of the core's routes speaks for, from the credential it carries and nothing
 * else (docs/connect.md, «Chi chiede: questo Mac o un altro Mac»). The one decision, for the
 * request handler and the upgrade of `/events` alike (server.ts); a number is the refusal.
 * Agents and terminals started through an admitted request run with the host user's OS rights.
 *
 * - The remote credential is the remote actor, only on a route the registry lets cross
 *   (`remote: true`) and that asks for the core's token (`token`, `token-or-asset-key`: the canvas
 *   editor of a window on another Mac puts and deletes a board's source with its bearer). On a
 *   route kept to this Mac, or one that asks for an agent's scoped token, it is refused: 403.
 * - The core's token, an agent's scoped token on its routes, the boards' read key on a GET: this
 *   Mac, as before. A read by key names no path: who asks does not change what it reads.
 */
export function requestActor(route: CoreRoute, presented: PresentedCredentials): RequestActor | 401 | 403 {
  if (same(presented.credential, presented.remote)) return route.remote && route.auth !== "scope" && route.auth !== "none" ? "remote" : 403;
  if (route.auth === "scope") return presented.scoped ? "local" : 401;
  if (route.auth === "none") return "local";
  return same(presented.credential, presented.token) || (route.auth === "token-or-asset-key" && presented.assetRead) || (route.auth === "token-or-device-ticket" && Boolean(presented.deviceTicket)) ? "local" : 401;
}

/**
 * Devices, pinned artifacts and app updates belong to this computer alone.
 * The corresponding commands also refuse remote requests (remote-commands.ts).
 */
const LOCAL_ONLY_PUSHES: ReadonlySet<string> = new Set(["device", "artifacts", "app.update"]);

/** Reject non-app surfaces before dispatch. The iOS bridge's window syntax
 * selects the surface only. Identity comes from Connect's credential and the
 * two host stamps, checked separately by the engine (mobileSource). */
export function mobileRpcAllowed(method: string, actor: RequestActor, options: {
  desktop: boolean; demo: boolean; localOrigin: boolean; window?: string; peerPin?: string; selfPin?: string;
}): boolean {
  if (!options.desktop || options.demo || !Object.hasOwn(MOBILE_ACTORS, method)) return false;
  try {
    mobileSource(method as keyof typeof MOBILE_ACTORS, actor, "user", options.peerPin, options.selfPin, options.window);
  } catch { return false; }
  if (actor === "local") return options.localOrigin;
  const window = options.window;
  return !!window?.startsWith("ios-") && mobileOpaqueIdSchema.safeParse(window.slice(4)).success;
}

/** Generic push delivery can never select an individual recipient for an ACK. */
export function pushReaches(actor: RequestActor, push: { readonly type: string }): boolean {
  return push.type !== "mobile.notice" && (actor === "local" || !LOCAL_ONLY_PUSHES.has(push.type));
}
