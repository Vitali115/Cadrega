// The judge between two timelines (docs/shell.md, "The timeline: the corpus and the judge"):
// the web build's (scripts/shell/timeline-reference.mjs) and a native renderer's, each a
// folder of PNGs and geometry files (scripts/shell/timeline-corpus/geometry.schema.json)
// for the same corpus renders.
//
//   node scripts/shell/timeline-compare.mjs <web> <native> [out=<dir>] [tolerance=1] [threshold=40] [share=0.002] [only=<chat>,…] [--common]
//   node scripts/shell/timeline-compare.mjs --self-check <web> [out=<dir>]
//
// For each render both have, block by block (blocks are matched in order, by role and
// text, so one missing block does not shift the rest): blocks missing or extra; line breaks
// that differ (the words each line ends with); bounds and baselines further apart than
// `tolerance` px; resolved styles that differ; and the pixels of each visible block, each
// side cut at its own bounds, a pixel differing when a channel is off by more than
// `threshold` (of 255) and no pixel within one device pixel of it on the other side is
// close (antialiasing), a block failing past `share` of its pixels. Writes report.md (a
// table per render), verdict.json, and <render>.diff.png where pixels differ; exits 1 when
// any render fails. --self-check compares the web with itself (nothing may differ) and with
// a copy changed on purpose (each change must be found, and nothing else).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const root = resolve(new URL("../..", import.meta.url).pathname);
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const positional = args.filter((a) => !a.includes("=") && !a.startsWith("--"));
const settings = {
  tolerance: Number(option("tolerance", "1")),
  threshold: Number(option("threshold", "40")),
  share: Number(option("share", "0.002")),
  only: option("only", "").split(",").filter(Boolean),
  /** Only the renders both folders have (a second run of a few chats against a whole one). */
  common: args.includes("--common"),
};

