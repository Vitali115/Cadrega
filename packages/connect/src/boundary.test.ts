import { once } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECT_PROOF_PATH, answerConnectProof, remoteCredentialOf } from "../../core/src/connect-proof";
import { ENTRY_POINTS, isEntryPoint } from "../../shared/src/entry-points";
import { CORE_ROUTES, coreRoute, type CoreRouteId } from "../../shared/src/core-routes";
import { SANDBOX, refusedDestination, sealAnswer } from "./client";
import { call } from "./fake-core";
import { stage } from "./rig";

/**
 * Rule 1 (docs/connect.md, «Cosa passa e dove si controlla»): what a Computer sends is data,
 * checked where it enters, the forwarder. These fail when the core gains a route the forwarder
 * does not name, or the sealing changes.
 */
const cleanup: Array<() => unknown> = [];
const { rig } = stage(cleanup);
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

/**
 * The core's request handler and its upgrade handler, from server.ts (or a copy of it): where
 * each reads the request's path, and the routes its switch handles.
 */
function coreHandlers(text: string) {
  const source = ts.createSourceFile("server.ts", text, ts.ScriptTarget.Latest, true);
  let handler: ts.ArrowFunction | undefined, upgrade: ts.ArrowFunction | undefined;
  const find = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createServer" && ts.isArrowFunction(node.arguments[0]!)) handler = node.arguments[0] as ts.ArrowFunction;
    if (ts.isCallExpression(node) && node.expression.getText(source) === "server.on" && node.arguments[0]?.getText(source) === '"upgrade"') upgrade = node.arguments[1] as ts.ArrowFunction;
    ts.forEachChild(node, find);
  };
  find(source);
  if (!handler || !upgrade) throw new Error("server.ts has no request or upgrade handler where this test looks");
  /** Each read of `url.pathname`: the call it is an argument of, if any, and the node. */
  const reads = (root: ts.Node) => {
    const found: ts.Node[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && node.getText(source) === "url.pathname") found.push(node);
      ts.forEachChild(node, visit);
    };
    visit(root);
    return found;
  };
  const throughRegistry = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression.getText(source) === "coreRoute";
  // The handler's statements, in its try block: the data routes' block, and the pages after it.
  const body = (handler.body as ts.Block).statements.find(ts.isTryStatement)!.tryBlock.statements;
  const dataBlock = body.findIndex((statement) => ts.isIfStatement(statement) && statement.expression.getText(source) === 'route && route.auth !== "none"');
  const cases = new Set<string>();
  const collect = (node: ts.Node) => {
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) cases.add(node.expression.text);
    ts.forEachChild(node, collect);
  };
  if (dataBlock >= 0) collect(body[dataBlock]!);
  return {
    dataBlock,
    // Before the pages, the path is read only to find its route.
    outsideRegistry: body
      .slice(0, dataBlock + 1)
      .flatMap(reads)
      .filter((node) => !throughRegistry(node))
      .map((node) => node.parent.getText(source)),
    upgradeOutsideRegistry: reads(upgrade).filter((node) => !throughRegistry(node)).map((node) => node.parent.getText(source)),
    cases,
  };
}

/** A path for each route of the registry: a new route fails here until it has one. */
const SAMPLE: Record<CoreRouteId, string> = {
  "connect.proof": CONNECT_PROOF_PATH,
  rpc: "/rpc",
  events: "/events",
  "browser.page": "/browser-page",
  "peer.call": "/peer",
  "peer.pushes": "/peer/pushes",
  history: "/history",
  environment: "/environment",
  "attachments.upload": "/attachments",
  "attachments.import": "/attachments/import",
  "attachments.inline": "/attachments/00000000-0000-0000-0000-000000000000/inline",
  "attachments.thumb": "/attachments/00000000-0000-0000-0000-000000000000/thumb",
  "attachments.file": "/attachments/00000000-0000-0000-0000-000000000000",
  "voice.transcribe": "/voice/transcribe",
  "voice.clean": "/voice/clean",
  files: "/files",
  documents: "/documents/00000000-0000-0000-0000-000000000000",
  "canvas.previews": "/canvas/00000000-0000-0000-0000-000000000000/previews/board.png",
  "canvas.posters": "/canvas/00000000-0000-0000-0000-000000000000/posters/board.jpg",
  "canvas.assets": "/canvas/00000000-0000-0000-0000-000000000000/assets/board.html",
  "canvas.export": "/canvas/00000000-0000-0000-0000-000000000000/export.zip",
  "spazio.export": "/spazio/pg_1/export.md",
  "widgets.stream": "/widgets/stream/item-1",
  "widgets.page": `/widgets/${"a".repeat(64)}.html`,
  "widgets.poster": "/widgets/posters/still.jpg",
  "device.proxy": "/api/device/proxy/vendor/serve-sim/helper/ABCDEF01-2345-6789-ABCD-EF0123456789/stream.mjpeg",
  "app-views": "/app-views/00000000-0000-0000-0000-000000000000/index.js",
  "app-store.asset": "/app-store/video-editor/abcdef01/store/icon.svg",
};
/** Paths under the routes' prefixes that are none of them: never sent, whatever the method. */
const NOT_ROUTES = ["/documents/new-admin-operation", "/documents/00000000-0000-0000-0000-000000000000/x", "/attachments/x", "/attachments/00000000-0000-0000-0000-000000000000/admin", "/canvas/00000000-0000-0000-0000-000000000000/admin/x", "/canvas/x/assets/y", "/widgets/admin", "/widgets/stream/a/b", "/app-views/x", "/rpc/x", "/voice", "/events/x"];
const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

