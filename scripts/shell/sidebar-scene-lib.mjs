// What the sidebar scene (scripts/shell/sidebar-scene.mjs) reads of its pictures and of where
// the shell drew things: pure, no process. PNGs as the window's own pictures are (8-bit RGB or
// RGBA, not interlaced), the measures of every row (the native counterpart of the guideline's
// .test-data/sidebar-rami/measure.mjs), a corner's radius, the pixels two pictures differ by.
import { deflateSync, inflateSync } from "node:zlib";

// ── PNG ──────────────────────────────────────────────────────────────────────────────────────

/** An 8-bit RGB or RGBA PNG as { width, height, data } (RGBA, row after row). */
export function readPng(bytes) {
  if (bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let at = 8, width = 0, height = 0, channels = 0;
  const parts = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error("only 8-bit RGB(A) PNGs, not interlaced");
    }
    if (type === "IDAT") parts.push(body);
    if (type === "IEND") break;
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const data = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const corner = i >= channels ? previous[i - channels] : 0;
      const p = left + up - corner;
      const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const add = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter];
      row[i] = (row[i] + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      data[o] = row[x * channels];
      data[o + 1] = row[x * channels + 1];
      data[o + 2] = row[x * channels + 2];
      data[o + 3] = channels === 4 ? row[x * channels + 3] : 255;
    }
    previous = row;
  }
  return { width, height, data };
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, tail]);
}

/** An image ({ width, height, data } RGBA) as PNG bytes. */
export function writePng({ width, height, data }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A part of an image, in its own pixels, enlarged `by` times pixel for pixel (for a lens). */
export function crop(image, [x, y, w, h], by = 1) {
  x = Math.max(0, Math.round(x));
  y = Math.max(0, Math.round(y));
  w = Math.min(image.width - x, Math.round(w));
  h = Math.min(image.height - y, Math.round(h));
  const out = { width: w * by, height: h * by, data: Buffer.alloc(w * by * h * by * 4) };
  for (let j = 0; j < h * by; j++)
    for (let i = 0; i < w * by; i++) image.data.copy(out.data, (j * w * by + i) * 4, ((y + Math.floor(j / by)) * image.width + x + Math.floor(i / by)) * 4, ((y + Math.floor(j / by)) * image.width + x + Math.floor(i / by)) * 4 + 4);
  return out;
}

export const pixel = (image, x, y) => {
  const o = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.data[o], image.data[o + 1], image.data[o + 2]];
};
const distance = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/** Where two pictures of the same size differ by more than `threshold` (0–255) within `area`
 * (image pixels; all of it without): how many pixels, and the boxes of the changed rows of
 * pixels joined where they touch. */
