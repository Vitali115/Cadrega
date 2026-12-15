// OpenType's binary side, as much of it as the shell's fonts need: WOFF2 read back into
// tables, TrueType outlines read and written, an sfnt put together again. No dependency:
// Node's zlib has Brotli, and the rest is the OpenType and WOFF2 specifications.
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";

export class Reader {
  constructor(bytes, at = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.bytes = bytes;
    this.at = at;
  }
  u8() { return this.view.getUint8(this.at++); }
  i8() { return this.view.getInt8(this.at++); }
  u16() { const v = this.view.getUint16(this.at); this.at += 2; return v; }
  i16() { const v = this.view.getInt16(this.at); this.at += 2; return v; }
  u32() { const v = this.view.getUint32(this.at); this.at += 4; return v; }
  f2dot14() { return this.i16() / 16384; }
  tag() { return String.fromCharCode(...this.take(4)); }
  take(n) { const out = this.bytes.subarray(this.at, this.at + n); this.at += n; return out; }
  /** WOFF2's variable-length integers. */
  base128() {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      value = value * 128 + (b & 0x7f);
      if (!(b & 0x80)) return value;
    }
    throw new Error("UIntBase128 longer than five bytes");
  }
  u255() {
    const code = this.u8();
    return code === 253 ? this.u16() : code === 255 ? 253 + this.u8() : code === 254 ? 506 + this.u8() : code;
  }
}

export class Writer {
  constructor() { this.chunks = []; this.length = 0; }
  push(bytes) { this.chunks.push(bytes); this.length += bytes.length; return this; }
  num(size, fn, v) { const b = new Uint8Array(size); fn.call(new DataView(b.buffer), 0, v); return this.push(b); }
  u8(v) { return this.push(Uint8Array.of(v & 0xff)); }
  i8(v) { return this.u8(v < 0 ? v + 256 : v); }
  u16(v) { return this.num(2, DataView.prototype.setUint16, v); }
  i16(v) { return this.num(2, DataView.prototype.setInt16, v); }
  u32(v) { return this.num(4, DataView.prototype.setUint32, v >>> 0); }
  f2dot14(v) { return this.i16(Math.round(v * 16384)); }
  tag(t) { return this.push(new TextEncoder().encode(t)); }
  bytes() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) { out.set(c, at); at += c.length; }
    return out;
  }
}

// ── WOFF2 ────────────────────────────────────────────────────────────────────
/** The tags WOFF2 names by index (WOFF2 §5.2); 63 means the tag follows. */
const KNOWN_TAGS = (
  "cmap|head|hhea|hmtx|maxp|name|OS/2|post|cvt |fpgm|glyf|loca|prep|CFF |VORG|EBDT|EBLC|gasp|hdmx|kern|LTSH|PCLT|" +
  "VDMX|vhea|vmtx|BASE|GDEF|GPOS|GSUB|EBSC|JSTF|MATH|CBDT|CBLC|COLR|CPAL|SVG |sbix|acnt|avar|bdat|bloc|bsln|cvar|" +
  "fdsc|feat|fmtx|fvar|gvar|hsty|just|lcar|mort|morx|opbd|prop|trak|Zapf|Silf|Glat|Gloc|Feat|Sill"
).split("|");

/** A WOFF2 font's tables, as an sfnt would hold them. */
export function readWoff2(bytes) {
  const r = new Reader(bytes);
  if (r.tag() !== "wOF2") throw new Error("not WOFF2");
  const flavor = r.u32();
  r.at = 12;
  const numTables = r.u16();
  r.at = 20;
  const compressedSize = r.u32();
  r.at = 48;
  const entries = [];
  for (let i = 0; i < numTables; i++) {
    const flags = r.u8();
    const tag = (flags & 63) === 63 ? r.tag() : KNOWN_TAGS[flags & 63];
    const version = flags >> 6;
    const length = r.base128();
    // glyf and loca are transformed at version 0; every other table at any other version.
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    entries.push({ tag, version, length, stored: transformed ? r.base128() : length, transformed });
  }
  if (flavor === 0x74746366) throw new Error("WOFF2 collections are not supported");
  const data = brotliDecompressSync(bytes.subarray(r.at, r.at + compressedSize));
  const tables = new Map();
  let at = 0;
  for (const e of entries) {
    e.data = data.subarray(at, at + e.stored);
    at += e.stored;
  }
  for (const e of entries) {
    if (!e.transformed) tables.set(e.tag, e.data);
    else if (e.tag === "glyf") {
      const { glyf, loca, indexFormat } = untransformGlyf(e.data);
      tables.set("glyf", glyf);
      tables.set("loca", loca);
      // head.indexToLocFormat follows what was rebuilt.
      const head = tables.get("head") ?? entries.find((x) => x.tag === "head").data;
      new DataView(head.buffer, head.byteOffset).setInt16(50, indexFormat);
    } else if (e.tag === "loca") continue;
    else throw new Error(`transformed ${e.tag} (version ${e.version}) is not supported`);
  }
  return tables;
}

