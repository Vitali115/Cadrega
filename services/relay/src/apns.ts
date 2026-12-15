import { base64url } from "./protocol";
import { isToken, type PushEnv } from "./push-protocol";

export type Credential = { env: PushEnv; topic: string; pem: string; kid: string; team: string };
export type Alert = { link: string; nonce: string } | { link: string; eid: string; box: string };

export type AppleOutcome =
  | { code: "accepted" | "temporary" | "configuration" | "expired" }
  | { code: "invalid-registration"; timestamp?: number }
  | { code: "throttled"; provider: boolean; retryAfterMs: number };

const utf8 = new TextEncoder();
const encode = (part: object) => base64url(utf8.encode(JSON.stringify(part)));
export const isTopic = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 255 && /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(value);
export const configured = ({ env, topic, pem, kid, team }: Credential) =>
  (env === "development" || env === "production") && isTopic(topic) && /^[A-Z0-9]{10}$/.test(kid) && /^[A-Z0-9]{10}$/.test(team)
  && /^\s*-----BEGIN PRIVATE KEY-----[\s\w+/=]+-----END PRIVATE KEY-----\s*$/.test(pem);

export async function signJWT(credential: Credential, nowMs: number): Promise<string> {
  try {
    if (!configured(credential)) throw new Error();
    const { kid, pem, team } = credential;
    const raw = atob(pem.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, ""));
    const der = Uint8Array.from(raw, c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const data = encode({ alg: "ES256", kid }) + "." + encode({ iss: team, iat: Math.floor(nowMs / 1000) });
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(data));
    if (signature.byteLength !== 64) throw new Error();
    return data + "." + base64url(new Uint8Array(signature));
  } catch {
    throw new Error("APNs signing failed");
  }
}

export function payload(alert: Alert): string | undefined {
  const { link } = alert;
  const body = JSON.stringify("nonce" in alert ? {
    aps: { alert: { title: "Cadrega", body: "Verifica notifiche." }, category: "CADREGA_VERIFY_V1" },
    c: { v: 1, verify: true, link, nonce: alert.nonce },
  } : {
    aps: { alert: { title: "Cadrega", body: "C’è un aggiornamento. Tocca per aprire." }, category: "CADREGA_OPEN_V1", sound: "default" },
    c: { v: 1, link, eid: alert.eid, box: alert.box },
  });
  return utf8.encode(body).byteLength <= 4096 ? body : undefined;
}

function delay(header: string | null, now: number, provider: boolean) {
  const parsed = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? "") - now;
  const floor = provider ? 20 * 60_000 : 1000;
  // Never shorten Retry-After. A missing hint uses a small jittered backoff.
  const wait = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 30_000 + Math.floor(Math.random() * 5000);
  return Math.max(floor, wait);
}

async function classify(response: Response, now: () => number): Promise<AppleOutcome> {
  const { status } = response;
  if (status === 200) return { code: "accepted" };
  if (status >= 300 && status < 400) return { code: "configuration" };
  if (status >= 500) return { code: "temporary" };
  const error = await response.json().catch(() => undefined) as { reason?: unknown; timestamp?: unknown } | undefined;
  const reason = error?.reason;
  if (status === 410 && reason === "Unregistered") {
    const timestamp = error?.timestamp;
    return typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp >= 0
      ? { code: "invalid-registration", timestamp } : { code: "temporary" };
  }
  if (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic")) return { code: "invalid-registration" };
  if (status === 403 && reason === "ExpiredProviderToken") return { code: "expired" };
  if (status === 429) {
    const provider = reason === "TooManyProviderTokenUpdates";
    return { code: "throttled", provider, retryAfterMs: delay(response.headers.get("Retry-After"), now(), provider) };
  }
  return { code: "configuration" };
}

/** Probe the constructor without a device URL or credentials. workerd rejects
 * "error" locally. Never retry a fetch in a different redirect mode. */
function noRedirect(origin: string): "error" | "manual" {
  try {
    if (new Request(origin, { redirect: "error" }).redirect === "error") return "error";
  } catch {}
  return "manual";
}

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export type Delivery = { alert: Alert; tokenHex: string; expiresMs: number; id: string };
/** One POST only. The gateway may repeat a definitive ExpiredProviderToken rejection once. */
export async function sendApns(
  { env, topic }: Credential, jwt: string, { alert, tokenHex, expiresMs, id }: Delivery,
  now = Date.now, transport?: Transport,
): Promise<AppleOutcome> {
  const body = payload(alert);
  const collapse = "nonce" in alert ? "verify-" + alert.link : alert.eid;
  if (!body || !isToken(tokenHex) || !isTopic(topic) || !/^[A-Za-z0-9_-]{1,64}$/.test(collapse)) return { code: "configuration" };
  const origin = env === "production" ? "https://api.push.apple.com" : env === "development" ? "https://api.sandbox.push.apple.com" : undefined;
  if (!origin) return { code: "configuration" };
  const expiration = Math.floor(expiresMs / 1000);
  if (expiresMs && expiration * 1000 <= now()) return { code: "temporary" };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AppleOutcome>(resolve => {
    timer = setTimeout(() => {
      resolve({ code: "temporary" });
      controller.abort();
    }, 4000);
  });
  try {
    const init: RequestInit = {
      method: "POST", redirect: noRedirect(origin), signal: controller.signal, body,
      headers: {
        authorization: "bearer " + jwt, "apns-topic": topic, "apns-push-type": "alert", "apns-priority": "10",
        "apns-id": id, "apns-collapse-id": collapse, "apns-expiration": String(expiration), "content-type": "application/json",
      },
    };
    const url = `${origin}/3/device/${tokenHex}`;
    const attempt = async () => {
      const response = transport ? await transport(url, init) : await fetch(url, init);
      return classify(response, now);
    };
    return await Promise.race([attempt(), timeout]);
  } catch {
    // Fetch and body errors can contain the device URL or request headers.
    return { code: "temporary" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
