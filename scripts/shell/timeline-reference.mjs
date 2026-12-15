import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry();
// The web timeline, pictured and measured (docs/shell.md, "The timeline: the corpus and the
// judge"): every chat of the corpus alone in its chat surface (`/?surface=chat&conversation=<id>`),
// at fixed widths, in the dark look (the live look: Fumé) and in the light one, at zoom 1 and
// device scale 2, with the page's clock frozen at the corpus's moment and every animation
// settled. The page is shown as the shell shows it: a column of a larger window, whose size
// the page is told (`window` in the surface's context), so its media queries are answered for
// the window and its container queries for the column (surfaces/media.ts). The window is
// `window=WxH`, or by default 1440×900, wider by what a column wider than 1120 needs (the
// sidebar's 320 beside it). For each render: a PNG of the whole timeline (the page is made as tall as the
// timeline, so nothing scrolls and nothing is left out by the virtual list) and a geometry
// JSON (scripts/shell/timeline-corpus/geometry.schema.json): every row, every block of the
// Markdown and of the work log with its bounds, each text run's line boxes, and the resolved
// style of each.
//
//   pnpm build
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/timeline-reference.mjs \
//     [out=.test-data/timeline-reference/web] [corpus=.test-data/timeline-corpus] \
//     [widths=380,520,760,1100] [themes=dark,light] [only=corpus-prosa,corpus-lavoro] [views=compact]
//     [window=1440x900] [icons=1] [clicks=<selector>|<selector>] [focus=<selector>]
//
// Without a corpus folder the corpus is written first (scripts/shell/timeline-corpus.mjs).
// Writes <out>/<chat>.<view>.<theme>.<width>.png and .json, and <out>/manifest.json.
import { app, BrowserWindow } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(new URL("../..", import.meta.url).pathname);
const args = process.argv.slice(2).filter((a) => a !== "--");
const option = (name, fallback) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const list = (name, fallback) => option(name, fallback).split(",").filter(Boolean);
const out = resolve(option("out", join(root, ".test-data/timeline-reference/web")));
const corpusDir = resolve(option("corpus", join(root, ".test-data/timeline-corpus")));
const widths = list("widths", "380,520,760,1100").map(Number);
/** The shell's window around a column `width` wide, in CSS px. */
const fixedWindow = option("window", "")
  .split("x")
  .filter(Boolean)
  .map(Number);
if (fixedWindow.length && (fixedWindow.length !== 2 || !fixedWindow.every((v) => v > 0))) { console.error("invalid window size"); process.exit(79); }
const windowFor = (width) => (fixedWindow.length ? fixedWindow : [Math.max(1440, width + 320), 900]);
const themes = list("themes", "dark,light");
const only = list("only", "");
const views = list("views", "");
// Added by the work log (marked): the setting's leading icons, presses before the picture
// (`|` between selectors; each clicks every match), and a keyboard focus (`:focus-visible`).
const icons = option("icons", "") === "1";
const clicks = option("clicks", "").split("|").filter(Boolean);
const focusOn = option("focus", "");
// stills=1: the pages agents showed as their stills (the visual gate's live limit 0), as a
// page out of the live pool is drawn; for the native list's stills.
const stillsOnly = option("stills", "") === "1";
const SCALE = 2;
/** The tallest page made, in CSS px (32,000 device px; 7,128 is checked to draw whole). A
 * taller timeline is refused: the corpus keeps its chats under it. */
const MAX_PAGE = 16000;

// A profile of its own (no zoom or storage from another run) and the scale fixed, whatever
// the display: both before the app is ready.
const profile = mkdtempSync(join(tmpdir(), "cadrega-timeline-profile-"));
app.setPath("userData", profile);
app.commandLine.appendSwitch("force-device-scale-factor", String(SCALE));
// The corpus's time zone and locale, for every renderer launched from here on.
{
  const known = existsSync(join(corpusDir, "corpus.json")) ? JSON.parse(readFileSync(join(corpusDir, "corpus.json"), "utf8")) : {};
  process.env.TZ = known.timeZone ?? "Europe/Rome";
  app.commandLine.appendSwitch("lang", known.locale ?? "it-IT");
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const debug = process.env.TIMELINE_DEBUG ? (...a) => appendFileSync(process.env.TIMELINE_DEBUG, `[${new Date().toISOString().slice(11, 19)}] ${a.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ")}\n`) : () => {};

function startCore(data) {
  const core = spawn("node", ["dist/core/core.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      CADREGA_DATA_DIR: data,
      CADREGA_WORKSPACE: data,
      CADREGA_DEMO: "1",
      CADREGA_FROZEN_RUNS: "1",
      CADREGA_USAGE: "0",
      CADREGA_PULL_REQUESTS: "0",
      ELECTRON_RUN_AS_NODE: undefined,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const address = new Promise((ok, fail) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /Cadrega 3: (\S+)/.exec(text);
      if (found) ok(found[1]);
    });
    core.on("exit", (code) => fail(new Error(`the core stopped (${code})`)));
  });
  return { core, address };
}

