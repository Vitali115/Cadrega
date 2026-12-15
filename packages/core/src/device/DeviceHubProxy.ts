import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { WebSocket, WebSocketServer } from "ws";
import { DEVICE_PROXY_PREFIX, DEVICE_TICKET_PARAM, type DeviceStreamInfo } from "@cadrega/contracts";
import {
  DEFAULT_STILL_FRAME_DELAY_MS,
  createMjpegStillFrameTransform,
} from "./mjpegStillFrame";

const DEFAULT_TICKET_TTL_MS = 5 * 60 * 1000;
const MAX_TICKETS = 256;

/** The same set as DeviceHost.ts `validateUdid`: a simulator's UUID or an iPhone's UDID. */
const UDID = "[A-Za-z0-9][A-Za-z0-9-]{7,63}";
const UDID_ONLY = new RegExp(`^${UDID}$`);

/**
 * The hub binds loopback and is reached only through here. serve-sim's `/api` hands out the
 * token of its shell-exec route and its grid API boots and kills simulators: neither is ever
 * proxied. What a viewer needs is the stream (AVCC or MJPEG), its config, and the input socket;
 * a screenshot is taken by the core itself with simctl. Read-only methods only.
 */
const HELPER_READ = new RegExp(`^/vendor/serve-sim/helper/(?<device>${UDID})/(stream\\.avcc|stream\\.mjpeg|config)$`);
const SCREENSHOT = /^\/vendor\/serve-sim\/api\/screenshot$/;
const INPUT_SOCKET = /^\/vendor\/serve-sim\/helper\/ws$/;

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "cookie",
  "authorization",
  "dpop",
  "content-length",
  "accept-encoding",
  "origin",
  "referer",
  "x-forwarded-proto",
  "x-forwarded-for",
  "x-forwarded-host",
]);

/** The hub's own CORS and cookies never reach the page: only the core's origin reads these. */
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "access-control-expose-headers",
  "access-control-allow-private-network",
]);

interface TicketRecord {
  readonly ticket: string;
  readonly deviceId: string;
  readonly expiresAt: number;
}

export interface DeviceHubProxyOptions {
  /** The current loopback hub origin (e.g. `http://127.0.0.1:54321`), or null while it is stopped. */
  readonly getHubOrigin: () => string | null;
  /** A PNG of a simulator's screen, taken by the core (simctl), never by the hub. */
  readonly screenshot?: (deviceId: string) => Promise<Buffer>;
  /** Quiet period before re-sending the last MJPEG part (default 100ms). */
  readonly stillFrameDelayMs?: number;
  /** Ticket lifetime in ms (default 5 minutes). */
  readonly ticketTtlMs?: number;
  readonly now?: () => number;
}

export interface DeviceProxyRoute {
  readonly ok: boolean;
  readonly status: 200 | 400 | 404 | 405;
  readonly hubPath?: string;
  /** The simulator the request names (its path, or `?device=`), when it names one. */
  readonly deviceId?: string;
  readonly kind?: "stream" | "screenshot" | "input";
  readonly reason?: string;
}

/**
 * The part of a raw request target (`req.url`, as sent, never normalized) after
 * `/api/device/proxy`, without its query; null when it is not under the prefix.
 */
export function deviceProxySubPath(rawTarget: string | undefined): string | null {
  if (!rawTarget) return null;
  const pathOnly = rawTarget.split("?", 1)[0]!.split("#", 1)[0]!;
  if (!pathOnly.startsWith(`${DEVICE_PROXY_PREFIX}/`)) return null;
  return pathOnly.slice(DEVICE_PROXY_PREFIX.length);
}

/**
 * Checks a raw proxy sub-path (after `/api/device/proxy`, still percent-encoded) and its method
 * against traversal and the allowlist. Anything encoded is refused before decoding: no route of
 * the hub needs it, and `%2e%2e`, `%2f` or `%5c` are how a traversal hides.
 */
