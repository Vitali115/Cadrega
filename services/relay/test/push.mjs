// Offline integration smoke. Uses Wrangler's pinned Miniflare/workerd, real
// WebSocket, DO RPC, SQL and Web Crypto. No account, external requests or secrets.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const wrangler = createRequire(import.meta.url).resolve("wrangler");
const { Miniflare, Response, convertV4MiniflareOptions } = createRequire(wrangler)("miniflare");
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const config = JSON.parse(read("wrangler.json"));
const random = (length = 16) => randomBytes(length).toString("base64url");
const host = generateKeyPairSync("ed25519");
const key = host.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
const room = random(32);
const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });

// workerd has no jurisdiction support. Use reserved names even though all
// outbound requests are routed to the local handler below.
const script = read("deploy/worker.js")
  .replace("env.PLACES.jurisdiction(jurisdiction)", "env.PLACES")
  .replace('env.PUSH.jurisdiction("eu")', "env.PUSH")
  .replaceAll("push.apple.com", "mock.invalid");
assert(!script.includes("push.apple.com"));
let calls = 0, challenge;
const mf = new Miniflare({
  ...convertV4MiniflareOptions({
    modules: true, script, host: "127.0.0.1",
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    bindings: {
      JURISDICTION: "eu", PUSH_ENABLED: "1", APNS_TOPIC: "app.cadrega.test",
      APNS_PRIVATE_KEY: pem, APNS_KEY_ID: "K123456789", APNS_TEAM_ID: "T123456789",
    },
    durableObjects: { PLACES: { className: "Place", useSQLite: true }, PUSH: { className: "PushGateway", useSQLite: true } },
    outboundService: async request => {
      calls++;
      if (new URL(request.url).hostname !== "api.mock.invalid") return new Response(null, { status: 404 });
      if (calls === 1) challenge = (await request.json()).c.nonce;
      if (calls === 3) return new Response(null, { status: 307, headers: { location: "https://other.invalid/" } });
      return new Response(null, { status: 200 });
    },
  }),
  cf: false, telemetry: { enabled: false }, enableDevRegistry: false,
});

try {
  const { webSocket: ws } = await mf.dispatchFetch(`http://relay.invalid/v1/rooms/${room}/host`, { headers: { upgrade: "websocket" } });
  assert(ws);
  const queue = [];
  let wake;
  ws.addEventListener("message", event => {
    queue.push(JSON.parse(event.data));
    wake?.();
  });
  ws.accept();
  const next = async () => {
    if (!queue.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No response")), 4000);
      wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
    });
    return queue.shift();
  };
  const { nonce } = await next();
  const sig = sign(null, Buffer.from(`cadrega-relay-host\n${room}\n${nonce}`), host.privateKey).toString("base64url");
  ws.send(JSON.stringify({ t: "auth", key, sig }));
  assert.deepEqual(await next(), { t: "ready" });
  assert.deepEqual(await next(), { t: "push.cap", v: 1, envs: ["production"] });

  const base = { v: 1, env: "production", link: random(), revision: 1 };
  const tokenHex = randomBytes(32).toString("hex");
  const check = async (command, code) => {
    const id = random();
    ws.send(JSON.stringify({ ...base, id, ...command }));
    const result = await next();
    assert.equal(result.t, "push.result");
    assert.equal(result.id, id);
    assert.equal(result.code, code);
    assert(!("nonce" in result));
  };
  await check({ t: "push.begin", tokenHex }, "pending");
  await check({ t: "push.confirm", tokenHex, nonce: challenge }, "verified");
  const event = { t: "push.send", tokenHex, eid: random(), box: random(50), ttl: 300 };
  await check(event, "accepted");
  await check(event, "duplicate");
  await check({ ...event, eid: random() }, "configuration");
  await check({ t: "push.drop" }, "accepted");
  await check(event, "invalid-registration");
  assert.equal(calls, 3);
  ws.close();
  process.stdout.write("Local workerd push v1 passed (mock provider, redirect refused)\n");
} finally {
  await mf.dispose();
}