/** Runs in the page before its own scripts: the clock stands still at the corpus's moment, and
 * the page hears from a shell as a surface does: the window it is a column of (the context's
 * `window`), every request taken and dropped. */
const freeze = (now, size) => `(() => {
  const Real = Date, NOW = ${now};
  class Frozen extends Real {
    constructor(...a) { if (a.length) super(...a); else super(NOW); }
    static now() { return NOW; }
  }
  globalThis.Date = Frozen;
  // The activity panel floats over the timeline's corner: closed, as the timeline is the subject.
  try { localStorage.setItem("cadrega.activityPanel", "0"); } catch {}
  const context = { visible: true, window: ${JSON.stringify(size)} };
  window.cadregaDesktop = { shell: { request: async () => {}, onContext: (listener) => (listener(context), () => {}) } };
})()`;

/** In the page: the timeline has rows, its fonts and pictures are in, and nothing has changed for a while. */
async function settled(quiet = 600, limit = 15000) {
  const start = performance.now();
  while (!document.querySelector(".chat-scroll [data-index]") && performance.now() - start < limit) await new Promise((r) => setTimeout(r, 100));
  let last = performance.now();
  const observer = new MutationObserver(() => (last = performance.now()));
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  while (performance.now() - start < limit) {
    await new Promise((r) => setTimeout(r, 100));
    const pictures = [...document.images].every((i) => i.complete);
    if (pictures && document.fonts.status === "loaded" && performance.now() - last > quiet) break;
  }
  observer.disconnect();
  await document.fonts.ready;
  return !!document.querySelector(".chat-scroll [data-index]");
}

/** In the page: what animates comes to rest. Finite animations end; the endless ones (the
 * shimmer, a spinner) stop at their first frame, where the native renderer draws them too. */
async function stillness() {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const endless = new Set();
  for (let round = 0; round < 6; round++) {
    let moving = 0;
    for (const a of document.getAnimations()) {
      const timing = a.effect?.getComputedTiming?.();
      if (timing && timing.endTime === Infinity) {
        if (a.effect?.target) endless.add(a.effect.target);
        if (a.playState !== "paused" || a.currentTime !== 0) {
          a.pause();
          a.currentTime = 0;
          moving++;
        }
      } else if (a.playState === "running") {
        try {
          a.finish();
        } catch {
          a.cancel();
        }
        moving++;
      }
    }
    await frame();
    await frame();
    if (!moving) break;
  }
  document.documentElement.dataset.timelineEndless = String(endless.size);
  for (const el of endless) if (el instanceof Element) el.setAttribute("data-timeline-endless", "");
}