export function checkDeviceProxyRoute(
  rawSubPath: string,
  method: string | undefined,
  isWebSocket: boolean,
  search: URLSearchParams = new URLSearchParams(),
): DeviceProxyRoute {
  if (!rawSubPath || !rawSubPath.startsWith("/")) {
    return { ok: false, status: 400, reason: "Invalid proxy path" };
  }
  if (
    rawSubPath.includes("%") ||
    rawSubPath.includes("\\") ||
    rawSubPath.includes("//") ||
    /[\0-\x1f\x7f]/.test(rawSubPath) ||
    rawSubPath.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    return { ok: false, status: 404, reason: "Path rejected" };
  }

  // One `device` only: the first is what the ticket is checked against, so a second never travels.
  const named = search.getAll("device");
  if (named.length > 1) return { ok: false, status: 400, reason: "Duplicate device parameter" };
  const requestedDevice = named[0];
  if (requestedDevice !== undefined && !UDID_ONLY.test(requestedDevice)) {
    return { ok: false, status: 400, reason: "Invalid device" };
  }

  if (isWebSocket) {
    if (!INPUT_SOCKET.test(rawSubPath)) return { ok: false, status: 404, reason: "WebSocket path not allowed" };
    if (!requestedDevice) return { ok: false, status: 400, reason: "The input socket names its device" };
    return { ok: true, status: 200, hubPath: rawSubPath, deviceId: requestedDevice, kind: "input" };
  }

  const helper = HELPER_READ.exec(rawSubPath);
  const screenshot = SCREENSHOT.test(rawSubPath);
  if (!helper && !screenshot) return { ok: false, status: 404, reason: "Route not allowed" };

  const upper = (method ?? "").toUpperCase();
  if (upper !== "GET" && upper !== "HEAD") return { ok: false, status: 405, reason: "Method not allowed" };

  if (helper) {
    const deviceId = helper.groups!.device!;
    if (requestedDevice !== undefined && requestedDevice !== deviceId) {
      return { ok: false, status: 400, reason: "Conflicting device" };
    }
    return { ok: true, status: 200, hubPath: rawSubPath, deviceId, kind: "stream" };
  }
  if (!requestedDevice) return { ok: false, status: 400, reason: "A screenshot names its device" };
  return { ok: true, status: 200, hubPath: rawSubPath, deviceId: requestedDevice, kind: "screenshot" };
}

/**
 * The query sent upstream, made again from the checked route alone, never copied from the
 * request: the input socket names its device (the one the ticket was checked against), a stream
 * or its config nothing at all. No credential (`ticket`, `token`) and no unknown parameter reaches
 * the hub.
 */
export function buildUpstreamSearch(route: Pick<DeviceProxyRoute, "kind" | "deviceId">): string {
  if (route.kind === "input" && route.deviceId) return `?device=${encodeURIComponent(route.deviceId)}`;
  return "";
}

function forwardHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (DROPPED_REQUEST_HEADERS.has(lower) || value === undefined) continue;
    headers[lower] = Array.isArray(value) ? value.join(", ") : value;
  }
  return headers;
}

function refuseSocket(socket: Duplex, status: number, text: string): void {
  // The answer is flushed before the socket goes; a peer that never reads it is cut a second later.
  const cut = setTimeout(() => socket.destroy(), 1_000);
  cut.unref?.();
  socket.once("close", () => clearTimeout(cut));
  try {
    socket.end(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
  } catch {
    socket.destroy();
  }
}

function respondJson(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error }));
}

export class DeviceHubProxy {
  private readonly getHubOrigin: () => string | null;
  private readonly screenshot?: (deviceId: string) => Promise<Buffer>;
  private readonly stillFrameDelayMs: number;
  private readonly ticketTtlMs: number;
  private readonly now: () => number;
  private readonly tickets = new Map<string, TicketRecord>();
  private readonly wss = new WebSocketServer({ noServer: true });
  /**
   * What is open for each simulator now (a stream, its config, a screenshot on its way, the input
   * socket from its upstream handshake on): each entry cuts its connection at once. A ticket
   * admits a connection; revoking the simulator also ends what its tickets already let in.
   */
  private readonly live = new Map<string, Set<() => void>>();