// ── PNG, as Chromium writes it: 8 bits, RGB or RGBA, not interlaced ──
export function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let at = 8,
    width = 0,
    height = 0,
    type = 0;
  const data = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at),
      kind = buffer.toString("latin1", at + 4, at + 8),
      body = buffer.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      type = body[9];
      if (body[8] !== 8 || ![2, 6].includes(type) || body[12]) throw new Error("only 8-bit RGB(A), not interlaced");
    } else if (kind === "IDAT") data.push(body);
    else if (kind === "IEND") break;
    at += 12 + length;
  }
  const channels = type === 6 ? 4 : 3,
    stride = width * channels,
    raw = inflateSync(Buffer.concat(data)),
    out = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)],
      line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
      current = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? current[i - channels] : 0,
        b = previous[i],
        c = i >= channels ? previous[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      current[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o] = current[x * channels];
      out[o + 1] = current[x * channels + 1];
      out[o + 2] = current[x * channels + 2];
      out[o + 3] = channels === 4 ? current[x * channels + 3] : 255;
    }
    previous = current;
  }
  return { width, height, data: out };
}
export function encodePng({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const chunk = (kind, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(kind, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

// ── Reading a folder ──
/** The renders of a folder: its manifest's, or every geometry file in it. */
function renders(dir) {
  const found = new Map();
  const manifest = join(dir, "manifest.json");
  const names = existsSync(manifest)
    ? JSON.parse(readFileSync(manifest, "utf8")).renders.map((r) => r.geometry)
    : readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "verdict.json");
  for (const file of names) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    const g = JSON.parse(readFileSync(path, "utf8"));
    if (g.schema !== "cadrega.timeline-geometry/1") continue;
    for (const key of ["chat", "view", "theme", "width", "scale", "image", "styles", "rows"]) if (g[key] === undefined) throw new Error(`${path}: no ${key}`);
    found.set(`${g.chat}.${g.view}.${g.theme}.${g.width}`, { dir, file, geometry: g });
  }
  return found;
}

// ── Values ──
const px = (v) => (v === "normal" ? 0 : typeof v === "number" ? v : /^-?[\d.]+(px)?$/.test(String(v).trim()) ? parseFloat(v) : NaN);
function colour(v) {
  const s = String(v ?? "").trim();
  let m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4]];
  m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(s);
  if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]];
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), m[2] ? parseInt(m[2], 16) / 255 : 1];
  if (s === "transparent") return [0, 0, 0, 0];
  return null;
}
const firstFamily = (v) => String(v ?? "").split(",")[0].trim().replace(/^["']|["']$/g, "").toLowerCase();
/** The properties the judge compares, and how. */
const STYLE = {
  fontFamily: (a, b) => firstFamily(a) === firstFamily(b),
  fontSize: "px",
  fontWeight: (a, b) => Number(a) === Number(b),
  fontStyle: "text",
  lineHeight: "px",
  letterSpacing: "px",
  color: "colour",
  backgroundColor: "colour",
  ...Object.fromEntries(["Top", "Right", "Bottom", "Left"].flatMap((s) => [[`border${s}Width`, "px"], [`border${s}Color`, "border"], [`padding${s}`, "px"]])),
  ...Object.fromEntries(["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((c) => [`border${c}Radius`, "px"])),
  opacity: (a, b) => Math.abs(Number(a) - Number(b)) < 0.01,
  textDecorationLine: "text",
  textAlign: (a, b) => String(a).replace("start", "left") === String(b).replace("start", "left"),
  whiteSpace: "text",
};
function same(kind, a, b, sa, sb, prop) {
  if (typeof kind === "function") return kind(a, b);
  if (kind === "px") {
    const x = px(a),
      y = px(b);
    return Number.isNaN(x) || Number.isNaN(y) ? String(a) === String(b) : Math.abs(x - y) < 0.02;
  }
  if (kind === "colour" || kind === "border") {
    // A border's colour matters only where there is a border.
    if (kind === "border" && px(sa[prop.replace("Color", "Width")]) === 0 && px(sb[prop.replace("Color", "Width")]) === 0) return true;
    const x = colour(a),
      y = colour(b);
    if (!x || !y) return String(a) === String(b);
    if (x[3] === 0 && y[3] === 0) return true;
    return x.every((v, i) => Math.abs(v - y[i]) <= (i === 3 ? 0.01 : 1));
  }
  return String(a) === String(b);
}
function styleDifferences(sa, sb) {
  const out = [];
  if (!sa || !sb) return out;
  for (const [prop, kind] of Object.entries(STYLE)) {
    if (sa[prop] === undefined || sb[prop] === undefined) continue;
    if (!same(kind, sa[prop], sb[prop], sa, sb, prop)) out.push({ prop, web: sa[prop], native: sb[prop] });
  }
  return out;
}

// ── Matching ──
/** Longest common subsequence of two lists by signature: pairs of indices, in order. */
function align(a, b, sign) {
  const sa = a.map(sign),
    sb = b.map(sign),
    n = a.length,
    m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = sa[i] === sb[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m; )
    if (sa[i] === sb[j]) pairs.push([i++, j++]);
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  return pairs;
}
/** Rows are matched by their identity in the data when both sides give it, else by kind and first text. */
const rowSigns = (a, b) =>
  [...a, ...b].every((row) => row.key) ? (row) => `${row.type}|${row.key}` : (row) => `${row.type}|${(row.blocks.find((x) => x.text)?.text ?? "").slice(0, 60)}`;
const blockSign = (block) => `${block.role}|${(block.text ?? "").slice(0, 80)}`;
const lastWord = (text) => {
  const t = String(text ?? "").trim(),
    words = t.split(" ");
  return words.length > 1 ? words.at(-1) : [...t].slice(-8).join("");
};

// ── Pixels ──
function pixelDifference(ia, ib, ba, bb, scale, threshold) {
  const w = Math.floor(Math.min(ba.w, bb.w) * scale),
    h = Math.floor(Math.min(ba.h, bb.h) * scale);
  const ax = Math.round(ba.x * scale),
    ay = Math.round(ba.y * scale),
    bx = Math.round(bb.x * scale),
    by = Math.round(bb.y * scale);
  const at = (img, x, y) => (x < 0 || y < 0 || x >= img.width || y >= img.height ? -1 : (y * img.width + x) * 4);
  const close = (img1, o1, img2, x2, y2) => {
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const o2 = at(img2, x2 + dx, y2 + dy);
        if (o2 < 0) continue;
        if (Math.max(Math.abs(img1.data[o1] - img2.data[o2]), Math.abs(img1.data[o1 + 1] - img2.data[o2 + 1]), Math.abs(img1.data[o1 + 2] - img2.data[o2 + 2])) <= threshold) return true;
      }
    return false;
  };
  let differing = 0,
    total = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const oa = at(ia, ax + x, ay + y),
        ob = at(ib, bx + x, by + y);
      if (oa < 0 || ob < 0) continue;
      total++;
      const d = Math.max(Math.abs(ia.data[oa] - ib.data[ob]), Math.abs(ia.data[oa + 1] - ib.data[ob + 1]), Math.abs(ia.data[oa + 2] - ib.data[ob + 2]));
      if (d <= threshold) continue;
      // Antialiasing: an edge one device pixel away on either side is the same edge.
      if (close(ia, oa, ib, bx + x, by + y) && close(ib, ob, ia, ax + x, ay + y)) continue;
      differing++;
    }
  return { differing, total };
}

/** One render, web against native: the issues, by kind. */
export function compareRender(name, web, native, images, opts = settings) {
  const issues = [];
  const add = (kind, key, role, detail, a = "", b = "") => issues.push({ kind, key, role, detail, web: a, native: b });
  const wg = web.geometry,
    ng = native.geometry;
  if (Math.abs(wg.timeline.height - ng.timeline.height) > opts.tolerance) add("bounds", "timeline", "timeline", "height", wg.timeline.height, ng.timeline.height);
  const rowSign = rowSigns(wg.rows, ng.rows);
  const rowPairs = align(wg.rows, ng.rows, rowSign);
  const pairedW = new Set(rowPairs.map(([i]) => i)),
    pairedN = new Set(rowPairs.map(([, j]) => j));
  wg.rows.forEach((row, i) => !pairedW.has(i) && add("missing", `r${row.index}`, `row.${row.type}`, `row and its ${row.blocks.length} blocks`, rowSign(row)));
  ng.rows.forEach((row, j) => !pairedN.has(j) && add("extra", `r${row.index}`, `row.${row.type}`, `row and its ${row.blocks.length} blocks`, "", rowSign(row)));
  const { web: ia, native: ib } = images;
  let compared = 0;
  for (const [i, j] of rowPairs) {
    const wr = wg.rows[i],
      nr = ng.rows[j];
    const pairs = align(wr.blocks, nr.blocks, blockSign);
    const pw = new Set(pairs.map(([x]) => x)),
      pn = new Set(pairs.map(([, y]) => y));
    wr.blocks.forEach((b, x) => !pw.has(x) && add("missing", b.key, b.role, b.visible === false ? "laid out, not seen" : "", (b.text ?? "").slice(0, 60)));
    nr.blocks.forEach((b, y) => !pn.has(y) && add("extra", b.key, b.role, "", "", (b.text ?? "").slice(0, 60)));
    for (const [x, y] of pairs) {
      const a = wr.blocks[x],
        b = nr.blocks[y];
      compared++;
      const d = ["x", "y", "w", "h"].map((k) => b.bounds[k] - a.bounds[k]);
      if (d.some((v) => Math.abs(v) > opts.tolerance))
        add("bounds", a.key, a.role, ["x", "y", "w", "h"].filter((_, k) => Math.abs(d[k]) > opts.tolerance).map((k, _, all) => `${k} ${d[["x", "y", "w", "h"].indexOf(k)] > 0 ? "+" : ""}${d[["x", "y", "w", "h"].indexOf(k)].toFixed(2)}`).join(", "), box(a.bounds), box(b.bounds));
      const la = a.lines ?? [],
        lb = b.lines ?? [];
      if (la.length || lb.length) {
        const k = la.findIndex((l, n) => l.text !== lb[n]?.text);
        if (k >= 0 || la.length !== lb.length) {
          const n = k >= 0 ? k : Math.min(la.length, lb.length);
          add("line-break", a.key, a.role, `${la.length} lines against ${lb.length}; line ${n + 1} ends`, la[n] ? `«${lastWord(la[n].text)}»` : "—", lb[n] ? `«${lastWord(lb[n].text)}»` : "—");
        } else {
          const worst = la.reduce((m, l, n) => Math.max(m, Math.abs(l.baseline - lb[n].baseline)), 0);
          if (worst > opts.tolerance) {
            const n = la.findIndex((l, q) => Math.abs(l.baseline - lb[q].baseline) === worst);
            add("baseline", a.key, a.role, `line ${n + 1} of ${la.length}, ${(lb[n].baseline - la[n].baseline).toFixed(2)} px`, la[n].baseline, lb[n].baseline);
          }
        }
      }
      for (const s of styleDifferences(wg.styles[a.style], ng.styles[b.style])) add("style", a.key, a.role, s.prop, s.web, s.native);
      const ra = a.runs ?? [],
        rb = b.runs ?? [];
      for (const [p, q] of align(ra, rb, (r) => r.text.replace(/\s+/g, " ").trim()))
        for (const s of styleDifferences(wg.styles[ra[p].style], ng.styles[rb[q].style])) add("style", a.key, ra[p].role ?? a.role, `${s.prop} of «${ra[p].text.trim().slice(0, 24)}»`, s.web, s.native);
      if (ia && ib && a.visible !== false && b.visible !== false && a.bounds.w > 0 && a.bounds.h > 0) {
        const { differing, total } = pixelDifference(ia, ib, a.bounds, b.bounds, wg.scale, opts.threshold);
        if (total && differing > Math.max(4, opts.share * total)) add("pixels", a.key, a.role, `${differing} of ${total} device px (${((100 * differing) / total).toFixed(2)} %)`);
      }
    }
  }
  const counts = Object.fromEntries(["missing", "extra", "line-break", "bounds", "baseline", "style", "pixels"].map((k) => [k, issues.filter((i) => i.kind === k).length]));
  return { name, pass: issues.length === 0, rows: [wg.rows.length, ng.rows.length], blocks: compared, counts, issues };
}
const box = (b) => `${b.x}, ${b.y}, ${b.w}×${b.h}`;

/** The pixels that differ where both pictures are the same size, in red over the web's, dimmed. */
function diffImage(ia, ib, threshold) {
  if (ia.width !== ib.width || ia.height !== ib.height) return null;
  const out = new Uint8Array(ia.data.length);
  let any = false;
  for (let o = 0; o < out.length; o += 4) {
    const d = Math.max(Math.abs(ia.data[o] - ib.data[o]), Math.abs(ia.data[o + 1] - ib.data[o + 1]), Math.abs(ia.data[o + 2] - ib.data[o + 2]));
    if (d > threshold) {
      out.set([255, 0, 64, 255], o);
      any = true;
    } else out.set([ia.data[o] >> 2, ia.data[o + 1] >> 2, ia.data[o + 2] >> 2, 255], o);
  }
  return any ? { width: ia.width, height: ia.height, data: out } : null;
}

/** Two folders: every render both have, the report and the verdict in `out`. */
export function compareFolders(webDir, nativeDir, out, opts = settings, quiet = false) {
  const web = renders(webDir),
    native = renders(nativeDir);
  mkdirSync(out, { recursive: true });
  const results = [];
  const names = [...new Set([...web.keys(), ...native.keys()])].filter((n) => (!opts.only.length || opts.only.includes(n.split(".")[0])) && (!opts.common || (web.has(n) && native.has(n)))).sort();
  for (const name of names) {
    const a = web.get(name),
      b = native.get(name);
    if (!a || !b) {
      results.push({ name, pass: false, counts: {}, issues: [{ kind: a ? "missing" : "extra", key: name, role: "render", detail: a ? "no native render" : "no web render" }] });
      continue;
    }
    const images = {
      web: decodePng(readFileSync(join(a.dir, a.geometry.image))),
      native: decodePng(readFileSync(join(b.dir, b.geometry.image))),
    };
    const result = compareRender(name, a, b, images, opts);
    if (!result.pass) {
      const diff = diffImage(images.web, images.native, opts.threshold);
      if (diff) writeFileSync(join(out, `${name}.diff.png`), encodePng(diff));
    }
    results.push(result);
    if (!quiet) console.log(`${result.pass ? "same" : "DIFFERS"}  ${name}${result.pass ? "" : `: ${Object.entries(result.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ")}`}`);
  }
  const verdict = { schema: "cadrega.timeline-verdict/1", web: webDir, native: nativeDir, settings: opts, pass: results.length > 0 && results.every((r) => r.pass), renders: results };
  writeFileSync(join(out, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");
  writeFileSync(join(out, "report.md"), report(verdict));
  return verdict;
}

const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 90);
function report(verdict) {
  const kinds = ["missing", "extra", "line-break", "bounds", "baseline", "style", "pixels"];
  const s = verdict.settings;
  let md = `# Timeline: web against native\n\nWeb \`${verdict.web}\`, native \`${verdict.native}\`. Tolerance ${s.tolerance} px; a pixel differs past ${s.threshold}/255 with no close pixel within one device pixel; a block fails past ${(s.share * 100).toFixed(2)} % of its pixels.\n\n**${verdict.pass ? "Same" : "Different"}**: ${verdict.renders.filter((r) => r.pass).length} of ${verdict.renders.length} renders without a difference.\n\n`;
  md += `| Render | Rows | Blocks | ${kinds.join(" | ")} | Verdict |\n| --- | --- | --- | ${kinds.map(() => "---:").join(" | ")} | --- |\n`;
  for (const r of verdict.renders) md += `| ${r.name} | ${(r.rows ?? []).join(" / ")} | ${r.blocks ?? ""} | ${kinds.map((k) => r.counts[k] || "").join(" | ")} | ${r.pass ? "same" : "differs"} |\n`;
  for (const r of verdict.renders.filter((r) => !r.pass)) {
    md += `\n## ${r.name}\n\n| Block | Role | Issue | Detail | Web | Native |\n| --- | --- | --- | --- | --- | --- |\n`;
    for (const i of r.issues.slice(0, 80)) md += `| ${cell(i.key)} | ${cell(i.role)} | ${i.kind} | ${cell(i.detail)} | ${cell(i.web)} | ${cell(i.native)} |\n`;
    if (r.issues.length > 80) md += `\n…and ${r.issues.length - 80} more in verdict.json.\n`;
  }
  return md;
}

// ── The self-check: the judge against the web itself, and against a copy changed on purpose ──
function selfCheck(webDir, out) {
  const fail = (m) => {
    console.log(`FAIL  ${m}`);
    failed = true;
  };
  let failed = false;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // 1. The web against itself: nothing may differ.
  const itself = compareFolders(webDir, webDir, join(out, "itself"), settings, true);
  const differences = itself.renders.reduce((n, r) => n + r.issues.length, 0);
  console.log(`web against itself: ${itself.renders.length} renders, ${differences} differences`);
  if (!itself.pass) fail(`the web differs from itself: ${differences} differences`);
  // 2. A copy changed on purpose, one change of each kind, each in a render of its own.
  const copy = join(out, "perturbed");
  cpSync(webDir, copy, { recursive: true });
  const all = renders(copy);
  const names = [...all.keys()].sort();
  const expected = [];
  const pick = (test) => {
    for (const name of names) {
      if (expected.some((e) => e.name === name)) continue;
      const { geometry } = all.get(name);
      for (const row of geometry.rows) for (const block of row.blocks) if (test(block)) return { name, geometry, row, block };
    }
    throw new Error("no render to change");
  };
  const textual = (b) => b.visible !== false && (b.lines?.length ?? 0) >= 2 && b.role === "md.paragraph" && b.bounds.w > 60;
  {
    const { name, row, block } = pick(textual);
    row.blocks.splice(row.blocks.indexOf(block), 1);
    expected.push({ name, kind: "missing", key: block.key, what: "a paragraph taken out" });
  }
  {
    const { name, row, block } = pick(textual);
    row.blocks.splice(row.blocks.indexOf(block) + 1, 0, { ...block, key: `${block.key}-extra`, role: "md.paragraph", text: "Un paragrafo in più.", lines: [], runs: [] });
    expected.push({ name, kind: "extra", key: `${block.key}-extra`, what: "a paragraph added" });
  }
  {
    const { name, block } = pick(textual);
    block.bounds = { ...block.bounds, x: block.bounds.x + 3 };
    expected.push({ name, kind: "bounds", key: block.key, what: "a paragraph moved 3 px right" });
  }
  {
    const { name, block } = pick(textual);
    const [first, second] = block.lines;
    const word = lastWord(first.text);
    first.text = first.text.slice(0, -word.length).trim();
    second.text = `${word} ${second.text}`;
    expected.push({ name, kind: "line-break", key: block.key, what: `«${word}» moved to the second line` });
  }
  {
    const { name, geometry, block } = pick((b) => textual(b) && b.runs?.length);
    const style = { ...geometry.styles[block.runs[0].style], color: "rgb(255, 0, 255)" };
    geometry.styles.push(style);
    block.runs[0].style = geometry.styles.length - 1;
    expected.push({ name, kind: "style", key: block.key, what: "a run's colour changed" });
  }
  {
    const { name, geometry, block } = pick(textual);
    const path = join(copy, geometry.image),
      image = decodePng(readFileSync(path));
    const s = geometry.scale,
      x0 = Math.round((block.bounds.x + 4) * s),
      y0 = Math.round((block.bounds.y + 4) * s);
    for (let y = y0; y < y0 + 12 * s; y++) for (let x = x0; x < x0 + 40 * s; x++) image.data.set([255, 0, 255, 255], (y * image.width + x) * 4);
    writeFileSync(path, encodePng(image));
    const patch = { x: block.bounds.x + 4, y: block.bounds.y + 4, w: 40, h: 12 };
    expected.push({ name, kind: "pixels", key: block.key, patch, what: "a 40×12 px patch painted over a paragraph" });
  }
  for (const name of new Set(expected.map((e) => e.name))) {
    const { file, geometry } = all.get(name);
    writeFileSync(join(copy, file), JSON.stringify(geometry));
  }
  const perturbed = compareFolders(webDir, copy, join(out, "perturbed-verdict"), settings, true);
  const original = renders(webDir);
  const boundsOf = (name, key) => original.get(name)?.geometry.rows.flatMap((r) => r.blocks).find((b) => b.key === key)?.bounds;
  const holds = (b, p) => b && b.x <= p.x && b.y <= p.y && b.x + b.w >= p.x + p.w && b.y + b.h >= p.y + p.h;
  console.log("\n| Change | Render | Expected | Found |\n| --- | --- | --- | --- |");
  for (const e of expected) {
    const r = perturbed.renders.find((x) => x.name === e.name);
    const found = r?.issues.filter((i) => i.kind === e.kind && i.key === e.key) ?? [];
    console.log(`| ${e.what} | ${e.name} | ${e.kind} on ${e.key} | ${found.length ? found.map((i) => `${i.kind}: ${i.detail} ${i.web ?? ""} → ${i.native ?? ""}`.trim()).join("; ") : "**nothing**"} |`);
    if (!found.length) fail(`${e.what} (${e.name}) not found`);
    // Nothing else, but what follows from the change itself: a block moved shows its pixels
    // moved, and a patch shows in the blocks around it too.
    const others = (r?.issues ?? []).filter((i) => !(i.key === e.key || (e.patch && i.kind === "pixels" && holds(boundsOf(e.name, i.key), e.patch))));
    if (others.length) fail(`${e.name}: ${others.length} other differences, first ${others[0].kind} on ${others[0].key}`);
  }
  const untouched = perturbed.renders.filter((r) => !expected.some((e) => e.name === r.name) && !r.pass);
  if (untouched.length) fail(`${untouched.length} renders that were not changed differ`);
  console.log(`\nperturbed: ${perturbed.renders.length - untouched.length - new Set(expected.map((e) => e.name)).size} renders untouched and the same; reports in ${out}`);
  console.log(failed ? "self-check FAILED" : "self-check passed");
  return !failed;
}

if (process.argv[1] && basename(process.argv[1]) === "timeline-compare.mjs") {
  if (args.includes("--self-check")) {
    const web = resolve(positional[0] ?? join(root, ".test-data/timeline-reference/web"));
    process.exit(selfCheck(web, resolve(option("out", join(root, ".test-data/timeline-compare/self-check")))) ? 0 : 1);
  }
  if (positional.length < 2) {
    console.error("usage: timeline-compare.mjs <web> <native> [out=<dir>] | --self-check <web>");
    process.exit(2);
  }
  const out = resolve(option("out", join(root, ".test-data/timeline-compare/latest")));
  const verdict = compareFolders(resolve(positional[0]), resolve(positional[1]), out);
  console.log(`${verdict.pass ? "same" : "different"}: ${out}/report.md`);
  process.exit(verdict.pass ? 0 : 1);
}
