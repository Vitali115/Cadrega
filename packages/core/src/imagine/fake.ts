import { deflateSync } from "node:zlib";

/** CADREGA_IMAGINE_FAKE=1: pictures made here, for the harness and for working
 * on the page without spending generations. A soft gradient per prompt and index. */
export function fakeImage(prompt: string, index: number, aspect: string): Buffer {
  const [w, h] = aspect === "auto" ? [2, 3] : aspect.split(":").map(Number) as [number, number];
  const long = 768, width = w >= h ? long : Math.round((long * w) / h), height = w >= h ? Math.round((long * h) / w) : long;
  let seed = index * 7919;
  for (const c of prompt) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const hue = seed % 360, a = hsl(hue, 0.55, 0.62), b = hsl((hue + 60) % 360, 0.5, 0.28);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const dx = x / width - 0.35, dy = y / height - 0.3;
      const t = Math.min(1, Math.sqrt(dx * dx + dy * dy) * 1.25);
      const o = row + 1 + x * 3;
      for (let k = 0; k < 3; k++) raw[o + k] = Math.round(a[k]! * (1 - t) + b[k]! * t);
    }
  }
  return png(width, height, raw);
}
function hsl(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12, c = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - c * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer) {
  let c = 0xffffffff;
  for (const byte of data) c = CRC[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function png(width: number, height: number, raw: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