describe("what crosses from a Computer", () => {
  // Q2 of GPT-6 Astra's third reading: the core and the forwarder take their routes from ONE
  // registry (shared/src/core-routes.ts). The structure carries the rule; this confirms it.
  it("the core finds every route in the registry, and handles each of its ids", () => {
    const found = coreHandlers(readFileSync("packages/core/src/server.ts", "utf8"));
    expect(found.dataBlock, "the data routes' block of the request handler").toBeGreaterThan(0);
    expect(found.outsideRegistry, "the request handler reads the path besides finding its route").toEqual([]);
    expect(found.upgradeOutsideRegistry, "the upgrade handler reads the path besides finding its route").toEqual([]);
    // The routes that ask for no credential (the proof, an app's page) are answered before it.
    expect([...found.cases].sort()).toEqual(CORE_ROUTES.filter((route) => route.auth !== "none").map((route) => route.id).sort());
    for (const route of CORE_ROUTES) expect(coreRoute(SAMPLE[route.id])?.route.id, route.id).toBe(route.id);
    for (const path of NOT_ROUTES) expect(coreRoute(path), path).toBeUndefined();
  });

  // Astra's mutation (review-tests/third-scans.review.test.ts, Q2), adapted to the registry: a
  // handler added to server.ts by its path, beside the registry, fails the check above.
  it("fails the check above for a handler written beside the registry", () => {
    const text = readFileSync("packages/core/src/server.ts", "utf8");
    const at = "    if (route && route.auth !== \"none\") {";
    expect(text.includes(at)).toBe(true);
    const added = text.replace(at, '    if (url.pathname === "/documents/new-admin-operation") { res.writeHead(200); res.end("new route"); return; }\n' + at);
    expect(coreHandlers(added).outsideRegistry).toEqual(['url.pathname === "/documents/new-admin-operation"']);
    const inside = text.replace('      case "rpc":\n', '      case "rpc":\n        if (url.pathname.endsWith("/admin")) return;\n');
    expect(coreHandlers(inside).outsideRegistry).toEqual(['url.pathname.endsWith']);
  });

  it("the forwarder sends exactly the registry's routes that cross, with their methods, and nothing else", async () => {
    const r = await rig();
    const client = await r.start();
    for (const route of CORE_ROUTES) {
      if (route.id === "events") continue; // a stream; it crosses in connect.test.ts
      for (const method of METHODS) {
        const before = r.core.seen.length;
        const answer = await call(client.origin, SAMPLE[route.id], { method, headers: route.id === "app-views" ? { origin: "null" } : {} });
        const sent = r.core.seen.length > before;
        // Delivery 4: the road between two cores crosses, but a window's door never forwards it (a core's link's alone).
        const windows = route.remote && route.id !== "peer.call" && route.id !== "peer.pushes";
        expect(sent, `${method} ${route.id}`).toBe(windows && route.methods.includes(method));
        if (!sent) expect(answer.status, `${method} ${route.id}`).toBe(windows ? 405 : 404);
      }
    }
    const before = r.core.seen.length;
    for (const path of NOT_ROUTES) for (const method of ["GET", "POST", "PUT"]) expect((await call(client.origin, path, { method })).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    expect(r.core.seen.length, "a path that is no route reached the Computer").toBe(before);
  });

  it("is never a main document or code, and every answer is sealed", () => {
    for (const dest of ["document", "iframe-document", "script", "style", "worker", "sharedworker", "serviceworker", "object", "embed"]) expect(refusedDestination(dest), dest).toBe(true);
    for (const dest of [undefined, "empty", "iframe", "image", "audio", "video", "font"]) expect(refusedDestination(dest), String(dest)).toBe(false);
    const html = sealAnswer({ ":status": 200, "content-type": "text/html", "set-cookie": "a=b", "service-worker-allowed": "/", "content-security-policy": "default-src *", link: "</x>; rel=preload", refresh: "0;url=/" });
    expect(html.headers).toEqual({ "content-type": "text/html", "x-content-type-options": "nosniff", "content-security-policy": SANDBOX });
    for (const type of ["image/svg+xml", "application/xhtml+xml", "text/javascript", "text/css", "application/xml", ""])
      expect(sealAnswer({ ":status": 200, "content-type": type }).headers["content-security-policy"], type).toBe(SANDBOX);
    for (const type of ["application/json; charset=utf-8", "text/event-stream", "image/png", "video/mp4", "application/pdf"])
      expect(sealAnswer({ ":status": 200, "content-type": type }).headers["content-security-policy"], type).toBeUndefined();
    expect(sealAnswer({ ":status": 302, location: "/index.html" }).status).toBe(502);
  });

  it("this Mac's entry points are the only main documents", () => {
    const origin = "http://127.0.0.1:4000";
    for (const path of ENTRY_POINTS) expect(isEntryPoint(origin + path + "?surface=chat#token", origin)).toBe(true);
    for (const path of ["/documents/trap", "/attachments/x", "/widgets/x", "/assets/main.js", "/rpc"]) expect(isEntryPoint(origin + path, origin)).toBe(false);
    expect(isEntryPoint("http://127.0.0.1:4001/index.html", origin)).toBe(false);
  });
});

// From GPT-6 Astra's second review (S1, review-tests/second-boundary.review.test.ts): a data route
// answered with HTML could become the window's main document, with this Mac's preload. Adapted: the
// request is made as a navigation (Sec-Fetch-Dest: document, which Chromium sends) and as a fetch;
// the helper's guard is extracted from shell-host.ts with its one list of entry points.
function navigationGuard() {
  const file = "apps/desktop/shell-host.ts";
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let text = "";
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "contents.on" && node.arguments[0]?.getText(source) === '"will-navigate"') text = node.arguments[1]!.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const compiled = ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return (origin: string) => new Function("isEntryPoint", "return function(){ return " + compiled + " }")(isEntryPoint).call({ url: origin });
}

