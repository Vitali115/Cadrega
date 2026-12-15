import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import {
  mobileOpaqueIdSchema, mobilePushContextSchema, mobilePushKeySchema, mobilePushRouteSchema,
  type MobilePushContext, type MobilePushRoute,
} from "./mobile";

const INFO = Buffer.from("cadrega.push.route.v1", "utf8");
const NONCE = 12;
const TAG = 16;

function fields(ctx: MobilePushContext) {
  const c = mobilePushContextSchema.parse(ctx);
  return [String(c.v), c.macPin, c.visitorPin, c.installationId, c.link, c.topic, c.env];
}

function encode(parts: string[]) {
  return Buffer.concat(parts.flatMap(part => {
    const bytes = Buffer.from(part, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return [length, bytes];
  }));
}

export const mobilePushContextBytes = (ctx: MobilePushContext) => encode(fields(ctx));
export const mobilePushAAD = (ctx: MobilePushContext, eid: string) =>
  encode(["cadrega.push.aad.v1", ...fields(ctx), mobileOpaqueIdSchema.parse(eid)]);

export function deriveMobilePushRouteKey(ctx: MobilePushContext, key: string): Buffer {
  const secret = Buffer.from(mobilePushKeySchema.parse(key), "base64url");
  const salt = createHash("sha256").update(mobilePushContextBytes(ctx)).digest();
  return Buffer.from(hkdfSync("sha256", secret, salt, INFO, 32));
}

/** Inject a nonce only when checking fixtures. For retries reuse the original sealed box. */
export function sealMobilePushRoute(
  ctx: MobilePushContext, key: string, eid: string, route: MobilePushRoute, nonce: Uint8Array = randomBytes(NONCE),
): string {
  if (nonce.byteLength !== NONCE) throw new Error("Invalid push nonce");
  // The strict object's declared field order is the fixture's JSON order. No free text.
  const plaintext = Buffer.from(JSON.stringify(mobilePushRouteSchema.parse(route)), "utf8");
  const cipher = createCipheriv("aes-256-gcm", deriveMobilePushRouteKey(ctx, key), nonce, { authTagLength: TAG });
  cipher.setAAD(mobilePushAAD(ctx, eid));
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

/** Authenticate before UTF-8/JSON decoding. The caller still checks expiry and current state. */
export function openMobilePushRoute(
  ctx: MobilePushContext, key: string, eid: string, box: string,
): MobilePushRoute | null {
  try {
    if (typeof box !== "string" || box.length > 3876) return null;
    const bytes = Buffer.from(box, "base64url");
    if (bytes.length <= NONCE + TAG || bytes.toString("base64url") !== box) return null;
    const cipher = createDecipheriv("aes-256-gcm", deriveMobilePushRouteKey(ctx, key), bytes.subarray(0, NONCE), { authTagLength: TAG });
    cipher.setAAD(mobilePushAAD(ctx, eid));
    cipher.setAuthTag(bytes.subarray(-TAG));
    const plaintext = Buffer.concat([cipher.update(bytes.subarray(NONCE, -TAG)), cipher.final()]);
    const json = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
    return mobilePushRouteSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}
