// A variable TrueType font made into one instance along some of its axes, the others left
// to vary. The shell needs it because GPUI loads a variable font at its default instance
// only (font-kit reads the file, never a named instance), while CoreText still applies an
// optical-size axis by itself at every size. So each weight becomes a font of its own that
// keeps `opsz`: what Chromium draws with `font-optical-sizing: auto`, at that weight.
//
// The arithmetic is the OpenType specification's (gvar, avar, item variation stores):
// a variation's contribution at the pinned location is added to the outlines when it does
// not depend on a kept axis, and is scaled and kept as a variation on the kept axes when it
// does. Item variation stores (GDEF's for kerning and anchors, MVAR's) keep their indices;
// a region that no longer depends on any axis has every peak at zero, which counts as 1.
// HVAR is left out, so advances come from gvar's phantom points, which carry the same; STAT
// is written again for the kept axes.
import { Reader, Writer, readGlyf, writeGlyf, boxOf } from "./sfnt.mjs";

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function readAxes(fvarBytes) {
  const r = new Reader(fvarBytes);
  r.at = 4;
  const offset = r.u16();
  r.u16();
  const count = r.u16();
  r.at = offset;
  return Array.from({ length: count }, () => {
    const tag = r.tag(), min = r.u32() / 65536, def = r.u32() / 65536, max = r.u32() / 65536;
    r.u16();
    return { tag, min, def, max, nameId: r.u16() };
  });
}

function readAvar(bytes, count) {
  if (!bytes) return Array.from({ length: count }, () => null);
  const r = new Reader(bytes, 6);
  const n = r.u16();
  return Array.from({ length: n }, () => Array.from({ length: r.u16() }, () => [r.f2dot14(), r.f2dot14()]));
}

/** A user value on an axis as the normalised coordinate the font's variations use. */
function normalise(axis, value, map) {
  let v = value < axis.def ? (value - axis.def) / (axis.def - axis.min) : value > axis.def ? (value - axis.def) / (axis.max - axis.def) : 0;
  v = Math.round(Math.max(-1, Math.min(1, v)) * 16384) / 16384;
  if (map && map.length) {
    for (let i = 1; i < map.length; i++) {
      const [a0, b0] = map[i - 1], [a1, b1] = map[i];
      if (v <= a1) { v = a1 === a0 ? b0 : b0 + ((v - a0) * (b1 - b0)) / (a1 - a0); break; }
    }
  }
  return Math.round(v * 16384) / 16384;
}

/** One axis's share of a region's scalar at coordinate v (OpenType, "Algorithm for interpolation"). */
function axisScalar(v, start, peak, end) {
  if (peak === 0 || v === peak) return 1;
  if (start > peak || peak > end || (start < 0 && end > 0)) return 1;
  if (v <= start || v >= end) return 0;
  return v < peak ? (v - start) / (peak - start) : (end - v) / (end - peak);
}

/**
 * Splits a region between pinned and kept axes: the scalar of its pinned part, and its
 * kept part as [start, peak, end] per kept axis.
 */
function splitRegion(region, pinned, kept) {
  let scale = 1;
  for (const [axis, v] of pinned) scale *= axisScalar(v, ...region[axis]);
  return { scale, kept: kept.map((axis) => region[axis]) };
}
const regionKey = (r) => r.map((c) => c.join(",")).join(";");
const constant = (r) => r.every(([, peak]) => peak === 0);

