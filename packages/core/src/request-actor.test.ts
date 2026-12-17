import { remoteVersions } from "./remote-commands";
import { BROWSER_DOOR_COMMANDS } from "../../contracts/src/browser-door";
import { askerOf, peerOf, selfOf } from "./browser-remote";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { MAX_EDITABLE_FILE_BYTES, commandSchema } from "@cadrega/contracts";
import { CORE_ROUTES, allowsMethod, coreRoute, type CoreRouteId } from "../../shared/src/core-routes";
import { answerConnectProof } from "./connect-proof";
import { remoteCredentialOf } from "./connect-proof";
import { mobileRpcAllowed, pushReaches, requestActor, type PresentedCredentials } from "./request-actor";

/**
 * Who a request speaks for (request-actor.ts; docs/connect.md, «Chi chiede: questo Mac o un altro
 * Mac»): the remote credential is a window on another Mac, only on the routes the registry lets
 * cross; the core's token is this Mac's own pages, as before. Then the structure of server.ts:
 * the decision is made there by requestActor alone, for requests and the `/events` upgrade, and
 * the actor reaches every command and every folder the engine is asked for.
 */
const TOKEN = "a".repeat(64);
const REMOTE = "b".repeat(64);
const presented = (credential: string | null, extra: Partial<PresentedCredentials> = {}): PresentedCredentials => ({
  credential, token: TOKEN, remote: REMOTE, scoped: false, assetRead: false, ...extra,
});
const guarded = CORE_ROUTES.filter((route) => route.auth !== "none");

describe("the remote credential", () => {
  it("is the remote actor on the routes that cross and ask for the token, and refused on every other", () => {
    for (const route of guarded) {
      const crosses = route.remote && (route.auth === "token" || route.auth === "token-or-asset-key");
      expect(requestActor(route, presented(REMOTE)), route.id).toBe(crosses ? "remote" : 403);
    }
    const refused = guarded.filter((route) => requestActor(route, presented(REMOTE)) === 403).map((route) => route.id).sort();
    // The routes kept to this Mac (a file by its path, a simulator's stream, Artefatti v3's downloads of
    // a canvas and a page), and the agents' own (their scoped token).
    expect(refused).toEqual(["attachments.import", "canvas.export", "device.proxy", "environment", "history", "spazio.export"]);
    // Even where a scoped token, a board's key or a simulator's ticket would also be there.
    for (const route of guarded.filter((route) => !route.remote || route.auth === "scope"))
      expect(requestActor(route, presented(REMOTE, { scoped: true, assetRead: true, deviceTicket: true })), route.id).toBe(403);
    // The routes that ask for nothing are answered before any credential is looked at (server.ts).
    for (const route of CORE_ROUTES.filter((route) => route.auth === "none")) expect(requestActor(route, presented(REMOTE)), route.id).toBe(403);
  });

  it("is made from the core's token by one HMAC (connect-proof.ts): 32 bytes in hex, the same for the core's whole life, never the token", () => {
    expect(remoteCredentialOf(TOKEN)).toMatch(/^[0-9a-f]{64}$/);
    expect(remoteCredentialOf(TOKEN)).toBe(remoteCredentialOf(TOKEN));
    expect(remoteCredentialOf(TOKEN)).not.toBe(remoteCredentialOf(REMOTE));
    expect(remoteCredentialOf(TOKEN)).not.toBe(TOKEN);
  });
});