  constructor(options: DeviceHubProxyOptions) {
    this.getHubOrigin = options.getHubOrigin;
    this.screenshot = options.screenshot;
    this.stillFrameDelayMs = options.stillFrameDelayMs ?? DEFAULT_STILL_FRAME_DELAY_MS;
    this.ticketTtlMs = options.ticketTtlMs ?? DEFAULT_TICKET_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * A short-lived ticket for one simulator, for the `<img>` and `WebSocket` connections that
   * cannot carry a header. Minted only over the core's authenticated RPC.
   */
  issueTicket(deviceId: string, ttlMs?: number): { ticket: string; expiresAt: number } {
    if (!UDID_ONLY.test(deviceId)) throw new Error("Invalid device for a stream ticket");
    this.pruneExpiredTickets();
    while (this.tickets.size >= MAX_TICKETS) {
      const oldest = this.tickets.keys().next().value;
      if (oldest === undefined) break;
      this.tickets.delete(oldest);
    }
    const ticket = randomBytes(32).toString("hex");
    const expiresAt = this.now() + (ttlMs ?? this.ticketTtlMs);
    this.tickets.set(ticket, { ticket, deviceId, expiresAt });
    return { ticket, expiresAt };
  }

  /** The live ticket presented, compared in constant time, or undefined. */
  private ticketRecord(presented: string | null | undefined): TicketRecord | undefined {
    if (!presented || typeof presented !== "string") return undefined;
    this.pruneExpiredTickets();
    const supplied = Buffer.from(presented, "utf8");
    for (const record of this.tickets.values()) {
      const expected = Buffer.from(record.ticket, "utf8");
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
        return record.expiresAt > this.now() ? record : undefined;
      }
    }
    return undefined;
  }

  isValidTicket(presented: string | null | undefined): boolean {
    return this.ticketRecord(presented) !== undefined;
  }

  /**
   * Whether a request's `?ticket=` admits it: a live ticket, for the very simulator the request
   * names. A request the allowlist refuses is admitted by no ticket.
   */
  ticketAllows(rawTarget: string | undefined, url: URL, isWebSocket: boolean, method: string | undefined): boolean {
    const record = this.ticketRecord(url.searchParams.get(DEVICE_TICKET_PARAM));
    if (!record) return false;
    const subPath = deviceProxySubPath(rawTarget);
    if (subPath === null) return false;
    const route = checkDeviceProxyRoute(subPath, method, isWebSocket, url.searchParams);
    return route.ok && route.deviceId === record.deviceId;
  }

  /**
   * One simulator closed, or its access withdrawn: its tickets go, and every connection open for
   * it ends now (a stream, the input socket, an upgrade still being made upstream). Another
   * simulator's connections stay.
   */
  revokeDevice(deviceId: string): void {
    for (const [key, record] of this.tickets) {
      if (record.deviceId === deviceId) this.tickets.delete(key);
    }
    this.cut(deviceId);
  }

  /** Every ticket, and every connection, of every simulator. */
  revokeAll(): void {
    this.tickets.clear();
    for (const deviceId of [...this.live.keys()]) this.cut(deviceId);
  }

  /** Connections open for a simulator now (or for all): what a revocation would end. */
  openConnections(deviceId?: string): number {
    if (deviceId) return this.live.get(deviceId)?.size ?? 0;
    let count = 0;
    for (const set of this.live.values()) count += set.size;
    return count;
  }

  buildStreamInfo(deviceId: string, ticket: string, expiresAt: number): DeviceStreamInfo {
    const device = encodeURIComponent(deviceId);
    const t = `${DEVICE_TICKET_PARAM}=${encodeURIComponent(ticket)}`;
    const base = `${DEVICE_PROXY_PREFIX}/vendor/serve-sim`;
    return {
      deviceId,
      avccPath: `${base}/helper/${device}/stream.avcc?${t}`,
      mjpegPath: `${base}/helper/${device}/stream.mjpeg?${t}`,
      inputWsPath: `${base}/helper/ws?device=${device}&${t}`,
      screenshotPath: `${base}/api/screenshot?device=${device}&${t}`,
      configPath: `${base}/helper/${device}/config?${t}`,
      ticket,
      expiresAt,
    };
  }