function withSign(flag, value) {
  return flag & 1 ? value : -value;
}
/** WOFF2's glyf transform undone (WOFF2 §5.1): the streams back into TrueType glyphs. */
function untransformGlyf(bytes) {
  const r = new Reader(bytes);
  r.u16();
  const optionFlags = r.u16(), numGlyphs = r.u16(), indexFormat = r.u16();
  const sizes = Array.from({ length: 7 }, () => r.u32());
  const streams = [];
  let at = r.at;
  for (const size of sizes) {
    streams.push(new Reader(bytes.subarray(at, at + size)));
    at += size;
  }
  const [nContours, nPoints, flagStream, glyphStream, composites, bboxes, instructions] = streams;
  const overlap = optionFlags & 1 ? bytes.subarray(at, at + ((numGlyphs + 7) >> 3)) : null;
  const bitmap = bboxes.take(((numGlyphs + 31) >> 5) << 2);
  const glyphs = [];
  for (let g = 0; g < numGlyphs; g++) {
    const contours = nContours.i16();
    const hasBox = bitmap[g >> 3] & (0x80 >> (g & 7));
    const box = hasBox ? [bboxes.i16(), bboxes.i16(), bboxes.i16(), bboxes.i16()] : null;
    if (contours === 0) {
      glyphs.push(null);
    } else if (contours > 0) {
      const ends = [];
      let total = 0;
      for (let c = 0; c < contours; c++) ends.push((total += nPoints.u255()) - 1);
      const points = [];
      let x = 0, y = 0;
      for (let i = 0; i < total; i++) {
        let flag = flagStream.u8();
        const on = !(flag >> 7);
        flag &= 0x7f;
        let dx, dy;
        if (flag < 10) {
          dx = 0;
          dy = withSign(flag, ((flag & 14) << 7) + glyphStream.u8());
        } else if (flag < 20) {
          dx = withSign(flag, (((flag - 10) & 14) << 7) + glyphStream.u8());
          dy = 0;
        } else if (flag < 84) {
          const b0 = flag - 20, b1 = glyphStream.u8();
          dx = withSign(flag, 1 + (b0 & 0x30) + (b1 >> 4));
          dy = withSign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f));
        } else if (flag < 120) {
          const b0 = flag - 84;
          dx = withSign(flag, 1 + (Math.floor(b0 / 12) << 8) + glyphStream.u8());
          dy = withSign(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + glyphStream.u8());
        } else if (flag < 124) {
          const b0 = glyphStream.u8(), b1 = glyphStream.u8(), b2 = glyphStream.u8();
          dx = withSign(flag, (b0 << 4) + (b1 >> 4));
          dy = withSign(flag >> 1, ((b1 & 0x0f) << 8) + b2);
        } else {
          dx = withSign(flag, glyphStream.u16());
          dy = withSign(flag >> 1, glyphStream.u16());
        }
        points.push({ x: (x += dx), y: (y += dy), on });
      }
      const code = instructions.take(glyphStream.u255());
      glyphs.push({ ends, points, code, overlap: !!(overlap && overlap[g >> 3] & (0x80 >> (g & 7))), box });
    } else {
      const start = composites.at;
      let flags, withCode = false;
      do {
        flags = composites.u16();
        composites.at += 2 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        withCode ||= !!(flags & 0x100);
      } while (flags & 0x20);
      const components = parseComponents(composites.bytes.subarray(start, composites.at));
      const code = withCode ? instructions.take(glyphStream.u255()) : new Uint8Array(0);
      glyphs.push({ components, code, box });
    }
  }
  return { ...writeGlyf(glyphs, indexFormat), indexFormat };
}

// ── TrueType outlines ────────────────────────────────────────────────────────
/** A composite glyph's parts: flags, glyph, offset (or anchor points) and transform. */
function parseComponents(bytes) {
  const r = new Reader(bytes), out = [];
  let flags;
  do {
    flags = r.u16();
    const glyph = r.u16();
    const words = flags & 1;
    const a = words ? (flags & 2 ? r.i16() : r.u16()) : flags & 2 ? r.i8() : r.u8();
    const b = words ? (flags & 2 ? r.i16() : r.u16()) : flags & 2 ? r.i8() : r.u8();
    let transform = null;
    if (flags & 8) { const s = r.f2dot14(); transform = [s, 0, 0, s]; }
    else if (flags & 0x40) { const sx = r.f2dot14(), sy = r.f2dot14(); transform = [sx, 0, 0, sy]; }
    else if (flags & 0x80) transform = [r.f2dot14(), r.f2dot14(), r.f2dot14(), r.f2dot14()];
    out.push({ flags, glyph, a, b, transform });
  } while (flags & 0x20);
  return out;
}

