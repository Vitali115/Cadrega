import { base64url, fromBase64url, sizeOf } from "./protocol";

/** Optional host-only text extension. CONTROL, ready and the sealed carriers stay v1. */
export const PUSH_ENVS = ["development", "production"] as const;
export type PushEnv = (typeof PUSH_ENVS)[number];
export type PushCap = { t: "push.cap"; v: 1; envs: PushEnv[] };
export type PushHost = { room: string; hostKey: string };

type Base = { v: 1; id: string; env: PushEnv; link: string; revision: number };
export type PushCommand = Base & (
  | { t: "push.begin"; tokenHex: string }
  | { t: "push.confirm"; tokenHex: string; nonce: string }
  | { t: "push.send"; tokenHex: string; eid: string; box: string; ttl: number }
  | { t: "push.drop" }
);

const codes = [
  "pending", "verified", "accepted", "duplicate", "unavailable", "disabled",
  "throttled", "invalid-registration", "temporary", "configuration",
] as const;
export type PushOutcome = { code: (typeof codes)[number]; retryAfterMs?: number; validUntilMs?: number };
export type PushResult = { t: "push.result"; v: 1; id: string; revision: number } & PushOutcome;

const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const canonical = (value: unknown, min: number, max = min) => {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3)) return false;
  const bytes = fromBase64url(value);
  return !!bytes && bytes.length >= min && bytes.length <= max && base64url(bytes) === value;
};
export const isToken = (value: unknown): value is string => typeof value === "string" && /^(?:[0-9a-f]{2}){32,256}$/.test(value);

export function isPushCommand(input: unknown): input is PushCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const x = input as Record<string, unknown>;
  const exact = (...fields: string[]) => {
    const keys = ["t", "v", "id", "env", "link", "revision", ...fields];
    return Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
  };
  if (x.v !== 1 || !PUSH_ENVS.includes(x.env as PushEnv) || !integer(x.revision) || !canonical(x.id, 16) || !canonical(x.link, 16)) return false;
  switch (x.t) {
    case "push.drop":
      return exact();
    case "push.begin":
      return exact("tokenHex") && isToken(x.tokenHex);
    case "push.confirm":
      return exact("tokenHex", "nonce") && isToken(x.tokenHex) && canonical(x.nonce, 16);
    case "push.send":
      // nonce12, nonempty ciphertext, tag16. At most 3876 ASCII characters after
      // base64url, leaving 220 UTF-8 bytes for the fixed alert and two 128-bit IDs.
      return exact("tokenHex", "eid", "box", "ttl") && isToken(x.tokenHex) && canonical(x.eid, 16)
        && canonical(x.box, 29, 2907) && integer(x.ttl) && x.ttl <= 600;
    default:
      return false;
  }
}

export function parsePush(text: string): PushCommand | undefined {
  if (typeof text !== "string" || text.length > 8192 || sizeOf(text) > 8192) return;
  try {
    const value: unknown = JSON.parse(text);
    // Flat scalars only, no ':' in any valid field or value. Reject duplicate keys too.
    if (isPushCommand(value) && text.split(":").length === Object.keys(value).length + 1) return value;
  } catch {
    // Malformed input never goes into a diagnostic.
  }
}

/** Copy only the allowlisted result fields. Correlation always comes from the original command. */
export function pushResult(command: PushCommand, outcome: PushOutcome): PushResult {
  const { code, retryAfterMs, validUntilMs } = outcome;
  return {
    t: "push.result", v: 1, id: command.id, code: codes.includes(code) ? code : "temporary", revision: command.revision,
    ...(integer(retryAfterMs) ? { retryAfterMs } : {}),
    ...(integer(validUntilMs) ? { validUntilMs } : {}),
  };
}
