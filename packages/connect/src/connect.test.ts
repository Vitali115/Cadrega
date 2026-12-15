import { EventEmitter, once } from "node:events";
import { unlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { connect as h2Connect, type ClientHttp2Session } from "node:http2";
import { connect as tcpConnect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { Transform } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openChannel } from "./channel";
import { coreChanged, refusal, startClient, StartFailure } from "./client";
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { CLIENT_MARK, keepAlive, PROTOCOL_VERSION } from "./mux";
import { call, dialTcp, PROBE, remember, SLOW } from "./fake-core";
import { down, hostOf, stage, until, within } from "./rig";
import { loopbackAddress, startHost, TRUST_SETTLE_MS } from "./host";
import { loadIdentity } from "./identity";
import { forgetDevice, trustDevice } from "./trust";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch, rig } = stage(cleanup);

describe("Connect, end to end", () => {
  it("starts like a core: a secret of its own for its pages (never a token of the core's), a loopback origin, a link of its own", async () => {
    const { core, start, host } = await rig();
    const client = await start();
    expect(client.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(client.origin).not.toBe(core.url);
    // The hello names the core's run, no credential (GPT-6.2 Astra's R1).
    expect(client.core).toEqual({ origin: core.url, build: "test", pid: process.pid, startedAt: core.file.startedAt });
    expect(client.ready.url).toBe(client.origin);
    expect(client.ready.token).toMatch(/^[0-9a-f]{64}$/);
    expect(client.ready.token).not.toBe(core.file.token);
    expect(client.ready.token).not.toBe(remoteCredentialOf(core.file.token));
    expect(client.ready.link.token).toMatch(/^[0-9a-f]{64}$/);
    // The name the person gave the Computer (none here), never the one its hello says of itself:
    // this Mac's dialogs name it to the person (Astra's fourth reading, FC1).
    expect(client.computer).toEqual({ name: "un altro Computer" });
    expect(client.computer.name).not.toBe(host.name);
    expect(core.seen).toEqual([]);
  });

  it("refuses a host with another key before any request reaches the core", async () => {
    const real = await rig();
    // A host with its own key, trusting the client, in front of the same core.
    const impostorDir = join(real.dir, "impostor");
    await loadIdentity(impostorDir, "Studio");
    await trustDevice(impostorDir, real.clientIdentity.fingerprint, "Laptop");
    const impostor = await startHost({ dataDir: real.dataDir, listen: "127.0.0.1:0", identityDir: impostorDir });
    cleanup.push(() => impostor.close());
    const started = Date.now();
    const attempt = startClient({ ...real.clientOptions, carrier: () => dialTcp(impostor.address.port) });
    await expect(attempt).rejects.toBeInstanceOf(StartFailure);
    await expect(attempt).rejects.toThrow(/not the one paired/);
    // A wrong key is final: no waiting out the start time.
    expect(Date.now() - started).toBeLessThan(5000);
    expect(real.core.seen).toEqual([]);
  });

  it("is refused by a host that does not trust it, before any request reaches the core", async () => {
    const { start, core } = await rig({ trusted: false, client: { startTimeout: 1200 } });
    await expect(start()).rejects.toThrow(/trust list/);
    expect(core.seen).toEqual([]);
  });

  it("is refused on its next connection once removed from the trust list", async () => {
    const { start, core, hostDir, clientIdentity, carriers } = await rig();
    const client = await start();
    expect((await call(client.origin, PROBE)).status).toBe(200);
    await forgetDevice(hostDir, clientIdentity.fingerprint);
    const lost = down(client);
    carriers[0]!.destroy();
    await lost;
    const refused = await call(client.origin, PROBE);
    expect(refused.status).toBe(502);
    expect(JSON.parse(refused.body).error).toMatch(/trust list/);
    expect(core.seen.map((s) => s.path)).toEqual([PROBE]);
  });

  it("forwards GET and POST with their bodies, with Host made the core's and only the listed headers", async () => {
    const { start, core } = await rig();
    const client = await start();
    const get = await call(client.origin, `${PROBE}?x=1`);
    expect(get.status).toBe(200);
    expect(JSON.parse(get.body)).toMatchObject({ method: "GET", path: `${PROBE}?x=1`, host: new URL(core.url).host, body: "" });
    // Only the headers sealAnswer keeps come through (boundary.test.ts): not the core's own others.
    expect(get.headers["x-fake"]).toBeUndefined();
    expect(get.headers["keep-alive"]).toBeUndefined();
    expect(get.headers["x-content-type-options"]).toBe("nosniff");
    const body = JSON.stringify({ method: "conversation.list", big: "x".repeat(200_000) });
    const post = await call(client.origin, "/rpc", { method: "POST", headers: { origin: client.origin, "content-type": "application/json" }, body });
    expect(post.status).toBe(200);
    const echoed = JSON.parse(post.body);
    expect(echoed).toMatchObject({ method: "POST", path: "/rpc", host: new URL(core.url).host });
    // Origin was checked here (the window's own) and does not cross (mux.ts FORWARDED_HEADERS).
    expect(echoed.origin).toBeUndefined();
    expect(echoed.body).toBe(body);
  });

  it("answers a bad Host or a foreign Origin with 403 itself; a null Origin passes only under /app-views/", async () => {
    const { start, core } = await rig();
    const client = await start();
    const badHost = await call(client.origin, "/rpc", { headers: { host: "evil.example:80" } });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.body).error).toBe("Invalid host");
    const otherPort = await call(client.origin, "/rpc", { headers: { host: new URL(core.url).host } });
    expect(otherPort.status).toBe(403);
    const foreign = await call(client.origin, "/rpc", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" });
    expect(foreign.status).toBe(403);
    expect(JSON.parse(foreign.body).error).toBe("Invalid origin");
    const nullRpc = await call(client.origin, "/rpc", { headers: { origin: "null" } });
    expect(nullRpc.status).toBe(403);
    expect(core.seen).toEqual([]);
    const view = await call(client.origin, "/app-views/00000000-0000-0000-0000-000000000000/index.js", { headers: { origin: "null" } });
    expect(view.status).toBe(200);
    expect(core.seen).toHaveLength(1);
    expect(core.seen[0]).toMatchObject({ path: "/app-views/00000000-0000-0000-0000-000000000000/index.js" });
    expect(core.seen[0]!.origin).toBeUndefined();
  });

  it("states the rule in one place", () => {
    const local = "http://127.0.0.1:4000";
    expect(refusal({ host: "127.0.0.1:4000" }, "/rpc", local)).toBeNull();
    expect(refusal({ host: "127.0.0.1:4000", origin: local }, "/rpc", local)).toBeNull();
    expect(refusal({ host: "localhost:4000" }, "/rpc", local)).toBe("Invalid host");
    expect(refusal({ host: "127.0.0.1:4000", origin: "null" }, "/app-views/00000000-0000-0000-0000-000000000000/x", local)).toBeNull();
    // Only an app's page, as the core's registry has it: not a path that merely starts like one.
    expect(refusal({ host: "127.0.0.1:4000", origin: "null" }, "/app-views/x", local)).toBe("Invalid origin");
    expect(refusal({ host: "127.0.0.1:4000", origin: "null" }, "/rpc", local)).toBe("Invalid origin");
    expect(refusal({ host: "127.0.0.1:4000", origin: "http://127.0.0.1:4001" }, "/rpc", local)).toBe("Invalid origin");
  });

  it("never sends a client's request to the host's own paths' neighbours in the core", async () => {
    const { start, core } = await rig();
    const client = await start();
    expect((await call(client.origin, "/.cadrega-connect/v1/other")).status).toBe(404);
    expect((await call(client.origin, "/.cadrega-connect/v1/hello", { method: "POST", body: "" })).status).toBe(404);
    expect(core.seen).toEqual([]);
  });

  it("streams events one by one", async () => {
    const { start } = await rig();
    const client = await start();
    const response = await fetch(`${client.origin}/events`, { headers: { authorization: `Bearer ${client.ready.token}` } });
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    const arrivals: Array<{ at: number; text: string }> = [];
    const decoder = new TextDecoder();
    while (arrivals.length < 4) {
      const { value } = await reader.read();
      arrivals.push({ at: Date.now(), text: decoder.decode(value) });
    }
    await reader.cancel();
    // Each event in a read of its own, about 50 ms apart: not held back and sent together.
    expect(arrivals.map((a) => a.text)).toEqual(["data: 0\n\n", "data: 1\n\n", "data: 2\n\n", "data: 3\n\n"]);
    expect(arrivals[3]!.at - arrivals[0]!.at).toBeGreaterThanOrEqual(100);
  });

  it("carries a WebSocket through, Host rewritten", async () => {
    const { start, core } = await rig();
    const client = await start();
    const socket = new WebSocket(`${client.origin.replace("http", "ws")}/events?token=${client.ready.token}&chat=c1`);
    await once(socket as unknown as EventTarget, "open");
    socket.send("hello from the laptop");
    const [message] = await once(socket as unknown as EventTarget, "message");
    expect((message as MessageEvent).data).toBe("hello from the laptop");
    socket.close();
    // The page's secret never crosses; the host's remote credential is the query's one token, the rest kept.
    expect(core.seen.at(-1)).toMatchObject({ method: "UPGRADE", path: `/events?chat=c1&token=${remoteCredentialOf(core.file.token)}`, host: new URL(core.url).host, authorization: undefined });
  });

  it("refuses a WebSocket with a foreign Origin itself", async () => {
    const { start, core } = await rig();
    const client = await start();
    const answer = await new Promise<string>((resolve, reject) => {
      const raw = tcpConnect(Number(new URL(client.origin).port), "127.0.0.1");
      let text = "";
      raw.on("data", (d: Buffer) => (text += d));
      raw.on("close", () => resolve(text));
      raw.on("error", reject);
      raw.write(
        `GET /events HTTP/1.1\r\nHost: ${hostOf(client)}\r\nOrigin: https://evil.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
      );
    });
    expect(answer).toMatch(/^HTTP\/1\.1 403/);
    expect(core.seen).toEqual([]);
  });

  it("after the carrier dies mid-stream: the stream ends, requests in flight get 502, the next request redials on the same port", async () => {
    const { start, carriers, core } = await rig();
    const client = await start();
    const origin = client.origin;
    const response = await fetch(`${client.origin}/events`, { headers: { authorization: `Bearer ${client.ready.token}` } });
    const reader = response.body!.getReader();
    await reader.read();
    const slow = call(client.origin, SLOW);
    // The slow request is at the core before the carrier goes.
    await until(() => core.seen.some((seen) => seen.path === SLOW));
    const lost = down(client);
    carriers[0]!.destroy();
    expect(await lost).toMatch(/lost/);
    await expect(
      (async () => {
        for (;;) if ((await reader.read()).done) return;
      })(),
    ).rejects.toThrow();
    expect((await slow).status).toBe(502);
    const again = await call(client.origin, PROBE);
    expect(again.status).toBe(200);
    expect(carriers).toHaveLength(2);
    expect(client.origin).toBe(origin);
  });

  it("never hands the core a body cut short as a whole one", async () => {
    const { start, core, carriers } = await rig();
    const client = await start();
    const upload = request(`${client.origin}/attachments`, { method: "POST", headers: { "content-type": "application/octet-stream", authorization: `Bearer ${client.ready.token}` } });
    upload.on("error", () => {});
    cleanup.push(() => upload.destroy());
    upload.write("the first part of a file");
    await until(() => core.started.includes("/attachments"));
    carriers[0]!.destroy();
    await until(() => core.aborted.includes("/attachments"));
    expect(core.seen.some((seen) => seen.path === "/attachments")).toBe(false);
  });

  it("cuts an upload the client stops in the middle, never hands it on as whole", async () => {
    const { start, core } = await rig();
    const client = await start();
    const upload = request(`${client.origin}/attachments`, { method: "POST", headers: { "content-type": "application/octet-stream", authorization: `Bearer ${client.ready.token}` } });
    upload.on("error", () => {});
    cleanup.push(() => upload.destroy());
    upload.write("the first part of a file");
    await until(() => core.started.includes("/attachments"));
    await client.close();
    await until(() => core.aborted.includes("/attachments"));
    expect(core.seen.some((seen) => seen.path === "/attachments")).toBe(false);
  });

  it("cuts an event stream when the host stops, never ends it as if it were whole", async () => {
    const { start, host } = await rig();
    const client = await start();
    const response = await fetch(`${client.origin}/events`, { headers: { authorization: `Bearer ${client.ready.token}` } });
    const reader = response.body!.getReader();
    await reader.read();
    await host.close();
    await expect(
      (async () => {
        for (;;) if ((await reader.read()).done) return;
      })(),
    ).rejects.toThrow();
  });

  it("answers a method its route does not take itself, and forwards a DELETE with a body", async () => {
    const { start, core } = await rig();
    const client = await start();
    // A method the route does not take (the core's registry) is answered here, never sent.
    const head = await call(client.origin, "/rpc", { method: "HEAD" });
    expect(head.status).toBe(405);
    expect(head.body).toBe("");
    // Chunked: a body Node would otherwise drop, ending a DELETE's stream with its headers.
    const remove = await call(client.origin, "/canvas/00000000-0000-0000-0000-000000000000/assets/x", { method: "DELETE", headers: { "content-type": "application/json", "transfer-encoding": "chunked" }, body: '{"id":1}' });
    expect(JSON.parse(remove.body)).toMatchObject({ method: "DELETE", body: '{"id":1}' });
    expect(core.seen.map((s) => s.method)).toEqual(["DELETE"]);
  });

  it("cuts a live session once its computer is removed from the trust list: by the watch of its folder, at once", async () => {
    // The PING interval far away, so that only the watch can cut; and the watch alive before the
    // removal (macOS may deliver nothing for a change made in the first moments of a watch): an
    // event of a file of the test's own seen by the host's watch.
    let events = 0;
    const { start, core, hostDir, clientIdentity, carriers } = await rig({ host: { ping: { every: 600_000, within: 10_000 } }, hostInternals: { watched: () => events++ } });
    const client = await start();
    expect((await call(client.origin, PROBE)).status).toBe(200);
    for (let i = 0; events === 0 && i < 50; i++) {
      await writeFile(join(hostDir, "watch-alive"), String(i));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(events).toBeGreaterThan(0);
    // Cut as the list changes, before any new request (security.test.ts has what else goes).
    const lost = down(client);
    await forgetDevice(hostDir, clientIdentity.fingerprint);
    await within(lost, 5_000, "the cut by the watch");
    const refused = await call(client.origin, PROBE);
    expect(refused.status).toBe(502);
    expect(JSON.parse(refused.body).error).toMatch(/trust list/);
    expect(carriers).toHaveLength(2);
    expect(core.seen.map((s) => s.path)).toEqual([PROBE]);
  });

  it("cuts a live session once its computer is removed from the trust list: by the PING interval, with no watch", async () => {
    const { start, hostDir, clientIdentity } = await rig({ host: { ping: { every: 300, within: 1_000 } }, hostInternals: { watchTrust: false } });
    const client = await start();
    expect((await call(client.origin, PROBE)).status).toBe(200);
    const lost = down(client);
    await forgetDevice(hostDir, clientIdentity.fingerprint);
    await within(lost, 3_000, "the cut by the interval");
    expect((await call(client.origin, PROBE)).status).toBe(502);
  });

  it("cuts a session whose computer is removed in the watch's first moments, when macOS delivers nothing: the list read again a second after", async () => {
    // No watch (as when macOS delivers no event) and the interval far away: only the second reading cuts.
    const began = Date.now();
    const { start, hostDir, clientIdentity } = await rig({ host: { ping: { every: 600_000, within: 10_000 } }, hostInternals: { watchTrust: false } });
    const client = await start();
    const lost = down(client);
    await forgetDevice(hostDir, clientIdentity.fingerprint);
    // Removed before the second reading (it comes TRUST_SETTLE_MS after the host's start).
    expect(Date.now() - began).toBeLessThan(TRUST_SETTLE_MS);
    await within(lost, 3_000, "the cut by the second reading");
    expect((await call(client.origin, PROBE)).status).toBe(502);
  });

  it("closes the core's side of a WebSocket that the page left half open", async () => {
    const { start, core } = await rig();
    const client = await start();
    const page = tcpConnect(Number(new URL(client.origin).port), "127.0.0.1");
    page.on("error", () => {});
    let answer = "";
    page.on("data", (d: Buffer) => (answer += d));
    page.write(
      `GET /events?token=${client.ready.token} HTTP/1.1\r\nHost: ${hostOf(client)}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
    );
    await until(() => answer.startsWith("HTTP/1.1 101"));
    expect(core.upgrades).toBe(1);
    // A FIN, then gone: the core's own server keeps its half open on a FIN alone.
    page.end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    page.destroy();
    await until(() => core.upgrades === 0);
  });

  it("ends with code 3 when the hello after a redial names another core", async () => {
    const { start, core, carriers } = await rig();
    const client = await start();
    await core.restart();
    const lost = down(client);
    carriers[0]!.destroy();
    await lost;
    expect((await call(client.origin, PROBE)).status).toBe(502);
    const ended = await client.ended;
    expect(ended.code).toBe(3);
    expect(ended.reason).toMatch(/restarted/);
  });

  it("does not let a session that met one core speak to the next: the host closes it, and the client ends", async () => {
    const { start, core } = await rig();
    const client = await start();
    expect((await call(client.origin, PROBE)).status).toBe(200);
    await core.restart();
    const lost = down(client);
    const answer = await call(client.origin, PROBE);
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body).error).toMatch(/restarted/);
    await lost;
    expect((await call(client.origin, PROBE)).status).toBe(502);
    expect((await client.ended).code).toBe(3);
    expect(core.seen.map((s) => s.path)).toEqual([PROBE]);
  });

  it("decides a changed core from pid, start time and origin", () => {
    const core = { origin: "http://127.0.0.1:1", build: "b", pid: 1, startedAt: 10 };
    expect(coreChanged(core, { ...core, build: "other build" })).toBeNull();
    expect(coreChanged(core, { ...core, pid: 2 })).toMatch(/restarted/);
    expect(coreChanged(core, { ...core, startedAt: 11 })).toMatch(/restarted/);
    expect(coreChanged(core, { ...core, origin: "http://127.0.0.1:2" })).toMatch(/restarted/);
  });

  it("gives up at start when the host's core is not running", async () => {
    const { start, dataDir } = await rig({ client: { startTimeout: 1000 } });
    await unlink(join(dataDir, "core.json"));
    await expect(start()).rejects.toThrow(/not running/);
  });

  it("gives up at start when no host answers", async () => {
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((resolve) => free.close(() => resolve()));
    const { clientOptions } = await rig();
    const started = Date.now();
    await expect(startClient({ ...clientOptions, carrier: () => dialTcp(port), startTimeout: 800 })).rejects.toBeInstanceOf(StartFailure);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("refuses a CONNECT to anything but the core", async () => {
    const { host, clientIdentity, core } = await rig();
    const socket = await openChannel(await dialTcp(host.address.port), clientIdentity, host.fingerprint);
    const session: ClientHttp2Session = h2Connect("http://cadrega-core", { createConnection: () => socket });
    cleanup.push(() => session.destroy());
    const status = (authority: string) =>
      new Promise<number>((resolve, reject) => {
        const stream = session.request({ ":method": "CONNECT", ":authority": authority, [CLIENT_MARK]: String(PROTOCOL_VERSION) });
        stream.once("response", (headers) => {
          resolve(Number(headers[":status"]));
          stream.close();
        });
        stream.once("error", reject);
      });
    expect(await status("example.com:443")).toBe(403);
    expect(await status(new URL(core.url).host)).toBe(403);
    expect(await status("core")).toBe(200);
  });

  it("never forwards a path HTTP/1.1 cannot carry, and goes on", async () => {
    const { host, clientIdentity, core } = await rig();
    const socket = await openChannel(await dialTcp(host.address.port), clientIdentity, host.fingerprint);
    const session: ClientHttp2Session = h2Connect("http://cadrega-core", { createConnection: () => socket });
    cleanup.push(() => session.destroy());
    const status = (path: string) =>
      new Promise<number | string>((resolve) => {
        const stream = session.request({ ":method": "POST", ":path": path, [CLIENT_MARK]: String(PROTOCOL_VERSION) }, { endStream: true });
        stream.once("response", (headers) => resolve(Number(headers[":status"])));
        stream.on("data", () => {});
        stream.once("error", (error: NodeJS.ErrnoException) => resolve(error.message));
      });
    // HTTP/2 itself resets these streams; the host's own 400 stands behind it.
    for (const path of ["/a path with spaces", "rpc", "/x\u0001"]) expect(await status(path)).toMatch(/PROTOCOL_ERROR/);
    expect(await status("/rpc")).toBe(200);
    expect(core.seen.map((s) => s.path)).toEqual(["/rpc"]);
  });

  it("listens only on loopback", async () => {
    expect(loopbackAddress("127.0.0.1:0")).toEqual({ host: "127.0.0.1", port: 0 });
    expect(loopbackAddress("[::1]:8443")).toEqual({ host: "::1", port: 8443 });
    for (const listen of ["0.0.0.0:0", "[::]:0", "192.168.1.20:0", "localhost:0", "127.0.0.2:0", "example.com:443", ":0", "127.0.0.1"])
      expect(() => loopbackAddress(listen), listen).toThrow();
    const dir = await scratch();
    await expect(startHost({ dataDir: dir, listen: "0.0.0.0:0", identityDir: dir })).rejects.toThrow(/only on 127\.0\.0\.1/);
  });

  it("a failed HTTP/2 PING does not clear the deadline for its acknowledgement", () => {
    vi.useFakeTimers();
    const session = Object.assign(new EventEmitter(), {
      ping: vi.fn((callback: (error: Error) => void) => callback(new Error("PING cancelled"))),
      destroy: vi.fn((_error: Error) => { session.emit("close"); }),
    });
    try {
      keepAlive(session as unknown as ClientHttp2Session, { every: 50, within: 150 });
      vi.advanceTimersByTime(199);
      expect(session.ping).toHaveBeenCalledTimes(1);
      expect(session.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(session.destroy).toHaveBeenCalledWith(new Error("The other computer stopped answering"));
    } finally {
      session.emit("close");
      vi.useRealTimers();
    }
  });

  it("declares a stalled carrier dead by the PING rule", async () => {
    const ping = { every: 50, within: 150 };
    // The host's own PING rule is slower here: the client's is the one under test.
    const { host, clientOptions } = await rig({ host: { ping: { every: 50, within: 3000 } } });
    // A relay between client and host that can stop passing bytes, without closing.
    let stalled = false;
    const relay = createServer((inbound) => {
      const outbound = tcpConnect(host.address.port, "127.0.0.1");
      const gate = () =>
        new Transform({
          transform(chunk, _encoding, done) {
            if (!stalled) this.push(chunk);
            done();
          },
        });
      inbound.pipe(gate()).pipe(outbound);
      outbound.pipe(gate()).pipe(inbound);
      inbound.on("error", () => {}).once("close", () => outbound.destroy());
      outbound.on("error", () => {}).once("close", () => inbound.destroy());
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => relay.close(() => resolve())));
    const client = remember(await startClient({ ...clientOptions, carrier: () => dialTcp((relay.address() as AddressInfo).port), ping }));
    cleanup.push(() => client.close());
    expect((await call(client.origin, PROBE)).status).toBe(200);
    const lost = down(client);
    const at = Date.now();
    stalled = true;
    expect(await lost).toMatch(/stopped answering/);
    expect(Date.now() - at).toBeLessThan(2000);
    stalled = false;
    expect((await call(client.origin, PROBE)).status).toBe(200);
  });
});
