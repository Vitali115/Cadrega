import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { startNodeRelay } from "./node";
import { buildSync } from "esbuild";
import { built, deploymentFiles, metadata } from "../build.mjs";
import { relayDependenciesInstalled } from "../test/local.mjs";
import { upgrade, type Place } from "./hub";
import { ATTACHMENT, CONTROL, LIMITS, parseControl, ROUTES, routeOf, STORED, type Match } from "./protocol";

/**
 * The relay's rules, each in ONE place (docs/connect.md, «Il relay»), and the structure that
 * carries them: what a request may be is read by `routeOf` alone, from ROUTES; what is stored is a
 * field of STORED; nothing about whoever connects is read; nothing is logged; what is deployed is
 * what these sources build. The scan below fails on Astra-style mutations kept as cases.
 */
const here = (file: string) => readFileSync(join(__dirname, file), "utf8");
const HOMES = { "worker.ts": here("worker.ts"), "node.ts": here("node.ts") };
const PUSH = { "push-protocol.ts": here("push-protocol.ts"), "push-gateway.ts": here("push-gateway.ts"), "apns.ts": here("apns.ts") };
const RELAY = { ...HOMES, ...PUSH, "hub.ts": here("hub.ts"), "protocol.ts": here("protocol.ts"), "serve.ts": here("serve.ts") };

