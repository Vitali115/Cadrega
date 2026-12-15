import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { connect as h2Connect, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2";
import { connect as tcpConnect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { answerConnectProof, remoteCredentialOf } from "../../core/src/connect-proof";
import { openChannel } from "./channel";
import { startClient } from "./client";
import { CORE_FILE } from "./core-file";
import { call, dialTcp, PROBE } from "./fake-core";
import { startHost, type Host } from "./host";
import { CLIENT_MARK, PROTOCOL_VERSION } from "./mux";
import { canonicalFingerprint, IDENTITY_FILE, loadIdentity, readIdentity, type Identity } from "./identity";
import { down, hostOf, stage, until, within } from "./rig";
import { forgetDevice, readTrust, TRUST_FILE, trustDevice } from "./trust";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch, rig } = stage(cleanup);

/** An HTTP/2 session straight to a host, as a client's own code would open it. */
async function session(host: Host, identity: Identity) {
  const socket = await openChannel(await dialTcp(host.address.port), identity, host.fingerprint);
  const opened: ClientHttp2Session = h2Connect("http://cadrega-core", { createConnection: () => socket });
  opened.on("error", () => {});
  cleanup.push(() => opened.destroy());
  return opened;
}

/** Everything a stream receives until it closes. */
function collect(stream: ClientHttp2Stream) {
  return new Promise<{ status: number; body: string }>((resolve) => {
    let status = 0, body = "";
    stream.on("response", (headers) => (status = Number(headers[":status"])));
    stream.on("data", (chunk: Buffer) => (body += chunk));
    stream.on("error", () => {});
    // Its own side ends with the other's, as a client's does once the page has closed.
    stream.once("end", () => {
      if (!stream.writableEnded) stream.end();
    });
    stream.once("close", () => resolve({ status, body }));
  });
}

/** A CONNECT stream to the core, once the host accepted it. */
async function tunnel(opened: ClientHttp2Session) {
  const stream = opened.request({ ":method": "CONNECT", ":authority": "core", ...MARK });
  const [headers] = await once(stream, "response");
  expect(Number(headers[":status"])).toBe(200);
  return stream;
}

const UPGRADE = (target: string) =>
  `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;

/** What a client of this protocol says on every stream (mux.ts): a host refuses a stream without it, 426. */
const MARK = { [CLIENT_MARK]: String(PROTOCOL_VERSION) };

/** A pid no process has: one that just ended. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

describe("1. the hello and its token stay between client and host", () => {
  it("is answered 404 by the client itself, whatever the spelling, and the token never comes", async () => {
    const { start, core } = await rig();
    const client = await start();
    const token = core.file.token;
    for (const path of [
      "/.cadrega-connect/v1/hello",
      "/.cadrega-connect/v1/hello?x=1",
      "/./.cadrega-connect/v1/hello",
      "/%2e/.cadrega-connect/v1/hello",
      "/x/../.cadrega-connect/v1/hello",
      "/.cadrega-%63onnect/v1/hello",
      "/.CADREGA-CONNECT/v1/hello",
      "/.cadrega-connect",
    ]) {
      const answer = await call(client.origin, path);
      expect(answer.status, path).toBe(404);
      expect(answer.body, path).not.toContain(token);
    }
    const raw = tcpConnect(Number(new URL(client.origin).port), "127.0.0.1");
    let text = "";
    raw.on("data", (d: Buffer) => (text += d));
    raw.write(UPGRADE("/.cadrega-connect/v1/hello").replace("Host: 127.0.0.1", `Host: ${hostOf(client)}`));
    await once(raw, "close");
    expect(text).toMatch(/^HTTP\/1\.1 404/);
    expect(core.seen).toEqual([]);
  });

  it("is served by the host only to a request the forwarder never makes", async () => {
    const { host, clientIdentity, core } = await rig();
    const opened = await session(host, clientIdentity);
    const asForwarded = await collect(opened.request({ ":path": "/.cadrega-connect/v1/hello", ":authority": new URL(core.url).host, ...MARK }, { endStream: true }));
    expect(asForwarded.status).toBe(404);
    expect(asForwarded.body).not.toContain(core.file.token);
    const byDefault = await collect(opened.request({ ":path": "/.cadrega-connect/v1/hello", ...MARK }, { endStream: true }));
    expect(byDefault.status).toBe(404);
    // A client of the protocol before this one is refused before anything is read (GPT-6.2 Astra's R1).
    const old = await collect(opened.request({ ":path": "/.cadrega-connect/v1/hello", ":authority": "cadrega-connect" }, { endStream: true }));
    expect(old.status).toBe(426);
    const asked = await collect(opened.request({ ":path": "/.cadrega-connect/v1/hello", ":authority": "cadrega-connect", ...MARK }, { endStream: true }));
    expect(asked.status).toBe(200);
    // The hello names the core; it carries no credential of the core's, the remote one neither:
    // the host puts the remote credential on what it forwards itself (host.ts toCore).
    expect(JSON.parse(asked.body).core.token).toBeUndefined();
    expect(asked.body).not.toContain(core.file.token);
    expect(asked.body).not.toContain(remoteCredentialOf(core.file.token));
  });
});

describe("2. a computer removed from the trust list keeps nothing open", () => {
  it("loses its event stream, its WebSocket and its session as soon as the list changes", async () => {
    const { start, core, hostDir, clientIdentity } = await rig();
    const client = await start();
    const events = (await fetch(`${client.origin}/events`, { headers: { authorization: `Bearer ${client.ready.token}` } })).body!.getReader();
    await events.read();
    const socket = new WebSocket(`${client.origin.replace("http", "ws")}/events?token=${client.ready.token}`);
    await once(socket as unknown as EventTarget, "open");
    expect(core.upgrades).toBe(1);
    const closed = once(socket as unknown as EventTarget, "close");
    const lost = down(client);
    await forgetDevice(hostDir, clientIdentity.fingerprint);
    await within(lost, 3000, "the session's end");
    await within(closed, 3000, "the WebSocket's close");
    await expect(
      within(
        (async () => {
          for (;;) if ((await events.read()).done) return;
        })(),
        3000,
        "the event stream's end",
      ),
    ).rejects.toThrow();
    await until(() => core.upgrades === 0, 3000);
  });

  it("carries through a tunnel one WebSocket upgrade, not requests", async () => {
    const { host, clientIdentity, core } = await rig();
    const opened = await session(host, clientIdentity);
    const stream = await tunnel(opened);
    const answer = collect(stream);
    stream.end(`POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`);
    expect((await answer).body).toMatch(/^HTTP\/1\.1 400/);
    expect(core.seen).toEqual([]);
  });

  it("closes a tunnel whose upgrade the core refused, and passes nothing that came after it", async () => {
    const { host, clientIdentity, dataDir } = await rig();
    // A core that refuses the upgrade and keeps the connection, ready for more.
    const token = "the token";
    const received: string[] = [];
    const raw = createServer((socket) => {
      let data = "";
      let index = -1;
      socket.on("error", () => {});
      socket.on("data", (chunk: Buffer) => {
        data += chunk;
        if (data.startsWith("GET /connect-proof")) {
          if (!data.includes("\r\n\r\n")) return;
          const answer = answerConnectProof("GET", new URL(data.split(" ")[1]!, "http://127.0.0.1"), token, realpathSync(dataDir), process.pid, remoteCredentialOf(token));
          const body = JSON.stringify(answer.body);
          return void socket.end(`HTTP/1.1 ${answer.status} OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
        }
        if (index < 0) {
          index = received.push("") - 1;
          socket.write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        }
        received[index] = data;
      });
    });
    await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => raw.close(() => resolve())));
    await writeFile(
      join(dataDir, CORE_FILE),
      JSON.stringify({ pid: process.pid, url: `http://127.0.0.1:${(raw.address() as AddressInfo).port}`, token, link: null, build: "raw", startedAt: 1 }),
    );
    const opened = await session(host, clientIdentity);
    const stream = await tunnel(opened);
    const answer = collect(stream);
    stream.write(UPGRADE("/events?token=bad") + `POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\n{}`);
    // The core's refusal is not passed as it was written: the host answers the window only a 101
    // it rebuilt itself (tunnel.ts upgradeAnswer), or a 502 of its own.
    expect((await within(answer, 3000, "the tunnel's close")).body).toMatch(/^HTTP\/1\.1 502/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(1);
    // The window's token is not what reaches the core: the host's own request, with the remote credential.
    expect(received[0]).toMatch(new RegExp(`^GET /events\\?token=${remoteCredentialOf(token)} HTTP/1\\.1\r\n`));
    expect(received[0]).not.toContain("bad");
    expect(received[0]).not.toContain("POST");
  });
});