/** In the page: the timeline's geometry (geometry.schema.json). */
function collect() {
  const scroller = document.querySelector(".chat-scroll");
  const list = scroller.firstElementChild ?? scroller;
  const base = scroller.getBoundingClientRect();
  const ox = base.left,
    oy = base.top - scroller.scrollTop;
  const n = (v) => Math.round(v * 100) / 100;
  const bounds = (r) => ({ x: n(r.left - ox), y: n(r.top - oy), w: n(r.width), h: n(r.height) });
  const PROPS = [
    "display", "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "lineHeight", "letterSpacing", "wordSpacing",
    "fontFeatureSettings", "fontVariationSettings", "fontOpticalSizing", "fontKerning", "fontVariantNumeric", "fontVariantLigatures",
    "webkitFontSmoothing", "textRendering", "color", "webkitTextFillColor", "textDecorationLine", "textDecorationColor",
    "textDecorationStyle", "textDecorationThickness", "textUnderlineOffset", "textTransform", "textAlign", "textIndent", "textShadow",
    "whiteSpace", "wordBreak", "overflowWrap", "tabSize", "direction", "unicodeBidi", "verticalAlign", "listStyleType", "listStylePosition",
    "backgroundColor", "backgroundImage", "backgroundClip", "backgroundSize", "backgroundPosition",
    "borderTopWidth", "borderTopStyle", "borderTopColor", "borderRightWidth", "borderRightStyle", "borderRightColor",
    "borderBottomWidth", "borderBottomStyle", "borderBottomColor", "borderLeftWidth", "borderLeftStyle", "borderLeftColor",
    "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "boxShadow", "outlineStyle", "outlineWidth", "outlineColor", "opacity", "filter", "backdropFilter", "mixBlendMode",
    "webkitMaskImage", "transform", "overflowX", "overflowY", "textOverflow", "webkitLineClamp", "gap", "objectFit",
  ];
  const styles = [],
    styleIds = new Map();
  const PSEUDO_PROPS = ["content", "position", "top", "right", "bottom", "left", "width", "height", "zIndex"];
  const styleOf = (el, pseudo) => {
    const s = getComputedStyle(el, pseudo),
      record = {};
    for (const p of PROPS) record[p] = s[p] ?? "";
    if (pseudo) for (const p of PSEUDO_PROPS) record[p] = s[p] ?? "";
    const corner = s.getPropertyValue("corner-shape");
    if (corner) record.cornerShape = corner;
    const key = JSON.stringify(record);
    let id = styleIds.get(key);
    if (id === undefined) {
      styleIds.set(key, (id = styles.length));
      styles.push(record);
    }
    return id;
  };
  // Ascent of a font as the line box takes it: the text box's top is the baseline less it.
  const metrics = new Map(),
    canvas = document.createElement("canvas").getContext("2d");
  const ascent = (el) => {
    const s = getComputedStyle(el),
      font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    let m = metrics.get(font);
    if (!m) {
      canvas.font = font;
      const t = canvas.measureText("Hxgé");
      metrics.set(font, (m = { ascent: t.fontBoundingBoxAscent, descent: t.fontBoundingBoxDescent }));
    }
    return m;
  };
  const MD = { P: "paragraph", H1: "heading1", H2: "heading2", H3: "heading3", H4: "heading4", H5: "heading5", H6: "heading6", UL: "list", OL: "list-ordered", LI: "list-item", BLOCKQUOTE: "quote", PRE: "code-block", TABLE: "table", THEAD: "table-head", TBODY: "table-body", TR: "table-row", TH: "table-header-cell", TD: "table-cell", HR: "rule", IMG: "image", INPUT: "checkbox", SECTION: "footnotes", SUP: "footnote-ref" };
  const MD_INLINE = { CODE: "code-inline", A: "link", STRONG: "strong", EM: "em", DEL: "del", B: "strong", I: "em", SUP: "footnote-ref", BR: "break" };
  const markdownOf = (el) => {
    const m = el.closest(".markdown");
    return m && m !== el ? m : null;
  };
  const roleOf = (el, inline) => {
    if (markdownOf(el)) {
      if (el.tagName === "LI" && el.classList.contains("task-list-item")) return "md.task-item";
      if ((el.tagName === "UL" || el.tagName === "OL") && el.classList.contains("contains-task-list")) return "md.task-list";
      if (el.tagName === "CODE" && el.parentElement?.tagName === "PRE") return "md.code-block-text";
      const name = (inline ? MD_INLINE : MD)[el.tagName] ?? MD[el.tagName] ?? MD_INLINE[el.tagName];
      if (name) return `md.${name}`;
    }
    if (el instanceof SVGElement) return `icon${el.getAttribute("class") ? "." + el.getAttribute("class").split(/\s+/).filter((c) => c !== "icon")[0] : ""}`.replace(/\.$|\.undefined$/, "");
    const named = [...el.classList].find((c) => !/^(is|has)-|^work-shimmer$|^active$|^open$/.test(c));
    return named ?? el.tagName.toLowerCase();
  };
  const blockish = (el, s) => el instanceof SVGSVGElement || !["inline", "contents", "none"].includes(s.display) || ["IMG", "CANVAS", "VIDEO", "IFRAME", "INPUT", "BR"].includes(el.tagName);
  const transparent = (c) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);
  const paints = (el, s) =>
    el instanceof SVGSVGElement ||
    ["IMG", "CANVAS", "VIDEO", "IFRAME", "INPUT", "HR"].includes(el.tagName) ||
    !transparent(s.backgroundColor) ||
    s.backgroundImage !== "none" ||
    s.boxShadow !== "none" ||
    (s.webkitMaskImage && s.webkitMaskImage !== "none") ||
    ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none" && !transparent(s[`border${side}Color`])) ||
    (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0);
  const hidden = (el) => {
    for (let e = el; e && e !== scroller; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.visibility === "hidden" || s.opacity === "0") return true;
    }
    return false;
  };
  // Every code point of a text node, with the box Chromium laid it in.
  const range = document.createRange();
  const fragmentsOf = (node) => {
    const text = node.data,
      out = [];
    let current = null;
    for (let i = 0; i < text.length; ) {
      const code = text.codePointAt(i),
        size = code > 0xffff ? 2 : 1;
      range.setStart(node, i);
      range.setEnd(node, i + size);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
      const r = rects[rects.length - 1];
      if (r) {
        const same = current && Math.abs(r.top - current.top) < Math.max(2, current.height / 2) && !(r.left < current.right - 1 && rects.length > 1);
        if (!same) {
          current = { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, start: i, end: i + size, text: "" };
          out.push(current);
        }
        current.left = Math.min(current.left, r.left);
        current.right = Math.max(current.right, r.right);
        current.top = Math.min(current.top, r.top);
        current.bottom = Math.max(current.bottom, r.bottom);
        current.end = i + size;
        current.text += text.slice(i, i + size);
      }
      i += size;
    }
    return out;
  };
  // A block's own text: the text nodes whose nearest block is it.
  const ownText = (block) => {
    const nodes = [],
      inlines = [];
    const walk = (el) => {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.data.length) nodes.push(child);
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const s = getComputedStyle(child);
          if (s.display === "none" || blockish(child, s)) continue;
          inlines.push(child);
          walk(child);
        }
      }
    };
    walk(block);
    return { nodes, inlines };
  };
  const rowOf = (el) => {
    const row = el.closest("[data-index]");
    return row && (row.parentElement?.matches(".runtime-rows, .bot-rows") || row.parentElement?.classList.contains("user-turn-track")) ? row : null;
  };
  const rows = [],
    byRow = new Map();
  const ROW_SELECTOR = ".runtime-rows > [data-index], .runtime-rows > .user-turn-track > [data-index], .bot-rows > [data-index]";
  for (const el of document.querySelectorAll(ROW_SELECTOR)) {
    const index = Number(el.dataset.index);
    const key = el.dataset.anchorId ?? el.parentElement?.dataset.anchorId ?? "";
    const type = el.closest(".bot-rows") ? "bot" : el.classList.contains("user-turn-pin") ? "user" : "work";
    const row = { index, key, type, bounds: bounds(el.getBoundingClientRect()), blocks: [] };
    rows.push(row);
    byRow.set(el, row);
  }
  rows.sort((a, b) => a.index - b.index);
  const outside = { index: -1, key: "outside", type: "outside", bounds: bounds(list.getBoundingClientRect()), blocks: [] };
  const counts = new Map(),
    keys = new Map();
  const walk = (el, parentKey) => {
    for (const child of el.children) {
      const s = getComputedStyle(child);
      if (s.display === "none") continue;
      const rowEl = rowOf(child);
      const row = rowEl ? byRow.get(rowEl) : outside;
      if (!row) continue;
      let key = parentKey;
      if (blockish(child, s) && (child.getClientRects().length || child.textContent.trim())) {
        const { nodes, inlines } = ownText(child);
        const role = child === rowEl ? "row" : roleOf(child, false);
        const owns = nodes.some((t) => t.data.trim());
        const structural = role.startsWith("md.") || child === rowEl;
        if (owns || structural || paints(child, s)) {
          const prefix = row.index < 0 ? "out" : `r${row.index}`;
          const ordinal = counts.get(`${prefix}/${role}`) ?? 0;
          counts.set(`${prefix}/${role}`, ordinal + 1);
          key = `${prefix}/${role}#${ordinal}`;
          keys.set(child, key);
          const block = { key, role, tag: child.tagName.toLowerCase(), classes: typeof child.className === "string" ? child.className : child.getAttribute("class") ?? "", parent: parentKey, bounds: bounds(child.getBoundingClientRect()), style: styleOf(child), visible: !hidden(child) };
          if (child.hasAttribute("data-timeline-endless") || child.querySelector("[data-timeline-endless]")) block.endless = true;
          // A list item's marker, which no text node holds: what it says and how.
          if (s.display === "list-item" && s.listStyleType !== "none") {
            const parent = child.parentElement,
              items = [...parent.children].filter((c) => c.tagName === "LI");
            const number = (parent.tagName === "OL" ? Number(parent.getAttribute("start") ?? 1) : 1) + items.indexOf(child);
            const bullets = { disc: "•", circle: "◦", square: "▪" };
            block.marker = { text: parent.tagName === "OL" ? `${child.value || number}.` : (bullets[s.listStyleType] ?? s.listStyleType), style: styleOf(child, "::marker") };
          }
          // Generated content: overlays (fades, a rule's light) and separators.
          const generated = ["::before", "::after"].filter((which) => !["none", "normal"].includes(getComputedStyle(child, which).content));
          if (generated.length) block.pseudo = generated.map((which) => ({ which, style: styleOf(child, which) }));
          if (owns) {
            const runs = [];
            for (const node of nodes) {
              const fragments = fragmentsOf(node);
              if (!fragments.length) continue;
              const parent = node.parentElement,
                m = ascent(parent);
              runs.push({
                style: styleOf(parent),
                role: parent === child ? role : roleOf(parent, true),
                text: node.data,
                fragments: fragments.map((f) => ({ x: n(f.left - ox), y: n(f.top - oy), w: n(f.right - f.left), h: n(f.bottom - f.top), baseline: n(f.top - oy + m.ascent), start: f.start, end: f.end, text: f.text })),
              });
            }
            // Lines: the runs' fragments that share a line box, in reading order.
            const lines = [];
            for (const run of runs)
              for (const f of run.fragments) {
                let line = lines.find((l) => Math.abs(l.baseline - f.baseline) < 2 || (f.y < l.y + l.h - 1 && f.y + f.h > l.y + 1 && Math.abs(l.baseline - f.baseline) < f.h / 2));
                if (!line) lines.push((line = { x: f.x, y: f.y, w: f.w, h: f.h, baseline: f.baseline, text: "" }));
                else {
                  const right = Math.max(line.x + line.w, f.x + f.w),
                    bottom = Math.max(line.y + line.h, f.y + f.h);
                  line.x = Math.min(line.x, f.x);
                  line.y = Math.min(line.y, f.y);
                  line.w = n(right - line.x);
                  line.h = n(bottom - line.y);
                }
                line.text += f.text;
              }
            lines.sort((a, b) => a.y - b.y);
            block.text = runs.map((r) => r.text).join("").replace(/\s+/g, " ").trim();
            block.lines = lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, " ").trim() }));
            block.runs = runs;
          }
          const painted = inlines.filter((i) => {
            const st = getComputedStyle(i);
            return paints(i, st) || ["CODE", "A", "BR"].includes(i.tagName) || st.textDecorationLine !== "none";
          });
          if (painted.length)
            block.inlines = painted.map((i) => ({ role: roleOf(i, true), style: styleOf(i), rects: [...i.getClientRects()].map(bounds) }));
          row.blocks.push(block);
        }
      }
      if (!(child instanceof SVGSVGElement)) walk(child, key);
    }
  };
  walk(list, null);
  return {
    viewport: { width: innerWidth, height: innerHeight },
    timeline: { x: n(base.left), y: n(base.top), width: n(base.width), height: n(scroller.scrollHeight) },
    endless: Number(document.documentElement.dataset.timelineEndless ?? 0),
    styles,
    rows: [...rows, ...(outside.blocks.length ? [outside] : [])],
  };
}

