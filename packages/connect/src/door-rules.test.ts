import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * One door (`.test-data/connect/guscio-centrale.md`, §3, §15): on this Mac's side, only door.ts
 * forwards a window's requests to a Computer, tunnels its WebSocket, seals what comes back and
 * listens for pages. Whoever else needs a door (the Connect client, the broker) starts one with
 * `startDoor` and says who may pass. The host's side (host.ts) and the helpers that define the means
 * (mux.ts, tunnel.ts) are the other end, listed with why. The behaviour is proved by the client's
 * own tests (connect, ingress, boundary, security, pages), which run through the door.
 */
const here = __dirname;
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const products = readdirSync(here)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/rig\.ts$|^fake-core\.ts$/.test(f))
  .map((file) => ({ file, code: withoutComments(readFileSync(join(here, file), "utf8")) }));

/** Each means of the door, and the files that may name it besides door.ts, with why. */
const MEANS: Array<{ means: RegExp; what: string; also: Record<string, string> }> = [
  { means: /\bsealAnswer\(/, what: "seals a Computer's answer", also: {} },
  { means: /\brefusedDestination\(/, what: "refuses a Computer's data as a document or as code", also: {} },
  { means: /\brequestHead\(/, what: "rewrites a page's WebSocket head", also: {} },
  { means: /\bcreateServer\b[^;]*from "node:http"|from "node:http"[^;]*\bcreateServer\b/, what: "listens for pages (HTTP)", also: {} },
  { means: /\bforwarded\(/, what: "takes a request's listed headers", also: { "mux.ts": "the list itself", "host.ts": "the host's toCore, the other end" } },
  { means: /\bpipeTunnel\(/, what: "carries a tunnel's bytes", also: { "mux.ts": "the means itself", "host.ts": "the host's end of a tunnel" } },
  { means: /\bupgradeAnswer\(/, what: "checks the core's answer to an upgrade", also: { "tunnel.ts": "the means itself", "host.ts": "the host checks it too" } },
  { means: /\breceiveBody\(/, what: "reads a forwarded body to its end trailer", also: { "mux.ts": "the means itself", "host.ts": "the host's end", "broker.ts": "the answer to the broker's own two writes (wire 4, `write`), never a page's" } },
  { means: /\bsendsEnd\(/, what: "closes a forwarded body with its end trailer", also: { "mux.ts": "the means itself", "host.ts": "the host's end", "broker.ts": "the body of the broker's own two writes (wire 4, `write`), made by the broker, never a page's request", "link.ts": "delivery 4: the body of the link's own call of the road between two cores (POST /peer), made by the link, never a page's request" } },
  { means: /\bTUNNEL_AUTHORITY\b/, what: "opens a tunnel stream", also: { "mux.ts": "the name itself", "host.ts": "the host answers it" } },
];

it("only door.ts forwards, tunnels, seals and listens for pages", () => {
  for (const { means, what, also } of MEANS) {
    const users = products.filter((p) => means.test(p.code)).map((p) => p.file);
    expect(users, what).toContain("door.ts");
    expect(users.filter((f) => f !== "door.ts" && !(f in also)), what).toEqual([]);
    // A listed exception nobody uses any more is a failure too.
    for (const file of Object.keys(also)) expect(users, `${what}: ${file}`).toContain(file);
  }
});

it("the client opens its door with startDoor and says only who may pass", () => {
  const client = products.find((p) => p.file === "client.ts")!.code;
  expect(client).toMatch(/startDoor\(\{/);
  // Its one secret: a bearer or the query's token, or a frame's capability signed with it.
  expect(client).toMatch(/showsSecret\(req, local, secret\)/);
  expect(client).toMatch(/capabilityRead\(req, local, secret\)/);
  for (const forwarding of [/\.request\(\s*headers/, /\bres\.writeHead\(/, /\.pipe\(/, /\bnode:http"/]) expect(client).not.toMatch(forwarding);
});