describe("3. a stale core.json is not trusted", () => {
  it("forwards nothing to a core that cannot prove it holds the token", async () => {
    const { start, core } = await rig({ core: { proofToken: "a token that is not the one in core.json" }, client: { startTimeout: 1000 } });
    await expect(start()).rejects.toThrow(/prove/);
    expect(core.proofs).toBeGreaterThan(0);
    expect(core.seen).toEqual([]);
  });

  it("forwards nothing for a core.json whose process is gone", async () => {
    const { start, core } = await rig({ core: { pid: deadPid() }, client: { startTimeout: 1000 } });
    await expect(start()).rejects.toThrow(/not running/);
    expect(core.seen).toEqual([]);
  });

  it("stops forwarding once the core's process has gone, though core.json still names it", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    cleanup.push(() => child.kill("SIGKILL"));
    const { start, core } = await rig({ core: { pid: child.pid } });
    const client = await start();
    expect((await call(client.origin, PROBE)).status).toBe(200);
    child.kill("SIGKILL");
    await once(child, "exit");
    const answer = await call(client.origin, PROBE);
    expect(answer.status).toBe(503);
    expect(core.seen.map((s) => s.path)).toEqual([PROBE]);
  });
});

describe("4. files others can change are refused, as ssh does", () => {
  it("refuses an identity file or folder others can read", async () => {
    const dir = join(await scratch(), "id");
    await loadIdentity(dir);
    await chmod(join(dir, IDENTITY_FILE), 0o640);
    await expect(readIdentity(dir)).rejects.toThrow(/permissions/);
    await expect(loadIdentity(dir)).rejects.toThrow(/permissions/);
    await chmod(join(dir, IDENTITY_FILE), 0o600);
    await chmod(dir, 0o750);
    await expect(readIdentity(dir)).rejects.toThrow(/permissions/);
    await chmod(dir, 0o700);
    await expect(readIdentity(dir)).resolves.toBeTruthy();
  });

  it("refuses a trust list others can write, and the host then lets no one in", async () => {
    const { start, hostDir } = await rig({ client: { startTimeout: 800 } });
    await chmod(join(hostDir, TRUST_FILE), 0o620);
    await expect(readTrust(hostDir)).rejects.toThrow(/permissions/);
    await expect(start()).rejects.toThrow();
    await chmod(join(hostDir, TRUST_FILE), 0o640);
    await expect(readTrust(hostDir)).resolves.toHaveLength(1);
  });
});

