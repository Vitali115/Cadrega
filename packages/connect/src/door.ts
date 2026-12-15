import { t } from "@cadrega/i18n";
import { allowsMethod, coreRoute, type CoreRoute } from "../../shared/src/core-routes";
import { ENTRY_POINTS } from "../../shared/src/entry-points";
import { createHmac, timingSafeEqual } from "node:crypto";
import { capabilityText, describedQuery, describeRequest, elementFits, parseCapability, CAPABILITY_ROUTES, type CapabilityRoute, type ResourceDescription } from "../../contracts/src/read-capability";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { ClientHttp2Session, ClientHttp2Stream } from "node:http2";
import type { AddressInfo, Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { extname, resolve as resolvePath, sep } from "node:path";
import { Transform, type Duplex, type Readable, type Writable } from "node:stream";
import { readHead, upgradeAnswer, websocketKey } from "./tunnel";
import { readPiece } from "./read";
import { once } from "node:events";
import { splice } from "./screen";
import { BROWSER_DOOR_PATH, BROWSER_DOWNLOAD_LENGTH_HEADER, BROWSER_DOWNLOAD_NAME_HEADER, BROWSER_STREAM_AUTHORITY, BROWSER_STREAM_HEADER, BROWSER_STREAM_REFUSAL, BROWSER_UPGRADE, WINDOW_HEADER, decodePageOpen } from "../../contracts/src/browser-door";
import { tap, type Meter, type RoadName } from "./meter";
import { CANCEL, CLIENT_MARK, forwarded, UPGRADE_HEADERS, HOST_PREFIX, INTERNAL, pipeTunnel, PROTOCOL_VERSION, receiveBody, sendsEnd, TUNNEL_AUTHORITY } from "./mux";

/**
 * A door: a loopback origin on this Mac that stands for the core of another Computer, forwarding
 * over a session to that Computer's host (`.test-data/connect/guscio-centrale.md`, §3). The ONE place
 * where a window's requests go through to a Computer: the Host/Origin rule, the host's own paths, the
 * route registry and its methods, a Computer's data never as a document nor as code, `sealAnswer` on
 * every answer, the checked `/events` WebSocket; and this Mac's own pages for everything that is no
 * route. Who may pass is the caller's to say (`admit`): the Connect client with its one secret, the
 * broker with its leases. The door forwards over the session its caller gives it when a request
 * comes, and to the core that session's hello named.
 */

/** The core the host speaks for, as its hello says: which run it is, and no credential. */
export interface RemoteCore {
  origin: string;
  build: string;
  /** Its build as a person reads it, when its hello says it (an earlier build does not). */
  release?: string;
  /** The version of the wire it speaks (packages/contracts/src/wire.ts), when its hello says it (an earlier build does not). */
  wire?: number;
  pid: number;
  startedAt: number;
}

/** What a door forwards over: a live session to the host, and the core its hello named. */
export interface DoorSession {
  /** The session to forward over, the core it names, and the road it came by (for `meter`). */
  get(): Promise<{ session: ClientHttp2Session; core: RemoteCore; road?: RoadName | null }>;
}

/**
 * Whether a request or an upgrade may pass, said by the door's caller once the route and its method
 * are known and before anything reaches the Computer: refused with its status, or admitted. Admitted:
 * - `read`: the one resource a frame's capability describes, when a capability admitted it;
 * - `answered`: the caller's own answer, given here, nothing asked of the Computer;
 * - `body`: the request's body as the caller read and checked it whole, sent instead of the request's;
 * - `signal`: the authority it was admitted under; checked again after the session is taken, and its
 *   abort ends the work at once (the request, its answer, the tunnel);
 * - `answer`: who carries the answer's body to the page instead (a reader's projection), reading it
 *   when it asks;
 * - `answerLimit`: the bytes and total time a forwarded reply may take, including before its headers;
 * - `done`: told once the work has ended, however.
 */
export type Admission =
  | { refused: 401 | 403 | 413 | 429; error: string }
  | {
      refused?: undefined;
      read?: ResourceDescription;
      answered?: { status: number; body: unknown };
      body?: Buffer;
      signal?: AbortSignal;
      answer?: (from: Readable, to: Writable) => void;
      answerLimit?: { bytes: number; ms: number };
      done?: () => void;
    };
export type Admit = (req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }) => Admission | Promise<Admission>;

