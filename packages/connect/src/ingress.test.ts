import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { capabilityText, describeResource, hmacSha256Hex, readCapability, SELECTORS, sha256, type CapabilityRoute, type ReadElement } from "../../contracts/src/read-capability";
/** A capability for that resource, its selectors as asked (none: the current revision, bare). */
const capOf = (secret: string, element: ReadElement, route: CapabilityRoute, params: Record<string, string>, asked: Record<string, string> = {}) => readCapability(secret, describeResource(element, route, params, asked)!);
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { requestActor } from "../../core/src/request-actor";
import { coreRoute } from "../../shared/src/core-routes";
import { startClient } from "./client";
import { call, PROBE } from "./fake-core";
import { toCore } from "./host";
import { endToEnd, FORWARDED_HEADERS, forwarded, UPGRADE_HEADERS } from "./mux";
import { stage } from "./rig";

/**
 * Who is asking is decided by the road it came, never by what it shows (GPT-6.2 Astra's R1, her
 * second reading of e7a126d9). Whatever reaches the core through the host is a window on another
 * Mac: the host drops every credential the request carried and puts the remote credential on it
 * itself, in ONE function (host.ts `toCore`), for every HTTP request and the upgrade of /events.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { rig } = stage(cleanup);

const HOST = "packages/connect/src/host.ts";
const CORE = { url: "http://127.0.0.1:7777", pid: 2, startedAt: 1, build: "b", remote: "host-label" };
/** What the core's handlers read as the credential (server.ts): the bearer, else the query's token. */
const credentialOf = (to: { path: string; headers: Record<string, unknown> }) =>
  (typeof to.headers.authorization === "string" ? to.headers.authorization.replace(/^Bearer /, "") : undefined) ?? new URL(to.path, "http://core").searchParams.get("token");
const actorOf = (path: string, credential: string | null | undefined) =>
  requestActor(coreRoute(new URL(path, "http://core").pathname)!.route, { credential, token: "caller-label", remote: "host-label", scoped: false, assetRead: false });