/** The glyf table's glyphs: null for an empty one, else simple or composite. */
export function readGlyf(glyfBytes, locaBytes, indexFormat, numGlyphs) {
  const loca = new Reader(locaBytes);
  const offsets = Array.from({ length: numGlyphs + 1 }, () => (indexFormat ? loca.u32() : loca.u16() * 2));
  const glyphs = [];
  for (let g = 0; g < numGlyphs; g++) {
    if (offsets[g + 1] === offsets[g]) { glyphs.push(null); continue; }
    const r = new Reader(glyfBytes, offsets[g]);
    const contours = r.i16();
    const box = [r.i16(), r.i16(), r.i16(), r.i16()];
    if (contours < 0) {
      const start = r.at;
      let flags, withCode = false;
      do {
        flags = r.u16();
        r.at += 2 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        withCode ||= !!(flags & 0x100);
      } while (flags & 0x20);
      const components = parseComponents(glyfBytes.subarray(start, r.at));
      glyphs.push({ components, code: withCode ? r.take(r.u16()) : new Uint8Array(0), box });
      continue;
    }
    const ends = Array.from({ length: contours }, () => r.u16());
    const code = r.take(r.u16());
    const total = ends.length ? ends.at(-1) + 1 : 0;
    const flags = [];
    while (flags.length < total) {
      const f = r.u8();
      flags.push(f);
      if (f & 8) for (let n = r.u8(); n > 0; n--) flags.push(f);
    }
    const coords = (short, same) => {
      let v = 0;
      return flags.map((f) => (v += f & short ? (f & same ? r.u8() : -r.u8()) : f & same ? 0 : r.i16()));
    };
    const xs = coords(2, 16), ys = coords(4, 32);
    const points = flags.map((f, i) => ({ x: xs[i], y: ys[i], on: !!(f & 1) }));
    glyphs.push({ ends, points, code, overlap: !!(flags[0] & 0x40), box });
  }
  return glyphs;
}

