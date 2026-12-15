import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { LIMITS } from "../../../services/relay/src/protocol";
import { readPiece, TooMuch } from "./read";

/**
 * What a CONNECT tunnel may carry: one WebSocket upgrade of the core's live events, and after
 * the core's 101 the WebSocket's bytes. Without this a tunnel would be a pipe to the core's
 * HTTP/1.1 port, good for any number of requests on one connection, kept by a computer even
 * after it was removed.
 */
/** The bound is LIMITS.head (services/relay/src/protocol.ts), with every other. */
export const HEAD_LIMIT = LIMITS.head.value;
export const HEAD_TIMEOUT = 10_000;

/**
 * Reads an HTTP/1.1 head (up to the blank line) from `from`, on demand (read.ts): what came after
 * the head stays in `from`, unread, for whoever reads next. Rejects past LIMITS.head bytes, past
 * `timeout`, or when `from` ends first.
 */
export async function readHead(from: Readable, timeout = HEAD_TIMEOUT): Promise<{ head: string }> {
  try {
    return { head: (await readPiece(from, "head", { delimiter: "\r\n\r\n", timeout })).toString("latin1") };
  } catch (error) {
    if (error instanceof TooMuch) throw new Error("The head is too large");
    throw new Error((error as Error).message === "Not said in time" ? "No head in time" : "Closed before its head");
  }
}

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * The request a tunnel may carry, as checked, or none: `GET /events` or `/events?…`, HTTP/1.1,
 * one `Upgrade: websocket`, no body (no Content-Length, no Transfer-Encoding), plain header lines
 * only. The host makes the request the core reads again from this (host.ts `toCore`), so the core
 * reads what was checked here and nothing a parser of its own might read differently.
 */
export function upgradeRequest(head: string): { target: string; headers: Array<[string, string]> } | undefined {
  const [requestLine = "", ...lines] = head.split("\r\n");
  const [method, target, version, ...extra] = requestLine.split(" ");
  if (method !== "GET" || version !== "HTTP/1.1" || extra.length || !target || !/^\/events(\?[\x21-\x7e]*)?$/.test(target)) return undefined;
  const headers: Array<[string, string]> = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0 || /[\r\n\0]/.test(line)) return undefined;
    const name = line.slice(0, colon);
    // A name that is not a token also refuses a folded line (it starts with a space).
    if (!TOKEN.test(name)) return undefined;
    const lower = name.toLowerCase();
    if (lower === "content-length" || lower === "transfer-encoding") return undefined;
    headers.push([name, line.slice(colon + 1).trim()]);
  }
  const upgrades = headers.filter(([name]) => name.toLowerCase() === "upgrade");
  if (upgrades.length !== 1 || upgrades[0]![1].toLowerCase() !== "websocket") return undefined;
  return { target, headers };
}

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A WebSocket key as RFC 6455 has it: 16 bytes in canonical base64; anything else is no key. */
export function websocketKey(value: string | string[] | undefined): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(value)) return undefined;
  return Buffer.from(value, "base64").length === 16 ? value : undefined;
}

/**
 * The answer a window is given for its WebSocket, rebuilt here from what was checked, or none.
 * The core's answer comes from the other Computer: a window gets only a clean switch to the
 * WebSocket, the one `/events` asked for, and nothing the answer may say besides (a cookie, a
 * redirect, a protocol or an extension no one asked for). So it is read whole, checked, and
 * written again: status 101 with exactly one `Upgrade: websocket`, a Connection that says
 * upgrade, exactly one Sec-WebSocket-Accept equal to the one this key makes, and no extension
 * or subprotocol (this Mac's core negotiates neither, so a Computer that did would send frames
 * the window could not read). Anything else, a 101 that fails these as much as a 302, is not a
 * switch: the window gets a 502 of this Mac's own, and no byte of the core's.
 */
export function upgradeAnswer(head: string, key: string): string | undefined {
  const [statusLine = "", ...lines] = head.split("\r\n");
  if (!/^HTTP\/1\.1 101(?: [\x20-\x7e]*)?$/.test(statusLine)) return undefined;
  const values = new Map<string, string[]>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0 || /[\r\n\0]/.test(line)) return undefined;
    const name = line.slice(0, colon);
    if (!TOKEN.test(name)) return undefined;
    const lower = name.toLowerCase();
    values.set(lower, [...(values.get(lower) ?? []), line.slice(colon + 1).trim()]);
  }
  const one = (name: string) => (values.get(name)?.length === 1 ? values.get(name)![0] : undefined);
  const accept = createHash("sha1").update(key + ACCEPT_GUID).digest("base64");
  if (one("upgrade")?.toLowerCase() !== "websocket") return undefined;
  if (!(values.get("connection") ?? []).some((value) => value.split(",").some((token) => token.trim().toLowerCase() === "upgrade"))) return undefined;
  if (one("sec-websocket-accept") !== accept) return undefined;
  if (values.has("sec-websocket-extensions") || values.has("sec-websocket-protocol")) return undefined;
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
}
