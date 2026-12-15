import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer, connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Duplex } from "node:stream";
import WebSocket from "ws";
import { startNodeRelay } from "../../../services/relay/src/node";
import { fingerprintOf } from "../../../packages/connect/src/identity";
import { startHost } from "../../../packages/connect/src/host";
import { fakeCore, PROBE } from "../../../packages/connect/src/fake-core";
import { offerPairing, wordsOf } from "../../../packages/connect/src/pairing";
import { hostRoom } from "../../../packages/connect/src/room-rig";
import { seatOf } from "../../../packages/connect/src/room";
import {
  allowScreen,
  forgetDevice,
  readTrust,
} from "../../../packages/connect/src/trust";
import { remoteCredentialOf } from "../../../packages/core/src/connect-proof";

const emit = (value: unknown) => console.log(JSON.stringify(value));
const deadline = setTimeout(() => process.exit(3), 45000);
if (process.argv[2] === "--vectors") {
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.alloc(32, 7),
    ]),
    type: "pkcs8",
    format: "der",
  });
  emit({
    fingerprint: fingerprintOf(createPublicKey(key)),
    words: wordsOf(
      Buffer.alloc(32, 1),
      Buffer.alloc(32, 2),
      Buffer.alloc(32, 3),
    ),
  });
} else {
  const dir = process.argv[2];
  const hostDir = join(dir, "host"),
    dataDir = join(dir, "core");
  await mkdir(dataDir);
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  const core = await fakeCore(dataDir, {
    handle: (req, res) => {
      // The dictation routes: what reaches the core, echoed (path, type, bytes).
      if (req.url?.startsWith("/voice/")) {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ result: { path: req.url, type: req.headers["content-type"] ?? null, body: Buffer.concat(chunks).toString("base64") } }));
        });
        return true;
      }
      if (req.url !== "/attachments") return false;
      res.writeHead(200, { "content-type": req.headers["content-type"]! });
      req.pipe(res);
      return true;
    },
  });
  const screen = createServer((socket) => {
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  screen.listen(0, "127.0.0.1");
  await once(screen, "listening");
  const host = await startHost(
    { dataDir, identityDir: hostDir, listen: "127.0.0.1:0", name: "Fixture" },
    {
      screen: {
        open: async (_signal, created) => {
          const address = screen.address();
          assert.ok(address && typeof address === "object");
          const socket = connect(address.port, "127.0.0.1");
          created?.(socket);
          await once(socket, "connect");
          return { ok: true, socket, first: Buffer.from("RFB 003.008\n") };
        },
      },
    },
  );
  const carriers = new Set<Duplex>();
  const room = await hostRoom(hostDir, relay.url, {
    accept: (carrier) => {
      carriers.add(carrier);
      carrier.once("close", () => carriers.delete(carrier));
      host.accept(carrier);
    },
    admits: async (seat, room) =>
      (await readTrust(hostDir)).some(
        (d) => seatOf(room, d.fingerprint) === seat,
      ),
  });
  await room.ready;
  const offer = await offerPairing({
    room: room.room,
    identityDir: hostDir,
    name: "Fixture",
    onCode: (code) => emit({ code, relay: relay.url, pin: host.fingerprint }),
    confirm: async (words) => {
      emit({ words });
      return true;
    },
  });
  assert.equal(offer.kept, true);
  await allowScreen(hostDir, offer.fingerprint, true);
  const commands = createInterface({ input: process.stdin });
  emit({
    ready: true,
    port: host.address.port,
    core: core.url,
    token: core.file.token,
  });
  for await (const line of commands) {
    const command = JSON.parse(line);
    if (command.quit) break;
    if (command.cut || command.revoke) {
      if (command.revoke) await forgetDevice(hostDir, offer.fingerprint);
      for (const carrier of carriers) carrier.destroy();
      emit({ done: true });
      continue;
    }
    const { local_base_url: base, local_token: token } = command.status;
    const headers = { authorization: "Bearer " + token };
    assert.equal((await fetch(base + PROBE)).status, 401);
    assert.equal(
      (
        await fetch(base + PROBE, {
          headers: { ...headers, origin: "https://example.com" },
        })
      ).status,
      403,
    );
    const get = await fetch(base + PROBE + "?local_token=" + token + "&x=1");
    assert.equal(get.status, 200);
    assert.equal((await get.json()).path, PROBE + "?x=1");
    const document = await fetch(base + PROBE + "?local_token=" + token, {
      headers: { accept: "text/html" },
      redirect: "manual",
    });
    assert.equal(document.status, 303);
    const location = new URL(document.headers.get("location")!);
    assert.ok(!location.href.includes(token));
    assert.equal((await fetch(location)).status, 200);
    location.pathname = "/rpc";
    assert.equal((await fetch(location)).status, 401);
    const binary = Buffer.alloc(270001);
    for (let i = 0; i < binary.length; i++) binary[i] = i % 256;
    const upload = await fetch(base + "/attachments", {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "multipart/form-data; boundary=fixture",
      },
      body: binary,
    });
    assert.equal(upload.status, 200);
    assert.deepEqual(Buffer.from(await upload.arrayBuffer()), binary);
    // A dictation: the raw WAV and its query cross intact, the folder's «+», «&» and spaces too.
    const wav = Buffer.concat([Buffer.from("RIFF"), binary.subarray(0, 64000)]);
    const folder = "/Users/me/a b+c&d";
    const voice = await fetch(
      base + "/voice/transcribe?cwd=" + encodeURIComponent(folder) + "&accountId=" + encodeURIComponent("codex:work"),
      { method: "POST", headers: { ...headers, "content-type": "audio/wav" }, body: wav },
    );
    assert.equal(voice.status, 200);
    const heard = (await voice.json()).result;
    const query = new URLSearchParams(heard.path.slice(heard.path.indexOf("?") + 1));
    assert.equal(heard.path.split("?")[0], "/voice/transcribe");
    assert.equal(query.get("cwd"), folder);
    assert.equal(query.get("accountId"), "codex:work");
    assert.equal(heard.type, "audio/wav");
    assert.deepEqual(Buffer.from(heard.body, "base64"), wav);
    const prepare = await fetch(base + "/voice/clean", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ prepare: true }),
    });
    assert.equal(prepare.status, 200);
    const cleaned = (await prepare.json()).result;
    assert.equal(cleaned.path, "/voice/clean");
    assert.deepEqual(JSON.parse(Buffer.from(cleaned.body, "base64").toString()), { prepare: true });
    const body = "a".repeat(220000);
    const post = await fetch(base + "/rpc", { method: "POST", headers, body });
    assert.equal(post.status, 200);
    assert.equal((await post.json()).body, body);
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/events?local_token=" + token + "&chat=a",
    );
    await once(ws, "open");
    const back = once(ws, "message");
    ws.send("event round trip");
    assert.equal((await back)[0].toString(), "event round trip");
    ws.close();
    const seen = core.seen.at(-1)!;
    assert.equal(
      seen.path,
      "/events?chat=a&token=" +
        (command.direct
          ? core.file.token
          : remoteCredentialOf(core.file.token)),
    );
    emit({ passed: true });
  }
  await room.close();
  await host.close();
  await core.close();
  await relay.close();
  screen.close();
}
clearTimeout(deadline);