/** What a home of the relay may not do: read a request but through routeOf, read who connects, log. */
export function scanHome(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const problems: string[] = [];
  const urls = code.match(/\b(request|req)\.url\b/g)?.length ?? 0;
  const routed = code.match(/routeOf\((request|req)\.method, (request|req)\.url\)/g)?.length ?? 0;
  if (urls !== routed) problems.push("a request's URL read outside routeOf");
  for (const [pattern, what] of [
    [/\bpathname\b|\bsearchParams\b|\.search\b|\.hash\b|new URL\(/, "a URL taken apart outside routeOf"],
    [/["'`]\/[A-Za-z0-9.:_-]/, "a path written outside ROUTES"],
    [/\.headers\b(?!\.get\("upgrade"\))/, "a request header read (only Upgrade is)"],
    [/\.cf\b|cf-connecting-ip|x-forwarded-for|x-real-ip|true-client-ip|remoteAddress|remotePort|\.socket\.remote/i, "something read about who connects"],
    [/\bconsole\b|process\.(stdout|stderr)/, "something logged"],
  ] as const)
    if (pattern.test(code)) problems.push(what);
  return problems;
}

describe("the relay's one list of routes", () => {
  it("is the only way both homes read a request", () => {
    for (const [file, source] of Object.entries(HOMES)) expect(scanHome(source), file).toEqual([]);
  });

  it("fails on what was added outside it", () => {
    const worker = HOMES["worker.ts"];
    const at = worker.indexOf("const match = routeOf(request.method, request.url);");
    const mutations = {
      "a route of its own": `if (new URL(request.url).pathname === "/v1/admin") return text(200, "x");\n`,
      "a prefix matched by hand": `if (request.url.endsWith("/stats")) return text(200, "x");\n`,
      "a path in a string": `const extra = "/v1/rooms/list";\n`,
      "the client's address": `const ip = request.headers.get("cf-connecting-ip");\n`,
      "the request's cf facts": `const where = request.cf?.country;\n`,
      "a header read": `const agent = request.headers.get("user-agent");\n`,
      "a log line": `console.log(request.method);\n`,
    };
    for (const [name, line] of Object.entries(mutations)) expect(scanHome(worker.slice(0, at) + line + worker.slice(at)), name).not.toEqual([]);
    const node = HOMES["node.ts"];
    const nat = node.indexOf("const match = routeOf(req.method, req.url);");
    for (const line of [`const who = req.socket.remoteAddress;\n`, `if (req.url === "/v1/debug") return;\n`, `process.stderr.write(String(req.url));\n`])
      expect(scanHome(node.slice(0, nat) + line + node.slice(nat)), line).not.toEqual([]);
  });

  it("has one entry per id, its parameters in their only forms, and a hub that answers each", async () => {
    expect(new Set(ROUTES.map((r) => r.id)).size).toBe(ROUTES.length);
    const place: Place = { peers: () => [], get: async () => undefined, put: async () => {}, forget: async () => {}, alarm: async () => {}, now: () => 0 };
    for (const route of ROUTES) {
      const path = route.path.replace(":room", "r".repeat(43)).replace(":pairing", "p".repeat(43)).replace(":conn", "c".repeat(22));
      const match = routeOf("GET", path) as Match;
      expect(match?.route, path).toBe(route.id);
      expect(await upgrade(place, match), route.id).toBeDefined();
      expect(routeOf("POST", path), `${path} by POST`).toBeUndefined();
      expect(routeOf("GET", `${path}?x=1`), `${path} with a query`).toBeUndefined();
      expect(routeOf("GET", `${path}/more`), `${path}/more`).toBeUndefined();
    }
    expect(routeOf("GET", `/v1/rooms/${"r".repeat(42)}!/host`)).toBeUndefined();
    expect(routeOf("GET", `/v1/rooms/${"r".repeat(43)}%2F/host`)).toBeUndefined();
  });
});

describe("the relay's one list of what it keeps", () => {
  it("is what the hub and the homes store, by name", () => {
    // The hub stores through Place, whose fields are StoredField; the homes pass a field through.
    expect([...new Set(RELAY["hub.ts"].match(/\.put\("(\w+)"/g)?.map((m) => m.slice(6, -1)))].sort()).toEqual(Object.keys(STORED).sort());
    for (const call of HOMES["worker.ts"].match(/storage\.(put|get)\(([^,)]+)/g) ?? []) expect(call).toMatch(/\((field)$/);
    expect(Object.keys(STORED).sort()).toEqual(["key", "wake"]);
  });
});

/**
 * What a Node relay holds about two open sockets (a Computer and a window), each field one of
 * ATTACHMENT: the runtime half of the rule. A relay that does not let them in counts as failing.
 */
async function heldIsDeclared(start: typeof startNodeRelay) {
  const relay = await start({ listen: "127.0.0.1:0" });
  const sockets: WebSocket[] = [];
  try {
    const opened = (path: string) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`${relay.url}${path}`);
        sockets.push(ws);
        ws.addEventListener("open", () => resolve(true));
        ws.addEventListener("error", () => resolve(false));
        setTimeout(() => resolve(false), 3000);
      });
    if (!(await opened(`/v1/rooms/${"r".repeat(43)}/host`)) || !(await opened(`/v1/rooms/${"r".repeat(43)}/connect`))) return false;
    await new Promise((r) => setTimeout(r, 50));
    const held = relay.held();
    return held.length === 2 && held.every((state) => Object.keys(state).every((key) => key in ATTACHMENT));
  } finally {
    for (const ws of sockets) ws.close();
    await relay.close();
  }
}

describe("the relay's one list of what it holds about a socket", () => {
  it("is all the Node relay holds, written at one point that checks it", async () => {
    expect(await heldIsDeclared(startNodeRelay)).toBe(true);
    // One write point in each home, and it goes through the check (protocol.ts, attachment).
    const node = HOMES["node.ts"];
    expect(node.match(/attachments\.set\(/g)).toHaveLength(1);
    expect(node).toMatch(/attachments\.set\(ws, attachment\(state\)\)/);
    const worker = HOMES["worker.ts"].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const writes = worker.match(/\bserializeAttachment\([^)]*/g) ?? [];
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) expect(write).toMatch(/^serializeAttachment\(attachment\(/);
  });

  // GPT-6.2 Astra's Q1 (review-tests/structure-proof.py), kept here at the write point the home
  // has now: a field the list does not declare, added where the Node relay stores a socket's state.
  it("fails for a field written outside the list (Astra's Q1)", async () => {
    const copy = mkdtempSync(join(tmpdir(), "cadrega-relay-q1-"));
    try {
      for (const file of ["hub.ts", "protocol.ts", "push-protocol.ts", "node.ts"]) writeFileSync(join(copy, file), here(file));
      symlinkSync(join(__dirname, relayDependenciesInstalled ? "../node_modules" : "../../../node_modules"), join(copy, "node_modules"), "dir");
      const anchor = "hold(ws, answer.attachment);";
      expect(here("node.ts").split(anchor)).toHaveLength(2);
      writeFileSync(join(copy, "node.ts"), here("node.ts").replace(anchor, "attachments.set(ws, { ...answer.attachment, fixtureMarker: true } as Attachment);"));
      const mutated = (await import(pathToFileURL(join(copy, "node.ts")).href)) as typeof import("./node");
      expect(await heldIsDeclared(mutated.startNodeRelay)).toBe(false);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

/** Rule 4: the comparisons with a deadline in the hub, other than `expired`'s own. */
function clockComparisons(hub: string) {
  const code = hub.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return code
    .split("\n")
    .filter((line) => /\b(until|wake|now|deadline|expir\w*)\b/i.test(line) && / (<|>|<=|>=) /.test(line))
    .filter((line) => !/^export const expired = \(until: number \| undefined, now: number\) => until !== undefined && now >= until;$/.test(line.trim()));
}

/**
 * Change 4 (third reading): the alarm is worked out, never remembered. The hub's one places: the
 * alarm is set only in `settle`; a socket is closed only in `end`, which marks it gone; sockets are
 * listed only through `living` (and `settle`'s own pass over all of them); and every entry point
 * ends in a settle. Says what bypasses them.
 */
function hubBypasses(hub: string) {
  const code = hub.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  // The top-level functions and constants, each with its text.
  const parts = [...code.matchAll(/^(?:export )?(?:async )?(?:function (\w+)|const (\w+) =)/gm)].map((m, i, all) => ({ name: (m[1] ?? m[2])!, text: code.slice(m.index!, all[i + 1]?.index ?? code.length) }));
  const only = (pattern: RegExp, owners: string[], what: string) => parts.filter((p) => pattern.test(p.text) && !owners.includes(p.name)).map((p) => `${what} in ${p.name}`);
  const found = [
    ...only(/\.alarm\(/, ["settle"], "the alarm set"),
    ...only(/\.close\(/, ["end"], "a socket closed"),
    ...only(/\.peers\(/, ["living", "present"], "sockets listed"),
    // Capacity counts every socket still open; choosing whom to talk to uses the living only.
    ...only(/\bpresent\(place\)/, ["admission", "settle"], "every open socket used to choose whom to talk to"),
  ];
  const body = (name: string) => parts.find((p) => p.name === name)?.text ?? "";
  if (!/if \(exceeds\("sockets", present\(place\)\.length, 1\)\)/.test(body("admission"))) found.push("capacity does not count every socket still open");
  if (!/const now = place\.now\(\);[\s\S]*for \(const p of present\(place\)\)/.test(body("settle")) || (body("settle").match(/place\.now\(\)/g) ?? []).length !== 1) found.push("settle does not take one instant for all it does");
  for (const name of ["upgrade", "opened", "closed"]) if (!/await settle\(place\);\s*}\s*}?\s*$/.test(body(name).trim() + "\n")) found.push(`${name} does not end in a settle`);
  if (!/^export const woken = settle;$/m.test(code)) found.push("the alarm's entry point is not a settle");
  // A message: bytes passed (pass settles when it closes), the keep-alive, or a settle.
  const returns = [...body("message").matchAll(/return ([^;]+);/g)].map((m) => m[1]!);
  for (const r of returns) if (!/^(settle\(place\)|pass\(.*\)|peer\.send\(PONG\))$/.test(r)) found.push(`message returns without a settle: ${r}`);
  for (const step of ["enter", "control"]) if (!new RegExp(`await ${step}\\([^;]*\\);\\s*return settle\\(place\\);`).test(body("message"))) found.push(`message's ${step} is not followed by a settle`);
  if (!/end\(peer, BROKEN[^;]*\);\s*return settle\(place\);/.test(body("pass"))) found.push("pass closes without a settle");
  return found;
}

describe("the alarm is worked out, never remembered (change 4)", () => {
  it("one place sets the alarm, one closes a socket, one lists the living, and every entry point settles", () => {
    expect(hubBypasses(here("hub.ts"))).toEqual([]);
  });
  it("fails for each bypass", () => {
    const hub = here("hub.ts");
    const cases: Array<[string, string, RegExp]> = [
      ["    case \"pair-host\":\n      break;", "    case \"pair-host\":\n      await place.alarm(a.until);\n      break;", /the alarm set in opened/],
      ["        if (other) end(other, 1000, \"The other side went\");", "        if (other) other.close(1000, \"The other side went\");", /a socket closed in closed/],
      ["  return living(place, `conn:${a.conn}`).find((p) => p.attachment.role === role);", "  return place.peers(`conn:${a.conn}`).find((p) => p.attachment.role === role);", /sockets listed in otherOf/],
      ["    }\n  }\n  await settle(place);\n}\n\n/** The place's alarm", "    }\n  }\n}\n\n/** The place's alarm", /closed does not end in a settle/],
      ["        await enter(place, peer, a, data);\n        return settle(place);", "        return enter(place, peer, a, data);", /message returns without a settle/],
      ["  if (exceeds(\"sockets\", present(place).length, 1))", "  if (exceeds(\"sockets\", living(place).length, 1))", /capacity does not count every socket still open/],
      ["  return living(place, `conn:${a.conn}`).find((p) => p.attachment.role === role);", "  return present(place).find((p) => p.attachment.conn === a.conn && p.attachment.role === role);", /every open socket used to choose whom to talk to in otherOf/],
      ["    if (computer(place, now)) await place.put(", "    if (computer(place, place.now())) await place.put(", /settle does not take one instant/],
    ];
    for (const [from, to, said] of cases) {
      expect(hub.includes(from), from).toBe(true);
      expect(hubBypasses(hub.replace(from, to)).join("\n")).toMatch(said);
    }
  });
});

describe("the relay's one clock rule", () => {
  it("says «expired» in one function, and the hub compares no deadline anywhere else", () => {
    expect(clockComparisons(here("hub.ts"))).toEqual([]);
  });
  it("fails for a deadline compared outside it (Astra's B3: `now > until`)", () => {
    const mutated = here("hub.ts").replace("const alive = (a: Attachment, now: number) => !a.gone && !expired(a.until, now);", "const alive = (a: Attachment, now: number) => !a.gone && !(now > (a.until ?? Infinity));");
    expect(mutated).not.toBe(here("hub.ts"));
    expect(clockComparisons(mutated)).toHaveLength(1);
  });
});

it("keeps the protocol's per-socket, per-room and pairing limits", () => {
  expect(Object.fromEntries(Object.entries(LIMITS).map(([name, limit]) => [name, limit.value]))).toEqual({
    frame: 1 << 20, sockets: 64, waiting: 8, waitMs: 15000, queue: 8 << 20,
    pairingMs: 600000, roomIdleMs: 90 * 86400000, pairingInput: 65536, hello: 65536,
    head: 16384, proof: 4096,
  });
});

describe("the relay's text frames", () => {
  const samples: Record<string, Record<string, string>> = {
    challenge: { nonce: "n".repeat(43) },
    auth: { key: "k".repeat(59), sig: "s".repeat(86) },
    ready: {},
    dial: { conn: "c".repeat(22), seat: "s".repeat(22) },
    refuse: { conn: "c".repeat(22) },
    forget: {},
    enter: { ticket: `${Date.now()}.${"s".repeat(22)}.${"g".repeat(86)}` },
    open: {},
  };
  it("are read strictly: each of the list, exactly its fields, nothing else", () => {
    expect(Object.keys(samples).sort()).toEqual(Object.keys(CONTROL).sort());
    for (const [t, fields] of Object.entries(samples)) {
      expect(parseControl(JSON.stringify({ t, ...fields })), t).toEqual({ t, ...fields });
      expect(parseControl(JSON.stringify({ t, ...fields, extra: "x" })), `${t} with more`).toBeUndefined();
      for (const name of Object.keys(fields)) expect(parseControl(JSON.stringify({ t, ...fields, [name]: "?" })), `${t}.${name} malformed`).toBeUndefined();
    }
    expect(parseControl(JSON.stringify({ t: "admin" }))).toBeUndefined();
    expect(parseControl("[]")).toBeUndefined();
  });
});

it("exposes the agreed routes, stored fields, socket attachments and text frames", () => {
  expect(ROUTES.map(route => route.path).sort()).toEqual([
    "/v1/health", "/v1/pairings/:pairing/client", "/v1/pairings/:pairing/host",
    "/v1/rooms/:room/accept/:conn", "/v1/rooms/:room/connect", "/v1/rooms/:room/host",
  ]);
  expect(Object.keys(STORED).sort()).toEqual(["key", "wake"]);
  expect(Object.keys(ATTACHMENT).sort()).toEqual(["authed", "conn", "gone", "id", "nonce", "role", "room", "seat", "stage", "until"]);
  expect(Object.keys(CONTROL).sort()).toEqual(["auth", "challenge", "dial", "enter", "forget", "open", "ready", "refuse"]);
});

// A root-only install still rebuilds the actual sources and checks every deployed byte.
// With the relay dependencies installed always use Wrangler, including any failure it reports.
function rootBuild() {
  const { outputFiles } = buildSync({
    absWorkingDir: join(__dirname, ".."),
    entryPoints: ["src/worker.ts"],
    bundle: true,
    format: "esm",
    target: "es2022",
    keepNames: true,
    external: ["cloudflare:workers"],
    sourcemap: "linked",
    outfile: "worker.js",
    write: false,
  });
  return deploymentFiles(outputFiles.find((file) => file.path.endsWith("worker.js"))!.text);
}

describe("what is deployed", () => {
  it("is what these sources build, with the jurisdiction and nothing logged", () => {
    const files = relayDependenciesInstalled ? built() : rootBuild();
    if (relayDependenciesInstalled) expect(rootBuild()).toEqual(files);
    for (const [name, text] of Object.entries(files)) expect(readFileSync(join(__dirname, "../deploy", name), "utf8"), `deploy/${name} (node build.mjs)`).toBe(text);
    const meta = metadata();
    expect(meta.bindings).toEqual([
      { type: "durable_object_namespace", name: "PLACES", class_name: "Place" },
      { type: "durable_object_namespace", name: "PUSH", class_name: "PushGateway" },
      { type: "plain_text", name: "JURISDICTION", text: "eu" },
      { type: "plain_text", name: "PUSH_ENABLED", text: "0" },
      { type: "plain_text", name: "APNS_TOPIC", text: "" },
    ]);
    expect(meta.migrations).toEqual({ new_tag: "v2", steps: [{ new_sqlite_classes: ["Place"] }, { new_sqlite_classes: ["PushGateway"] }] });
    expect(metadata("v1").migrations).toEqual({ old_tag: "v1", new_tag: "v2", new_sqlite_classes: ["PushGateway"] });
    expect(metadata("v2")).not.toHaveProperty("migrations");
    expect(() => metadata("v3" as never)).toThrow();
    for (const from of ["fresh", "v1", "v2"] as const) {
      expect(metadata(from).keep_bindings).toEqual(["secret_text"]);
      expect(JSON.stringify(metadata(from))).not.toMatch(/PRIVATE_KEY|KEY_ID|TEAM_ID/);
    }
    expect(files["worker.js"]).not.toMatch(/-----BEGIN PRIVATE KEY-----[A-Za-z0-9\s+/=]{64}/);
    expect(files["worker.js"]).toMatch(/export \{[^}]*\bPushGateway\b[^}]*\}/);
    expect(meta.observability).toEqual({ enabled: false, logs: { enabled: false, invocation_logs: false }, traces: { enabled: false } });
    expect(meta.logpush).toBe(false);
    // Compressing sealed bytes gains nothing and costs CPU on every message.
    expect(meta.compatibility_flags).toEqual(["no_web_socket_compression"]);
    expect(files["worker.js"]).toMatch(/export \{[^}]*\bPlace\b[^}]*\}/);
    expect(files["worker.js"]).not.toMatch(/\bconsole\b/);
  }, 30_000);
});

/** One outbound request, separate from the Worker's route-to-Place handoff.
 * Deliberately pin the computation of the URL as well as the fetch call. */
function egress(file: string, source: string) {
  let code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  if (file === "worker.ts") {
    code = code.replaceAll("async fetch(request: Request", "").replace("object(env, env.JURISDICTION, name).fetch(inner)", "");
  }
  if (file === "apns.ts") {
    const origin = 'const origin = env === "production" ? "https://api.push.apple.com" : env === "development" ? "https://api.sandbox.push.apple.com" : undefined;';
    const address = 'const url = `${origin}/3/device/${tokenHex}`;';
    const send = "const response = transport ? await transport(url, init) : await fetch(url, init);";
    if (![origin, address, send, "!isToken(tokenHex)", 'method: "POST", redirect: noRedirect(origin)', 'new Request(origin, { redirect: "error" })',
      'return "manual";', 'if (status >= 300 && status < 400) return { code: "configuration" };'].every(line => code.includes(line))) return false;
    if (/["']follow["']|\.redirect\s*=[^=]/.test(code)) return false;
    code = code.replace(origin, "").replace(address, "").replace(send, "");
  }
  return !/\bfetch\b|new WebSocket\(|XMLHttpRequest|sendBeacon|node:(?:https|net|tls)|cloudflare:sockets/.test(code);
}

describe("sealed carriers and the optional provider", () => {
  it("scans every production module, allowing only the two fixed Apple origins and no request data or logs", () => {
    expect(readdirSync(__dirname).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort()).toEqual(Object.keys(RELAY).sort());
    for (const [file, source] of Object.entries(RELAY)) {
      expect(egress(file, source), file).toBe(true);
      expect(egress(file, source + "\nfetch(extra)"), file).toBe(false);
    }
    for (const [file, source] of Object.entries(PUSH)) {
      const code = file === "apns.ts" ? source.replace('response.headers.get("Retry-After")', "") : source;
      expect(scanHome(code), file).toEqual([]);
      expect(code).not.toMatch(/deserializeAttachment|serializeAttachment|getWebSockets|\.attachment|\bPeer\b|\bWebSocket\b/);
    }
    const apns = PUSH["apns.ts"];
    for (const [from, to] of [["api.push.apple.com", "proxy.invalid"], ["api.sandbox.push.apple.com", "proxy.invalid"],
      ["fetch(url, init)", "fetch(other, init)"], ["/3/device/", "/3/device/?x="], ['redirect: "error"', 'redirect: "follow"']]) {
      expect(egress("apns.ts", apns.replace(from, to))).toBe(false);
    }
    expect(HOMES["node.ts"]).not.toMatch(/APNS_|PushGateway|PushAdapter/);
  });

  it("keeps the byte path opaque and the push parser inside host-only text control", () => {
    const hub = RELAY["hub.ts"];
    expect(hub.match(/parsePush\(/g)).toHaveLength(1);
    expect(hub.slice(hub.indexOf("async function control("))).toMatch(/typeof data !== "string"[\s\S]*if \(!a.authed\)[\s\S]*current\(place, peer\)[\s\S]*parsePush\(data\)/);
    const pass = hub.slice(hub.indexOf("async function pass("), hub.indexOf("async function enter("));
    expect(pass).toContain("if (to) return to.send(data);");
    expect(pass.match(/\bdata\b/g)).toHaveLength(4);
    expect(pass).not.toMatch(/parse|decode|push/i);
  });
});