// ── gvar ─────────────────────────────────────────────────────────────────────
function readPoints(r) {
  let count = r.u8();
  if (count === 0) return null;
  if (count & 0x80) count = ((count & 0x7f) << 8) | r.u8();
  const out = [];
  let last = 0;
  while (out.length < count) {
    const control = r.u8(), words = control & 0x80, run = (control & 0x7f) + 1;
    for (let i = 0; i < run && out.length < count; i++) out.push((last += words ? r.u16() : r.u8()));
  }
  return out;
}
function readDeltas(r, count) {
  const out = [];
  while (out.length < count) {
    const control = r.u8(), run = (control & 0x3f) + 1;
    for (let i = 0; i < run; i++) out.push(control & 0x80 ? 0 : control & 0x40 ? r.i16() : r.i8());
  }
  return out;
}
function writeDeltas(w, values) {
  for (let i = 0; i < values.length; ) {
    const v = values[i];
    let n = 1;
    const kind = v === 0 ? 0 : v >= -128 && v <= 127 ? 1 : 2;
    while (i + n < values.length && n < 64) {
      const u = values[i + n];
      const k = u === 0 ? 0 : u >= -128 && u <= 127 ? 1 : 2;
      if (k !== kind) break;
      n++;
    }
    w.u8((kind === 0 ? 0x80 : kind === 2 ? 0x40 : 0) | (n - 1));
    for (let j = 0; j < n; j++) kind === 2 ? w.i16(values[i + j]) : kind === 1 ? w.i8(values[i + j]) : 0;
    i += n;
  }
}

/** Each glyph's variations: [{ region: [[start, peak, end] per axis], points, x, y }]. */
function readGvar(bytes, axisCount) {
  const r = new Reader(bytes, 4);
  const count = r.u16(), sharedCount = r.u16(), sharedOffset = r.u32(), glyphCount = r.u16(), flags = r.u16(), dataOffset = r.u32();
  const offsets = Array.from({ length: glyphCount + 1 }, () => (flags & 1 ? r.u32() : r.u16() * 2));
  if (count !== axisCount) throw new Error("gvar and fvar disagree on axes");
  r.at = sharedOffset;
  const shared = Array.from({ length: sharedCount }, () => Array.from({ length: axisCount }, () => r.f2dot14()));
  return offsets.slice(0, -1).map((start, g) => {
    if (offsets[g + 1] === start) return [];
    const base = dataOffset + start;
    const h = new Reader(bytes, base);
    const tupleCount = h.u16(), serialized = h.u16();
    const tuples = [];
    for (let i = 0; i < (tupleCount & 0xfff); i++) {
      const size = h.u16(), index = h.u16();
      const peak = index & 0x8000 ? Array.from({ length: axisCount }, () => h.f2dot14()) : shared[index & 0xfff];
      const inter = index & 0x4000 ? [Array.from({ length: axisCount }, () => h.f2dot14()), Array.from({ length: axisCount }, () => h.f2dot14())] : null;
      tuples.push({ size, private: !!(index & 0x2000), peak, inter });
    }
    const d = new Reader(bytes, base + serialized);
    const sharedPoints = tupleCount & 0x8000 ? readPoints(d) : null;
    return tuples.map((t) => {
      const end = d.at + t.size;
      const points = t.private ? readPoints(d) : sharedPoints;
      const deltas = new Reader(bytes, d.at);
      d.at = end;
      const region = t.peak.map((p, a) => (t.inter ? [t.inter[0][a], p, t.inter[1][a]] : [Math.min(0, p), p, Math.max(0, p)]));
      return { region, points, read: (n) => ({ x: readDeltas(deltas, n), y: readDeltas(deltas, n) }) };
    });
  });
}

/** Deltas for every point, untouched ones interpolated from their contour's touched ones (gvar's IUP). */
function fullDeltas(tuple, base, ends, total) {
  const n = tuple.points ? tuple.points.length : total;
  const { x, y } = tuple.read(n);
  if (!tuple.points) return { x, y };
  const dx = new Array(total).fill(0), dy = new Array(total).fill(0), touched = new Array(total).fill(false);
  tuple.points.forEach((p, i) => { if (p < total) { dx[p] += x[i]; dy[p] += y[i]; touched[p] = true; } });
  let first = 0;
  for (const last of ends ?? []) {
    const idx = [];
    for (let p = first; p <= last; p++) if (touched[p]) idx.push(p);
    if (idx.length && idx.length < last - first + 1) {
      for (const [d, c] of [[dx, "x"], [dy, "y"]]) {
        for (let k = 0; k < idx.length; k++) {
          const i1 = idx[k], i2 = idx[(k + 1) % idx.length];
          // The untouched points after i1 up to i2, round the contour.
          for (let p = i1 + 1; ; p++) {
            if (p > last) p = first;
            if (p === i2) break;
            let x1 = base[i1][c], x2 = base[i2][c], d1 = d[i1], d2 = d[i2];
            if (x1 === x2) { d[p] = d1 === d2 ? d1 : 0; continue; }
            if (x1 > x2) [x1, x2, d1, d2] = [x2, x1, d2, d1];
            const v = base[p][c];
            d[p] = v <= x1 ? d1 : v >= x2 ? d2 : d1 + ((v - x1) * (d2 - d1)) / (x2 - x1);
          }
        }
      }
    }
    first = last + 1;
  }
  return { x: dx, y: dy };
}

