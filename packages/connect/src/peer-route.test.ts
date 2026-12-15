import { request as httpRequest } from "node:http";
import { connect as h2Connect, type ClientHttp2Session } from "node:http2";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { PEER_HEADER, PEER_NAME_HEADER, peerAnswerSchema, type PeerPush } from "../../contracts/src/index";
import { forgetDevice, renameDevice } from "./trust";
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { PeerTable, type PeerAsker } from "../../core/src/peer-road";
import { peerAskerOf, servePeerCall, servePeerPushes } from "../../core/src/peer-route";
import { openChannel } from "./channel";
import { dialTcp } from "./fake-core";
import { CLIENT_MARK, PROTOCOL_VERSION, REFUSAL_HEADER, sendsEnd } from "./mux";
import { stage, until } from "./rig";

/**
 * Delivery 4, THE FENCED ROUTE end to end through the real host (peer-route.ts behind the rig's core):
 * who asks is the host's stamp of the SESSION's key, read against the owning Computer's own trust
 * list; a forged `x-cadrega-peer` never crosses, a request without it is refused at the core; pushes
 * reach that peer's stream only; a window's door never forwards the road.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const OTHER = "Z".repeat(43);

async function world() {
  const { rig } = stage(cleanup);
  const table = new PeerTable({ jobsAccepted: async () => false });
  const askers: PeerAsker[] = [];
  table.register("peer.catalog", { schema: z.object({}).strict(), handle: async (_b, asker) => (askers.push(asker), { you: asker.name }) });
  const built = await rig({
    core: {
      handle: (req, res) => {
        const path = new URL(req.url!, "http://core").pathname;
        if (path !== "/peer" && path !== "/peer/pushes") return false;
        void (async () => {
          // As server.ts: the remote credential, then who asks from the stamp and this Computer's trust list.
          if (req.headers.authorization !== `Bearer ${remoteCredentialOf(built.core.file.token)}`) return void res.writeHead(403).end();
          const asker = peerAskerOf(req.headers);
          if (!asker) return void res.writeHead(403).end("not paired");
          if (path === "/peer") await servePeerCall(req, res, table, asker);
          else servePeerPushes(req, res, table, asker, 50);
        })();
        return true;
      },
    },
  });
  const open = async () => {
    const socket = await openChannel(await dialTcp(built.host.address.port), built.clientIdentity, built.host.fingerprint);
    const made: ClientHttp2Session = h2Connect("http://cadrega-core", { createConnection: () => socket });
    cleanup.push(() => made.destroy());
    return made;
  };
  const session = await open();
  /** A request on the peer's own session, as the link makes it. */
  const ask = (path: string, headers: Record<string, string> = {}, body?: string, on: ClientHttp2Session = session) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const stream = on.request({ ":method": body === undefined ? "GET" : "POST", ":path": path, [CLIENT_MARK]: String(PROTOCOL_VERSION), "content-type": "application/json", ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }), ...headers }, { endStream: body === undefined });
      if (body !== undefined) stream.end(body);
      let status = 0;
      let text = "";
      stream.once("response", (h) => (status = Number(h[":status"])));
      stream.on("data", (chunk: Buffer) => (text += chunk.toString()));
      // A trust change can close the HTTP/2 session before headers arrive. Node
      // can then emit end without error. No response is a transport failure.
      stream.once("end", () => {
        if (!status && !text) reject(new Error("Peer stream ended before its response"));
        else resolve({ status, text });
      });
      stream.once("error", reject);
    });
  return { ...built, table, askers, session, ask, open };
}
const call = JSON.stringify({ verb: "peer.catalog", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: {} });

it("who asks is the session's key and the name the owning Computer gave it: a forged x-cadrega-peer or name never crosses", async () => {
  const w = await world();
  const answer = await w.ask("/peer", { [PEER_HEADER]: OTHER, [PEER_NAME_HEADER]: "Impostore" }, call);
  expect(answer.status).toBe(200);
  expect(peerAnswerSchema.parse(JSON.parse(answer.text))).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(w.askers).toEqual([{ pin: w.clientIdentity.fingerprint, name: "Laptop" }]);
  const seen = w.core.seen.find((s) => s.path === "/peer")!;
  expect(seen.names).toContain(PEER_HEADER);
});

it("a request at the core without the host's stamp is refused before the table: the stamp cannot be dropped on the way", async () => {
  const w = await world();
  const direct = await new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: Number(new URL(w.core.url).port), method: "POST", path: "/peer", headers: { authorization: `Bearer ${remoteCredentialOf(w.core.file.token)}`, "content-type": "application/json" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.once("error", reject);
    req.end(call);
  });
  expect(direct).toBe(403);
  expect(w.askers).toEqual([]);
});

it("the strict table answers as data through the road; pushes reach that peer's stream only, with the heartbeat", async () => {
  const w = await world();
  const extra = JSON.parse((await w.ask("/peer", {}, JSON.stringify({ verb: "peer.catalog", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: { as: "x" } }))).text);
  expect(extra).toMatchObject({ ok: false, refusal: { code: "fields" } });
  expect(JSON.parse((await w.ask("/peer", {}, "{not json")).text)).toMatchObject({ ok: false, refusal: { code: "fields" } });
  const lines: PeerPush[] = [];
  const stream = w.session.request({ ":method": "GET", ":path": "/peer/pushes", [CLIENT_MARK]: String(PROTOCOL_VERSION) });
  cleanup.push(() => stream.close());
  let buffered = "";
  stream.on("data", (chunk: Buffer) => {
    buffered += chunk.toString();
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      lines.push(JSON.parse(buffered.slice(0, at)));
      buffered = buffered.slice(at + 1);
    }
  });
  await until(() => lines.some((l) => l.topic === "peer.heartbeat"), 3000);
  w.table.push(w.clientIdentity.fingerprint, "peer.job.state", { mine: true });
  w.table.push(OTHER, "peer.job.state", { someone: "else" });
  await until(() => lines.some((l) => l.topic === "peer.job.state"), 3000);
  expect(lines.filter((l) => l.topic === "peer.job.state").map((l) => l.body)).toEqual([{ mine: true }]);
});