export interface DoorOptions {
  session: DoorSession;
  admit: Admit;
  /**
   * This Mac's own pages (dist/renderer): the window runs them, never pages that come from the
   * Computer. Only the core's data routes cross the channel; without `pages`, every other path is 404.
   */
  pages?: string;
  /** The loopback port asked first (the one before, so the pages keep their origin); another when it is taken. */
  port?: number;
  log?: (line: string) => void;
  /**
   * Where a window's traffic is counted, by road and class (meter.ts): each request's bodies both
   * ways, each live-events socket's bytes. A door given none counts nothing.
   */
  meter?: Meter;
  /**
   * The single window's helper (P5, «la rete cade»): with no session to the Computer within this
   * many ms (a reconnection already under way may end in it), a request is answered at once as NOT
   * RECEIVED (503: the Computer did not receive it, it may be sent again), never held waiting for
   * the link; one that left and whose answer the lost link cut is LOST IN FLIGHT (502: whether it
   * arrived is not known). Nothing is retried here. Without it (the «Apri» window) the door waits as before.
   */
  notConnectedAfter?: number;
  /**
   * Delivery 3 (browser-door.ts): this window's session as the Computer names its holds by
   * (`WINDOW_HEADER`), put on every request, the live events' upgrade and every page's stream this
   * door sends onward; the same for all, for the door's whole life.
   */
  window?: string;
  /**
   * Delivery 3, A PAGE'S STREAM from this Mac's helper (`BROWSER_DOOR_PATH`, an HTTP/1.1 upgrade
   * `Upgrade: cadrega-page` with the door's token and `BROWSER_STREAM_HEADER`): `admit` says whether
   * the token is the door's, `session` opens a NEW session to the Computer for that one stream (the
   * page's own, as the screen's), closed with it. Without it the path is 404.
   */
  page?: { admit(req: IncomingMessage, local: string): boolean; session(): Promise<{ session: ClientHttp2Session; close(): void }> };
}

/**
 * What the door says of a request the Computer never received (P5): it may be sent again. The
 * Computer's host says 503 too when its core is not running (the session up, the core down): the
 * page reads both alike, and what holds for both is that the Computer did not receive it, never
 * that nothing left this Mac.
 */
export const NOT_SENT = { status: 503, error: "Cadrega Connect: the other computer did not receive it: it may be sent again" } as const;
/** What the door says of a request that left and whose answer the lost link cut (P5). */
export const LOST_IN_FLIGHT = { status: 502, error: "Cadrega Connect: the connection to the other computer was lost" } as const;

/** The session within `ms`, or a refusal saying it is not there: the dial itself goes on. */
function sessionWithin(session: DoorSession, ms: number) {
  const asked = session.get();
  asked.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("not connected")), ms)));
  late.catch(() => {});
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

export interface Door {
  /** The loopback origin the shell and the pages use. */
  origin: string;
  close(): Promise<void>;
}

/**
 * Whether a request names one of the host's own paths (HOST_PREFIX), whatever its spelling: the
 * client answers those 404 itself and forwards none. Checked on the path as the core and the
 * host read it, decoded once and in any case; one that cannot be read counts as one.
 */
export function hostPath(url: string | undefined, local: string) {
  try {
    const path = new URL(url ?? "/", local).pathname;
    return [path, decodeURIComponent(path)].some((spelling) => spelling.toLowerCase().startsWith(HOST_PREFIX));
  } catch {
    return true;
  }
}