function writeGvar(perGlyph, keptCount) {
  const data = new Writer(), offsets = [0];
  for (const tuples of perGlyph) {
    if (tuples.length) {
      const headers = new Writer(), body = new Writer();
      for (const t of tuples) {
        const serial = new Writer().u8(0); // every point
        writeDeltas(serial, t.x);
        writeDeltas(serial, t.y);
        const bytes = serial.bytes();
        const inter = t.region.some(([s, p, e]) => s !== Math.min(0, p) || e !== Math.max(0, p));
        headers.u16(bytes.length).u16(0x8000 | 0x2000 | (inter ? 0x4000 : 0));
        for (const [, p] of t.region) headers.f2dot14(p);
        if (inter) {
          for (const [s] of t.region) headers.f2dot14(s);
          for (const [, , e] of t.region) headers.f2dot14(e);
        }
        body.push(bytes);
      }
      data.u16(tuples.length).u16(4 + headers.length).push(headers.bytes()).push(body.bytes());
      while (data.length % 2) data.u8(0);
    }
    offsets.push(data.length);
  }
  const dataOffset = 20 + 4 * offsets.length;
  const w = new Writer().u16(1).u16(0).u16(keptCount).u16(0).u32(dataOffset).u16(perGlyph.length).u16(1).u32(dataOffset);
  for (const o of offsets) w.u32(o);
  return w.push(data.bytes()).bytes();
}

// ── Item variation stores ────────────────────────────────────────────────────
/**
 * An item variation store re-expressed on the kept axes, every item where it was. With no
 * axis kept it still has fvar's one, never peaking: every region is then a constant.
 */
function pinStore(bytes, pinned, kept) {
  const r = new Reader(bytes);
  r.u16();
  const regionOffset = r.u32(), dataCount = r.u16();
  const dataOffsets = Array.from({ length: dataCount }, () => r.u32());
  const rr = new Reader(bytes, regionOffset);
  const axisCount = rr.u16(), regionCount = rr.u16();
  const regions = Array.from({ length: regionCount }, () =>
    Array.from({ length: axisCount }, () => [rr.f2dot14(), rr.f2dot14(), rr.f2dot14()]),
  );
  const newRegions = [], keys = new Map();
  const mapped = regions.map((region) => {
    const { scale, kept: k } = splitRegion(region, pinned, kept);
    const key = regionKey(k);
    if (!keys.has(key)) { keys.set(key, newRegions.length); newRegions.push(k); }
    return { index: keys.get(key), scale };
  });
  const datas = dataOffsets.map((offset) => {
    const d = new Reader(bytes, offset);
    const itemCount = d.u16(), wordField = d.u16(), indexCount = d.u16();
    const long = wordField & 0x8000, words = wordField & 0x7fff;
    const indexes = Array.from({ length: indexCount }, () => d.u16());
    const used = [...new Set(indexes.map((i) => mapped[i].index))].sort((a, b) => a - b);
    const rows = Array.from({ length: itemCount }, () => {
      const sums = new Map(used.map((u) => [u, 0]));
      indexes.forEach((ri, j) => {
        const v = j < words ? (long ? d.view.getInt32((d.at += 4) - 4) : d.i16()) : long ? d.i16() : d.i8();
        sums.set(mapped[ri].index, sums.get(mapped[ri].index) + v * mapped[ri].scale);
      });
      return used.map((u) => Math.round(sums.get(u)));
    });
    return { used, rows };
  });
  const w = new Writer();
  const headerSize = 8 + 4 * dataCount;
  const regionList = new Writer().u16(Math.max(1, kept.length)).u16(newRegions.length);
  for (const region of newRegions) for (const [s, p, e] of region.length ? region : [[0, 0, 0]]) regionList.f2dot14(s).f2dot14(p).f2dot14(e);
  const regionBytes = regionList.bytes();
  const dataBytes = datas.map(({ used, rows }) => {
    const big = rows.some((row) => row.some((v) => v < -32768 || v > 32767));
    const x = new Writer().u16(rows.length).u16((big ? 0x8000 : 0) | used.length).u16(used.length);
    for (const u of used) x.u16(u);
    for (const row of rows) for (const v of row) big ? x.u32(v) : x.i16(v);
    return x.bytes();
  });
  w.u16(1).u32(headerSize).u16(dataCount);
  let at = headerSize + regionBytes.length;
  for (const b of dataBytes) { w.u32(at); at += b.length; }
  w.push(regionBytes);
  for (const b of dataBytes) w.push(b);
  return w.bytes();
}

