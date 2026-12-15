/**
 * The few DER encodings a self-signed certificate needs (X.690). Lengths are definite,
 * integers are given as their big-endian bytes and made positive here.
 */

function length(n: number) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let rest = n; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, ...content: Buffer[]) {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

export const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
export const set = (...items: Buffer[]) => tlv(0x31, ...items);
/** `[n] EXPLICIT`: a constructed context-specific tag around one element. */
export const explicit = (n: number, item: Buffer) => tlv(0xa0 | n, item);
export const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
/** A BIT STRING of whole bytes: no unused bits. */
export const bits = (bytes: Buffer) => tlv(0x03, Buffer.from([0]), bytes);

/** A non-negative INTEGER from its big-endian bytes: minimal, with a zero byte where the top bit would read as a sign. */
export function integer(bytes: Buffer | number) {
  let body = typeof bytes === "number" ? Buffer.from([bytes]) : bytes;
  let start = 0;
  while (start < body.length - 1 && body[start] === 0) start++;
  body = body.subarray(start);
  if (body.length === 0) body = Buffer.from([0]);
  if (body[0]! & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return tlv(0x02, body);
}

export function oid(dotted: string) {
  const arcs = dotted.split(".").map(Number);
  const out: number[] = [arcs[0]! * 40 + arcs[1]!];
  for (const arc of arcs.slice(2)) {
    const chunk: number[] = [arc & 0x7f];
    for (let rest = Math.floor(arc / 128); rest > 0; rest = Math.floor(rest / 128)) chunk.unshift(0x80 | (rest & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

const two = (n: number) => String(n).padStart(2, "0");

/** RFC 5280 §4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050. */
export function time(date: Date) {
  const y = date.getUTCFullYear();
  const rest = two(date.getUTCMonth() + 1) + two(date.getUTCDate()) + two(date.getUTCHours()) + two(date.getUTCMinutes()) + two(date.getUTCSeconds()) + "Z";
  return y < 2050 ? tlv(0x17, Buffer.from(two(y % 100) + rest, "ascii")) : tlv(0x18, Buffer.from(String(y) + rest, "ascii"));
}

/** RFC 5280 §4.1.2.5: the date for a certificate with no well-defined expiration. */
export const NO_EXPIRY = tlv(0x18, Buffer.from("99991231235959Z", "ascii"));
