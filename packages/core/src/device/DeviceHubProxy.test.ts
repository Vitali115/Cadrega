import {
  createServer,
  request,
  type ClientRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  DeviceHubProxy,
  buildUpstreamSearch,
  checkDeviceProxyRoute,
  deviceProxySubPath,
} from "./DeviceHubProxy";
import { createMjpegPartTracker, createMjpegStillFrameTransform } from "./mjpegStillFrame";

const U = "A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF";
const OTHER = "0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9";
const PREFIX = "/api/device/proxy";

// ---------------------------------------------------------------------------------------------
// Servers, sockets and proxies made by a test, closed after it.

const servers: Server[] = [];
const wsServers: WebSocketServer[] = [];
const wsClients: WebSocket[] = [];
const proxies: DeviceHubProxy[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const client of wsClients.splice(0)) client.terminate();
  for (const proxy of proxies.splice(0)) proxy.close();
  for (const wss of wsServers.splice(0)) {
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

function makeProxy(options: ConstructorParameters<typeof DeviceHubProxy>[0]): DeviceHubProxy {
  const proxy = new DeviceHubProxy(options);
  proxies.push(proxy);
  return proxy;
}

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

/** A loopback port nothing listens on (bound, read, closed). */
async function closedPortOrigin(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

/** The core's side: every request and upgrade handed to the proxy with its raw target. */
async function startFront(proxy: DeviceHubProxy): Promise<string> {
  let origin = "http://127.0.0.1";
  const server = createServer((req, res) => {
    void proxy.handleHttp(req, res, req.url, new URL(req.url ?? "/", origin));
  });
  server.on("upgrade", (req, socket, head) => {
    proxy.handleUpgrade(req, socket, head, req.url, new URL(req.url ?? "/", origin));
  });
  origin = await listen(server);
  return origin;
}

interface HubHit {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

async function startHub(handler?: (req: IncomingMessage, res: ServerResponse) => void) {
  const hits: HubHit[] = [];
  const server = createServer((req, res) => {
    hits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    if (handler) {
      handler(req, res);
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-credentials": "true",
      "set-cookie": "hub=1; Path=/",
      "x-hub": "yes",
    });
    res.end(JSON.stringify({ width: 1179, height: 2556, orientation: "portrait" }));
  });
  const origin = await listen(server);
  return { origin, hits };
}

interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** A raw request: the path is sent exactly as written (no URL normalization on the way). */
function send(
  origin: string,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const { hostname, port } = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: hostname, port, path, method: options.method ?? "GET", headers: options.headers ?? {}, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const allows = (proxy: DeviceHubProxy, target: string, isWebSocket = false, method = "GET") =>
  proxy.ticketAllows(target, new URL(target, "http://127.0.0.1:1"), isWebSocket, method);

const params = (query: string) => new URLSearchParams(query);

// ---------------------------------------------------------------------------------------------

describe("checkDeviceProxyRoute: the allowlist", () => {
  it("allows GET and HEAD of a simulator's AVCC stream, MJPEG stream and config", () => {
    for (const leaf of ["stream.avcc", "stream.mjpeg", "config"]) {
      for (const method of ["GET", "HEAD", "get"]) {
        const route = checkDeviceProxyRoute(`/vendor/serve-sim/helper/${U}/${leaf}`, method, false, params(""));
        expect(route, `${method} ${leaf}`).toEqual({
          ok: true,
          status: 200,
          hubPath: `/vendor/serve-sim/helper/${U}/${leaf}`,
          deviceId: U,
          kind: "stream",
        });
      }
    }
    // The same device named twice is fine.
    expect(checkDeviceProxyRoute(`/vendor/serve-sim/helper/${U}/config`, "GET", false, params(`device=${U}`)).ok).toBe(true);
  });

  it("allows a screenshot by GET with ?device=, answered as kind screenshot", () => {
    expect(checkDeviceProxyRoute("/vendor/serve-sim/api/screenshot", "GET", false, params(`device=${U}&ticket=t`))).toEqual({
      ok: true,
      status: 200,
      hubPath: "/vendor/serve-sim/api/screenshot",
      deviceId: U,
      kind: "screenshot",
    });
  });

  it("allows the input WebSocket with ?device=", () => {
    expect(checkDeviceProxyRoute("/vendor/serve-sim/helper/ws", "GET", true, params(`device=${U}`))).toEqual({
      ok: true,
      status: 200,
      hubPath: "/vendor/serve-sim/helper/ws",
      deviceId: U,
      kind: "input",
    });
  });

  it("refuses every route outside the allowlist (shell-exec token, exec, grid API, ax, health, webrtc)", () => {
    const refused = [
      "/vendor/serve-sim/api",
      "/vendor/serve-sim/api/",
      "/vendor/serve-sim/api/exec",
      "/vendor/serve-sim/api/screenshot/extra",
      "/vendor/serve-sim/grid/api/start",
      "/vendor/serve-sim/grid/api/shutdown",
      `/vendor/serve-sim/helper/${U}/ax`,
      `/vendor/serve-sim/helper/${U}/stream.avcc/extra`,
      `/vendor/serve-sim/helper/${U}/webrtc`,
      `/vendor/serve-sim/helper/${U}/webrtc/offer`,
      "/vendor/serve-sim/webrtc/offer",
      "/vendor/serve-sim/helper/ws",
      "/health",
      "/readyz",
      "/api/devices",
      "/",
    ];
    for (const path of refused) {
      const route = checkDeviceProxyRoute(path, "GET", false, params(`device=${U}`));
      expect(route.ok, path).toBe(false);
      expect(route.status, path).toBe(404);
      expect(route.hubPath, path).toBeUndefined();
    }
  });

  it("refuses traversal and anything encoded before decoding, for requests and upgrades alike", () => {
    const traversal = [
      `/vendor/serve-sim/helper/${U}/../../api`,
      "/vendor/serve-sim/helper/../api/exec",
      "/vendor/serve-sim/helper/%2e%2e/%2e%2e/api",
      `/vendor/serve-sim/helper/${U}/%2E%2e/config`,
      `/vendor/serve-sim/helper/${U}%2fstream.mjpeg`,
      `/vendor/serve-sim/helper/${U}%2Fconfig`,
      `/vendor/serve-sim/helper/${U}%5cconfig`,
      `/vendor/serve-sim/helper/${U}\\config`,
      `/vendor/serve-sim//helper/${U}/config`,
      `//vendor/serve-sim/helper/${U}/config`,
      `/vendor/serve-sim/./helper/${U}/config`,
      `/vendor/serve-sim/helper/${U}/config/.`,
      `/vendor/serve-sim/helper/${U}/config\u0000`,
      "/vendor/serve-sim/helper/ws/..",
    ];
    for (const path of traversal) {
      for (const isWebSocket of [false, true]) {
        const route = checkDeviceProxyRoute(path, "GET", isWebSocket, params(`device=${U}`));
        expect(route, `${isWebSocket ? "WS" : "HTTP"} ${JSON.stringify(path)}`).toEqual({
          ok: false,
          status: 404,
          reason: "Path rejected",
        });
      }
    }
  });

  it("refuses an empty or relative sub-path with 400", () => {
    expect(checkDeviceProxyRoute("", "GET", false).status).toBe(400);
    expect(checkDeviceProxyRoute(`vendor/serve-sim/helper/${U}/config`, "GET", false).status).toBe(400);
  });

  it("answers 405 to any method but GET and HEAD on an allowed path", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", undefined]) {
      for (const path of [`/vendor/serve-sim/helper/${U}/stream.avcc`, `/vendor/serve-sim/helper/${U}/config`, "/vendor/serve-sim/api/screenshot"]) {
        const route = checkDeviceProxyRoute(path, method, false, params(`device=${U}`));
        expect(route.ok, `${method} ${path}`).toBe(false);
        expect(route.status, `${method} ${path}`).toBe(405);
      }
    }
  });

  it("answers 404 to a WebSocket on any path but the input socket", () => {
    for (const path of [`/vendor/serve-sim/helper/${U}/stream.avcc`, "/vendor/serve-sim/api/screenshot", "/vendor/serve-sim/api", "/vendor/serve-sim/ws"]) {
      const route = checkDeviceProxyRoute(path, "GET", true, params(`device=${U}`));
      expect(route.ok, path).toBe(false);
      expect(route.status, path).toBe(404);
    }
  });

  it("answers 400 to an input socket or a screenshot that names no device", () => {
    expect(checkDeviceProxyRoute("/vendor/serve-sim/helper/ws", "GET", true, params("")).status).toBe(400);
    expect(checkDeviceProxyRoute("/vendor/serve-sim/helper/ws", "GET", true).status).toBe(400);
    expect(checkDeviceProxyRoute("/vendor/serve-sim/api/screenshot", "GET", false, params("")).status).toBe(400);
  });

  it("answers 400 to an invalid ?device=", () => {
    for (const device of ["", "-rf", "../etc", "a b", "a;b", "x".repeat(65), `${U}/x`, "%2e%2e"]) {
      const query = new URLSearchParams({ device });
      for (const [path, ws] of [
        ["/vendor/serve-sim/helper/ws", true],
        ["/vendor/serve-sim/api/screenshot", false],
        [`/vendor/serve-sim/helper/${U}/config`, false],
      ] as const) {
        const route = checkDeviceProxyRoute(path, "GET", ws, query);
        expect(route.ok, `${path} device=${JSON.stringify(device)}`).toBe(false);
        expect(route.status, `${path} device=${JSON.stringify(device)}`).toBe(400);
      }
    }
  });

  it("answers 400 when the path's device and ?device= differ", () => {
    const route = checkDeviceProxyRoute(`/vendor/serve-sim/helper/${U}/stream.mjpeg`, "GET", false, params(`device=${OTHER}`));
    expect(route).toMatchObject({ ok: false, status: 400 });
  });
});

describe("deviceProxySubPath", () => {
  it("returns the raw part after /api/device/proxy, without query or fragment", () => {
    expect(deviceProxySubPath(`${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=abc&device=${U}`)).toBe(
      `/vendor/serve-sim/helper/${U}/config`,
    );
    expect(deviceProxySubPath(`${PREFIX}/vendor/serve-sim/helper/ws#frag`)).toBe("/vendor/serve-sim/helper/ws");
    expect(deviceProxySubPath(`${PREFIX}/`)).toBe("/");
  });

  it("is null outside the prefix", () => {
    for (const target of [
      undefined,
      "",
      PREFIX,
      `${PREFIX}?x=/`,
      "/api/device/proxyX/vendor/serve-sim/helper/ws",
      "/api/devices",
      "/api/device/vendor/serve-sim/helper/ws",
      `/x${PREFIX}/vendor/serve-sim/helper/ws`,
      "http://127.0.0.1/api/device/proxy/vendor/serve-sim/helper/ws",
    ]) {
      expect(deviceProxySubPath(target), String(target)).toBeNull();
    }
  });

  it("keeps the path as sent, never normalized (so the route check sees the traversal)", () => {
    expect(deviceProxySubPath(`${PREFIX}/vendor/../api/exec`)).toBe("/vendor/../api/exec");
    expect(deviceProxySubPath(`${PREFIX}/%2e%2e/api`)).toBe("/%2e%2e/api");
    expect(deviceProxySubPath(`${PREFIX}//vendor`)).toBe("//vendor");
    expect(deviceProxySubPath(`${PREFIX}/a\\b`)).toBe("/a\\b");
  });
});

describe("tickets", () => {
  it("an issued ticket is valid; an unknown, empty or missing one is not", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const { ticket, expiresAt } = proxy.issueTicket(U);
    expect(ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(proxy.isValidTicket(ticket)).toBe(true);
    const tampered = `${ticket.slice(0, -1)}${ticket.endsWith("0") ? "1" : "0"}`;
    expect(proxy.isValidTicket(tampered)).toBe(false);
    expect(proxy.isValidTicket(`${ticket}0`)).toBe(false);
    expect(proxy.isValidTicket("abc")).toBe(false);
    expect(proxy.isValidTicket("")).toBe(false);
    expect(proxy.isValidTicket(null)).toBe(false);
    expect(proxy.isValidTicket(undefined)).toBe(false);
    expect(proxy.issueTicket(U).ticket).not.toBe(ticket);
  });

  it("a ticket expires at its time (injected clock), with the default or a given lifetime", () => {
    let clock = 1_000_000;
    const proxy = makeProxy({ getHubOrigin: () => null, now: () => clock, ticketTtlMs: 60_000 });
    const long = proxy.issueTicket(U);
    const short = proxy.issueTicket(U, 10);
    expect(long.expiresAt).toBe(1_060_000);
    expect(short.expiresAt).toBe(1_000_010);
    clock += 9;
    expect(proxy.isValidTicket(short.ticket)).toBe(true);
    clock += 1;
    expect(proxy.isValidTicket(short.ticket)).toBe(false);
    expect(proxy.isValidTicket(long.ticket)).toBe(true);
    clock = 1_059_999;
    expect(proxy.isValidTicket(long.ticket)).toBe(true);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=${long.ticket}`)).toBe(true);
    clock = 1_060_000;
    expect(proxy.isValidTicket(long.ticket)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=${long.ticket}`)).toBe(false);
    // Time going back does not revive a pruned ticket.
    clock = 1_000_000;
    expect(proxy.isValidTicket(long.ticket)).toBe(false);
  });

  it("ticketAllows admits only the device the ticket was minted for, by path or by ?device=", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const { ticket } = proxy.issueTicket(U);
    const t = `ticket=${ticket}`;
    for (const leaf of ["stream.avcc", "stream.mjpeg", "config"]) {
      expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/${leaf}?${t}`), leaf).toBe(true);
      expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/${leaf}?${t}`, false, "HEAD"), leaf).toBe(true);
      expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${OTHER}/${leaf}?${t}`), `other ${leaf}`).toBe(false);
    }
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&${t}`)).toBe(true);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${OTHER}&${t}`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&${t}`, true)).toBe(true);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/ws?device=${OTHER}&${t}`, true)).toBe(false);
    // The path's device and ?device= disagree.
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?device=${OTHER}&${t}`)).toBe(false);
  });

  it("ticketAllows refuses a refused route, a wrong method, a target outside the prefix, and no ticket", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const { ticket } = proxy.issueTicket(U);
    const t = `ticket=${ticket}`;
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/api?device=${U}&${t}`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/api/exec?device=${U}&${t}`, false, "POST")).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/grid/api/start?device=${U}&${t}`, false, "POST")).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/ax?${t}`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/../../api?device=${U}&${t}`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?${t}`, false, "POST")).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?${t}`, true)).toBe(false);
    expect(allows(proxy, `/api/devices?device=${U}&${t}`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config`)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=`)).toBe(false);
    expect(proxy.ticketAllows(undefined, new URL(`http://x/?${t}`), false, "GET")).toBe(false);
  });

  it("every path of buildStreamInfo is admitted by its own ticket", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const { ticket, expiresAt } = proxy.issueTicket(U);
    const info = proxy.buildStreamInfo(U, ticket, expiresAt);
    expect(info).toMatchObject({ deviceId: U, ticket, expiresAt });
    for (const path of [info.avccPath, info.mjpegPath, info.configPath, info.screenshotPath]) {
      expect(path.startsWith(`${PREFIX}/`), path).toBe(true);
      expect(allows(proxy, path), path).toBe(true);
    }
    expect(allows(proxy, info.inputWsPath, true)).toBe(true);
  });

  it("revokeDevice(device) revokes that device's tickets only; revokeAll() revokes all", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const a1 = proxy.issueTicket(U).ticket;
    const a2 = proxy.issueTicket(U).ticket;
    const b = proxy.issueTicket(OTHER).ticket;
    proxy.revokeDevice(U);
    expect(proxy.isValidTicket(a1)).toBe(false);
    expect(proxy.isValidTicket(a2)).toBe(false);
    expect(proxy.isValidTicket(b)).toBe(true);
    const a3 = proxy.issueTicket(U).ticket;
    proxy.revokeAll();
    expect(proxy.isValidTicket(b)).toBe(false);
    expect(proxy.isValidTicket(a3)).toBe(false);
  });

  it("issueTicket rejects a bad device id", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    for (const bad of ["", "-rf", "../etc", "a b", "a;b", "a/b", "x".repeat(65)]) {
      expect(() => proxy.issueTicket(bad), JSON.stringify(bad)).toThrow(/Invalid device/);
    }
  });

  it("keeps at most 256 live tickets, dropping the oldest", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const first = proxy.issueTicket(U).ticket;
    const second = proxy.issueTicket(U).ticket;
    let last = "";
    for (let index = 0; index < 255; index++) last = proxy.issueTicket(U).ticket;
    expect(proxy.isValidTicket(first)).toBe(false);
    expect(proxy.isValidTicket(second)).toBe(true);
    expect(proxy.isValidTicket(last)).toBe(true);
  });
});