it("S1: a Computer's HTML answer never becomes a window's page, and is sandboxed wherever it goes", async () => {
  const r = await rig({ client: { startTimeout: 1000 } });
  const token = "fixture-token";
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === CONNECT_PROOF_PATH) {
      const answer = answerConnectProof(req.method, url, token, realpathSync(r.dataDir), process.pid, remoteCredentialOf(token));
      res.writeHead(answer.status, { "content-type": "application/json" });
      return void res.end(JSON.stringify(answer.body));
    }
    res.writeHead(200, { "content-type": "text/html", "service-worker-allowed": "/" });
    res.end('<!doctype html><script>window.cadregaDesktop.shell.request({action:"window.show"})</script>');
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => new Promise<void>((done) => server.close(() => done())));
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  await writeFile(join(r.dataDir, "core.json"), JSON.stringify({ ...r.core.file, url, token, dataDir: realpathSync(r.dataDir) }));
  const client = await r.start();
  const trap = "/documents/00000000-0000-0000-0000-00000000dead";
  const asPage = await call(client.origin, trap, { headers: { "sec-fetch-dest": "document" } });
  expect(asPage.status).toBe(403);
  expect(asPage.body).not.toContain("cadregaDesktop");
  const asData = await call(client.origin, trap, { headers: { "sec-fetch-dest": "empty" } });
  expect(asData.headers["content-security-policy"]).toBe(SANDBOX);
  expect(asData.headers["service-worker-allowed"]).toBeUndefined();
  const preventDefault = vi.fn();
  navigationGuard()(client.origin)({ preventDefault }, client.origin + trap);
  expect(preventDefault).toHaveBeenCalled();
  const allowed = vi.fn();
  navigationGuard()(client.origin)({ preventDefault: allowed }, client.origin + "/index.html?surface=chat");
  expect(allowed).not.toHaveBeenCalled();
});