/** The Host/Origin rule, as the core has it (server.ts), here in one place for requests and upgrades. */
export function refusal(headers: IncomingHttpHeaders, url: string | undefined, local: string): "Invalid host" | "Invalid origin" | null {
  if (headers.host !== new URL(local).host) return "Invalid host";
  let path: string;
  try {
    path = new URL(url ?? "/", local).pathname;
  } catch {
    return "Invalid host";
  }
  const origin = headers.origin;
  if (origin && origin !== local && !(coreRoute(path)?.route.id === "app-views" && origin === "null")) return "Invalid origin";
  return null;
}

function json(res: ServerResponse, status: number, data: unknown) {
  if (res.headersSent || res.destroyed) return void res.destroy();
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function refuseRaw(socket: Duplex, status: number, text: string) {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * The core's data routes: the routes of the core's one registry (shared/src/core-routes.ts) that
 * may cross, the only paths a window sends to the Computer, each with the methods listed there.
 * The core dispatches from the same registry, so a handler the forwarder does not know is one the
 * core does not have. Everything that is no route is a page, served from this Mac's own build.
 */
export function dataRoute(pathname: string) {
  return coreRoute(pathname)?.route.remote === true;
}

const PAGE_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".json": "application/json",
};
/** The headers the core gives its pages (server.ts), the same here for the same pages. */
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' wss://api.x.ai; font-src 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

/** A page of this Mac's own build, as the core serves its own (server.ts), inside `root` only. */
async function servePage(root: string | undefined, req: IncomingMessage, res: ServerResponse, pathname: string) {
  if (!root || (req.method !== "GET" && req.method !== "HEAD")) return json(res, 404, { error: "Not found" });
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    return json(res, 400, { error: "Bad path" });
  }
  const base = resolvePath(root);
  const file = resolvePath(base, "." + decoded);
  if (!file.startsWith(base + sep)) return json(res, 403, { error: "Invalid path" });
  let content: Buffer;
  try {
    content = await readFile(file);
  } catch {
    return json(res, 404, { error: "Not found" });
  }
  res.writeHead(200, { ...PAGE_HEADERS, "content-type": PAGE_TYPES[extname(file)] ?? "application/octet-stream", "content-length": content.length });
  res.end(req.method === "HEAD" ? undefined : content);
}

/** A request for code to run in this Mac's documents: the Computer never provides any. */
const CODE = new Set(["script", "style", "worker", "sharedworker", "serviceworker", "object", "embed", "manifest", "paintworklet", "audioworklet", "xslt"]);
/** Content that is only shown, never run: passed with nosniff. Anything else is run in a sandbox or not at all. */
const PASSIVE = /^(application\/json|text\/event-stream|text\/plain|image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|audio\/[\w.+-]+|video\/[\w.+-]+|font\/[\w.+-]+|application\/(octet-stream|pdf))(\s*;|$)/i;
/** The sandbox the pages' own frames already have (AppView, widgets, canvas boards), forced here whatever the Computer says. */
export const SANDBOX = "sandbox allow-scripts allow-forms allow-modals";
/** What of a Computer's answer reaches a page: these headers and nothing else (no cookies, workers, links, refreshes, its own security policy). */
const KEPT = new Set(["content-type", "content-length", "content-range", "accept-ranges", "cache-control", "etag", "last-modified", "content-encoding", "vary", "content-disposition"]);

/**
 * A Computer's answer as a page may receive it (docs/connect.md, «Cosa passa e dove si controlla»):
 * its status unless it redirects (a redirect could move a page's request elsewhere), only the
 * headers in KEPT, nosniff always, and the sandbox forced on anything that is not plainly passive.
 * The one place where what comes from a Computer is made into what this Mac's pages receive.
 */
export function sealAnswer(answer: Record<string, unknown>): { status: number; headers: Record<string, string | string[]> } {
  const status = Number(answer[":status"]);
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(answer)) {
    const lower = name.toLowerCase();
    if (KEPT.has(lower) && value !== undefined) headers[lower] = value as string | string[];
  }
  headers["x-content-type-options"] = "nosniff";
  if (!PASSIVE.test(String(headers["content-type"] ?? ""))) headers["content-security-policy"] = SANDBOX;
  if (status >= 300 && status < 400) return { status: 502, headers: { "content-type": "application/json", "x-content-type-options": "nosniff" } };
  return { status, headers };
}