/** In the page: the timeline's size, and the page's room around it. */
function measure() {
  const s = document.querySelector(".chat-scroll"),
    r = s.getBoundingClientRect();
  return { scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, top: r.top, left: r.left, width: r.width, height: r.height, inner: innerHeight };
}

async function render(address, corpus, chat, view, theme, width) {
  const [origin, token] = address.split("/#");
  // The clock is frozen by a preload in the page's own world (the protocol's
  // addScriptToEvaluateOnNewDocument hangs before a page has a renderer); the time zone and
  // the locale are every renderer's, set at launch (TZ, --lang).
  const window = new BrowserWindow({
    show: false,
    width,
    height: 900,
    useContentSize: true,
    enableLargerThanScreen: true,
    webPreferences: { backgroundThrottling: false, preload: preloadFor(corpus.now, windowFor(width)), contextIsolation: false, sandbox: false },
  });
  const page = window.webContents;
  // A script that throws says where, not only that it did.
  const run = async (fn, ...a) => {
    const value = await page.executeJavaScript(`(async () => { try { return await (${fn})(${a.map((v) => JSON.stringify(v)).join(",")}); } catch (e) { return { __error: String(e && e.stack || e) }; } })()`);
    if (value?.__error) throw new Error(`${fn.name}: ${value.__error}`);
    return value;
  };
  try {
    debug(`${chat.id} ${view} ${theme} ${width}: loading`);
    await window.loadURL(`${origin}/?surface=chat&conversation=${encodeURIComponent(chat.id)}#${token}`);
    page.setZoomFactor(1);
    if (stillsOnly) await run(() => void (globalThis.__cadregaVisualGate.limit = 0));
    if (!(await run(settled))) throw new Error("no timeline rows after 15 s");
    const clock = await run(() => ({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: Date.now() }));
    if (clock.zone !== corpus.timeZone || clock.now !== corpus.now) throw new Error(`the page's clock is ${clock.now} in ${clock.zone}, not ${corpus.now} in ${corpus.timeZone}`);
    const told = await run(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-window-vw"));
    if (Math.round(parseFloat(told) * 100) !== windowFor(width)[0]) throw new Error(`the page did not take the window's size (--cc-window-vw ${told || "unset"})`);
    debug("settled", await run(measure));
    for (const selector of clicks) {
      await run((s) => {
        for (const el of document.querySelectorAll(s)) el.click();
      }, selector);
      await run(settled, 300, 4000);
    }
    // As tall as the timeline: everything laid out, nothing scrolled, the end in sight.
    let m = await run(measure);
    for (let i = 0; i < 6 && m.scrollHeight > m.clientHeight; i++) {
      const height = Math.min(MAX_PAGE, Math.ceil(m.inner + m.scrollHeight - m.clientHeight));
      window.setContentSize(width, height);
      await run(settled, 400, 8000);
      const next = await run(measure);
      if (next.inner === m.inner && height >= MAX_PAGE) {
        m = next;
        break;
      }
      m = next;
    }
    debug("sized", m);
    await run(stillness);
    await run(settled, 300, 4000);
    await run(stillness);
    if (focusOn) {
      // The page has the keyboard (a window nobody sees has not, by itself), then the element
      // is focused as a Tab would focus it.
      page.focus();
      const focused = await run((s) => {
        const el = document.querySelector(s);
        el?.focus({ focusVisible: true });
        return { found: !!el, active: document.activeElement === el, visible: !!el && el.matches(":focus-visible"), page: document.hasFocus() };
      }, focusOn);
      if (!focused.visible) throw new Error(`focus: ${focusOn} is not focused visibly (${JSON.stringify(focused)})`);
      await run(settled, 200, 2000);
    }
    m = await run(measure);
    const geometry = await run(collect);
    debug("collected");
    if (m.scrollHeight > m.clientHeight + 1) throw new Error(`the timeline is ${m.scrollHeight} px, taller than the ${MAX_PAGE} px page`);
    const image = await page.capturePage({ x: Math.round(m.left), y: Math.round(m.top), width: Math.round(m.width), height: Math.round(m.height) });
    const size = image.getSize();
    const name = `${chat.id}.${view}.${theme}.${width}`;
    writeFileSync(join(out, `${name}.png`), image.toPNG());
    const record = {
      schema: "cadrega.timeline-geometry/1",
      renderer: "web",
      chat: chat.id,
      view,
      theme,
      width,
      window: windowFor(width),
      scale: size.width / Math.round(m.width),
      now: corpus.now,
      timeZone: corpus.timeZone,
      image: `${name}.png`,
      imageSize: size,
      ...geometry,
    };
    writeFileSync(join(out, `${name}.json`), JSON.stringify(record));
    const blocks = geometry.rows.reduce((s, r) => s + r.blocks.length, 0);
    log(`${name}: ${size.width}×${size.height}, ${geometry.rows.length} rows, ${blocks} blocks${geometry.endless ? `, ${geometry.endless} endless animations stopped` : ""}`);
    return { name, chat: chat.id, view, theme, width, window: windowFor(width), image: `${name}.png`, geometry: `${name}.json`, height: geometry.timeline.height };
  } finally {
    window.destroy();
  }
}

const preloads = new Map();
/** A preload that freezes the page's clock at `now` and tells it the window's `size`. */
function preloadFor(now, size) {
  const key = `${now}-${size.join("x")}`;
  let path = preloads.get(key);
  if (!path) {
    path = join(profile, `freeze-${key}.cjs`);
    writeFileSync(path, freeze(now, size));
    preloads.set(key, path);
  }
  return path;
}

async function main() {
  if (!existsSync(join(corpusDir, "corpus.json"))) {
    const made = spawnSync("node", ["scripts/shell/timeline-corpus.mjs", corpusDir], { cwd: root, stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
    if (made.status) throw new Error("the corpus could not be written");
  }
  const corpus = JSON.parse(readFileSync(join(corpusDir, "corpus.json"), "utf8"));
  mkdirSync(out, { recursive: true });
  const data = mkdtempSync(join(tmpdir(), "cadrega-timeline-data-"));
  cpSync(join(corpusDir, "data"), data, { recursive: true });
  const look = JSON.parse(readFileSync(join(data, "appearance.json"), "utf8"));
  const { core, address } = startCore(data);
  const renders = [];
  let failed = 0;
  try {
    debug("core starting");
    const where = await address;
    debug("core at", where);
    const [origin, token] = where.split("/#");
    const rpc = (body) => fetch(`${origin}/rpc`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then((r) => r.json());
    const started = Date.now();
    for (const theme of themes)
      for (const chat of corpus.chats.filter((c) => !only.length || only.includes(c.id)))
        for (const view of chat.views.filter((v) => !views.length || views.includes(v))) {
          debug("saving appearance");
          const saved = await rpc({ method: "appearance.save", appearance: { ...look, theme, transcriptView: view, transcriptViews: {}, ...(icons ? { timelineIcons: true } : {}) } });
          if (saved.error) throw new Error(`appearance.save: ${JSON.stringify(saved.error)}`);
          for (const width of widths)
            try {
              renders.push(await render(where, corpus, chat, view, theme, width));
            } catch (error) {
              failed++;
              log(`${chat.id}.${view}.${theme}.${width}: ${error.message}`);
            }
        }
    // A run of some renders (only=, views=…) keeps the folder's others in its manifest.
    const earlier = existsSync(join(out, "manifest.json")) ? JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) : null;
    const made = new Set(renders.map((r) => r.name));
    const kept = (earlier?.renders ?? []).filter((r) => !made.has(r.name) && existsSync(join(out, r.geometry)));
    const all = (a, b) => [...new Set([...(a ?? []), ...b])];
    const manifest = { schema: "cadrega.timeline-reference/1", renderer: "web", corpus: corpusDir, now: corpus.now, timeZone: corpus.timeZone, scale: SCALE, widths: all(earlier?.widths, widths).sort((a, b) => a - b), windows: [], themes: all(earlier?.themes, themes), renders: [...kept, ...renders] };
    manifest.windows = manifest.widths.map(windowFor);
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    log(`${renders.length} renders in ${((Date.now() - started) / 1000).toFixed(0)} s${failed ? `, ${failed} failed` : ""} → ${out}`);
  } finally {
    await new Promise((done) => {
      core.once("exit", done);
      core.kill();
    });
    rmSync(data, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

// One window per render: the app must not quit when the last one closes.
app.on("window-all-closed", () => {});
// No top-level await: Electron's ready waits for the entry module to finish.
app.whenReady().then(async () => {
  let code = 0;
  try {
    code = await main();
  } catch (error) {
    console.error(error);
    code = 1;
  }
  app.exit(code);
});
