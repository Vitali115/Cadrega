import { generateKeyPairSync, verify } from "node:crypto";
import { expect, it, vi } from "vitest";
import { payload, sendApns, signJWT, type Credential, type Delivery, type Transport } from "./apns";
import { randomId } from "./protocol";

const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const key: Credential = {
  env: "production", topic: "app.cadrega.test", kid: "K123456789", team: "T123456789",
  pem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const now = () => 1800000000678;
const link = randomId(16), eid = randomId(16), box = randomId(300), nonce = randomId(16);
const delivery: Delivery = { alert: { link, eid, box }, tokenHex: "00" + "ab".repeat(31), id: crypto.randomUUID(), expiresMs: now() + 300000 };
const run = (transport: Transport) => sendApns(key, "secret-jwt", delivery, now, transport);

it("produces verifiable ES256 JWS, with seconds iat, raw signature and no padding", async () => {
  const jwt = await signJWT(key, now());
  expect(jwt).toMatch(/^[\w-]+\.[\w-]+\.[\w-]{86}$/);
  const [header, claims, signature] = jwt.split(".");
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "ES256", kid: key.kid });
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({ iss: key.team, iat: 1800000000 });
  const raw = Buffer.from(signature, "base64url");
  expect(raw).toHaveLength(64);
  expect(verify("sha256", Buffer.from(header + "." + claims), { key: pair.publicKey, dsaEncoding: "ieee-p1363" }, raw)).toBe(true);
  await expect(signJWT({ ...key, pem: "malformed confidential key" }, now())).rejects.toThrow(/^APNs signing failed$/);
  const spy = vi.spyOn(crypto.subtle, "sign").mockResolvedValueOnce(new ArrayBuffer(70));
  try { await expect(signJWT(key, now())).rejects.toThrow(/^APNs signing failed$/); } finally { spy.mockRestore(); }
});

it("constructs just the two fixed payloads and counts final Unicode bytes, including punctuation", () => {
  const extra = { ...delivery.alert, title: "never", sound: "never" };
  expect(JSON.parse(payload(extra)!)).toEqual({
    aps: { alert: { title: "Cadrega", body: "C’è un aggiornamento. Tocca per aprire." }, category: "CADREGA_OPEN_V1", sound: "default" },
    c: { v: 1, link, eid, box },
  });
  expect(JSON.parse(payload({ link, nonce })!)).toEqual({
    aps: { alert: { title: "Cadrega", body: "Verifica notifiche." }, category: "CADREGA_VERIFY_V1" },
    c: { v: 1, verify: true, link, nonce },
  });
  const full = { link, eid, box: randomId(2907) };
  expect(Buffer.byteLength(payload(full)!)).toBe(4096);
  expect(payload({ ...full, box: full.box + "a" })).toBeUndefined();
  expect(Buffer.byteLength(payload({ ...full, box: "è".repeat(1938) })!)).toBe(4096);
  expect(payload({ ...full, box: "è".repeat(1938) + "x" })).toBeUndefined();
});

it.each(["production", "development"] as const)("posts only to the %s host with exact headers and rejects redirects", async env => {
  const proof = env === "development";
  const request = proof ? { ...delivery, expiresMs: 0, alert: { link, nonce } } : delivery;
  const transport = vi.fn<Transport>(async () => new Response(null, { status: 200 }));
  expect(await sendApns({ ...key, env }, "jwt", request, now, transport)).toEqual({ code: "accepted" });
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    "https://api." + (proof ? "sandbox." : "") + "push.apple.com/3/device/" + request.tokenHex,
    { method: "POST", redirect: "error", signal: expect.any(AbortSignal), body: payload(request.alert), headers: {
      authorization: "bearer jwt", "apns-topic": key.topic, "apns-push-type": "alert", "apns-priority": "10",
      "apns-id": request.id, "apns-collapse-id": proof ? "verify-" + link : eid,
      "apns-expiration": proof ? "0" : "1800000300", "content-type": "application/json",
    } },
  );
});

it("never transports a malformed destination, oversized or expired request", async () => {
  const transport = vi.fn<Transport>();
  for (const override of [{ tokenHex: delivery.tokenHex + "?x" }, { expiresMs: now() }, { alert: { link, eid, box: "a".repeat(4000) } },
    { alert: { link, box, eid: "a".repeat(65) } }])
    await sendApns(key, "jwt", { ...delivery, ...override }, now, transport);
  await sendApns({ ...key, topic: "evil\nheader" }, "jwt", delivery, now, transport);
  expect(transport).not.toHaveBeenCalled();
});

it.each([
  [400, "BadDeviceToken", "invalid-registration"], [400, "DeviceTokenNotForTopic", "invalid-registration"],
  [400, "BadTopic", "configuration"], [403, "InvalidProviderToken", "configuration"], [403, "Forbidden", "configuration"],
  [403, "ExpiredProviderToken", "expired"], [413, "PayloadTooLarge", "configuration"], [410, "Unregistered", "temporary"],
  [500, "InternalServerError", "temporary"], [503, "Shutdown", "temporary"], [302, "redirect", "configuration"],
] as const)("maps %i %s to a closed code", async (status, reason, code) => {
  expect(await run(async () => Response.json({ reason }, { status }))).toEqual({ code });
});

it("preserves Apple milliseconds, delay seconds, HTTP dates and the scope of 429", async () => {
  expect(await run(async () => Response.json({ reason: "Unregistered", timestamp: now() }, { status: 410 })))
    .toEqual({ code: "invalid-registration", timestamp: now() });
  const limited = (reason: string, value: string) => run(async () => Response.json({ reason }, { status: 429, headers: { "Retry-After": value } }));
  expect(await limited("TooManyRequests", "90")).toEqual({ code: "throttled", provider: false, retryAfterMs: 90000 });
  expect(await limited("TooManyProviderTokenUpdates", new Date(now() + 3600000).toUTCString()))
    .toEqual({ code: "throttled", provider: true, retryAfterMs: 3600000 - 678 });
});

it("redacts thrown request details and aborts a stalled provider", async () => {
  expect(await run(async url => { throw new Error(url + " secret-jwt"); })).toEqual({ code: "temporary" });
  vi.useFakeTimers();
  try {
    const result = run((url, init) => new Promise((_resolve, reject) =>
      init.signal!.addEventListener("abort", () => reject(new Error(url)))));
    await vi.advanceTimersByTimeAsync(4000);
    expect(await result).toEqual({ code: "temporary" });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("workerd fallback probes without token, uses manual and rejects every 3xx before reading the body", async () => {
  const probe = vi.fn();
  vi.stubGlobal("Request", class {
    constructor(...args: unknown[]) {
      probe(...args);
      throw new TypeError("Unsupported redirect mode");
    }
  });
  const json = vi.fn();
  try {
    for (let status = 300; status < 400; status++) {
      const transport = vi.fn<Transport>(async () => ({ status, json } as unknown as Response));
      expect(await run(transport)).toEqual({ code: "configuration" });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(transport.mock.calls[0][1].redirect).toBe("manual");
    }
    expect(probe).toHaveBeenCalledWith("https://api.push.apple.com", { redirect: "error" });
    expect(json).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("bounds the wait even if a transport ignores its abort signal", async () => {
  vi.useFakeTimers();
  try {
    const transport = vi.fn<Transport>(() => new Promise(() => {}));
    const outcome = run(transport);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await outcome).toEqual({ code: "temporary" });
    expect(transport.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