/** Whether a request may go to the Computer at all: a data route, never as a document nor as code. */
export function refusedDestination(dest: string | undefined) {
  return dest === "document" || dest === "iframe-document" || (dest !== undefined && CODE.has(dest));
}

// A secret's form first (hex, its length), then its bytes: anything else is the ordinary refusal (T8).
const same = (given: string | undefined, expected: string) => typeof given === "string" && /^[0-9a-f]{64}$/.test(given) && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));

/** Whether a request carries `secret`, as a bearer or as the query's `token`. */
export function showsSecret(req: IncomingMessage, local: string, secret: string) {
  const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
  const query = new URL(req.url ?? "/", local).searchParams.get("token") ?? undefined;
  return [bearer, query].some((given) => same(given, secret));
}

/**
 * A frame's read of a board, a still or a widget, which has no bearer: a GET carrying a
 * capability for that one resource of that one element (contracts/src/read-capability.ts),
 * signed by this window's page with `secret`; checked here, its form first, against the path as
 * the route reads it. Nothing else opens with it, and the core's asset key opens nothing.
 */
export function capabilityRead(req: IncomingMessage, local: string, secret: string): ResourceDescription | undefined {
  if (req.method !== "GET") return undefined;
  const url = new URL(req.url ?? "/", local);
  const match = coreRoute(url.pathname);
  if (!match || !(match.route.id in CAPABILITY_ROUTES)) return undefined;
  const route = match.route.id as CapabilityRoute;
  const capability = parseCapability(url.searchParams.get("key"));
  if (!capability || !elementFits(capability.element, route, match.params)) return undefined;
  // The resource as the request asks for it, its every selector included (GPT-6.2 Astra's F4).
  const description = describeRequest(capability.element, route, match.params, url.searchParams);
  if (!description) return undefined;
  const expected = createHmac("sha256", secret).update(capabilityText(description)).digest("hex");
  return timingSafeEqual(Buffer.from(capability.signature), Buffer.from(expected)) ? description : undefined;
}