describe("toCore, the one place the host makes a request for the core", () => {
  // Her R1 (review-tests/second-boundary.review.test.ts), with the two changes it needs: the
  // headers the host sends are now the projection of toCore's result (`to.headers`), so `to` is
  // given to the evaluation as the host makes it; and the call ends `agent })`, no longer
  // `agent, })`, so the projection is cut at `agent` whatever follows. The rest as she wrote it.
  it("R1 the outgoing host request cannot retain a caller-selected principal", () => {
    const host = readFileSync(HOST, "utf8");
    const projection = host.split("upstream = request({")[1]!.split(/,\s*agent\b/)[0]!.split("headers: ")[1]!.trim().replace(/,$/, "");
    const headers = { authorization: "caller-label" };
    const to = toCore(CORE, { method: "POST", target: "/rpc", headers });
    // Inspect the options passed to the HTTP agent. Nothing is sent and both labels are synthetic.
    const result = runInNewContext("(" + projection + ")", { port: 1, headers, stream: { endAfterHeaders: true }, core: CORE, endToEnd, to });
    const route = coreRoute("/rpc")!.route;
    const assessed = requestActor(route, { credential: result.authorization, token: "caller-label", remote: "host-label", scoped: false, assetRead: false });
    expect(assessed).not.toBe("local");
  });

  it("an HTTP request: every credential the window sent dropped, the remote one put on, the app's own parameters kept", () => {
    const to = toCore(CORE, {
      method: "PUT",
      target: "/canvas/00000000-0000-0000-0000-000000000000/assets/board.html?token=caller-label&key=k&Token=x&KEY=y&hash=h&bridge=1",
      headers: { authorization: "Bearer caller-label", "proxy-authorization": "Basic eA==", cookie: "a=b", "content-type": "text/html", "x-app": "1", connection: "keep-alive", host: "evil.invalid", referer: "http://127.0.0.1:2/board?key=private", origin: "http://127.0.0.1:2", "user-agent": "x", accept: "*/*", range: "bytes=0-1" },
      chunked: true,
    });
    expect(to).toEqual({
      method: "PUT",
      path: "/canvas/00000000-0000-0000-0000-000000000000/assets/board.html?hash=h&bridge=1",
      headers: { "content-type": "text/html", range: "bytes=0-1", "transfer-encoding": "chunked", host: "127.0.0.1:7777", authorization: "Bearer host-label" },
    });
    expect(actorOf(to.path, credentialOf(to))).toBe("remote");
    // With nothing at all, the same.
    const bare = toCore(CORE, { method: "POST", target: "/rpc", headers: {} });
    expect(bare.headers).toEqual({ host: "127.0.0.1:7777", authorization: "Bearer host-label" });
    expect(actorOf(bare.path, credentialOf(bare))).toBe("remote");
  });

  it("the upgrade of /events: made again with what the protocol needs, the remote credential its query's one token", () => {
    const key = "dGhlIHNhbXBsZSBub25jZQ==";
    const to = toCore(CORE, {
      method: "GET",
      target: "/events?token=caller-label&chat=c1&key=k&token=again",
      headers: { authorization: "Bearer caller-label", cookie: "a=b", origin: "http://127.0.0.1:1", "sec-websocket-protocol": "caller-label", "sec-websocket-extensions": "permessage-deflate", "x-forwarded-for": "1.2.3.4" },
      upgrade: { key },
    });
    expect(to).toEqual({
      method: "GET",
      path: "/events?chat=c1&token=host-label",
      headers: { host: "127.0.0.1:7777", upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": key },
    });
    expect(new URL(to.path, "http://core").searchParams.getAll("token")).toEqual(["host-label"]);
    expect(actorOf(to.path, credentialOf(to))).toBe("remote");
  });

  it("is the only road: no request or connection to the core in host.ts that does not take all it sends from toCore", () => {
    // Delivery 3: a page's stream (pageStream) is a third road to the core, its head made of toCore's result like the tunnel's.
    expect(forwarding(readFileSync(HOST, "utf8"))).toEqual({ toCore: 3, requests: ["proxy"], connections: ["tunnel", "pageStream"], outside: [] });
  });

  it("fails on its mutations", () => {
    const text = readFileSync(HOST, "utf8");
    const mutate = (from: string, to: string) => {
      expect(text.includes(from), from).toBe(true);
      return forwarding(text.replace(from, to));
    };
    // A header of the window's put back beside toCore's.
    expect(mutate("headers: to.headers, agent", "headers: { ...to.headers, authorization: String(headers.authorization) }, agent").outside).toEqual([
      "request: headers is { ...to.headers, authorization: String(headers.authorization) }",
    ]);
    // The window's own path sent.
    expect(mutate("path: to.path, headers: to.headers", 'path: String(headers[":path"]), headers: to.headers').outside).toEqual(['request: path is String(headers[":path"])']);
    // The window's head written to the core as it came.
    expect(mutate("    socket.write(head);", "    socket.write(asked.head);").outside).toEqual(["write: asked.head"]);
    // A head made of something besides toCore's result.
    expect(mutate("const head = `${to.method} ${to.path}", "const head = `${to.method} ${parsed.target}").outside).toEqual(["head reads parsed"]);
    // A second road to the core.
    expect(mutate("  function proxy(", '  const side = () => request({ host: "127.0.0.1", port: 1 });\n  function proxy(').requests).toEqual(["side", "proxy"]);
  });
});

/** Where host.ts reaches the core (node:http `request`, node:net `tcpConnect`) and what each takes from toCore. */
function forwarding(text: string) {
  const source = ts.createSourceFile("host.ts", text, ts.ScriptTarget.Latest, true);
  const outside: string[] = [], requests: string[] = [], connections: string[] = [];
  let toCoreCalls = 0;
  const functionOf = (node: ts.Node): ts.Node | undefined => {
    for (let at = node.parent; at; at = at.parent)
      if (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isArrowFunction(at) || ts.isMethodDeclaration(at)) return at;
    return undefined;
  };
  const nameOf = (fn: ts.Node | undefined) =>
    fn && ts.isFunctionDeclaration(fn) && fn.name ? fn.name.text : fn && ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText(source) : "?";
  /** In this function, `to` is made by toCore, once. */
  const toFromToCore = (fn: ts.Node | undefined) => {
    let made = 0, other = 0;
    const look = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.name.getText(source) === "to") n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText(source) === "toCore" ? made++ : other++;
      ts.forEachChild(n, look);
    };
    if (fn) look(fn);
    return made === 1 && other === 0;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (callee === "toCore") toCoreCalls++;
      if (callee === "request" || callee === "tcpConnect" || callee === "connect" || callee === "createConnection") {
        const fn = functionOf(node);
        (callee === "request" ? requests : connections).push(nameOf(fn));
        if (!toFromToCore(fn)) outside.push(`${callee}: no toCore in ${nameOf(fn)}`);
        if (callee === "request") {
          const options = node.arguments[0];
          const props = new Map<string, string>();
          if (options && ts.isObjectLiteralExpression(options))
            for (const p of options.properties) if (ts.isPropertyAssignment(p)) props.set(p.name.getText(source), p.initializer.getText(source));
          for (const name of ["method", "path", "headers"]) if (props.get(name) !== `to.${name}`) outside.push(`request: ${name} is ${props.get(name)}`);
        } else {
          // What goes to that socket: only the head made of toCore's result, then the pipe.
          const look = (n: ts.Node) => {
            if (ts.isCallExpression(n) && n.expression.getText(source) === "socket.write") {
              const arg = n.arguments[0]?.getText(source);
              if (arg !== "head") outside.push(`write: ${arg}`);
            }
            if (ts.isVariableDeclaration(n) && n.name.getText(source) === "head") {
              const used = new Set<string>();
              // Every name the head is made of: the root of each property read, never its member.
              const ids = (m: ts.Node) => {
                if (ts.isPropertyAccessExpression(m)) return ids(m.expression);
                if (ts.isIdentifier(m)) used.add(m.text);
                ts.forEachChild(m, ids);
              };
              if (n.initializer) ids(n.initializer);
              for (const id of used) if (!["to", "Object", "name", "value"].includes(id)) outside.push(`head reads ${id}`);
            }
            ts.forEachChild(n, look);
          };
          if (fn) look(fn);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { toCore: toCoreCalls, requests, connections, outside };
}

describe("the window's forwarder lets in only its own pages", () => {
  it("forwards nothing for a request without its secret, the core's token included; an app's page needs none", async () => {
    const r = await rig();
    const client = await r.start();
    for (const authorization of [undefined, "Bearer wrong", `Bearer ${r.core.file.token}`, `Bearer ${remoteCredentialOf(r.core.file.token)}`]) {
      const answer = await fetch(client.origin + PROBE, { headers: authorization ? { authorization } : {} });
      expect(answer.status, String(authorization)).toBe(401);
    }
    expect((await fetch(`${client.origin}${PROBE}?token=${r.core.file.token}`)).status).toBe(401);
    expect(r.core.seen).toEqual([]);
    // With it: what reaches the core holds the remote credential, never the secret.
    expect((await call(client.origin, PROBE)).status).toBe(200);
    expect(r.core.seen.at(-1)).toMatchObject({ path: PROBE, authorization: `Bearer ${remoteCredentialOf(r.core.file.token)}` });
    // An app's page is opened by its address alone (its frame has no credential to send).
    const page = "/app-views/00000000-0000-0000-0000-000000000000/index.js";
    await fetch(client.origin + page, { headers: { origin: "null" } });
    expect(r.core.seen.at(-1)?.path).toBe(page);
  });
});

describe("a frame's read of a board or a widget: a capability for that resource of that element (the owner's choice, GPT-6.2 Astra's shape)", () => {
  it("the shell's capabilities are the page's: the same vectors as crates/core-client/src/capability.rs", () => {
    const secret = "f00d".repeat(16);
    const canvas = "0f8e2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b";
    expect(capOf(secret, { kind: "board", canvas, board: "Studio è.dc.html" }, "canvas.posters", { id: canvas, name: "abc-k.400x300.dark.jpg" })).toBe(
      "r2.Ym9hcmQ6MGY4ZTJhM2MtMWIyZC00ZTVmLThhOWItMGMxZDJlM2Y0YTViOlN0dWRpbyUyMCVDMyVBOC5kYy5odG1s.4998519d7577f5e670a356657c34c964046a22ffbab285e1db5f3687959959bc",
    );
    expect(capOf(secret, { kind: "widget", sha256: "ab".repeat(32) }, "widgets.poster", { name: "abababababababababab-k.400x300.light.jpg" })).toBe(
      "r2.d2lkZ2V0OmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWI.3fbecff3e4df7bfd188b8ffe226ba1b1197794cc135ff07b27797ca02997a47c",
    );
  });

  it("the page's HMAC is Node's, byte for byte", async () => {
    const { createHash } = await import("node:crypto");
    for (const text of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "é€😀".repeat(40), "x".repeat(1000)]) {
      expect(Buffer.from(sha256(new TextEncoder().encode(text))).toString("hex"), text.slice(0, 9)).toBe(createHash("sha256").update(text).digest("hex"));
      for (const key of ["", "k", "f".repeat(64), "k".repeat(65), "é".repeat(50)]) expect(hmacSha256Hex(key, text)).toBe(createHmac("sha256", key).update(text).digest("hex"));
    }
  });

  it("opens the GET of its own resource only: not a sibling board, not another element, not another route, never a write", async () => {
    const r = await rig();
    const client = await r.start();
    const secret = client.ready.token;
    const canvas = "00000000-0000-0000-0000-000000000000";
    const board = (name: string): ReadElement => ({ kind: "board", canvas, board: name });
    const asset = (name: string) => `/canvas/${canvas}/assets/${name}`;
    const rev = "c".repeat(64);
    const cap = capOf(secret, board("one.html"), "canvas.assets", { id: canvas, name: "one.html" }, { hash: rev, bridge: "1" });
    expect(cap).toMatch(/^r2\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/);
    expect(cap).not.toContain(secret);
    const opened = await fetch(`${client.origin}${asset("one.html")}?key=${cap}&hash=${rev}&bridge=1&theme=dark&v=3`, { headers: { "sec-fetch-dest": "iframe" } });
    expect(opened.status).toBe(200);
    // The core sees the host's remote credential and the description's own query, never the
    // capability nor anything else of the URL (theme, v: they choose nothing the core serves).
    expect(r.core.seen.at(-1)).toMatchObject({ method: "GET", path: `${asset("one.html")}?bridge=1&hash=${rev}`, authorization: `Bearer ${remoteCredentialOf(r.core.file.token)}` });
    const seen = r.core.seen.length;
    const other = "11111111-1111-1111-1111-111111111111";
    for (const [method, path] of [
      ["GET", asset("two.html")], // a sibling board of the same canvas
      ["GET", `/canvas/${other}/assets/one.html`], // the same board name in another canvas
      ["GET", `/canvas/${canvas}/previews/one.png`], // another route of the same board
      ["PUT", asset("one.html")],
      ["DELETE", asset("one.html")],
      ["GET", "/documents/00000000-0000-0000-0000-000000000000"],
    ] as const)
      expect((await fetch(`${client.origin}${path}?key=${cap}`, { method })).status, `${method} ${path}`).toBe(401);
    // A capability made for the right element by anyone without the secret, or tampered with.
    const forged = [
      capOf("f".repeat(64), board("one.html"), "canvas.assets", { id: canvas, name: "one.html" }),
      cap.replace(/.$/, (c) => (c === "0" ? "1" : "0")),
      cap.toUpperCase(),
      `r2.${Buffer.from(`board:${canvas}:two.html`).toString("base64url")}.${cap.split(".")[2]}`,
      secret,
      remoteCredentialOf(r.core.file.token),
      "k".repeat(64),
    ];
    for (const key of forged) expect((await fetch(`${client.origin}${asset("one.html")}?key=${encodeURIComponent(key)}`)).status, key).toBe(401);
    expect(r.core.seen.length).toBe(seen);
    // A board's preview and still, each with its own.
    for (const [route, path, name] of [["canvas.previews", "previews", "one-1.png"], ["canvas.posters", "posters", "abc-1.dark.jpg"]] as const) {
      const own = capOf(secret, board("one.html"), route, { id: canvas, name });
      expect((await fetch(`${client.origin}/canvas/${canvas}/${path}/${name}?key=${own}`)).status, route).toBe(200);
    }
  });

  // GPT-6.2 Astra's fourth reading, F4: what chooses what is read is inside the signature.
  it("F4 a revision and the bridge are part of what a capability names: another revision, the current one, or a selector added or given twice open nothing", async () => {
    const r = await rig();
    const client = await r.start();
    const secret = client.ready.token;
    const canvas = "00000000-0000-0000-0000-000000000000";
    const element: ReadElement = { kind: "board", canvas, board: "one.html" };
    const path = `/canvas/${canvas}/assets/one.html`;
    const [one, two] = ["1".repeat(64), "2".repeat(64)];
    const capOne = capOf(secret, element, "canvas.assets", { id: canvas, name: "one.html" }, { hash: one, bridge: "1" });
    const capTwo = capOf(secret, element, "canvas.assets", { id: canvas, name: "one.html" }, { hash: two, bridge: "1" });
    const capCurrent = capOf(secret, element, "canvas.assets", { id: canvas, name: "one.html" });
    expect(new Set([capOne, capTwo, capCurrent]).size).toBe(3);
    const status = async (query: string) => (await fetch(`${client.origin}${path}?${query}`)).status;
    expect(await status(`key=${capOne}&hash=${one}&bridge=1`)).toBe(200);
    expect(await status(`key=${capCurrent}`)).toBe(200);
    const seen = r.core.seen.length;
    for (const query of [
      `key=${capOne}&hash=${two}&bridge=1`, // another revision with the first's capability
      `key=${capOne}&bridge=1`, // the current one with a revision's capability
      `key=${capOne}&hash=${one}`, // without the bridge it was signed with
      `key=${capCurrent}&hash=${one}`, // a selector added to the current one's
      `key=${capCurrent}&bridge=1`,
      `key=${capOne}&hash=${one}&hash=${two}&bridge=1`, // a selector twice
      `key=${capOne}&hash=${one}&bridge=1&bridge=0`,
      `key=${capCurrent}&hash=current&hash=current`,
      `key=${capCurrent}&bridge=yes`, // out of its form
    ])
      expect(await status(query), query).toBe(401);
    expect(r.core.seen.length).toBe(seen);
  });

  it("F4 her proof: two revisions of one board, as the timeline's own URL expression issues them, get two capabilities", async () => {
    // Her fourth-board.review.test.ts, its first case, copied in packages/client/src/fourth-board.review.test.ts.
    const source = readFileSync("apps/renderer/src/visual/VisualBlock.tsx", "utf8");
    expect(source).toMatch(/canvasAssetURL\?\.\(board\.artifactId!, board\.board!, key, \{ hash: board\.sha256, bridge: true \}\)/);
  });

  it("is the only reading of what chooses a board or widget: every selector the core's six routes read is in the description", () => {
    // In server.ts, each of the six routes' case: the query parameters it reads, and nothing that reads the query otherwise.
    const server = readFileSync("packages/core/src/server.ts", "utf8");
    for (const route of Object.keys(SELECTORS) as CapabilityRoute[]) {
      const from = server.indexOf(`case "${route}":`);
      expect(from, route).toBeGreaterThan(0);
      const rest = server.slice(from + 1);
      const end = rest.search(/\n\s+case "|\n\s+default:/);
      const body = rest.slice(0, end < 0 ? undefined : end);
      const read = [...body.matchAll(/searchParams\.get\("([^"]+)"\)/g)].map((m) => m[1]).sort();
      expect(read, route).toEqual([...SELECTORS[route]].sort());
      // A body read (a board's source put) reads no query: let that one line through, nothing else of `req`.
      const rest2 = body.replace("for await (const chunk of req)", "");
      expect(rest2, route).not.toMatch(/searchParams\.(getAll|entries|keys|values|has|forEach)|url\.search\b|\(url\)|, url[,)]|\breq\b(?!\.method)/);
    }
  });

  it("a widget's page and its stills by its sha256, a stream by its item; each only its own", async () => {
    const r = await rig();
    const client = await r.start();
    const secret = client.ready.token;
    const sha = "a".repeat(64),
      otherSha = "b".repeat(64);
    const widget: ReadElement = { kind: "widget", sha256: sha };
    const page = capOf(secret, widget, "widgets.page", { name: `${sha}.html` }, { bridge: "1" });
    expect((await fetch(`${client.origin}/widgets/${sha}.html?key=${page}&bridge=1`)).status).toBe(200);
    expect((await fetch(`${client.origin}/widgets/${otherSha}.html?key=${page}`)).status).toBe(401);
    const still = `${sha.slice(0, 20)}-k.400x300.dark.jpg`;
    expect((await fetch(`${client.origin}/widgets/posters/${still}?key=${capOf(secret, widget, "widgets.poster", { name: still })}`)).status).toBe(200);
    // A still whose name is not of that widget is refused even with a capability signed for it.
    const foreign = `${otherSha.slice(0, 20)}-k.400x300.dark.jpg`;
    expect((await fetch(`${client.origin}/widgets/posters/${foreign}?key=${capOf(secret, widget, "widgets.poster", { name: foreign })}`)).status).toBe(401);
    const stream: ReadElement = { kind: "stream", item: "item-1" };
    expect((await fetch(`${client.origin}/widgets/stream/item-1?key=${capOf(secret, stream, "widgets.stream", { name: "item-1" })}`)).status).toBe(200);
    expect((await fetch(`${client.origin}/widgets/stream/item-2?key=${capOf(secret, stream, "widgets.stream", { name: "item-1" })}`)).status).toBe(401);
    // The signed text names the format, the method, the element, the route and its parameters.
    expect(capabilityText(describeResource(widget, "widgets.page", { name: `${sha}.html` }, { bridge: "1" })!)).toBe(`cadrega-read-capability\nr2\nGET\nwidget:${sha}\nwidgets.page\nname=${sha}.html\n?bridge=1`);
  });

  it("ends with the window's client: a capability of a client that ended opens nothing at the next", async () => {
    const r = await rig();
    const first = await r.start();
    const canvas = "00000000-0000-0000-0000-000000000000";
    const cap = capOf(first.ready.token, { kind: "board", canvas, board: "one.html" }, "canvas.assets", { id: canvas, name: "one.html" });
    // A read still open when the client ends is cut with it.
    const open = (await fetch(`${first.origin}/events`, { headers: { authorization: `Bearer ${first.ready.token}` } })).body!.getReader();
    await open.read();
    const ended = (async () => {
      try {
        for (;;) if ((await open.read()).done) return "ended";
      } catch {
        return "cut";
      }
    })();
    await first.close();
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r("still open"), 3000))])).not.toBe("still open");
    const second = await startClient({ ...r.clientOptions, linkPath: join(r.dir, "second.sock") });
    cleanup.push(() => second.close());
    expect(second.ready.token).not.toBe(first.ready.token);
    expect((await fetch(`${second.origin}/canvas/${canvas}/assets/one.html?key=${cap}`)).status).toBe(401);
  });
});