describe("this Mac's own credentials, as before", () => {
  it("the core's token is this Mac on every route that asks for it; nowhere a scoped token is asked", () => {
    for (const route of guarded) expect(requestActor(route, presented(TOKEN)), route.id).toBe(route.auth === "scope" ? 401 : "local");
  });
  it("an agent's scoped token on its routes, a board's key on a read", () => {
    for (const route of guarded.filter((route) => route.auth === "scope")) expect(requestActor(route, presented("scoped", { scoped: true })), route.id).toBe("local");
    for (const route of guarded.filter((route) => route.auth === "token-or-asset-key")) expect(requestActor(route, presented(null, { assetRead: true })), route.id).toBe("local");
    for (const route of guarded.filter((route) => route.auth === "token")) expect(requestActor(route, presented(null, { assetRead: true })), route.id).toBe(401);
  });
  it("a simulator's ticket on the device proxy alone, never a board's key there", () => {
    for (const route of guarded) expect(requestActor(route, presented(null, { deviceTicket: true })), route.id).toBe(route.auth === "token-or-device-ticket" ? "local" : 401);
    for (const route of guarded.filter((route) => route.auth === "token-or-device-ticket")) {
      expect(requestActor(route, presented(null, { assetRead: true })), route.id).toBe(401);
      expect(requestActor(route, presented("wrong", { deviceTicket: false })), route.id).toBe(401);
    }
  });
  it("anything else is unauthorized", () => {
    for (const route of guarded)
      for (const credential of [null, "", "wrong", TOKEN.slice(1), REMOTE.slice(1), `${REMOTE} `])
        expect(requestActor(route, presented(credential)), `${route.id} ${credential}`).toBe(401);
  });
});

describe("pushes about this Mac alone (Dispositivo) never reach a window on another Mac", () => {
  const device = { type: "device", settings: { enabled: true, agentAccess: true }, openDeviceId: "8A2B4C6D-1E3F-4A5B-9C7D-0E1F2A3B4C5D" } as const;
  it("pushReaches: a `device` push goes to this Mac's pages only; every other push as before", () => {
    expect(pushReaches("local", device)).toBe(true);
    expect(pushReaches("remote", device)).toBe(false);
    for (const type of ["events", "reset", "workspace.changed", "executions", "settings", "usage"])
      for (const actor of ["local", "remote"] as const) expect(pushReaches(actor, { type }), `${actor} ${type}`).toBe(true);
  });

  /** server.ts's own `sendPush`, run with a client that keeps what it is sent. */
  function serverSendPush() {
    const source = ts.createSourceFile("server.ts", readFileSync(join(__dirname, "server.ts"), "utf8"), ts.ScriptTarget.Latest, true);
    const fn = (name: string) => source.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name)!.getText(source);
    const archiveMessage = evaluate(fn("archiveMessage"), {});
    const sendPush = evaluate(fn("sendPush"), { archiveMessage, pushReaches, remoteVersions }) as (
      client: { send(text: string): void }, actor: "local" | "remote", push: unknown,
    ) => (client: { send(text: string): void }, actor: "local" | "remote") => void;
    return { source, sendPush };
  }

  it("server.ts's sendPush drops it for a remote client, sends it to a local one, and still sends the rest", () => {
    const { sendPush } = serverSendPush();
    const sent = { local: [] as unknown[], remote: [] as unknown[] };
    const client = (actor: "local" | "remote") => ({ send: (text: string) => sent[actor].push(JSON.parse(text)) });
    for (const actor of ["local", "remote"] as const) {
      expect(pushReaches(actor, { type: "mobile.notice" })).toBe(false);
      sendPush(client(actor), actor, { type: "mobile.notice", eid: "private" });
      sendPush(client(actor), actor, device);
      sendPush(client(actor), actor, { type: "reset" });
    }
    expect(sent.local).toEqual([device, { type: "reset" }]);
    expect(sent.remote).toEqual([{ type: "reset" }]);
  });

  it("keeps local binary paths and actions out of the cached remote versions push in both delivery orders", () => {
    const { sendPush } = serverSendPush();
    const row = { provider: "codex", label: "Codex", installed: "1.2.3", latest: null, newer: false, via: "cli" };
    const local = { ...row, binaryPath: "/private/codex", canUpdate: true, alternateBinaries: [{ path: "/other/codex" }] };
    const state = { checking: false, checkedAt: null, versions: [local] };
    for (const first of ["remote", "local"] as const) {
      const sent: Record<string, unknown> = {};
      const client = (actor: string) => ({ send(text: string) { sent[actor] = JSON.parse(text).versions.versions[0]; } });
      const deliver = sendPush(client(first), first, { type: "provider.versions", versions: state });
      const second = first === "local" ? "remote" : "local";
      deliver(client(second), second);
      expect(sent).toEqual({ local, remote: row });
    }
  });

  it("every push a page reads leaves server.ts through sendPush (the first state, the lease, the fanout)", () => {
    const { source } = serverSendPush();
    const sends: string[] = [];
    const calls: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        if (callee === "client.send") {
          let at: ts.Node | undefined = node.parent;
          while (at && !ts.isFunctionDeclaration(at)) at = at.parent;
          sends.push(at && ts.isFunctionDeclaration(at) ? at.name!.text : "elsewhere");
        }
        if (callee === "sendPush") calls.push(node.arguments[2]!.getText(source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(sends).toEqual(["sendPush"]);
    // The shared state on attach, the lease, a remote asker's own pushes, and the fanout.
    expect(calls).toEqual(expect.arrayContaining(["push", "filtered"]));
  });
});

/** The request handler and the upgrade handler of server.ts, as syntax. */
function handlers(text: string) {
  const source = ts.createSourceFile("server.ts", text, ts.ScriptTarget.Latest, true);
  let handler: ts.Node | undefined, upgrade: ts.Node | undefined;
  const find = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createServer") handler = node.arguments[0];
    if (ts.isCallExpression(node) && node.expression.getText(source) === "server.on" && node.arguments[0]?.getText(source) === '"upgrade"') upgrade = node.arguments[1];
    ts.forEachChild(node, find);
  };
  find(source);
  if (!handler || !upgrade) throw new Error("server.ts has no request or upgrade handler where this test looks");
  return { source, handler, upgrade };
}
/** Where server.ts reads the two credentials besides deciding with requestActor, and the engine
 * calls that do not carry the actor. */