it("a window's own door never forwards the road", async () => {
  const w = await world();
  const client = await w.start();
  const status = await new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: Number(new URL(client.origin).port), method: "POST", path: "/peer", headers: { authorization: `Bearer ${client.ready.token}`, "content-type": "application/json" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.once("error", reject);
    req.end(call);
  });
  expect(status).toBe(404);
  expect(w.askers).toEqual([]);
});

it("the stamp is read from the trust record of THAT stream: a rename is seen at once, a forgotten Computer stops at the host", async () => {
  const w = await world();
  await renameDevice(w.hostDir, w.clientIdentity.fingerprint, "Portatile");
  expect(JSON.parse((await w.ask("/peer", {}, call)).text)).toEqual({ ok: true, body: { you: "Portatile" } });
  await forgetDevice(w.hostDir, w.clientIdentity.fingerprint);
  const after = await w.ask("/peer", {}, call).catch(() => ({ status: -1, text: "" }));
  expect([403, -1]).toContain(after.status);
  await until(() => w.session.destroyed, 3000);
  expect(w.core.seen.filter((s) => s.path === "/peer")).toHaveLength(1);
  expect(w.askers.map((a) => a.name)).toEqual(["Portatile"]);
});

it("the road's session is pinned at the host: the link's session reaches /peer and nothing else, and no other session reaches /peer", async () => {
  const w = await world();
  // The link's session: /peer first, then /rpc and a tunnel are refused at the host.
  expect((await w.ask("/peer", {}, call)).status).toBe(200);
  expect((await w.ask("/rpc", {}, JSON.stringify({ method: "bootstrap" }))).status).toBe(403);
  expect(w.core.seen.some((s) => s.path === "/rpc")).toBe(false);
  // A window's session: /rpc first, then /peer refused.
  const window = await w.open();
  expect((await w.ask("/rpc", {}, JSON.stringify({ method: "bootstrap" }), window)).status).toBe(200);
  expect((await w.ask("/peer", {}, call, window)).status).toBe(403);
  expect(w.askers).toHaveLength(1);
});

/**
 * FOUND in delivery 4 (the conductor's question, pinned, not changed here): through the host a body
 * is whole only when its sender closes it with Connect's end trailer (mux.ts `receiveBody`). With a
 * length the core's own parser finishes it anyway; WITHOUT a length (chunked) and without the
 * trailer the core waits for the body's end, the asker has no answer, and the core sees the request
 * aborted only when the stream goes. The door (door.ts, every window and page body, chunked ones
 * included) and the broker always send the trailer; the link does since this test.
 */
it("FOUND chunked-body-without-end-trailer: a POST with no length reaches the core whole through the host only with the end trailer", async () => {
  const w = await world();
  const window = await w.open();
  const post = (trailer: boolean) => {
    const stream = window.request({ ":method": "POST", ":path": "/rpc", [CLIENT_MARK]: String(PROTOCOL_VERSION), "content-type": "application/json" }, { endStream: false, waitForTrailers: trailer });
    if (trailer) sendsEnd(stream);
    stream.on("error", () => {});
    let status = 0;
    stream.once("response", (h) => (status = Number(h[":status"])));
    stream.write('{"method":');
    stream.end(JSON.stringify(trailer ? "with" : "without") + "}");
    return { stream, status: () => status };
  };
  const whole = post(true);
  await until(() => whole.status() === 200, 3000);
  expect(w.core.seen.some((s) => s.path === "/rpc" && s.body === '{"method":"with"}')).toBe(true);
  const cut = post(false);
  await new Promise((r) => setTimeout(r, 1000));
  // Today: no answer, nothing taken by the core as a whole request.
  expect(cut.status()).toBe(0);
  expect(w.core.seen.some((s) => s.body.includes("without"))).toBe(false);
  cut.stream.close();
  await until(() => w.core.aborted.includes("/rpc"), 3000);
});

it("the host's refusal reason is its own: a core's answer carrying one reaches the asker without it", async () => {
  const { rig } = stage(cleanup);
  const built = await rig({
    core: {
      handle: (req, res) => {
        if (new URL(req.url!, "http://core").pathname !== "/peer") return false;
        res.writeHead(403, { [REFUSAL_HEADER]: "untrusted", "content-type": "application/json" }).end("{}");
        return true;
      },
    },
  });
  const socket = await openChannel(await dialTcp(built.host.address.port), built.clientIdentity, built.host.fingerprint);
  const session = h2Connect("http://cadrega-core", { createConnection: () => socket });
  cleanup.push(() => session.destroy());
  const headers = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const stream = session.request({ ":method": "POST", ":path": "/peer", [CLIENT_MARK]: String(PROTOCOL_VERSION), "content-type": "application/json", "content-length": String(Buffer.byteLength(call)) });
    stream.end(call);
    stream.once("response", (h) => (stream.resume(), resolve(h)));
    stream.once("error", reject);
  });
  expect(headers[":status"]).toBe(403);
  expect(headers[REFUSAL_HEADER]).toBeUndefined();
});
