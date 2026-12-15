import { connect as h2Connect, type ClientHttp2Session } from "node:http2";
import { afterEach, expect, it } from "vitest";
import { PEER_HEADER, SELF_HEADER } from "../../contracts/src/index";
import { openChannel } from "./channel";
import { dialTcp } from "./fake-core";
import { toCore } from "./host";
import { CLIENT_MARK, FORWARDED_HEADERS, PROTOCOL_VERSION } from "./mux";
import { stage } from "./rig";

/**
 * Delivery 4 (D3): the host stamps ITS OWN pin (`x-cadrega-self`, its identity's public
 * fingerprint) on what it forwards to its core, after the client's headers are filtered: a client
 * can neither supply it nor change it, sent once, twice or with another value; a window's request
 * and the fenced road between two cores both reach the core with the host's value alone.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const OTHER = "Z".repeat(43);
const CORE = { url: "http://127.0.0.1:7777", token: "t".repeat(64), remote: "host-label", pid: 1, startedAt: 1 } as unknown as Parameters<typeof toCore>[0];

async function world() {
  const { rig } = stage(cleanup);
  const saw: Array<{ path: string; self: unknown; peer: unknown }> = [];
  const built = await rig({
    core: {
      handle: (req, res) => {
        const path = new URL(req.url!, "http://core").pathname;
        if (path !== "/rpc" && path !== "/peer") return false;
        saw.push({ path, self: req.headers[SELF_HEADER], peer: req.headers[PEER_HEADER] });
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
        return true;
      },
    },
  });
  const socket = await openChannel(await dialTcp(built.host.address.port), built.clientIdentity, built.host.fingerprint);
  const session: ClientHttp2Session = h2Connect("http://cadrega-core", { createConnection: () => socket });
  cleanup.push(() => session.destroy());
  /** A request on the paired session, as a window's door or a core's link makes it. */
  const ask = (path: string, headers: Record<string, string | string[]> = {}) =>
    new Promise<number>((resolve, reject) => {
      const body = '{"method":"bootstrap"}';
      const stream = session.request({ ":method": "POST", ":path": path, [CLIENT_MARK]: String(PROTOCOL_VERSION), "content-type": "application/json", "content-length": String(body.length), ...headers });
      stream.end(body);
      let status = 0;
      stream.once("response", (h) => (status = Number(h[":status"])));
      stream.resume();
      stream.once("end", () => resolve(status));
      stream.once("error", reject);
    });
  return { ...built, saw, ask };
}

it("a window's request reaches the core with the host's own pin, whatever it sent under that name: nothing, another value, twice", async () => {
  const w = await world();
  expect(await w.ask("/rpc")).toBe(200);
  expect(await w.ask("/rpc", { [SELF_HEADER]: OTHER })).toBe(200);
  expect(await w.ask("/rpc", { [SELF_HEADER]: [OTHER, w.clientIdentity.fingerprint] })).toBe(200);
  expect(w.saw.map((s) => s.self)).toEqual([w.host.fingerprint, w.host.fingerprint, w.host.fingerprint]);
  // Beside the peer's own stamp, which is the session's key: two different Computers.
  expect(w.saw[0]!.peer).toBe(w.clientIdentity.fingerprint);
  expect(w.host.fingerprint).not.toBe(w.clientIdentity.fingerprint);
});

it("the fenced road between two cores (/peer, as a core's link asks it) gets the host's own pin too, a forged one never", async () => {
  const w = await world();
  expect(await w.ask("/peer", { [SELF_HEADER]: OTHER })).toBe(200);
  expect(w.saw).toEqual([{ path: "/peer", self: w.host.fingerprint, peer: w.clientIdentity.fingerprint }]);
});

it("toCore: the stamp is the host's alone and last; no forwarded header can carry it; without a self (no host's identity given) none", () => {
  expect(FORWARDED_HEADERS as readonly string[]).not.toContain(SELF_HEADER);
  const forged = { [SELF_HEADER]: OTHER, "content-type": "application/json" };
  const self = "S".repeat(43);
  expect(toCore(CORE, { method: "POST", target: "/rpc", headers: forged, self }).headers[SELF_HEADER]).toBe(self);
  expect(toCore(CORE, { method: "GET", target: "/events", headers: forged, upgrade: { key: "dGhlIHNhbXBsZSBub25jZQ==" }, self }).headers[SELF_HEADER]).toBe(self);
  expect(toCore(CORE, { method: "GET", target: "/browser-page", headers: forged, page: { open: "x" }, self }).headers[SELF_HEADER]).toBe(self);
  expect(toCore(CORE, { method: "POST", target: "/rpc", headers: forged }).headers).not.toHaveProperty(SELF_HEADER);
});