function serverStructure(text: string) {
  const { source, handler, upgrade } = handlers(text);
  const insideCall = (node: ts.Node, callee: string) => {
    for (let at: ts.Node | undefined = node.parent; at; at = at.parent) if (ts.isCallExpression(at) && at.expression.getText(source) === callee) return true;
    return false;
  };
  const credentialReads: string[] = [], withoutActor: string[] = [];
  const visit = (node: ts.Node, inHandler: boolean) => {
    // The remote credential, anywhere in server.ts: made once from the token (`remoteToken`), then
    // only to decide, to answer the proof with it, and in the record the core gives its own host
    // (connect-host.ts); never printed, never in core.json.
    if (ts.isCallExpression(node) && node.expression.getText(source) === "remoteCredentialOf" && !(ts.isVariableDeclaration(node.parent) && node.parent.name.getText(source) === "remoteToken"))
      credentialReads.push(node.parent.getText(source));
    if (ts.isIdentifier(node) && node.text === "remoteToken" && !ts.isVariableDeclaration(node.parent) && !ts.isPropertyAccessExpression(node.parent) && !insideCall(node, "requestActor") && !insideCall(node, "answerConnectProof") && !insideCall(node, "connectHost"))
      credentialReads.push(node.parent.getText(source));
    // The core's token, in the two handlers: only to decide, and for the proof's HMAC.
    if (inHandler && ts.isIdentifier(node) && node.text === "token" && !ts.isPropertyAccessExpression(node.parent) && !ts.isPropertyAssignment(node.parent) && !insideCall(node, "requestActor") && !insideCall(node, "answerConnectProof"))
      credentialReads.push(node.parent.getText(source));
    if (inHandler && ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      const actorAt = callee === "engine.request" ? 5 : callee === "engine.requireKnownFolder" ? 1 : -1;
      if (actorAt >= 0 && node.arguments[actorAt]?.getText(source) !== "actor") withoutActor.push(node.getText(source).slice(0, 80));
    }
    ts.forEachChild(node, (child) => visit(child, inHandler || child === handler || child === upgrade));
  };
  visit(source, false);
  return { credentialReads, withoutActor };
}