// GPT-6.2 Astra's third reading, T7: what crosses is listed, not what is dropped, at both ends.
describe("the headers that cross: a list, at the client's exit and in toCore", () => {
  it("the list is what the core's routes read of a request, besides what the host puts and the handshake", () => {
    expect([...FORWARDED_HEADERS]).toEqual(["content-type", "content-length", "range"]);
    expect([...UPGRADE_HEADERS]).toEqual(["host", "connection", "upgrade", "sec-websocket-version", "sec-websocket-key"]);
    // Every header the core's request and upgrade handlers read, and what they hand a request to.
    const read = new Set<string>();
    for (const file of ["packages/core/src/server.ts", "packages/core/src/attachments.ts", "packages/core/src/live-socket.ts"])
      for (const m of readFileSync(file, "utf8").matchAll(/\breq\.headers(?:\.([a-z]+)|\[\s*"([a-z-]+)"\s*\])/g)) read.add((m[1] ?? m[2])!);
    // Host, Origin and the credential: the host puts Host and the credential; Origin never crosses
    // (the client checks it where the page is; the core takes a request without one).
    const putByTheHost = ["host", "authorization", "origin"];
    expect([...read].filter((name) => !(FORWARDED_HEADERS as readonly string[]).includes(name) && !(UPGRADE_HEADERS as readonly string[]).includes(name) && !putByTheHost.includes(name)).sort()).toEqual([]);
  });

  it("toCore keeps the listed headers and nothing else; T7 as she wrote it", () => {
    // Her T7 (review-tests/third-ingress.review.test.ts), as written.
    const referer = "http://127.0.0.1:2/board?key=not-a-credential";
    const prepared = toCore({ ...CORE, dataDir: "/tmp" }, { method: "GET", target: "/widgets/posters/drawing.png", headers: { referer } });
    expect(Object.values(prepared.headers)).not.toContain(referer);
    const bag = { referer, origin: "http://127.0.0.1:2", cookie: "a=b", "user-agent": "u", accept: "*/*", "x-unknown": "1", "content-type": "image/png", "content-length": "3", range: "bytes=0-1", "sec-fetch-dest": "image" };
    expect(forwarded(bag)).toEqual({ "content-type": "image/png", "content-length": "3", range: "bytes=0-1" });
    expect(Object.keys(toCore(CORE, { method: "PUT", target: "/rpc", headers: bag }).headers).sort()).toEqual(["authorization", "content-length", "content-type", "host", "range"]);
  });

  it("is the only source of what crosses: toCore and the client's forward take headers from the list alone", () => {
    const host = readFileSync(HOST, "utf8");
    const body = host.slice(host.indexOf("export function toCore("), host.indexOf("\n}\n", host.indexOf("export function toCore(")));
    expect(body).toContain("forwarded(asked.headers)");
    expect(body).not.toMatch(/endToEnd\(|asked\.headers\[|\.\.\.asked\.headers/);
    const client = readFileSync("packages/connect/src/door.ts", "utf8");
    const forward = client.slice(client.indexOf("async function forward("), client.indexOf("session.request(headers", client.indexOf("async function forward(")));
    const from = forward.lastIndexOf("const headers = {");
    const literal = forward.slice(from, forward.indexOf("\n    };", from));
    // Delivery 3: beside the list, only the door's own window (browser-door.ts WINDOW_HEADER), never anything of the request's.
    expect(literal.match(/\.\.\.[^,\n]+/g)).toEqual(["...forwarded(req.headers)", "...(options.window ? { [WINDOW_HEADER]: options.window } : {})"]);
    expect(literal).not.toMatch(/req\.headers\.|req\.headers\[/);
    const head = client.slice(client.indexOf("export function requestHead("), client.indexOf("\n}\n", client.indexOf("export function requestHead(")));
    expect(head).toContain("UPGRADE_HEADERS");
  });

  it("end to end: a Referer with a private parameter, a cookie, the window's Origin and anything unknown never reach the core", async () => {
    const r = await rig();
    const client = await r.start();
    const answer = await call(client.origin, "/rpc", {
      method: "POST",
      headers: { origin: client.origin, referer: `${client.origin}/index.html?key=private`, cookie: "a=b", "user-agent": "page", "x-unknown": "1", "content-type": "application/json" },
      body: "{}",
    });
    expect(answer.status).toBe(200);
    const seen = r.core.seen.at(-1)!;
    // Delivery 3: the host's own peer (the session's key) and the door's own window, never the page's;
    // delivery 4 (D3): and the host's own pin (x-cadrega-self), its identity's, never the page's.
    expect(seen.names!.filter((name) => !["host", "authorization", "content-type", "content-length", "transfer-encoding", "connection", "x-cadrega-peer", "x-cadrega-peer-name", "x-cadrega-window", "x-cadrega-self"].includes(name))).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain("private");
  });

  it("T8 the secret's form is checked before its bytes: a malformed Unicode value is the ordinary refusal", async () => {
    // Her T8 (review-tests/third-ingress.review.test.ts), as written.
    const { timingSafeEqual } = await import("node:crypto");
    const vm = await import("node:vm");
    const source = readFileSync("packages/connect/src/door.ts", "utf8");
    const expression = source.match(/const same = \(given: string \| undefined, expected: string\) => ([^;]+);/)?.[1];
    expect(expression).toBeDefined();
    const supplied = "é".repeat(64);
    const matches = () => vm.runInNewContext(expression!, { given: supplied, expected: "f".repeat(64), Buffer, timingSafeEqual });
    expect(matches()).toBe(false);
    // And through the client: refused as any wrong secret is, never a thrown error.
    const r = await rig();
    const client = await r.start();
    const answer = await fetch(`${client.origin}${PROBE}?token=${encodeURIComponent(supplied)}`);
    expect(answer.status).toBe(401);
  });
});

// Her control (review-tests/third-ingress.review.test.ts), as written but for the core's record
// (CoreForHost) given inline.
it("control: on the ordinary and events paths the server evaluates the rebuilt credential as remote", () => {
  const core = { url: "http://127.0.0.1:1", remote: "test-remote-label", dataDir: "/tmp", build: "test", pid: 1, startedAt: 1 };
  for (const upgrade of [undefined, { key: "dGhlIHNhbXBsZSBub25jZQ==" }]) {
    const path = upgrade ? "/events" : "/rpc";
    const out = toCore(core, { method: upgrade ? "GET" : "POST", target: path, headers: {}, upgrade });
    const credential = upgrade ? new URL(out.path, core.url).searchParams.get("token") : String(out.headers.authorization).replace(/^Bearer /, "");
    expect(requestActor(coreRoute(path)!.route, { token: "local-label", credential, remote: core.remote, scoped: false, assetRead: false })).toBe("remote");
  }
});