describe("5. the trust list is changed by one writer at a time", () => {
  it("keeps every computer added at once", async () => {
    const dir = await scratch();
    const prints = Array.from({ length: 20 }, (_, i) => Buffer.alloc(32, i + 1).toString("base64url"));
    await Promise.all(prints.map((print, i) => trustDevice(dir, print, `computer ${i}`)));
    expect((await readTrust(dir)).map((d) => d.fingerprint).sort()).toEqual([...prints].sort());
  });

  it("never re-trusts a computer removed while another is added", async () => {
    const dir = await scratch();
    const a = Buffer.alloc(32, 1).toString("base64url"), b = Buffer.alloc(32, 2).toString("base64url");
    await trustDevice(dir, a, "A");
    await Promise.all([forgetDevice(dir, a), trustDevice(dir, b, "B")]);
    expect((await readTrust(dir)).map((d) => d.name)).toEqual(["B"]);
  });

  it("is not held by a writer that died mid-change: the system lets go of its lock", async () => {
    const dir = await scratch();
    await trustDevice(dir, Buffer.alloc(32, 6).toString("base64url"), "before");
    const code = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(join(dir, TRUST_FILE))}); db.exec("BEGIN IMMEDIATE"); db.exec("DELETE FROM devices"); process.stdout.write("holding\\n"); setInterval(() => {}, 1000);`;
    const writer = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => writer.stdout!.once("data", () => resolve()));
    writer.kill("SIGKILL");
    await once(writer, "exit");
    await within(trustDevice(dir, Buffer.alloc(32, 7).toString("base64url"), "after a crash"), 3000, "the change");
    // Its half-done change never happened.
    expect((await readTrust(dir)).map((d) => d.name)).toEqual(["before", "after a crash"]);
  });
});

describe("6. a fingerprint has one spelling", () => {
  // 32 bytes are 256 bits: the 43rd character carries 4 of them, and 2 that are ignored.
  const respell = (print: string) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    return print.slice(0, 42) + alphabet[alphabet.indexOf(print[42]!) ^ 1];
  };

  it("removes and adds a computer whatever the spelling it is given in", async () => {
    const dir = await scratch();
    const print = Buffer.alloc(32, 9).toString("base64url");
    const other = respell(print);
    expect(other).not.toBe(print);
    expect(Buffer.from(other, "base64url")).toEqual(Buffer.from(print, "base64url"));
    expect(canonicalFingerprint(other)).toBe(print);
    await trustDevice(dir, print, "One");
    await trustDevice(dir, other, "The same");
    expect((await readTrust(dir)).map((d) => [d.fingerprint, d.name])).toEqual([[print, "The same"]]);
    expect(await forgetDevice(dir, other)).toBe(true);
    expect(await readTrust(dir)).toEqual([]);
  });

  it("refuses what is not 32 bytes", () => {
    expect(canonicalFingerprint(Buffer.alloc(31).toString("base64url"))).toBeUndefined();
    expect(canonicalFingerprint(Buffer.alloc(33).toString("base64url"))).toBeUndefined();
    expect(canonicalFingerprint("!".repeat(43))).toBeUndefined();
    expect(canonicalFingerprint(undefined)).toBeUndefined();
  });
});

describe("7. peers that never authenticate take little", () => {
  it("closes at once a carrier past the handshakes it lets wait", async () => {
    const { host } = await rig();
    const silent: Socket[] = [];
    for (let i = 0; i < 16; i++) silent.push(await dialTcp(host.address.port));
    cleanup.push(() => silent.forEach((s) => s.destroy()));
    const extra = await dialTcp(host.address.port);
    extra.on("error", () => {});
    await within(once(extra, "close"), 1500, "the extra carrier's close");
  });

  it("says a kind of refusal once in ten seconds", async () => {
    const lines: string[] = [];
    const { host } = await rig({ host: { log: (line) => lines.push(line) } });
    const dir = await scratch();
    for (let i = 0; i < 5; i++) {
      const stranger = await loadIdentity(join(dir, `s${i}`), `Stranger ${i}`);
      const socket = await openChannel(await dialTcp(host.address.port), stranger, host.fingerprint);
      await once(socket, "close");
    }
    expect(lines.filter((line) => line.includes("not in the trust list"))).toHaveLength(1);
  });

  it("states how many streams a session may open", async () => {
    const { host, clientIdentity } = await rig();
    const opened = await session(host, clientIdentity);
    const [settings] = await once(opened, "remoteSettings");
    expect(settings.maxConcurrentStreams).toBe(256);
  });
});

describe("8. a redial that meets another key", () => {
  it("ends the client with code 4 and says why", async () => {
    let port = 0;
    const { host, start, clientIdentity, dir, dataDir } = await rig({ client: { carrier: () => dialTcp(port) } });
    port = host.address.port;
    const client = await start();
    const impostorDir = join(dir, "impostor");
    await mkdir(impostorDir);
    await loadIdentity(impostorDir, "Studio");
    await trustDevice(impostorDir, clientIdentity.fingerprint, "Laptop");
    const impostor = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: impostorDir });
    cleanup.push(() => impostor.close());
    port = impostor.address.port;
    const lost = down(client);
    await host.close();
    await lost;
    expect((await call(client.origin, PROBE)).status).toBe(502);
    const ended = await within(client.ended, 3000, "the client's end");
    expect(ended.code).toBe(4);
    expect(ended.reason).toMatch(/the Computer's key is not the one paired/);
  });

  it("says the same, with code 4, when the key is wrong from the start", async () => {
    const { clientOptions, dir } = await rig();
    const other = await loadIdentity(join(dir, "other"));
    const attempt = startClient({ ...clientOptions, hostFingerprint: other.fingerprint });
    await expect(attempt).rejects.toMatchObject({ code: 4, message: expect.stringMatching(/the Computer's key is not the one paired/) });
  });
});