describe("server.ts decides who asks in one place, and carries it", () => {
  const server = readFileSync(join(__dirname, "server.ts"), "utf8");
  it("the credentials are read only by requestActor, and every engine call carries the actor", () => {
    expect(serverStructure(server)).toEqual({ credentialReads: [], withoutActor: [] });
    expect(server.match(/requestActor\(/g)?.length, "the request handler and the upgrade").toBe(2);
    // The engine knows what another Mac never reaches: the data folder and its Connect folder.
    expect(server).toMatch(/remoteReserved: \[\n\s+\{ path: dataDir, except: \[[^\]]*\] \},\n\s+\{ path: join\(dataDir, "connect"\) \},/);
  });
  it("fails on its mutations", () => {
    const beside = server.replace('    if (route && route.auth !== "none") {', '    if (route && url.searchParams.get("token") === token) { respond(res, 200, {}); return; }\n    if (route && route.auth !== "none") {');
    expect(beside).not.toBe(server);
    expect(serverStructure(beside).credentialReads).toEqual(['url.searchParams.get("token") === token']);
    const printed = server.replace("let recordFailed: unknown;", "let recordFailed: unknown;\nconsole.log(remoteToken);");
    expect(printed).not.toBe(server);
    expect(serverStructure(printed).credentialReads).toEqual(["console.log(remoteToken)"]);
    const again = server.replace("let recordFailed: unknown;", "let recordFailed: unknown;\nwriteFileSync(\"x\", remoteCredentialOf(token));");
    expect(serverStructure(again).credentialReads).toEqual(['writeFileSync("x", remoteCredentialOf(token))']);
    const lost = server.replace('respond(res, 200, { result: await engine.request(parsed, undefined, undefined, undefined, "user", actor) });', "respond(res, 200, { result: await engine.request(parsed) });");
    expect(lost).not.toBe(server);
    expect(serverStructure(lost).withoutActor).toEqual(["engine.request(parsed)"]);
  });
});

/**
 * The core's own request and upgrade handlers, taken from server.ts and run in-process with
 * stand-ins for its services (as dictation/routes-settings.test.ts does): real requests carrying
 * the remote credential, the core's token, or neither.
 */
function evaluate(code: string, values: Record<string, unknown>) {
  const js = ts.transpileModule(`return (${code});`, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } }).outputText;
  return new Function(...Object.keys(values), js)(...Object.values(values));
}
const ORIGIN = "http://127.0.0.1:7777";
const CORE_TOKEN = "c".repeat(64);
/** The remote credential of that core, as server.ts makes it. */
const REMOTE_CORE = remoteCredentialOf(CORE_TOKEN);
/** A path for each route that asks for a credential: a new route fails here until it has one. */
const SAMPLE: Record<Exclude<CoreRouteId, "connect.proof" | "app-views">, string> = {
  rpc: "/rpc", events: "/events", history: "/history", environment: "/environment", "browser.page": "/browser-page", "peer.call": "/peer", "peer.pushes": "/peer/pushes",
  "attachments.upload": "/attachments", "attachments.import": "/attachments/import",
  "attachments.inline": "/attachments/00000000-0000-0000-0000-000000000000/inline",
  "attachments.thumb": "/attachments/00000000-0000-0000-0000-000000000000/thumb",
  "attachments.file": "/attachments/00000000-0000-0000-0000-000000000000",
  "voice.transcribe": "/voice/transcribe", "voice.clean": "/voice/clean", files: "/files",
  documents: "/documents/00000000-0000-0000-0000-000000000000",
  "canvas.previews": "/canvas/00000000-0000-0000-0000-000000000000/previews/board.png",
  "canvas.posters": "/canvas/00000000-0000-0000-0000-000000000000/posters/board.jpg",
  "canvas.assets": "/canvas/00000000-0000-0000-0000-000000000000/assets/board.html",
  "canvas.export": "/canvas/00000000-0000-0000-0000-000000000000/export.zip",
  "spazio.export": "/spazio/pg_1/export.md",
  "widgets.stream": "/widgets/stream/item-1", "widgets.page": `/widgets/${"a".repeat(64)}.html`, "widgets.poster": "/widgets/posters/still.jpg",
  "device.proxy": "/api/device/proxy/vendor/serve-sim/helper/ABCDEF01-2345-6789-ABCD-EF0123456789/stream.mjpeg",
  "app-store.asset": "/app-store/video-editor/0123456789abcdef/store/icon.png",
};
function core(options: { desktop?: boolean; demo?: boolean } = {}) {
  const { source, handler, upgrade } = handlers(readFileSync(join(__dirname, "server.ts"), "utf8"));
  const responses: { status: number; data: unknown }[] = [];
  const engine = { storageFailure: undefined as Error | undefined, request: vi.fn(async () => ({ answered: true })), requireKnownFolder: vi.fn((cwd: string) => ({ cwd })) };
  const refused = vi.fn(), opened = vi.fn(() => undefined);
  const browserRemote = { command: vi.fn(async () => ({ states: [] })), acceptStream: vi.fn(async () => {}), presence: vi.fn() };
  const devices = { proxy: { ticketAllows: vi.fn(() => false), handleHttp: vi.fn(async () => {}), handleUpgrade: vi.fn() } };
  const apps = { serveStoreAsset: vi.fn(async () => {}) };
  const archiveMessage = source.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === "archiveMessage")!;
  const clients = new Map();
  const values = {
    clients, mobileRpcAllowed, desktop: options.desktop ?? true, shielded: false,
    process: { env: { CADREGA_DEMO: options.demo ? "1" : "0" } },
    archiveMessage: evaluate(archiveMessage.getText(source), {}),
    origin: ORIGIN, token: CORE_TOKEN, scopes: new Map(), coreRoute, allowsMethod, answerConnectProof, realDataDir: "/tmp/fake-data",
    requestActor, remoteToken: REMOTE_CORE, commandSchema, MAX_EDITABLE_FILE_BYTES, engine, timingSafeEqual, canvasStore: { assetKey: "k".repeat(64) },
    respond: (_res: unknown, status: number, data: unknown) => responses.push({ status, data }),
    refuse: refused, socketClient: opened, attach: vi.fn(),
    BROWSER_DOOR_COMMANDS, askerOf, peerOf, selfOf, browserRemote, devices, apps,
  };
  const request = evaluate(handler.getText(source), values);
  const upgradeHandler = evaluate(upgrade.getText(source), values);
  return {
    engine, responses, refused, opened, browserRemote, clients,
    async ask(path: string, credential: string, method = "POST", body = '{"method":"bootstrap"}', extra: Record<string, string> = {}) {
      const req = Object.assign((async function* () { yield body; })(), {
        method, url: path, setEncoding() {}, headers: { host: "127.0.0.1:7777", authorization: `Bearer ${credential}`, ...extra },
      });
      await request(req, Object.assign(new EventEmitter(), { writableFinished: false, headersSent: false, end() {} }));
      return responses.at(-1)?.status;
    },
    upgrade(credential: string) {
      const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      upgradeHandler({ url: `/events?token=${credential}`, headers: { host: "127.0.0.1:7777" } }, socket);
    },
  };
}