// From GPT-6 Astra's third reading (D2, review-tests/third-upgrade.review.test.ts): the core's
// answer to the WebSocket upgrade went to the window as the core wrote it, round sealAnswer.
// Copied with the rig and a stand-in core as Astra wrote it; added: the 101 the window gets is the
// one rebuilt here, and the rule's own cases (upgradeAnswer).
it.each([101, 302])("D2: a %s answer to the WebSocket upgrade brings the window no cookie and no redirect", async (status) => {
  const { createConnection } = await import("node:net");
  const { readHead } = await import("./tunnel");
  const r = await rig({ client: { startTimeout: 1000 } });
  const token = "fixture-token";
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    if (url.pathname === CONNECT_PROOF_PATH) {
      const answer = answerConnectProof(req.method, url, token, realpathSync(r.dataDir), process.pid, remoteCredentialOf(token));
      res.writeHead(answer.status, { "content-type": "application/json" });
      return void res.end(JSON.stringify(answer.body));
    }
    res.writeHead(404);
    res.end();
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  });
  server.on("upgrade", (_req, s) =>
    s.write(
      [
        `HTTP/1.1 ${status} ${status === 101 ? "Switching Protocols" : "Found"}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
        "Set-Cookie: connect_review_injected=yes; Path=/; HttpOnly",
        "Location: http://example.invalid/never-requested",
        "",
        "",
      ].join("\r\n"),
    ),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  await writeFile(join(r.dataDir, "core.json"), JSON.stringify({ ...r.core.file, url: origin, token, dataDir: realpathSync(r.dataDir) }));
  const client = await r.start();
  const url = new URL(client.origin);
  const socket = createConnection({ host: "127.0.0.1", port: Number(url.port) });
  socket.on("error", () => {});
  cleanup.push(() => socket.destroy());
  await once(socket, "connect");
  const response = readHead(socket, 3000);
  socket.write(
    [`GET /events?token=${client.ready.token} HTTP/1.1`, "Host: " + url.host, "Origin: " + client.origin, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", ""].join("\r\n"),
  );
  const head = (await response).head;
  expect(head).not.toMatch(/set-cookie:/i);
  expect(head).not.toMatch(/location:/i);
  if (status === 302) expect(head.startsWith("HTTP/1.1 502")).toBe(true);
  else expect(head).toBe("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

it("D2: the window's WebSocket answer is a clean 101 rebuilt here, or none", async () => {
  const { upgradeAnswer, websocketKey } = await import("./tunnel");
  const key = "dGhlIHNhbXBsZSBub25jZQ==",
    accept = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
  const clean = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
  const answer = (...lines: string[]) => upgradeAnswer(lines.join("\r\n"), key);
  expect(answer("HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`)).toBe(clean);
  // What else a 101 says is dropped, not passed.
  expect(answer("HTTP/1.1 101 OK", "upgrade: WebSocket", "connection: keep-alive, Upgrade", `sec-websocket-accept: ${accept}`, "Set-Cookie: a=b", "X-Other: y")).toBe(clean);
  for (const bad of [
    ["HTTP/1.1 302 Found", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.1 200 OK", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.0 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: h2c", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: close", `Sec-WebSocket-Accept: ${accept}`],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA="],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "Sec-WebSocket-Extensions: permessage-deflate"],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "Sec-WebSocket-Protocol: x"],
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, " folded"],
  ])
    expect(answer(...bad), bad.join(" | ")).toBeUndefined();
  expect(websocketKey(key)).toBe(key);
  for (const bad of [undefined, "", "short", "dGhlIHNhbXBsZSBub25jZQ", "dGhlIHNhbXBsZSBub25jZQ==x", ["a", "b"]]) expect(websocketKey(bad as never)).toBeUndefined();
});

it("control: XML, SVG, streamed headers and a cached 304 cannot escape the imposed sandbox", () => {
  for (const type of ["text/xml", "image/svg+xml", "application/xhtml+xml", "text/html; charset=utf8"]) {
    const answer = sealAnswer({ ":status": 200, "content-type": type, "transfer-encoding": "chunked", "content-security-policy": "sandbox allow-same-origin allow-scripts", "set-cookie": "x=y" });
    expect(answer.headers["content-security-policy"]).toBe(SANDBOX);
    expect(answer.headers["x-content-type-options"]).toBe("nosniff");
    expect(answer.headers["set-cookie"]).toBeUndefined();
  }
  expect(sealAnswer({ ":status": 304, etag: "old", "content-type": "text/html" }).status).toBe(502);
  for (const dest of ["worker", "serviceworker", "script", "style", "object", "embed"]) expect(refusedDestination(dest)).toBe(true);
});