export async function startDoor(options: DoorOptions): Promise<Door> {
  // Whatever handling a request throws ends that request, never the door.
  const server = createServer((req, res) => void forward(req, res).catch(() => res.destroy()));
  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => void tunnel(req, socket, head).catch(() => socket.destroy()));
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  await (options.port ? listen(options.port).catch(() => listen(0)) : listen(0));
  // A failed accept (out of file descriptors) must not end the door.
  server.on("error", (error) => options.log?.(`connect: ${error.message}`));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tunnels = new Set<Socket>();
  /** What is sent onward of a request: no credential and no cookie of this Mac's, no `token` or `key` in the query (the host puts its own). */
  const onward = (target: URL) => {
    const url = new URL(target.toString());
    for (const name of [...new Set(url.searchParams.keys())]) if (name.toLowerCase() === "token" || name.toLowerCase() === "key") url.searchParams.delete(name);
    return url.pathname + url.search;
  };

  async function forward(req: IncomingMessage, res: ServerResponse) {
    const refused = refusal(req.headers, req.url, local);
    if (refused) return json(res, 403, { error: refused });
    if (hostPath(req.url, local)) return json(res, 404, { error: "Not found" });
    // A page is this Mac's own, never the Computer's: only data crosses, and never as a document
    // or as code (entry-points.ts, sealAnswer).
    const pathname = new URL(req.url ?? "/", local).pathname;
    const dest = req.headers["sec-fetch-dest"] === undefined ? undefined : String(req.headers["sec-fetch-dest"]);
    const route = coreRoute(pathname)?.route;
    if (!route) {
      if (dest === "document" && !ENTRY_POINTS.includes(pathname)) return json(res, 403, { error: "Only this Mac's own pages open as a window's page" });
      return servePage(options.pages, req, res, pathname);
    }
    // The core's own routes that never cross (the proof is the host's question), and a method
    // the route does not take: answered here, never sent. Delivery 4: the road between two cores is a
    // core's link's (peer-route.ts), never a window's: this door does not forward it.
    if (!route.remote || route.id === "peer.call" || route.id === "peer.pushes") return json(res, 404, { error: "Not found" });
    if (!allowsMethod(route, req.method)) return json(res, 405, { error: `${route.methods.join(", ")} required` });
    if (refusedDestination(dest)) return json(res, 403, { error: "A Computer's data is never a page or code of this Mac" });
    // Who may pass is the caller's to say; a frame's read: the resource its capability describes,
    // and nothing else of its URL, goes on.
    const admitted = await options.admit(req, { route, upgrade: false, local });
    if (admitted.refused) return json(res, admitted.refused, { error: admitted.error });
    if (res.destroyed) return admitted.done?.();
    res.once("close", () => admitted.done?.());
    if (admitted.answered) return json(res, admitted.answered.status, admitted.answered.body);
    const read = admitted.read;
    const revoked = () => admitted.signal?.aborted === true;
    if (revoked()) return json(res, 403, { error: "Cadrega Connect: the lease ended" });
    // The whole time a forwarded reply may take runs from here, the wait for the session to the
    // Computer included (R5 of the door's reading: started after that wait, a request was in
    // flight up to about 55 s).
    const limit = admitted.answerLimit;
    let stream: ClientHttp2Stream | undefined;
    let late = false;
    const cancel = () => {
      if (stream && !stream.closed && !stream.destroyed) stream.close(CANCEL);
    };
    const deadline = limit && setTimeout(() => {
      late = true;
      json(res, 504, { error: "Cadrega Connect: the reader's answer took too long" });
      cancel();
    }, limit.ms);
    res.once("finish", () => clearTimeout(deadline));
    res.once("close", () => clearTimeout(deadline));
    let session: ClientHttp2Session, core: RemoteCore, road: RoadName | null;
    const helper = options.notConnectedAfter !== undefined;
    try {
      ({ session, core, road = null } = await (helper ? sessionWithin(options.session, options.notConnectedAfter!) : options.session.get()));
    } catch (error) {
      if (late) return;
      if (helper) return json(res, NOT_SENT.status, { error: NOT_SENT.error });
      return json(res, 502, { error: `Cadrega Connect: ${(error as Error).message}` });
    }
    if (res.destroyed || late) return;
    // Checked again after the wait: the authority may have ended meanwhile.
    if (revoked()) return json(res, 403, { error: "Cadrega Connect: the lease ended" });
    const target = new URL(req.url ?? "/", local);
    // What crosses is listed (mux.ts FORWARDED_HEADERS): no Referer, Origin, Cookie or credential.
    const headers = {
      ...forwarded(req.headers),
      ":method": req.method ?? "GET",
      ":path": read ? target.pathname + (describedQuery(read) ? `?${describedQuery(read)}` : "") : onward(target),
      ":authority": new URL(core.origin).host,
      ":scheme": "http",
      [CLIENT_MARK]: String(PROTOCOL_VERSION),
      ...(options.window ? { [WINDOW_HEADER]: options.window } : {}),
    };
    // HTTP/1.1 says whether a request has a body (RFC 9112 §6.3), whatever its method: one
    // without ends with its headers, one with closes with the end trailer. A body the caller read
    // and checked goes as it read it.
    const hasBody = admitted.body ? admitted.body.length > 0 : req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0;
    try {
      stream = session.request(headers, hasBody ? { endStream: false, waitForTrailers: true } : { endStream: true });
    } catch (error) {
      // The session went between the wait and the request: nothing left.
      if (helper) return json(res, NOT_SENT.status, { error: NOT_SENT.error });
      return json(res, 502, { error: `Cadrega Connect: ${(error as Error).message}` });
    }
    if (hasBody) sendsEnd(stream);
    const body = receiveBody(stream);
    stream.on("error", () => {});
    // Counted on the road of the session it went on (meter.ts): the bodies, both ways.
    const count = options.meter?.stream("rpc", road);
    // Revocation ends what was admitted, wherever it is: the request, its answer, its stream.
    const revoke = () => {
      res.destroy();
      cancel();
    };
    admitted.signal?.addEventListener("abort", revoke, { once: true });
    stream.once("close", () => admitted.signal?.removeEventListener("abort", revoke));
    stream.once("response", (answer) => {
      if (res.destroyed) return void stream.close(CANCEL);
      try {
        const sealed = sealAnswer(answer as Record<string, unknown>);
        if (limit) {
          if (Number(sealed.headers["content-length"]) > limit.bytes) {
            json(res, 502, { error: "Cadrega Connect: the reader's answer is too large" });
            return cancel();
          }
          // A chunked answer lets a cut reach the reader even if the declared bytes all came
          // before the deadline, but the trailer that says they are whole never came.
          delete sealed.headers["content-length"];
        }
        res.writeHead(sealed.status, sealed.headers);
        if (sealed.status === 502 && Number(answer[":status"]) !== 502) {
          res.end();
          return void stream.close(CANCEL);
        }
      } catch {
        res.destroy();
        return void stream.close(INTERNAL);
      }
      // An event stream's headers go now, not with its first event.
      res.flushHeaders();
      // A cut answer is cut here too (the connection reset), never ended as if whole.
      if (limit) {
        let bytes = 0;
        const bounded = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            bytes += chunk.length;
            if (bytes > limit.bytes) {
              revoke();
              return done();
            }
            // Counted as it goes on, as `tap` counts (meter.ts): the helper's answers all come this way.
            count?.in(chunk.length);
            done(null, chunk);
          },
        });
        res.once("close", () => bounded.destroy());
        bounded.pipe(res);
        body.pipe(bounded, () => res.destroy());
      } else if (admitted.answer) admitted.answer(stream, res);
      else if (count) {
        // Its bytes counted on the way (meter.ts `tap`: a step of the pipe, which reads only as res takes).
        const counted = tap(count.in);
        counted.pipe(res);
        body.pipe(counted, () => {
          counted.destroy();
          res.destroy();
        });
      } else body.pipe(res, () => res.destroy());
    });
    stream.once("close", () => {
      if (!res.headersSent) json(res, LOST_IN_FLIGHT.status, { error: LOST_IN_FLIGHT.error });
    });
    res.once("close", () => {
      clearTimeout(deadline);
      cancel();
    });
    if (admitted.body) {
      // A body the caller read (the helper's every /rpc) goes whole, counted as it goes.
      count?.out(admitted.body.length);
      stream.end(admitted.body);
    }
    else if (hasBody && count) req.pipe(tap(count.out)).pipe(stream);
    else if (hasBody) req.pipe(stream);
    else req.resume();
  }

  /**
   * Delivery 3, A PAGE'S STREAM (browser-door.ts): the door's token, a well-formed opening, then a
   * NEW session to the Computer for this stream alone (never the commands' one: a frame never sits
   * in front of a keystroke), CONNECT `page` with the opening and this window; accepted, `101` and the
   * bytes both ways with back-pressure, one end for both and the session closed with it; refused, its
   * status, its code (`BROWSER_STREAM_REFUSAL`) and its words. An older Computer, whose host knows no
   * such stream, is said `426`. Nothing is retried here: the page that watches opens again.
   */
  async function pageStream(req: IncomingMessage, socket: Socket) {
    const raw = (status: number, text: string, body: unknown, code?: string) => {
      if (socket.destroyed) return;
      const json = JSON.stringify(body);
      socket.end(`HTTP/1.1 ${status} ${text}\r\ncontent-type: application/json\r\n${code ? `${BROWSER_STREAM_REFUSAL}: ${code}\r\n` : ""}content-length: ${Buffer.byteLength(json)}\r\nconnection: close\r\n\r\n${json}`);
    };
    if (!options.page || !options.window) return refuseRaw(socket, 404, "Not Found");
    if (req.method !== "GET" || String(req.headers.upgrade ?? "").toLowerCase() !== BROWSER_UPGRADE) return refuseRaw(socket, 400, "Bad Request");
    if (!options.page.admit(req, local)) return refuseRaw(socket, 401, "Unauthorized");
    const open = req.headers[BROWSER_STREAM_HEADER];
    if (!decodePageOpen(open)) return raw(400, "Bad Request", { error: "Bad opening" });
    let opened: { session: ClientHttp2Session; close(): void };
    try {
      opened = await options.page.session();
    } catch {
      return raw(503, "Service Unavailable", { error: NOT_SENT.error });
    }
    if (socket.destroyed) return opened.close();
    let stream;
    try {
      stream = opened.session.request({ ":method": "CONNECT", ":authority": BROWSER_STREAM_AUTHORITY, [CLIENT_MARK]: String(PROTOCOL_VERSION), [BROWSER_STREAM_HEADER]: open as string, [WINDOW_HEADER]: options.window });
    } catch {
      opened.close();
      return raw(503, "Service Unavailable", { error: NOT_SENT.error });
    }
    stream.on("error", () => {});
    stream.once("close", () => opened.close());
    socket.once("close", () => {
      if (!stream.destroyed) stream.close(CANCEL);
    });
    let headers: import("node:http2").IncomingHttpHeaders;
    try {
      [headers] = (await once(stream, "response")) as [import("node:http2").IncomingHttpHeaders];
    } catch {
      return raw(502, "Bad Gateway", { error: LOST_IN_FLIGHT.error });
    }
    const status = Number(headers[":status"]);
    if (status !== 200) {
      const code = headers[BROWSER_STREAM_REFUSAL];
      const words = await readPiece(stream, "pageRefusal", { timeout: 5000 }).catch(() => Buffer.alloc(0));
      if (!stream.destroyed) stream.close(CANCEL);
      // A host of before refuses the authority with no code: an older Computer, said as such.
      if (typeof code !== "string") return raw(status === 403 ? 426 : status === 503 ? 503 : 502, status === 403 ? "Upgrade Required" : "Bad Gateway", { error: status === 403 ? t("core.connect.olderComputer") : t("core.connect.pageDidNotOpen") });
      let body: unknown;
      try {
        body = JSON.parse(words.toString("utf8"));
      } catch {
        body = { error: code, browser: { code } };
      }
      return raw(status, status === 400 ? "Bad Request" : "Forbidden", body, /^[A-Za-z]{1,20}$/.test(code) ? code : undefined);
    }
    const name = headers[BROWSER_DOWNLOAD_NAME_HEADER];
    const length = headers[BROWSER_DOWNLOAD_LENGTH_HEADER];
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: ${BROWSER_UPGRADE}\r\n${typeof name === "string" ? `${BROWSER_DOWNLOAD_NAME_HEADER}: ${name}\r\n` : ""}${typeof length === "string" && /^\d{1,12}$/.test(length) ? `content-length: ${length}\r\n` : ""}\r\n`,
    );
    // Byte for byte, back-pressure both ways, one end for both (screen.ts `splice`).
    splice(stream, socket);
  }

  /** A WebSocket: the request head, rewritten as for a request, then the bytes both ways. */
  async function tunnel(req: IncomingMessage, socket: Socket, head: Buffer) {
    // An upgraded socket is no longer the server's to close: the door closes it itself.
    tunnels.add(socket);
    socket.once("close", () => tunnels.delete(socket));
    socket.on("error", () => socket.destroy());
    const refused = refusal(req.headers, req.url, local);
    if (refused) return refuseRaw(socket, 403, "Forbidden");
    if (new URL(req.url ?? "/", local).pathname === BROWSER_DOOR_PATH) return pageStream(req, socket);
    if (hostPath(req.url, local)) return refuseRaw(socket, 404, "Not Found");
    // The core's one WebSocket: its live events.
    const route = coreRoute(new URL(req.url ?? "/", local).pathname)?.route;
    if (route?.id !== "events") return refuseRaw(socket, 404, "Not Found");
    // The key the core's answer is checked against (upgradeAnswer).
    const key = websocketKey(req.headers["sec-websocket-key"]);
    if (req.method !== "GET" || !key) return refuseRaw(socket, 400, "Bad Request");
    const admitted = await options.admit(req, { route, upgrade: true, local });
    if (admitted.refused) return refuseRaw(socket, admitted.refused, admitted.refused === 401 ? "Unauthorized" : "Forbidden");
    socket.once("close", () => admitted.done?.());
    // A tunnel is admitted as it is or not at all: nothing answered for it, nothing read of it.
    if (admitted.answered || admitted.body || admitted.answer) return refuseRaw(socket, 403, "Forbidden");
    const revoked = () => admitted.signal?.aborted === true;
    if (revoked()) return refuseRaw(socket, 403, "Forbidden");
    let session: ClientHttp2Session, core: RemoteCore, road: RoadName | null;
    try {
      ({ session, core, road = null } = await options.session.get());
    } catch {
      return refuseRaw(socket, 502, "Bad Gateway");
    }
    if (socket.destroyed) return;
    if (revoked()) return refuseRaw(socket, 403, "Forbidden");
    let stream;
    try {
      stream = session.request({ ":method": "CONNECT", ":authority": TUNNEL_AUTHORITY, [CLIENT_MARK]: String(PROTOCOL_VERSION) });
    } catch {
      return refuseRaw(socket, 502, "Bad Gateway");
    }
    stream.on("error", () => {});
    // Its bytes are the page's socket's own counters, read when the state is taken (meter.ts).
    options.meter?.socket("events", socket, road);
    const revoke = () => {
      socket.destroy();
      if (!stream.closed && !stream.destroyed) stream.close(CANCEL);
    };
    admitted.signal?.addEventListener("abort", revoke, { once: true });
    stream.once("close", () => admitted.signal?.removeEventListener("abort", revoke));
    let open = false;
    stream.once("response", async (answer) => {
      if (Number(answer[":status"]) !== 200) return refuseRaw(socket, 502, "Bad Gateway");
      if (socket.destroyed) return void stream.close(CANCEL);
      stream.write(requestHead(req, local, new URL(core.origin).host, core.origin, onward(new URL(req.url ?? "/", local)), options.window));
      if (head.length) stream.write(head);
      // No byte of the core's reaches the window before its answer is checked and rebuilt.
      let answered: { head: string };
      try {
        answered = await readHead(stream);
      } catch {
        return void stream.close(CANCEL);
      }
      const rebuilt = upgradeAnswer(answered.head, key);
      if (!rebuilt || socket.destroyed) return void stream.close(CANCEL);
      open = true;
      socket.write(rebuilt);
      // What the core said after its head is still in the stream: the pipe carries it first.
      pipeTunnel(stream, socket);
      socket.pipe(stream);
    });
    stream.once("close", () => {
      if (!open) refuseRaw(socket, 502, "Bad Gateway");
    });
    socket.once("close", () => {
      if (!stream.closed && !stream.destroyed) stream.close(CANCEL);
    });
  }

  let closing: Promise<void> | undefined;
  return {
    origin: local,
    close() {
      return (closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        for (const socket of tunnels) socket.destroy();
        await closed;
      })());
    },
  };
}

/** The request line and the handshake's headers (mux.ts UPGRADE_HEADERS), Host made the core's: nothing else of the page's request crosses. */
export function requestHead(req: IncomingMessage, local: string, coreHost: string, _coreOrigin: string, path?: string, window?: string) {
  const target = new URL(req.url ?? "/", local);
  let head = `${req.method} ${path ?? target.pathname + target.search} HTTP/1.1\r\n`;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    let value = req.rawHeaders[i + 1]!;
    const lower = name.toLowerCase();
    if (!(UPGRADE_HEADERS as readonly string[]).includes(lower)) continue;
    if (lower === "host") value = coreHost;
    head += `${name}: ${value}\r\n`;
  }
  // Delivery 3: this window, as the Computer names its holds by (browser-door.ts), never the page's word.
  if (window) head += `${WINDOW_HEADER}: ${window}\r\n`;
  return head + "\r\n";
}