export function difference(a, b, { area = [0, 0, a.width, a.height], threshold = 2 } = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error("pictures of different sizes");
  const [x0, y0, w, h] = area.map(Math.round);
  let count = 0;
  const boxes = [];
  for (let y = y0; y < y0 + h; y++) {
    let lo = Infinity, hi = -1;
    for (let x = x0; x < x0 + w; x++) {
      if (distance(pixel(a, x, y), pixel(b, x, y)) > threshold) {
        count++;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    if (hi < 0) continue;
    const last = boxes.at(-1);
    if (last && last.y1 === y - 1 && lo <= last.x1 + 4 && hi >= last.x0 - 4) Object.assign(last, { x0: Math.min(last.x0, lo), x1: Math.max(last.x1, hi), y1: y });
    else boxes.push({ x0: lo, x1: hi, y0: y, y1: y });
  }
  return { count, boxes };
}

// ── A corner's radius ────────────────────────────────────────────────────────────────────────

/** The rounding of a surface's top-left corner as drawn: for each row of pixels down from its
 * top, how far in its edge is (its coverage summed from outside: 0 where the surface starts at
 * the box's edge), against `ground` (outside) and `fill` (inside). `box` in image pixels. Then the
 * radius of the circle those insets fit best (a circle of radius r is in by r − √(r² − (r − y)²)
 * at height y), in image pixels, and the insets themselves. */
export function corner(image, box, { ground, fill, side = "left" } = {}) {
  const [bx, by, , bh] = box;
  const x0 = side === "left" ? Math.round(bx) : Math.round(bx + box[2]) - 1;
  const step = side === "left" ? 1 : -1;
  const span = Math.min(24, Math.round(bh / 2));
  const lum = (c) => c[0] + c[1] + c[2];
  const g = lum(ground), f = lum(fill);
  if (Math.abs(f - g) < 9) return { radius: null, insets: [], contrast: Math.abs(f - g) };
  const insets = [];
  for (let j = 0; j < span; j++) {
    let inset = 0;
    for (let i = 0; i < span; i++) {
      const a = (lum(pixel(image, x0 + i * step, Math.round(by) + j)) - g) / (f - g);
      inset += 1 - Math.min(1, Math.max(0, a));
    }
    insets.push(Number(inset.toFixed(2)));
  }
  let best = null;
  for (let r = 1; r <= span; r += 0.05) {
    let error = 0;
    for (let y = 0; y < insets.length; y++) {
      const c = y + 0.5;
      const want = c < r ? r - Math.sqrt(r * r - (r - c) * (r - c)) : 0;
      error += (insets[y] - want) ** 2;
    }
    if (!best || error < best.error) best = { r, error };
  }
  return { radius: Number(best.r.toFixed(2)), error: Number(best.error.toFixed(3)), insets, contrast: Math.abs(f - g) };
}

// ── The rows' measures ───────────────────────────────────────────────────────────────────────

/** The ink of what is drawn inside `box` (logical pixels) over `ground` (a colour): its left and
 * right edges in logical pixels and its runs (parts apart by more than `gap` logical pixels of
 * nothing), or null where nothing is drawn. */
export function ink(image, box, ground, scale, { threshold = 24, gap = 2.5 } = {}) {
  const [x, y, w, h] = box.map((v) => v * scale);
  const columns = [];
  for (let i = Math.floor(x); i < Math.ceil(x + w); i++) {
    let any = false;
    for (let j = Math.floor(y); j < Math.ceil(y + h) && !any; j++) if (i >= 0 && j >= 0 && i < image.width && j < image.height && distance(pixel(image, i, j), ground) > threshold) any = true;
    columns.push(any);
  }
  const runs = [];
  columns.forEach((on, k) => {
    if (!on) return;
    const at = (Math.floor(x) + k) / scale;
    const last = runs.at(-1);
    if (last && at - last.r <= gap) last.r = at + 1 / scale;
    else runs.push({ l: at, r: at + 1 / scale });
  });
  if (!runs.length) return null;
  return { l: runs[0].l, r: runs.at(-1).r, runs };
}

/** The parts of a row the shell records with CADREGA_SIDEBAR_GEOMETRY (rows.rs), and the signs
 * its row's end has of its own keys (orchestra.rs, computer_mark.rs, the family's count). */
const PARTS = ["lead", "title", "pending", "pr", "suffix", "age", "meta"];

/** Every row and group header drawn, from the shell's places and the picture: its level, its
 * surface against the list (`in`, `out`), its height, the state mark's axis and the title's start
 * from the surface's left edge, the signs of its row's end with the gap before each (ink to ink),
 * and from the last one to the surface's right edge. Logical pixels throughout. */
export function measure(geometry, image) {
  const { placed, scale } = geometry;
  const list = placed["sb-rows"];
  if (!list) throw new Error("the sidebar's list was not drawn (no sb-rows)");
  const [lx, , lw] = list;
  const rows = [];
  const surfaceGround = (box) => pixel(image, (box[0] + 3) * scale, (box[1] + box[3] / 2) * scale);
  for (const [key, box] of Object.entries(placed)) {
    const m = /^chat:([^#]+)$/.exec(key);
    if (!m || box[3] < 20) continue;
    const id = m[1];
    const part = (name) => placed[`${key}#${name}`];
    const ground = surfaceGround(box);
    const familyKey = Object.keys(placed).find((k) => k === `tip:family:${id}` || k.endsWith(`family:${id}`));
    // An original's card overhangs the list (the deck); before the deck, its family's control said so.
    const activity = !!(part("meta") || part("time"));
    const level = activity ? "attivita" : part("age") ? "fork" : familyKey || box[0] - lx < -1 ? "originale" : "solo";
    const signs = [];
    const add = (kind, b) => {
      if (!b) return;
      // A sign's edges are its box, as the guideline measures them: text by its advance, a glyph
      // by its ink (the shell lays glyphs out at their ink); the pixels only tell what is inside.
      const found = ink(image, b, ground, scale);
      if (found) signs.push({ kind, box: b, runs: found.runs, l: b[0], r: b[0] + b[2] });
    };
    add("Pending", part("pending"));
    // «Per dopo»'s bookmark (end.rs `later_sign`): the first sign of Projects' end, of Activity's second line.
    add("segnalibro", part("later"));
    add("PR", part("pr"));
    add("progetto", part("suffix"));
    add("Orch", placed[`orchestra:${id}`] ?? Object.entries(placed).find(([k]) => k.startsWith("orchestra") && k.endsWith(id))?.[1]);
    add("fork", familyKey && placed[familyKey]);
    add("Mac", placed[`tip:computer:${id}`]);
    add("fork", !familyKey ? part("tail") : null);
    add("età", part("age"));
    add("progetto", part("project"));
    add("tempo", part("time"));
    signs.sort((a, b) => a.l - b.l);
    const lead = part("lead");
    const title = part("title");
    const mark = lead ? ink(image, lead, ground, scale) : null;
    const titleInk = title ? ink(image, title, ground, scale) : null;
    const meta = part("meta");
    // Activity's second line: everything drawn below the first line's 22 (from its top, 7.5).
    const lower = (sgn) => (meta ? sgn.box[1] >= meta[1] : activity && sgn.box[1] - box[1] > 22);
    const first = signs.filter((sgn) => !lower(sgn));
    const second = signs.filter(lower);
    const provider = part("provider");
    // A title cut at its box shows ink to the box's end (its fade); whole, to its last letter.
    const cut = !!(title && titleInk && titleInk.r >= title[0] + title[2] - 1.5);
    const titleEnd = titleInk ? Math.min(titleInk.r, title[0] + title[2]) : title ? title[0] + title[2] : box[0];
    const end = first.length ? first.at(-1).r : titleEnd;
    rows.push({
      id: id.replace(/^.*\/chat\//, ""), computer: id.includes("/chat/"), level, cut, y: box[1], in: box[0] - lx, out: lx + lw - (box[0] + box[2]), h: box[3],
      mark: mark ? (mark.l + mark.r) / 2 - box[0] : null,
      markX: mark ? (mark.l + mark.r) / 2 - lx : null,
      titleIn: title ? title[0] - box[0] : null,
      titleX: title ? title[0] - lx : null,
      signs: first.map((s, i) => ({ kind: s.kind, gap: s.l - (i ? first[i - 1].r : titleEnd), inner: s.runs.length > 1 ? s.runs[1].l - s.runs[0].r : null, rightX: lx + lw - s.r })),
      // The right margin says something only where a sign or a cut title reaches it.
      pad: first.length || cut ? box[0] + box[2] - end : null,
      endX: first.length ? lx + lw - end : null,
      meta: meta ? { top: meta[1] - box[1], ...(ink(image, meta, ground, scale) ?? {}) } : null,
      sel: box[0] - lx < -1,
      provider: provider ? provider[0] + provider[2] / 2 - box[0] : null,
      providerY: provider ? provider[1] + provider[3] / 2 - box[1] : null,
      two: second.map((sgn, i) => ({ kind: sgn.kind, gap: sgn.l - (i ? second[i - 1].r : box[0]), inner: sgn.runs.length > 1 ? sgn.runs[1].l - sgn.runs[0].r : null })),
      // The second line's end: its pull request and Orchestra on the thread (the name and the
      // time stand on the titles' column, the room between them and the end is free).
      pad2: second.length && !["progetto", "tempo"].includes(second.at(-1).kind) ? box[0] + box[2] - second.at(-1).r : null,
    });
  }
  for (const [key, box] of Object.entries(placed)) {
    if (!/^group:/.test(key)) continue;
    const found = ink(image, box, surfaceGround(box), scale);
    rows.push({ id: key.slice(6).replace(/^.*\/project\//, "⌂ "), level: "gruppo", y: box[1], in: box[0] - lx, out: lx + lw - (box[0] + box[2]), h: box[3], titleX: found ? found.l - lx : null, signs: [], pad: found ? box[0] + box[2] - found.r : null });
  }
  return rows.sort((a, b) => a.y - b.y);
}

/** The guideline's numbers (r9-sidebar: mazzo.css, fine-riga.css, activity.css), from the
 * list's own box: the state mark's axis, the titles' start, the right thread of the last sign,
 * the original's overhang, Activity's row, the gaps between signs and inside one. */
export const GUIDELINE = { markX: 17, titleX: 37, endX: 11, overhang: 4, activityRow: 56, gap: 10, gapIn: 4 };

const q = (v) => (v == null ? "–" : (Math.round(v * 4) / 4).toFixed(2).replace(/\.?0+$/, ""));

/** The rows as text, then per level the distinct values of each measure (one value is a rule,
 * several are not), then the list's columns against the guideline's. */
export function report(rows) {
  const lines = [];
  lines.push("(@: di un Computer collegato; …: titolo tagliato)");
  lines.push("livello     riga                   in  out    h  mark title | [distacco] segno (dentro) … → pad");
  for (const r of rows) {
    const signs = r.signs.map((s) => `[${q(s.gap)}] ${s.kind}${s.inner != null ? ` (${q(s.inner)})` : ""}`).join(" ");
    const two = (r.two ?? []).map((s) => `[${q(s.gap)}] ${s.kind}${s.inner != null ? ` (${q(s.inner)})` : ""}`).join(" ");
    lines.push(`${(r.level + (r.computer ? "@" : "") + (r.sel && r.level === "attivita" ? "*" : "")).padEnd(11)} ${(r.cut ? "…" : "") + r.id.slice(-20).padEnd(20)} ${q(r.in).padStart(4)} ${q(r.out).padStart(4)} ${q(r.h).padStart(4)} ${q(r.mark).padStart(5)} ${q(r.titleIn).padStart(5)} | ${signs} → ${q(r.pad)}${two ? `  ‖ ${two} → ${q(r.pad2)}` : ""}`);
  }
  const tally = (values, label) => {
    const seen = new Map();
    for (const v of values) if (v != null && !Number.isNaN(v)) seen.set(q(v), (seen.get(q(v)) ?? 0) + 1);
    if (!seen.size) return;
    const parts = [...seen].sort((a, b) => b[1] - a[1]).map(([v, k]) => `${v} (×${k})`);
    lines.push(`  ${label.padEnd(44)} ${parts.length > 1 ? "≠ " : "  "}${parts.join("   ")}`);
  };
  lines.push("", "Per livello (≠ = più valori per la stessa misura):");
  for (const level of [...new Set(rows.map((r) => r.level))]) {
    const of = rows.filter((r) => r.level === level);
    lines.push(`${level} (${of.length})`);
    tally(of.map((r) => r.in), "rientro della superficie a sinistra");
    tally(of.map((r) => r.out), "rientro della superficie a destra");
    tally(of.map((r) => r.h), "altezza");
    tally(of.map((r) => r.mark), "bordo → asse del segno di stato");
    tally(of.map((r) => r.titleIn), "bordo → titolo");
    const firsts = of.filter((r) => r.signs.length).map((r) => r.signs[0].gap);
    if (firsts.length) lines.push(`  ${"titolo → primo segno (il minimo)".padEnd(44)}   ${q(Math.min(...firsts))}`);
    tally(of.filter((r) => r.signs.length && r.cut).map((r) => r.signs[0].gap), "titolo tagliato → primo segno");
    tally(of.flatMap((r) => r.signs.slice(1).map((s) => s.gap)), "fra due segni");
    tally(of.flatMap((r) => r.signs.map((s) => s.inner)), "dentro un segno");
    tally(of.map((r) => r.pad), "ultimo segno (o titolo) → bordo destro");
    tally(of.map((r) => r.meta?.top), "seconda linea: dall'alto della riga");
    tally(of.map((r) => r.provider), "bordo → asse del provider");
    tally(of.map((r) => r.providerY), "alto della riga → asse del provider");
    tally(of.filter((r) => r.two?.length).map((r) => r.two[0].gap), "seconda linea: bordo → progetto");
    tally(of.flatMap((r) => (r.two ?? []).slice(1).filter((s, i) => r.two[i].kind !== "tempo").map((s) => s.gap)), "seconda linea: fra due segni (il tempo escluso)");
    tally(of.map((r) => r.pad2), "seconda linea: ultimo segno → bordo destro");
  }
  const real = rows.filter((r) => r.level !== "gruppo");
  lines.push("", `Colonne della lista (linea guida: segno ${GUIDELINE.markX}, titoli ${GUIDELINE.titleX}, filo destro ${GUIDELINE.endX}, sbalzo ${GUIDELINE.overhang}, riga di Activity ${GUIDELINE.activityRow}, distacchi ${GUIDELINE.gap} e ${GUIDELINE.gapIn}):`);
  tally(real.map((r) => r.markX), "asse dei segni di stato");
  tally(rows.map((r) => r.titleX), "inizio dei titoli (e delle etichette)");
  tally(real.map((r) => r.endX), "filo destro dell'ultimo segno");
  return lines.join("\n");
}