// ── name ─────────────────────────────────────────────────────────────────────
function writeName(records) {
  const entries = Object.entries(records).map(([id, s]) => [Number(id), Buffer.from(s, "utf16le").swap16()]);
  entries.sort((a, b) => a[0] - b[0]);
  const w = new Writer().u16(0).u16(entries.length).u16(6 + 12 * entries.length);
  let offset = 0;
  for (const [id, bytes] of entries) { w.u16(3).u16(1).u16(0x409).u16(id).u16(bytes.length).u16(offset); offset += bytes.length; }
  for (const [, bytes] of entries) w.push(new Uint8Array(bytes));
  return w.bytes();
}
function readName(bytes, id) {
  const r = new Reader(bytes, 2);
  const count = r.u16(), strings = r.u16();
  for (let i = 0; i < count; i++) {
    const platform = r.u16(); r.u16(); r.u16();
    const nameId = r.u16(), length = r.u16(), offset = r.u16();
    if (platform === 3 && nameId === id) return Buffer.from(bytes.subarray(strings + offset, strings + offset + length)).swap16().toString("utf16le");
  }
  return "";
}

// ── The instance ─────────────────────────────────────────────────────────────
/**
 * The font's tables at `pin` (user values by axis tag, e.g. { wght: 600 }), the other axes
 * still variable. `track` is letter-spacing in em, built into every advance. `family` and
 * `style` name the result; `weight` goes into OS/2 for font matching.
 */