  /**
   * An authenticated request under `/api/device/proxy` (the caller checked the core's token or a
   * ticket). `rawTarget` is `req.url` as sent: the path is checked before any normalization.
   */
  async handleHttp(req: IncomingMessage, res: ServerResponse, rawTarget: string | undefined, url: URL): Promise<void> {
    const subPath = deviceProxySubPath(rawTarget);
    const check = subPath === null
      ? ({ ok: false, status: 404, reason: "Route not allowed" } as const)
      : checkDeviceProxyRoute(subPath, req.method, false, url.searchParams);
    if (!check.ok || !check.hubPath || !check.deviceId) {
      respondJson(res, check.ok ? 404 : check.status, check.reason ?? "Route not allowed");
      return;
    }
    const method = (req.method ?? "GET").toUpperCase();
    const deviceId = check.deviceId;

    if (check.kind === "screenshot") {
      if (!this.screenshot) {
        respondJson(res, 404, "Route not allowed");
        return;
      }
      const untrack = this.track(deviceId, () => {
        if (!res.destroyed) res.destroy();
      });
      try {
        let png: Buffer;
        try {
          png = await this.screenshot(deviceId);
        } catch (error) {
          if (!res.destroyed) respondJson(res, 502, error instanceof Error ? error.message : "Screenshot failed");
          return;
        }
        // Revoked while it was being taken: nothing is answered.
        if (res.destroyed) return;
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(png.length),
          "Cache-Control": "no-store, no-transform",
        });
        res.end(method === "HEAD" ? undefined : png);
      } finally {
        untrack();
      }
      return;
    }

    const origin = this.getHubOrigin();
    if (!origin) {
      respondJson(res, 503, "Device hub is not running");
      return;
    }
    const upstreamUrl = new URL(`${check.hubPath}${buildUpstreamSearch(check)}`, origin);

    await new Promise<void>((resolve) => {
      let settled = false;
      let untrack: () => void = () => undefined;
      const done = () => {
        if (settled) return;
        settled = true;
        untrack();
        resolve();
      };

      const upstreamReq = httpRequest(upstreamUrl, { method, headers: forwardHeaders(req) }, (upstreamRes) => {
        if (settled) {
          upstreamRes.destroy();
          return;
        }
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          const lower = name.toLowerCase();
          if (DROPPED_RESPONSE_HEADERS.has(lower) || value === undefined) continue;
          headers[lower] = Array.isArray(value) ? value.join(", ") : value;
        }
        // A body that never ends: nothing between here and the page may buffer or compress it.
        headers["cache-control"] = "no-store, no-transform";
        res.writeHead(upstreamRes.statusCode ?? 502, headers);

        if (method === "HEAD") {
          upstreamRes.resume();
          res.end();
          done();
          return;
        }
        const mjpeg = (headers["content-type"] ?? "").toLowerCase().startsWith("multipart/x-mixed-replace");
        const streamed = mjpeg
          ? pipeline(upstreamRes, createMjpegStillFrameTransform(this.stillFrameDelayMs), res)
          : pipeline(upstreamRes, res);
        void streamed.catch(() => {
          if (!res.destroyed) res.destroy();
        }).finally(done);
      });

      // Revoked: the page's response and the hub's request both end now, whatever they were doing.
      untrack = this.track(deviceId, () => {
        upstreamReq.destroy();
        if (!res.destroyed) res.destroy();
        done();
      });

      upstreamReq.on("error", () => {
        if (!res.headersSent && !res.destroyed) respondJson(res, 502, "Device hub upstream unavailable");
        else if (!res.destroyed) res.destroy();
        done();
      });
      res.on("close", () => {
        if (!res.writableFinished) upstreamReq.destroy();
        done();
      });
      upstreamReq.end();
    });
  }

  /**
   * An authenticated upgrade under `/api/device/proxy`: the input socket only, opened upstream
   * first and accepted from the page once the hub has accepted it.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, rawTarget: string | undefined, url: URL): void {
    const subPath = deviceProxySubPath(rawTarget);
    const check = subPath === null
      ? ({ ok: false, status: 404, reason: "Not Found" } as const)
      : checkDeviceProxyRoute(subPath, "GET", true, url.searchParams);
    if (!check.ok || !check.hubPath || !check.deviceId) {
      refuseSocket(socket, check.ok ? 404 : check.status, check.reason ?? "Not Found");
      return;
    }
    const origin = this.getHubOrigin();
    if (!origin) {
      refuseSocket(socket, 503, "Device hub is not running");
      return;
    }

    const upstreamHttp = new URL(`${check.hubPath}${buildUpstreamSearch(check)}`, origin);
    const upstream = new WebSocket(upstreamHttp.toString().replace(/^http:/i, "ws:"), {
      handshakeTimeout: 10_000,
      perMessageDeflate: false,
    });
    let client: WebSocket | null = null;
    let ended = false;

    const terminate = (ws: WebSocket | null) => {
      try {
        if (ws && ws.readyState !== WebSocket.CLOSED) ws.terminate();
      } catch {
        // already closing
      }
    };
    const cleanup = () => {
      if (ended) return;
      ended = true;
      untrack();
      try {
        if (client && (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING)) client.close();
      } catch {
        // already closing
      }
      terminate(upstream);
    };
    // Revoked: both sides cut at once, the page's socket even before its upgrade was answered.
    const untrack = this.track(check.deviceId, () => {
      ended = true;
      untrack();
      if (client) terminate(client);
      else if (!socket.destroyed) socket.destroy();
      terminate(upstream);
    });

    // Frames the hub sends before the page's side is accepted are kept, not lost.
    const early: Array<{ data: WebSocket.RawData; isBinary: boolean }> = [];
    upstream.on("message", (data, isBinary) => {
      if (client?.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
      else if (!client && early.length < 256) early.push({ data, isBinary });
    });
    upstream.once("open", () => {
      if (ended || socket.destroyed) {
        cleanup();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (accepted) => {
        // Revoked (or gone) while the page's side was being accepted.
        if (ended) {
          terminate(accepted);
          return;
        }
        client = accepted;
        for (const frame of early.splice(0)) accepted.send(frame.data, { binary: frame.isBinary });
        accepted.on("message", (data, isBinary) => {
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        });
        accepted.on("close", cleanup);
        accepted.on("error", cleanup);
      });
    });
    upstream.on("close", cleanup);
    upstream.on("error", () => {
      if (!ended && !client && !socket.destroyed) refuseSocket(socket, 502, "Device hub upstream unavailable");
      cleanup();
    });
    socket.on("close", () => {
      if (!client) cleanup();
    });
  }

  close(): void {
    this.revokeAll();
    this.wss.close();
  }

  /** Keeps a connection's cut under its simulator; the returned function forgets it. */
  private track(deviceId: string, cut: () => void): () => void {
    let set = this.live.get(deviceId);
    if (!set) this.live.set(deviceId, (set = new Set()));
    set.add(cut);
    return () => {
      const current = this.live.get(deviceId);
      if (!current?.delete(cut)) return;
      if (current.size === 0) this.live.delete(deviceId);
    };
  }

  private cut(deviceId: string): void {
    const set = this.live.get(deviceId);
    if (!set) return;
    this.live.delete(deviceId);
    for (const cut of [...set]) {
      try {
        cut();
      } catch {
        // already gone
      }
    }
  }

  private pruneExpiredTickets(): void {
    const currentTime = this.now();
    for (const [key, record] of this.tickets) {
      if (record.expiresAt <= currentTime) this.tickets.delete(key);
    }
  }
}