/** The box of a simple glyph's points. */
export function boxOf(points) {
  if (!points.length) return [0, 0, 0, 0];
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function encodeSimple(g, w) {
  const box = g.box ?? boxOf(g.points);
  w.i16(g.ends.length).i16(box[0]).i16(box[1]).i16(box[2]).i16(box[3]);
  for (const e of g.ends) w.u16(e);
  w.u16(g.code.length).push(g.code);
  const flags = [], xs = new Writer(), ys = new Writer();
  let px = 0, py = 0;
  g.points.forEach((p, i) => {
    let f = p.on ? 1 : 0;
    if (i === 0 && g.overlap) f |= 0x40;
    const dx = p.x - px, dy = p.y - py;
    if (dx === 0) f |= 16;
    else if (Math.abs(dx) < 256) { f |= 2 | (dx > 0 ? 16 : 0); xs.u8(Math.abs(dx)); }
    else xs.i16(dx);
    if (dy === 0) f |= 32;
    else if (Math.abs(dy) < 256) { f |= 4 | (dy > 0 ? 32 : 0); ys.u8(Math.abs(dy)); }
    else ys.i16(dy);
    flags.push(f);
    px = p.x;
    py = p.y;
  });
  for (let i = 0; i < flags.length; ) {
    let n = 0;
    while (i + n + 1 < flags.length && flags[i + n + 1] === flags[i] && n < 255) n++;
    if (n > 0) { w.u8(flags[i] | 8).u8(n); i += n + 1; }
    else w.u8(flags[i++]);
  }
  w.push(xs.bytes()).push(ys.bytes());
}

function encodeComposite(g, w) {
  w.i16(-1).i16(g.box[0]).i16(g.box[1]).i16(g.box[2]).i16(g.box[3]);
  g.components.forEach((c) => {
    let flags = c.flags & ~(1 | 8 | 0x40 | 0x80);
    // Offsets are written as words: a variation may have taken them past a byte.
    flags |= 1;
    if (c.transform) {
      const [xx, xy, yx, yy] = c.transform;
      flags |= xy || yx ? 0x80 : xx !== yy ? 0x40 : 8;
    }
    w.u16(flags).u16(c.glyph);
    if (flags & 2) w.i16(c.a).i16(c.b);
    else w.u16(c.a).u16(c.b);
    if (c.transform) {
      const [xx, xy, yx, yy] = c.transform;
      if (flags & 0x80) w.f2dot14(xx).f2dot14(xy).f2dot14(yx).f2dot14(yy);
      else if (flags & 0x40) w.f2dot14(xx).f2dot14(yy);
      else w.f2dot14(xx);
    }
  });
  if (g.components.some((c) => c.flags & 0x100)) w.u16(g.code.length).push(g.code);
}

/** glyf and loca for these glyphs, each padded to four bytes. */
export function writeGlyf(glyphs, indexFormat = 1) {
  const glyf = new Writer(), offsets = [0];
  for (const g of glyphs) {
    if (g) (g.components ? encodeComposite : encodeSimple)(g, glyf);
    while (glyf.length % 4) glyf.u8(0);
    offsets.push(glyf.length);
  }
  const loca = new Writer();
  for (const o of offsets) indexFormat ? loca.u32(o) : loca.u16(o / 2);
  return { glyf: glyf.bytes(), loca: loca.bytes() };
}

// ── sfnt ─────────────────────────────────────────────────────────────────────
function checksum(bytes) {
  const padded = new Uint8Array((bytes.length + 3) & ~3);
  padded.set(bytes);
  const view = new DataView(padded.buffer);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
  return sum;
}

/** A TrueType font file from its tables, sorted by tag, head's checksum adjusted. */
export function writeSfnt(tables) {
  const tags = [...tables.keys()].sort();
  const n = tags.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const header = new Writer().u32(0x00010000).u16(n).u16(pow * 16).u16(Math.log2(pow)).u16(n * 16 - pow * 16);
  let offset = 12 + n * 16;
  const body = new Writer();
  const head = new Uint8Array(tables.get("head"));
  new DataView(head.buffer).setUint32(8, 0);
  for (const tag of tags) {
    const data = tag === "head" ? head : tables.get(tag);
    header.tag(tag).u32(checksum(data)).u32(offset).u32(data.length);
    body.push(data);
    while (body.length % 4) body.u8(0);
    offset += (data.length + 3) & ~3;
  }
  const font = new Writer().push(header.bytes()).push(body.bytes()).bytes();
  const at = 12 + n * 16 + tags.slice(0, tags.indexOf("head")).reduce((s, t) => s + ((tables.get(t).length + 3) & ~3), 0);
  new DataView(font.buffer).setUint32(at + 8, (0xb1b0afba - checksum(font)) >>> 0);
  return font;
}

/** An sfnt's tables, by tag. */
export function readSfnt(bytes) {
  const r = new Reader(bytes, 4);
  const n = r.u16();
  r.at = 12;
  const tables = new Map();
  for (let i = 0; i < n; i++) {
    const tag = r.tag();
    r.u32();
    const offset = r.u32(), length = r.u32();
    tables.set(tag, bytes.subarray(offset, offset + length));
  }
  return tables;
}

/**
 * A WOFF2 file holding these tables untransformed (glyf and loca at transform version 3),
 * Brotli at its best: a third of the TrueType file, and CoreText reads it as it is.
 */
export function writeWoff2(tables) {
  const tags = [...tables.keys()].sort();
  const dir = new Writer();
  const base128 = (n) => {
    const bytes = [n & 0x7f];
    while ((n = Math.floor(n / 128))) bytes.unshift(0x80 | (n & 0x7f));
    for (const b of bytes) dir.u8(b);
  };
  for (const tag of tags) {
    const known = KNOWN_TAGS.indexOf(tag);
    const version = tag === "glyf" || tag === "loca" ? 3 : 0;
    dir.u8((known < 0 ? 63 : known) | (version << 6));
    if (known < 0) dir.tag(tag);
    base128(tables.get(tag).length);
  }
  const stream = new Writer();
  for (const tag of tags) stream.push(tables.get(tag));
  const compressed = brotliCompressSync(stream.bytes(), {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_FONT },
  });
  const sfntSize = 12 + 16 * tags.length + tags.reduce((s, t) => s + ((tables.get(t).length + 3) & ~3), 0);
  const directory = dir.bytes();
  const length = (48 + directory.length + compressed.length + 3) & ~3;
  const out = new Writer().tag("wOF2").u32(0x00010000).u32(length).u16(tags.length).u16(0).u32(sfntSize).u32(compressed.length);
  const head = new Reader(tables.get("head"), 4);
  out.u16(head.u16()).u16(head.u16()).u32(0).u32(0).u32(0).u32(0).u32(0);
  out.push(directory).push(compressed);
  while (out.length % 4) out.u8(0);
  return out.bytes();
}