export function instance(source, { pin, track = 0, family, style, weight, italic = false }) {
  const tables = new Map(source);
  const axes = readAxes(tables.get("fvar"));
  const avar = readAvar(tables.get("avar"), axes.length);
  const pinned = [], kept = [];
  axes.forEach((axis, i) => (axis.tag in pin ? pinned.push([i, normalise(axis, pin[axis.tag], avar[i])]) : kept.push(i)));
  const head = tables.get("head"), maxp = tables.get("maxp"), hhea = tables.get("hhea");
  const upm = view(head).getUint16(18), indexFormat = view(head).getInt16(50);
  const glyphCount = view(maxp).getUint16(4), metricsCount = view(hhea).getUint16(34);
  const glyphs = readGlyf(tables.get("glyf"), tables.get("loca"), indexFormat, glyphCount);
  const hmtx = new Reader(tables.get("hmtx"));
  const metrics = [];
  for (let g = 0; g < glyphCount; g++) {
    const advance = g < metricsCount ? hmtx.u16() : metrics[metricsCount - 1].advance;
    metrics.push({ advance, lsb: hmtx.i16() });
  }
  const variations = readGvar(tables.get("gvar"), axes.length);
  const keptVariations = [];
  const shift = Math.round(track * upm);

  glyphs.forEach((glyph, g) => {
    // The points gvar moves: the outline's (a composite's component offsets), then the four phantoms.
    const own = !glyph ? [] : glyph.components ? glyph.components.map((c) => ({ x: c.a, y: c.b })) : glyph.points.map((p) => ({ x: p.x, y: p.y }));
    const xMin = glyph ? glyph.box[0] : 0;
    const left = xMin - metrics[g].lsb;
    const base = [...own, { x: left, y: 0 }, { x: left + metrics[g].advance, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
    const total = base.length;
    const fixed = { x: new Array(total).fill(0), y: new Array(total).fill(0) };
    const keep = new Map();
    for (const tuple of variations[g]) {
      const { scale, kept: region } = splitRegion(tuple.region, pinned, kept);
      if (scale === 0) continue;
      const d = fullDeltas(tuple, base, glyph && !glyph.components ? glyph.ends : null, total);
      const into = constant(region) ? fixed : (() => {
        const key = regionKey(region);
        if (!keep.has(key)) keep.set(key, { region, x: new Array(total).fill(0), y: new Array(total).fill(0) });
        return keep.get(key);
      })();
      for (let p = 0; p < total; p++) { into.x[p] += d.x[p] * scale; into.y[p] += d.y[p] * scale; }
    }
    const moved = base.map((p, i) => ({ x: Math.round(p.x + fixed.x[i]), y: Math.round(p.y + fixed.y[i]) }));
    // The origin goes back to x = 0, wherever the left phantom moved it.
    const origin = moved[total - 4].x;
    const advance = moved[total - 3].x - origin;
    if (glyph?.components) glyph.components.forEach((c, i) => { c.a = moved[i].x - origin; c.b = moved[i].y; });
    else if (glyph) glyph.points.forEach((p, i) => { p.x = moved[i].x - origin; p.y = moved[i].y; });
    metrics[g].advance = advance > 0 ? Math.max(0, advance + shift) : advance;
    keptVariations[g] = [...keep.values()]
      .map((t) => ({ region: t.region, x: t.x.map(Math.round), y: t.y.map(Math.round) }))
      .filter((t) => t.x.some(Boolean) || t.y.some(Boolean));
  });

  // Boxes: simple glyphs from their points, composites from their parts, after them.
  const boxOfGlyph = (g) => {
    const glyph = glyphs[g];
    if (!glyph) return null;
    if (!glyph.components) return (glyph.box = boxOf(glyph.points));
    let box = null;
    for (const c of glyph.components) {
      if (!(c.flags & 2)) throw new Error(`glyph ${g}: components placed by points are not supported`);
      const inner = boxOfGlyph(c.glyph);
      if (!inner) continue;
      const [xx, xy, yx, yy] = c.transform ?? [1, 0, 0, 1];
      const corners = [[inner[0], inner[1]], [inner[0], inner[3]], [inner[2], inner[1]], [inner[2], inner[3]]].map(([x, y]) => ({
        x: x * xx + y * yx + c.a,
        y: x * xy + y * yy + c.b,
      }));
      const b = boxOf(corners).map(Math.round);
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b;
    }
    return (glyph.box = box ?? [0, 0, 0, 0]);
  };
  glyphs.forEach((_, g) => boxOfGlyph(g));

  const { glyf, loca } = writeGlyf(glyphs, indexFormat);
  tables.set("glyf", glyf);
  tables.set("loca", loca);
  const hm = new Writer();
  metrics.forEach((m, g) => {
    if (g < metricsCount) hm.u16(m.advance);
    hm.i16(glyphs[g] ? glyphs[g].box[0] : 0);
  });
  tables.set("hmtx", hm.bytes());

  // head and hhea: the extremes over the new outlines.
  const boxes = glyphs.filter(Boolean).map((g) => g.box);
  const newHead = new Uint8Array(head);
  const hv = view(newHead);
  [0, 1, 2, 3].forEach((i) => hv.setInt16(36 + 2 * i, (i < 2 ? Math.min : Math.max)(...boxes.map((b) => b[i]))));
  // macStyle: bold, and italic for an italic source.
  const mac = (weight >= 700 ? view(head).getUint16(44) | 1 : view(head).getUint16(44) & ~1) & ~2;
  hv.setUint16(44, italic ? mac | 2 : mac);
  tables.set("head", newHead);
  const newHhea = new Uint8Array(hhea);
  const hh = view(newHhea);
  hh.setUint16(10, Math.max(...metrics.map((m) => m.advance)));
  const sides = glyphs.map((g, i) => (g ? { lsb: g.box[0], rsb: metrics[i].advance - g.box[2], extent: g.box[2] } : null)).filter(Boolean);
  hh.setInt16(12, Math.min(...sides.map((s) => s.lsb)));
  hh.setInt16(14, Math.min(...sides.map((s) => s.rsb)));
  hh.setInt16(16, Math.max(...sides.map((s) => s.extent)));
  tables.set("hhea", newHhea);

  // OS/2: the weight it is matched by, and the style bits that go with it.
  const os2 = new Uint8Array(tables.get("OS/2"));
  const ov = view(os2);
  ov.setUint16(4, weight);
  let selection = ov.getUint16(62) & ~(1 | 32 | 64);
  selection |= italic ? 1 | (weight >= 700 ? 32 : 0) : weight >= 700 ? 32 : weight === 400 ? 64 : 0;
  ov.setUint16(62, selection);
  tables.set("OS/2", os2);

  // The variations that are left, on the kept axes. A font pinned on every axis keeps its
  // first one, unused, so CoreText still reads the stores' constant regions.
  const keptAxes = kept.length ? kept : [0];
  tables.set("gvar", writeGvar(kept.length ? keptVariations : keptVariations.map(() => []), keptAxes.length));
  const fvar = new Writer().u16(1).u16(0).u16(16).u16(2).u16(keptAxes.length).u16(20).u16(0).u16(4 + 4 * keptAxes.length);
  for (const i of keptAxes) {
    const a = axes[i];
    fvar.tag(a.tag).u32(Math.round(a.min * 65536)).u32(Math.round(a.def * 65536)).u32(Math.round(a.max * 65536)).u16(0).u16(a.nameId);
  }
  tables.set("fvar", fvar.bytes());
  // Each store is replaced where it starts, so it must be the last thing its table holds:
  // it is in MVAR, and in GDEF when its other subtables' offsets all fall before it.
  const replaceStore = (tag, at) => {
    const t = tables.get(tag), store = pinStore(t.subarray(at), pinned, kept);
    if (tag === "GDEF" && [4, 6, 8, 10, 12].some((o) => view(t).getUint16(o) > at))
      throw new Error("GDEF's variation store is not its last subtable");
    const next = new Uint8Array(at + store.length);
    next.set(t.subarray(0, at));
    next.set(store, at);
    tables.set(tag, next);
  };
  const gdef = tables.get("GDEF");
  if (gdef && view(gdef).getUint16(2) >= 3 && view(gdef).getUint32(14)) replaceStore("GDEF", view(gdef).getUint32(14));
  if (tables.has("MVAR")) replaceStore("MVAR", view(tables.get("MVAR")).getUint16(10));
  for (const tag of ["HVAR", "avar"]) tables.delete(tag);
  // STAT names the axes that are left. It is what CoreText reads to set the optical size
  // from the point size by itself: without it, every size is drawn at the default.
  const stat = new Writer().u16(1).u16(1).u16(8).u16(keptAxes.length).u32(20).u16(0).u32(0).u16(2);
  keptAxes.forEach((i, order) => stat.tag(axes[i].tag).u16(axes[i].nameId).u16(order));
  tables.set("STAT", stat.bytes());

  const version = readName(source.get("name"), 5);
  const ps = `${family.replace(/\s+/g, "")}-${style.replace(/\s+/g, "")}`;
  tables.set("name", writeName({
    0: readName(source.get("name"), 0),
    1: family,
    2: style,
    3: `${version};${ps}`,
    4: `${family} ${style}`,
    5: version,
    6: ps,
    13: "This Font Software is licensed under the SIL Open Font License, Version 1.1.",
    14: readName(source.get("name"), 14),
    16: family,
    17: style,
    ...Object.fromEntries(keptAxes.map((i) => [axes[i].nameId, readName(source.get("name"), axes[i].nameId)])),
  }));
  return tables;
}