describe("buildUpstreamSearch", () => {
  it("makes the query from the checked route alone: the input socket's device, nothing for a stream", () => {
    const route = (path: string, query: string, ws = false) =>
      checkDeviceProxyRoute(path, "GET", ws, params(query));
    expect(buildUpstreamSearch(route("/vendor/serve-sim/helper/ws", `device=${U}&ticket=T&token=K&wsTicket=W&scale=2`, true))).toBe(`?device=${U}`);
    for (const leaf of ["stream.avcc", "stream.mjpeg", "config"]) {
      expect(buildUpstreamSearch(route(`/vendor/serve-sim/helper/${U}/${leaf}`, `device=${U}&ticket=T&fps=60&x=1`)), leaf).toBe("");
    }
    expect(buildUpstreamSearch({ kind: "stream", deviceId: U })).toBe("");
    expect(buildUpstreamSearch({ kind: "screenshot", deviceId: U })).toBe("");
    expect(buildUpstreamSearch({})).toBe("");
    // Encoded as a parameter, whatever the route held.
    expect(buildUpstreamSearch({ kind: "input", deviceId: "AB&CD=EF" })).toBe("?device=AB%26CD%3DEF");
  });
});

describe("the device parameter, named once", () => {
  it("refuses a second ?device= (even the same one) with 400, on every kind of route", () => {
    const twice = `device=${U}&device=${OTHER}`;
    for (const [path, ws] of [
      ["/vendor/serve-sim/helper/ws", true],
      [`/vendor/serve-sim/helper/${U}/stream.avcc`, false],
      [`/vendor/serve-sim/helper/${U}/config`, false],
      ["/vendor/serve-sim/api/screenshot", false],
    ] as const) {
      expect(checkDeviceProxyRoute(path, "GET", ws, params(twice)), path).toEqual({ ok: false, status: 400, reason: "Duplicate device parameter" });
      expect(checkDeviceProxyRoute(path, "GET", ws, params(`device=${U}&device=${U}`)).status, path).toBe(400);
    }
  });

  it("a ticket for one simulator admits no request naming a second one beside it", () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const { ticket } = proxy.issueTicket(U);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&device=${OTHER}&ticket=${ticket}`, true)).toBe(false);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&ticket=${ticket}`, true)).toBe(true);
    expect(allows(proxy, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&device=${OTHER}&ticket=${ticket}`)).toBe(false);
  });

  it("over the wire: a polluted query is refused before the hub, an unknown parameter never reaches it", async () => {
    const hub = await startHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const polluted = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/config?device=${U}&device=${OTHER}&ticket=T`);
    expect(polluted.status).toBe(400);
    expect(JSON.parse(polluted.body.toString("utf8"))).toEqual({ error: "Duplicate device parameter" });
    expect(hub.hits).toEqual([]);

    const extra = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/stream.mjpeg?ticket=T&udid=${OTHER}&fps=1&exec=id`, { method: "HEAD" });
    expect(extra.status).toBe(200);
    expect(hub.hits.map((hit) => hit.url)).toEqual([`/vendor/serve-sim/helper/${U}/stream.mjpeg`]);
  });
});

describe("handleHttp: a real round trip through a fake hub", () => {
  it("forwards the path without any query (ticket, token, unknown) and without the caller's credentials, and filters the response", async () => {
    const hub = await startHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);

    const reply = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/config?device=${U}&ticket=T1&token=K1&scale=2`, {
      headers: {
        authorization: "Bearer core-token",
        cookie: "session=secret",
        origin: "http://evil.example",
        referer: "http://evil.example/page",
        "x-forwarded-for": "10.0.0.1",
        "proxy-authorization": "Basic x",
        accept: "application/json",
        "x-request-id": "r-1",
      },
    });

    expect(hub.hits).toHaveLength(1);
    const hit = hub.hits[0]!;
    expect(hit.method).toBe("GET");
    // Only the allowlisted path: a stream or its config carries no query upstream.
    expect(hit.url).toBe(`/vendor/serve-sim/helper/${U}/config`);
    expect(hit.url).not.toMatch(/ticket|token/);
    expect(hit.headers.authorization).toBeUndefined();
    expect(hit.headers.cookie).toBeUndefined();
    expect(hit.headers.origin).toBeUndefined();
    expect(hit.headers.referer).toBeUndefined();
    expect(hit.headers["x-forwarded-for"]).toBeUndefined();
    expect(hit.headers["proxy-authorization"]).toBeUndefined();
    expect(hit.headers.host).toBe(new URL(hub.origin).host);
    expect(hit.headers.accept).toBe("application/json");
    expect(hit.headers["x-request-id"]).toBe("r-1");

    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("no-store, no-transform");
    expect(reply.headers["content-type"]).toBe("application/json");
    expect(reply.headers["x-hub"]).toBe("yes");
    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
    expect(reply.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect(JSON.parse(reply.body.toString("utf8"))).toEqual({ width: 1179, height: 2556, orientation: "portrait" });
  });

  it("answers HEAD with the hub's status and no body", async () => {
    const hub = await startHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const reply = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=T`, { method: "HEAD" });
    expect(reply.status).toBe(200);
    expect(reply.body.length).toBe(0);
    expect(reply.headers["cache-control"]).toBe("no-store, no-transform");
    expect(hub.hits.map((hit) => `${hit.method} ${hit.url}`)).toEqual([`HEAD /vendor/serve-sim/helper/${U}/config`]);
  });

  it("answers 503 while the hub is not running", async () => {
    const proxy = makeProxy({ getHubOrigin: () => null });
    const front = await startFront(proxy);
    const reply = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/stream.avcc?ticket=T`);
    expect(reply.status).toBe(503);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(reply.body.toString("utf8"))).toEqual({ error: "Device hub is not running" });
  });

  it("answers 502 when the hub's port does not answer", async () => {
    const dead = await closedPortOrigin();
    const proxy = makeProxy({ getHubOrigin: () => dead });
    const front = await startFront(proxy);
    const reply = await send(front, `${PREFIX}/vendor/serve-sim/helper/${U}/config?ticket=T`);
    expect(reply.status).toBe(502);
  });

  it("never lets a refused route, a traversal or a write method reach the hub", async () => {
    const hub = await startHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const refused: Array<[string, string, number]> = [
      ["GET", `${PREFIX}/vendor/serve-sim/api`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/api?device=${U}`, 404],
      ["POST", `${PREFIX}/vendor/serve-sim/api/exec`, 404],
      ["POST", `${PREFIX}/vendor/serve-sim/grid/api/start`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}/ax`, 404],
      ["GET", `${PREFIX}/health`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}/../../api`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/%2e%2e/%2e%2e/api`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}%2fconfig`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim//helper/${U}/config`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}\\config`, 404],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/ws?device=${U}`, 404],
      ["GET", "/api/devices", 404],
      ["GET", `${PREFIX}`, 404],
      ["POST", `${PREFIX}/vendor/serve-sim/helper/${U}/stream.avcc`, 405],
      ["PUT", `${PREFIX}/vendor/serve-sim/helper/${U}/config`, 405],
      ["DELETE", `${PREFIX}/vendor/serve-sim/helper/${U}/stream.mjpeg`, 405],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}/config?device=${OTHER}`, 400],
      ["GET", `${PREFIX}/vendor/serve-sim/helper/${U}/config?device=-x`, 400],
    ];
    for (const [method, path, status] of refused) {
      const reply = await send(front, path, { method });
      expect(reply.status, `${method} ${path}`).toBe(status);
      expect(reply.headers["content-type"], `${method} ${path}`).toBe("application/json");
    }
    expect(hub.hits).toEqual([]);
  });

  it("serves a screenshot from the screenshot callback, never from the hub", async () => {
    const hub = await startHub();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
    const screenshot = vi.fn(async (_deviceId: string) => png);
    const proxy = makeProxy({ getHubOrigin: () => hub.origin, screenshot });
    const front = await startFront(proxy);

    const reply = await send(front, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&ticket=T`);
    expect(reply.status).toBe(200);
    expect(reply.headers["content-type"]).toBe("image/png");
    expect(reply.headers["cache-control"]).toBe("no-store, no-transform");
    expect(reply.headers["content-length"]).toBe(String(png.length));
    expect(reply.body.equals(png)).toBe(true);
    expect(screenshot).toHaveBeenCalledWith(U);

    const head = await send(front, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&ticket=T`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);

    screenshot.mockRejectedValueOnce(new Error("simctl io failed"));
    const failed = await send(front, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&ticket=T`);
    expect(failed.status).toBe(502);
    expect(JSON.parse(failed.body.toString("utf8"))).toEqual({ error: "simctl io failed" });

    expect(hub.hits).toEqual([]);
  });

  it("answers 404 to a screenshot when no screenshot callback is given, still without the hub", async () => {
    const hub = await startHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const reply = await send(front, `${PREFIX}/vendor/serve-sim/api/screenshot?device=${U}&ticket=T`);
    expect(reply.status).toBe(404);
    expect(hub.hits).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// MJPEG: a still screen is painted by re-sending the last part once after a quiet period.

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x0d, 0x0a, 0x0d, 0x0a, 0xff, 0xd9]);
function mjpegPart(body: Buffer = JPEG): Buffer {
  return Buffer.concat([
    Buffer.from(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${body.length}\r\n\r\n`, "latin1"),
    body,
    Buffer.from("\r\n", "latin1"),
  ]);
}

describe("MJPEG still frame through the proxy", () => {
  it("re-sends the one complete part once after the hub goes quiet", async () => {
    const part = mjpegPart();
    const hub = await startHub((_req, res) => {
      res.writeHead(200, { "content-type": "multipart/x-mixed-replace; boundary=frame" });
      res.write(part);
      // …and then nothing: the screen is still.
    });
    const proxy = makeProxy({ getHubOrigin: () => hub.origin, stillFrameDelayMs: 20 });
    const front = await startFront(proxy);
    const { hostname, port } = new URL(front);

    const received: Buffer[] = [];
    let contentType: string | undefined;
    let cacheControl: string | undefined;
    const clientReq = request({ host: hostname, port, path: `${PREFIX}/vendor/serve-sim/helper/${U}/stream.mjpeg?ticket=T`, agent: false });
    await new Promise<void>((resolve, reject) => {
      clientReq.on("response", (res) => {
        contentType = res.headers["content-type"];
        cacheControl = res.headers["cache-control"];
        res.on("data", (chunk: Buffer) => {
          received.push(chunk);
          if (Buffer.concat(received).length >= part.length * 2) resolve();
        });
      });
      clientReq.on("error", reject);
      clientReq.end();
    });
    // A quiet stream is re-sent once, not on every quiet period.
    await new Promise((resolve) => setTimeout(resolve, 80));
    clientReq.destroy();

    expect(contentType).toBe("multipart/x-mixed-replace; boundary=frame");
    expect(cacheControl).toBe("no-store, no-transform");
    expect(Buffer.concat(received).equals(Buffer.concat([part, part]))).toBe(true);
    expect(hub.hits.map((hit) => hit.url)).toEqual([`/vendor/serve-sim/helper/${U}/stream.mjpeg`]);
  });
});

describe("createMjpegStillFrameTransform", () => {
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  function collect(delayMs: number) {
    const transform = createMjpegStillFrameTransform(delayMs);
    const out: Buffer[] = [];
    transform.on("data", (chunk: Buffer) => out.push(Buffer.from(chunk)));
    return { transform, out, bytes: () => Buffer.concat(out) };
  }

  it("forwards at once and re-sends the last complete part once after the quiet delay", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const part = mjpegPart();
    const { transform, bytes } = collect(50);
    transform.write(part);
    await flush();
    expect(bytes().equals(part)).toBe(true);
    vi.advanceTimersByTime(49);
    await flush();
    expect(bytes().equals(part)).toBe(true);
    vi.advanceTimersByTime(1);
    await flush();
    expect(bytes().equals(Buffer.concat([part, part]))).toBe(true);
    vi.advanceTimersByTime(10_000);
    await flush();
    expect(bytes().equals(Buffer.concat([part, part]))).toBe(true);
    transform.destroy();
  });

  it("a new chunk before the delay cancels the pending resend; only the newest part is re-sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = mjpegPart(Buffer.from([0xff, 0xd8, 1, 0xff, 0xd9]));
    const second = mjpegPart(Buffer.from([0xff, 0xd8, 2, 2, 0xff, 0xd9]));
    const { transform, bytes } = collect(50);
    transform.write(first);
    await flush();
    vi.advanceTimersByTime(30);
    transform.write(second);
    await flush();
    vi.advanceTimersByTime(30);
    await flush();
    expect(bytes().equals(Buffer.concat([first, second]))).toBe(true);
    vi.advanceTimersByTime(20);
    await flush();
    expect(bytes().equals(Buffer.concat([first, second, second]))).toBe(true);
    transform.destroy();
  });

  it("re-sends nothing while a part is incomplete, and the whole part once it completes across chunks", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const part = mjpegPart();
    const { transform, bytes } = collect(20);
    transform.write(part.subarray(0, 10));
    transform.write(part.subarray(10, part.length - 5));
    await flush();
    vi.advanceTimersByTime(100);
    await flush();
    expect(bytes().equals(part.subarray(0, part.length - 5))).toBe(true);
    transform.write(part.subarray(part.length - 5));
    await flush();
    vi.advanceTimersByTime(20);
    await flush();
    expect(bytes().equals(Buffer.concat([part, part]))).toBe(true);
    transform.destroy();
  });

  it("passes unrecognized framing through untouched and never re-sends it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const inputs = [
      Buffer.from("HTTP-ish garbage\r\nContent-Length: 4\r\n\r\nabcd\r\n", "latin1"), // no leading "--"
      Buffer.from("--frame\r\nContent-Type: image/jpeg\r\n\r\nno length\r\n", "latin1"), // no Content-Length
      Buffer.from([0, 1, 2, 3, 4, 5]),
    ];
    for (const input of inputs) {
      const { transform, bytes } = collect(10);
      transform.write(input);
      await flush();
      vi.advanceTimersByTime(1_000);
      await flush();
      expect(bytes().equals(input), JSON.stringify(input.toString("latin1"))).toBe(true);
      transform.destroy();
    }

    // A part whose body does not end in CRLF stops tracking for good: later valid parts pass through, never re-sent.
    const { transform, bytes } = collect(10);
    const bad = Buffer.concat([Buffer.from(`--frame\r\nContent-Length: 2\r\n\r\n`, "latin1"), Buffer.from("xxyy", "latin1")]);
    const good = mjpegPart();
    transform.write(bad);
    transform.write(good);
    await flush();
    vi.advanceTimersByTime(1_000);
    await flush();
    expect(bytes().equals(Buffer.concat([bad, good]))).toBe(true);
    transform.destroy();
  });

  it("does not re-send after the stream ended", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const part = mjpegPart();
    const { transform, bytes } = collect(20);
    const ended = new Promise<void>((resolve) => transform.on("end", () => resolve()));
    transform.end(part);
    await ended;
    vi.advanceTimersByTime(1_000);
    await flush();
    expect(bytes().equals(part)).toBe(true);
  });
});

describe("createMjpegPartTracker", () => {
  it("holds the last complete part only while the stream sits at a part boundary", () => {
    const tracker = createMjpegPartTracker();
    const part = mjpegPart();
    tracker.feed(part.subarray(0, 12));
    expect(tracker.still).toBeNull();
    tracker.feed(part.subarray(12));
    expect(tracker.still).not.toBeNull();
    expect(Buffer.concat(tracker.still!.map((piece) => Buffer.from(piece))).equals(part)).toBe(true);
    // Mid-way through the next part: nothing to re-send.
    tracker.feed(part.subarray(0, 5));
    expect(tracker.still).toBeNull();
    expect(tracker.isTracking).toBe(true);
    tracker.feed(Buffer.from("not a header at all\r\n\r\n", "latin1"));
    expect(tracker.isTracking).toBe(false);
    expect(tracker.still).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// The input socket.

function toBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

interface WsHit {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

async function startWsHub() {
  const server = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ server, path: "/vendor/serve-sim/helper/ws" });
  wsServers.push(wss);
  const seen: WsHit[] = [];
  const received: Array<{ data: Buffer; isBinary: boolean }> = [];
  wss.on("connection", (socket, req) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    // Sent at once: it may reach the proxy before the page's side is accepted.
    socket.send(Buffer.from([0xaa, 0x01]), { binary: true });
    socket.on("message", (data, isBinary) => {
      received.push({ data: toBuffer(data), isBinary });
      socket.send(Buffer.from([0x09, 0x08, 0x07]), { binary: true });
    });
  });
  const origin = await listen(server);
  return { origin, seen, received, wss };
}

function inbox(socket: WebSocket) {
  const queue: Array<{ data: Buffer; isBinary: boolean }> = [];
  const waiters: Array<(message: { data: Buffer; isBinary: boolean }) => void> = [];
  socket.on("message", (data, isBinary) => {
    const message = { data: toBuffer(data), isBinary };
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  return () =>
    new Promise<{ data: Buffer; isBinary: boolean }>((resolve) => {
      const message = queue.shift();
      if (message) resolve(message);
      else waiters.push(resolve);
    });
}

function wsClient(url: string, headers?: Record<string, string>): WebSocket {
  const client = new WebSocket(url, headers ? { headers } : {});
  wsClients.push(client);
  return client;
}

/** The status a refused upgrade answers with. */
function refusedStatus(client: WebSocket): Promise<number> {
  return new Promise((resolve, reject) => {
    client.on("error", () => undefined);
    client.once("open", () => reject(new Error("the upgrade was accepted")));
    client.once("unexpected-response", (req, res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
      req.destroy();
    });
  });
}

describe("handleUpgrade: the input socket", () => {
  it("relays binary messages both ways, and the hub sees ?device= but never the ticket or the caller's credentials", async () => {
    const hub = await startWsHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);

    const client = wsClient(`${front.replace(/^http/, "ws")}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&ticket=abc`, {
      cookie: "session=secret",
      authorization: "Bearer core-token",
    });
    const next = inbox(client);
    await new Promise<void>((resolve, reject) => {
      client.once("open", () => resolve());
      client.once("error", reject);
    });

    const early = await next();
    expect(early.isBinary).toBe(true);
    expect(early.data.equals(Buffer.from([0xaa, 0x01]))).toBe(true);

    client.send(Buffer.from([0x04, 0x7b, 0x7d]), { binary: true });
    const reply = await next();
    expect(reply.isBinary).toBe(true);
    expect(reply.data.equals(Buffer.from([0x09, 0x08, 0x07]))).toBe(true);

    expect(hub.received).toHaveLength(1);
    expect(hub.received[0]!.isBinary).toBe(true);
    expect(hub.received[0]!.data.equals(Buffer.from([0x04, 0x7b, 0x7d]))).toBe(true);

    expect(hub.seen).toHaveLength(1);
    expect(hub.seen[0]!.url).toBe(`/vendor/serve-sim/helper/ws?device=${U}`);
    expect(hub.seen[0]!.url).not.toContain("ticket");
    expect(hub.seen[0]!.headers.cookie).toBeUndefined();
    expect(hub.seen[0]!.headers.authorization).toBeUndefined();
    expect(hub.seen[0]!.headers.host).toBe(new URL(hub.origin).host);
  });

  it("refuses an upgrade on a refused path (404), without a device or with a bad one (400), never reaching the hub", async () => {
    const hub = await startWsHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const ws = front.replace(/^http/, "ws");

    expect(await refusedStatus(wsClient(`${ws}${PREFIX}/vendor/serve-sim/api?device=${U}&ticket=abc`))).toBe(404);
    expect(await refusedStatus(wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/${U}/stream.avcc?ticket=abc`))).toBe(404);
    expect(await refusedStatus(wsClient(`${ws}/somewhere/else?device=${U}`))).toBe(404);
    expect(await refusedStatus(wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/ws?ticket=abc`))).toBe(400);
    expect(await refusedStatus(wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/ws?device=-x&ticket=abc`))).toBe(400);
    expect(await refusedStatus(wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}x;y`))).toBe(400);
    expect(hub.seen).toEqual([]);
  });

  it("answers 503 while the hub is not running and 502 when it does not answer", async () => {
    const stopped = makeProxy({ getHubOrigin: () => null });
    const frontStopped = await startFront(stopped);
    expect(
      await refusedStatus(wsClient(`${frontStopped.replace(/^http/, "ws")}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}`)),
    ).toBe(503);

    const dead = await closedPortOrigin();
    const unreachable = makeProxy({ getHubOrigin: () => dead });
    const frontDead = await startFront(unreachable);
    expect(
      await refusedStatus(wsClient(`${frontDead.replace(/^http/, "ws")}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}`)),
    ).toBe(502);
  });

  it("close() ends the open sockets", async () => {
    const hub = await startWsHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const client = wsClient(`${front.replace(/^http/, "ws")}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}`);
    await new Promise<void>((resolve, reject) => {
      client.once("open", () => resolve());
      client.once("error", reject);
    });
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    proxy.close();
    await closed;
    expect(client.readyState).toBe(WebSocket.CLOSED);
  });
});

// ---------------------------------------------------------------------------------------------
// Revoking a simulator (its stream closed, Dispositivo turned off) ends what its tickets let in.

async function waitFor(condition: () => boolean, what = "the condition", ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A hub whose streams never end: each one's first bytes at once, then whatever the test writes. */
async function startEndlessHub() {
  const open: Array<{ url: string; res: ServerResponse; closed: Promise<void> }> = [];
  const hub = await startHub((req, res) => {
    const closed = new Promise<void>((resolve) => res.on("close", () => resolve()));
    open.push({ url: req.url ?? "", res, closed });
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.write(Buffer.from([1, 2, 3]));
  });
  return { ...hub, open, of: (deviceId: string) => open.find((entry) => entry.url.includes(deviceId))! };
}

/** A GET kept open: resolved on its first bytes; `ended` when the page's side of it closes. */
function openStream(front: string, path: string) {
  const { hostname, port } = new URL(front);
  return new Promise<{ req: ClientRequest; res: IncomingMessage; chunks: Buffer[]; ended: Promise<void> }>((resolve, reject) => {
    const req = request({ host: hostname, port, path, agent: false });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      const ended = new Promise<void>((done) => res.on("close", () => done()));
      res.on("error", () => undefined);
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        if (chunks.length === 1) resolve({ req, res, chunks, ended });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const accepted = (client: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    client.once("open", () => resolve());
    client.once("error", reject);
  });

describe("revokeDevice ends the connections already open for that simulator", () => {
  it("an HTTP stream is cut at once, its hub request too; another simulator's stream goes on", async () => {
    const hub = await startEndlessHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const mine = await openStream(front, `${PREFIX}/vendor/serve-sim/helper/${U}/stream.avcc?ticket=T`);
    const other = await openStream(front, `${PREFIX}/vendor/serve-sim/helper/${OTHER}/stream.mjpeg?ticket=T`);
    expect(proxy.openConnections(U)).toBe(1);
    expect(proxy.openConnections(OTHER)).toBe(1);

    proxy.revokeDevice(U);
    await mine.ended;
    // Cut, not finished: the body never completed.
    expect(mine.res.complete).toBe(false);
    await hub.of(U).closed;
    expect(proxy.openConnections(U)).toBe(0);

    const before = Buffer.concat(other.chunks).length;
    hub.of(OTHER).res.write(Buffer.from([4, 5, 6]));
    await waitFor(() => Buffer.concat(other.chunks).length > before, "the other stream's bytes");
    expect(other.res.destroyed).toBe(false);
    expect(proxy.openConnections(OTHER)).toBe(1);
    other.req.destroy();
  });

  it("the input socket is cut at once on both sides; another simulator's socket goes on", async () => {
    const hub = await startWsHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const ws = front.replace(/^http/, "ws");
    const mine = wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&ticket=a`);
    const other = wsClient(`${ws}${PREFIX}/vendor/serve-sim/helper/ws?device=${OTHER}&ticket=b`);
    const otherInbox = inbox(other);
    await Promise.all([accepted(mine), accepted(other)]);
    await otherInbox();
    await waitFor(() => hub.wss.clients.size === 2, "both hub sockets");
    expect(proxy.openConnections(U)).toBe(1);

    const closed = new Promise<void>((resolve) => mine.once("close", () => resolve()));
    proxy.revokeDevice(U);
    await closed;
    expect(mine.readyState).toBe(WebSocket.CLOSED);
    await waitFor(() => hub.wss.clients.size === 1, "the hub's side of the revoked socket to close");
    expect(proxy.openConnections(U)).toBe(0);

    other.send(Buffer.from([0x05]), { binary: true });
    const reply = await otherInbox();
    expect(reply.data.equals(Buffer.from([0x09, 0x08, 0x07]))).toBe(true);
    expect(hub.received.map((m) => [...m.data])).toEqual([[0x05]]);
    expect(proxy.openConnections(OTHER)).toBe(1);
  });

  it("an upgrade still waiting for the hub is abandoned, and never accepted when the hub answers late", async () => {
    const held: Array<{ socket: Duplex; closed: Promise<void> }> = [];
    const server = createServer();
    server.on("upgrade", (_req, socket) => {
      socket.on("error", () => undefined);
      // An upgraded socket is half-open by default: the proxy's end is the hub's cue to close.
      socket.on("end", () => socket.destroy());
      held.push({ socket, closed: new Promise<void>((resolve) => socket.on("close", () => resolve())) });
    });
    const origin = await listen(server);
    const proxy = makeProxy({ getHubOrigin: () => origin });
    const front = await startFront(proxy);

    const client = wsClient(`${front.replace(/^http/, "ws")}${PREFIX}/vendor/serve-sim/helper/ws?device=${U}&ticket=a`);
    let opened = false;
    client.on("open", () => {
      opened = true;
    });
    client.on("error", () => undefined);
    const clientClosed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    await waitFor(() => held.length === 1, "the upstream handshake");
    expect(proxy.openConnections(U)).toBe(1);

    proxy.revokeDevice(U);
    await clientClosed;
    // The proxy's own handshake with the hub was let go as well.
    await held[0]!.closed;
    expect(opened).toBe(false);
    expect(proxy.openConnections(U)).toBe(0);
  });

  it("revokeAll and close end every simulator's connections", async () => {
    const hub = await startEndlessHub();
    const proxy = makeProxy({ getHubOrigin: () => hub.origin });
    const front = await startFront(proxy);
    const a = await openStream(front, `${PREFIX}/vendor/serve-sim/helper/${U}/stream.avcc?ticket=T`);
    const b = await openStream(front, `${PREFIX}/vendor/serve-sim/helper/${OTHER}/stream.avcc?ticket=T`);
    proxy.revokeAll();
    await Promise.all([a.ended, b.ended]);
    expect(proxy.openConnections()).toBe(0);
  });
});