describe("the core's handlers, in-process", () => {
  const peer = Buffer.alloc(32, 1).toString("base64url");
  const self = Buffer.alloc(32, 2).toString("base64url");
  const window = "ios-" + Buffer.alloc(16, 5).toString("base64url");
  const stamps = { "x-cadrega-peer": peer, "x-cadrega-self": self, "x-cadrega-window": window };
  it("only dispatches mobile RPCs on the correct surface with canonical stamps and an app credential", async () => {
    const remote = JSON.stringify({ method: "mobile.capabilities" });
    const home = JSON.stringify({ method: "mobile.push.devices" });
    const c = core();
    for (const extra of [{}, { ...stamps, "x-cadrega-self": "" }, { ...stamps, "x-cadrega-self": self.slice(0, -1) + "B" },
      { ...stamps, "x-cadrega-peer": self }, { ...stamps, "x-cadrega-window": "desktop" }])
      expect(await c.ask("/rpc", REMOTE_CORE, "POST", remote, extra)).toBe(403);
    expect(await c.ask("/rpc", CORE_TOKEN, "POST", remote, stamps)).toBe(403);
    expect(await c.ask("/rpc", CORE_TOKEN, "POST", home)).toBe(403);
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", home, stamps)).toBe(403);
    expect(await c.ask("/rpc", "scoped", "POST", remote, stamps)).toBe(401);
    expect(c.engine.request).not.toHaveBeenCalled();
    for (const options of [{ desktop: false }, { demo: true }]) {
      const other = core(options);
      expect(await other.ask("/rpc", REMOTE_CORE, "POST", remote, stamps)).toBe(403);
      expect(await other.ask("/rpc", CORE_TOKEN, "POST", home, { origin: ORIGIN })).toBe(403);
      expect(other.engine.request).not.toHaveBeenCalled();
    }
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", remote, stamps)).toBe(200);
    expect(await c.ask("/rpc", CORE_TOKEN, "POST", home, { origin: ORIGIN })).toBe(200);
    const args = c.engine.request.mock.calls[0]! as unknown[];
    expect(args.slice(5, 8)).toEqual(["remote", peer, self]);
    expect(args[8]).toMatchObject({ window });
    const { hasClient } = args[8] as { hasClient(id: string): boolean };
    for (const [computer, session] of [[self, window], [peer, "unrelated"]]) {
      c.clients.set({}, { actor: "remote", asker: { computer, window: session }, clientId: "id" });
      expect(hasClient("id")).toBe(false);
    }
    c.clients.set({}, { actor: "remote", asker: { computer: peer, window }, clientId: "id" });
    expect(hasClient("id")).toBe(true);
    expect(hasClient("another")).toBe(false);
  });

  it("returns no JSON fragment for a malformed registration", async () => {
    const c = core();
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", '{"method":"mobile.push.register","key":sensitive}', stamps)).toBe(400);
    expect(c.responses.at(-1)?.data).toEqual({ error: "Invalid JSON" });
    expect(c.engine.request).not.toHaveBeenCalled();
  });

  it("keeps the 15 second call grace period separate for equal client ids on the Mac and two visitors", () => {
    const server = readFileSync(join(__dirname, "server.ts"), "utf8");
    const handlers = server.slice(server.indexOf("const attach = "), server.indexOf("const respond = "));
    const register = new Function("engine", "clients", "releases", "catalogs", "pushReaches",
      ts.transpile(handlers + "\nreturn attach;", { target: ts.ScriptTarget.ES2022 }));
    const releaseClient = vi.fn();
    const attach = register({ sharedState: () => [], listeners: new Set(), releaseClient }, new Map(), new Map(), {}, pushReaches);
    const live = (computer?: string, session = window) => attach({}, new URL("http://localhost/events?client=id"),
      computer ? "remote" : "local", computer ? { computer, window: session } : null);
    vi.useFakeTimers();
    try {
      const leaveMac = live(), leaveFirst = live(peer), leaveSecond = live(self);
      leaveFirst();
      vi.advanceTimersByTime(14_999);
      expect(releaseClient).not.toHaveBeenCalled();
      const leaveAgain = live(peer);
      vi.advanceTimersByTime(1);
      expect(releaseClient).not.toHaveBeenCalled();
      leaveAgain();
      const leaveOther = live(peer, "other");
      vi.advanceTimersByTime(15_000);
      expect(releaseClient).toHaveBeenCalledWith("id", { peerPin: peer, window }, false);
      leaveOther();
      leaveSecond();
      vi.advanceTimersByTime(15_000);
      expect(releaseClient).toHaveBeenCalledWith("id", { peerPin: self, window }, false);
      expect(releaseClient).toHaveBeenCalledWith("id", { peerPin: peer, window: "other" }, false);
      leaveMac();
      vi.advanceTimersByTime(15_000);
      expect(releaseClient).toHaveBeenLastCalledWith("id", { peerPin: null }, true);
    } finally { vi.useRealTimers(); }
  });

  it("delivery 3: a browser command is the browser service's, for the remote actor only; a page's stream only by the remote credential", async () => {
    const c = core();
    const body = JSON.stringify({ method: "browser.state", conversationId: "c1" });
    expect(await c.ask("/rpc", CORE_TOKEN, "POST", body)).toBe(403);
    expect(c.browserRemote.command).not.toHaveBeenCalled();
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", body)).toBe(200);
    expect(c.browserRemote.command).toHaveBeenCalledTimes(1);
    expect(c.engine.request).not.toHaveBeenCalled();
  });
  it("refuse the remote credential on every route that does not cross, before anything runs", async () => {
    for (const route of guarded.filter((route) => !route.remote || route.auth === "scope")) {
      const c = core();
      expect(await c.ask(SAMPLE[route.id as keyof typeof SAMPLE], REMOTE_CORE, route.methods[0]), route.id).toBe(403);
      expect(c.engine.request, route.id).not.toHaveBeenCalled();
    }
  });
  it("keeps the archive diagnosis local on RPC as well as on the event stream", async () => {
    const c = core();
    const failure = new Error("fixture archive, table and row");
    c.engine.storageFailure = failure;
    c.engine.request.mockRejectedValue(failure);
    expect(await c.ask("/rpc", CORE_TOKEN)).toBe(400);
    expect(c.responses.at(-1)?.data).toEqual({ error: failure.message });
    expect(await c.ask("/rpc", REMOTE_CORE)).toBe(400);
    expect(c.responses.at(-1)?.data).toEqual({ error: "Il Computer collegato non riesce ad aprire il suo archivio." });
  });
  it("carry the remote actor to the engine, and this Mac's token as before", async () => {
    const c = core();
    expect(await c.ask("/rpc", REMOTE_CORE)).toBe(200);
    expect(await c.ask("/rpc", CORE_TOKEN)).toBe(200);
    expect(await c.ask("/rpc", "wrong")).toBe(401);
    const write = JSON.stringify({ method: "files.write", cwd: "/somewhere", path: "a.txt", text: "x", expectedVersion: null });
    expect(await c.ask("/files", REMOTE_CORE, "POST", write)).toBe(200);
    expect(c.engine.request.mock.calls.map((call) => [(call as unknown[])[0], (call as unknown[])[5]])).toEqual([
      [{ method: "bootstrap" }, "remote"],
      [{ method: "bootstrap" }, "local"],
      [expect.objectContaining({ method: "files.write", cwd: "/somewhere" }), "remote"],
    ]);
  });
  it("delivery 4 (D3): this Computer's own pin as its host stamps it reaches the engine with the remote actor only, and only well-formed", async () => {
    const c = core();
    const pin = "S".repeat(43);
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", '{"method":"bootstrap"}', { "x-cadrega-self": pin })).toBe(200);
    expect(await c.ask("/rpc", REMOTE_CORE, "POST", '{"method":"bootstrap"}', { "x-cadrega-self": "mini" })).toBe(200);
    expect(await c.ask("/rpc", REMOTE_CORE)).toBe(200);
    // This Mac's own pages never come through the host: whatever they say, no own pin.
    expect(await c.ask("/rpc", CORE_TOKEN, "POST", '{"method":"bootstrap"}', { "x-cadrega-self": pin })).toBe(200);
    expect(c.engine.request.mock.calls.map((call) => [(call as unknown[])[5], (call as unknown[])[7]])).toEqual([
      ["remote", pin],
      ["remote", undefined],
      ["remote", undefined],
      ["local", undefined],
    ]);
  });
  it("open the live events for the remote credential and the token, and nothing else", () => {
    for (const [credential, opens] of [[REMOTE_CORE, true], [CORE_TOKEN, true], ["wrong", false]] as const) {
      const c = core();
      c.upgrade(credential);
      expect(c.opened.mock.calls.length, credential).toBe(opens ? 1 : 0);
      if (!opens) expect(c.refused.mock.calls[0]?.slice(1)).toEqual([401, "Unauthorized"]);
    }
  });
});
