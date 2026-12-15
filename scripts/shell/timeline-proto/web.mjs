import { requireElectronEntry } from "../../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// The web build's timeline text, measured: what the native prototype (`cadrega-shell
// --timeline-proto`, docs/shell.md "The timeline: native text, feasibility") is held to.
//
//   pnpm build
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/timeline-proto/web.mjs \
//     <transcript.json | sample.md …> [--widths 520,760,1100] [--theme dark|light] [--out dir] [--shot]
//
// Starts the core alone on a data folder of its own (CADREGA_DEMO=1), sends one message to a
// diagnostic chat, and opens that chat as the shell opens it: a chat surface
// (`/?surface=chat&conversation=<id>`), its window as wide as the chat column. In the page,
// the diagnostic answer's `.work-prose.markdown` and the message's `.user-message` are
// copied in place (same ancestors, so the same cascade) and filled with each message of the
// transcript: an assistant's text as `MarkdownContent` renders it (react-markdown and
// remark-gfm, rendered here to static markup with the same options), a person's as text.
// Then every block's line boxes (the characters' rects grouped by line, with their text),
// its box, its computed style and the fonts Chromium drew it with are written as
// `<out>/<name>-<width>-<theme>.web.json`, in the geometry schema of
// `scripts/shell/timeline-proto/geometry.md`. `--shot` saves the page too.
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const [, value] = args.splice(i, 2);
  return value;
};
const widths = flag("--widths", "520,760,1100").split(",").map(Number);
const theme = flag("--theme", "dark");
const out = resolve(flag("--out", ".test-data/timeline-proto"));
const shot = args.includes("--shot") ? (args.splice(args.indexOf("--shot"), 1), true) : false;
const inputs = args;
mkdirSync(out, { recursive: true });

/** A transcript: `{ messages: [{ role, text }] }`, or one Markdown file as one answer. */
export function readTranscript(path) {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) {
    const json = JSON.parse(text);
    const messages = json.messages ?? json;
    return { name: json.name ?? basename(path, ".json"), messages };
  }
  return { name: basename(path, ".md"), messages: [{ role: "assistant", text }] };
}

/** apps/renderer/src/MarkdownContent.tsx's options, server-rendered. */
function localFileLink(href) {
  let path = href;
  try {
    if (path.startsWith("file:")) {
      const url = new URL(path);
      if (url.hostname && url.hostname !== "localhost") return null;
      path = url.pathname;
    }
    if (!path.startsWith("/") || path.startsWith("//")) return null;
    path = decodeURIComponent(path.replace(/#L\d+(?:C\d+)?$/, "").replace(/:\d+(?::\d+)?$/, ""));
    if (/[\x00-\x1f]/.test(path) || path.endsWith("/")) return null;
    return { path };
  } catch {
    return null;
  }
}
const markup = (text) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      remarkPlugins: [remarkGfm],
      urlTransform: (url) =>
        localFileLink(url) || /^cadrega-evidence:[a-f0-9]{64}\/[0-9]+-[a-f0-9-]{36}\.png$/.test(url) ? url : defaultUrlTransform(url),
      children: text,
    }),
  );

function startCore(data) {
  const core = spawn("node", ["dist/core/core.mjs"], {
    env: { ...process.env, CADREGA_DATA_DIR: data, CADREGA_DEMO: "1", CADREGA_PORT: "0", ELECTRON_RUN_AS_NODE: undefined },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const address = new Promise((resolve, reject) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /(http:\/\/127\.0\.0\.1:\d+)\/#(\S+)/.exec(text);
      if (found) resolve({ origin: found[1], token: found[2] });
    });
    core.on("exit", (code) => reject(new Error(`the core stopped (${code})`)));
  });
  return { core, address };
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Runs in the page: the hosts, copied in place from the diagnostic turn's own elements. */
function prepare() {
  const prose = [...document.querySelectorAll(".work-prose.markdown:not([data-proto-host])")].pop();
  const user = document.querySelector(".user-turn");
  if (!prose || !user) return false;
  for (const old of document.querySelectorAll("[data-proto-host]")) old.remove();
  const host = prose.cloneNode(false);
  host.dataset.protoHost = "assistant";
  prose.after(host);
  prose.style.display = "none";
  const turn = user.cloneNode(true);
  turn.dataset.protoHost = "user";
  turn.querySelector(".user-actions")?.remove();
  user.after(turn);
  user.style.display = "none";
  return true;
}

/** Runs in the page: one message set in its host, and its geometry. */
function measure(role, html, text) {
  const host = document.querySelector(`[data-proto-host="${role}"]`);
  let root = host;
  if (role === "assistant") host.innerHTML = html;
  else {
    root = host.querySelector(".user-text");
    root.classList.remove("is-clamped");
    root.textContent = text;
    // UserMessage's own measure: a text taller than its four lines is clamped.
    if (root.scrollHeight > root.clientHeight + 1) root.classList.add("is-clamped");
  }
  const origin = (role === "assistant" ? host : host.querySelector(".user-message")).getBoundingClientRect();
  const rel = (r) => [+(r.left - origin.left).toFixed(2), +(r.top - origin.top).toFixed(2), +r.width.toFixed(2), +r.height.toFixed(2)];
  const blockish = (el) => {
    const d = getComputedStyle(el).display;
    return d === "block" || d === "list-item" || d === "table-cell" || d === "flow-root" || d === "-webkit-box";
  };
  const pathOf = (el) => {
    const parts = [];
    if (!root.contains(el)) return "..";
    for (let e = el; e && e !== root; e = e.parentElement) parts.unshift([...e.parentElement.children].indexOf(e));
    return parts.join("/");
  };
  const STYLE = ["display", "width", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "color", "backgroundColor", "marginTop", "marginBottom", "marginLeft",
    "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "borderTopWidth", "borderTopColor", "borderLeftWidth", "borderLeftColor", "borderBottomWidth", "borderBottomColor", "borderRightWidth", "borderRightColor", "borderRadius", "boxShadow", "textDecorationColor", "textDecorationThickness", "verticalAlign", "textDecorationLine",
    "textUnderlineOffset", "whiteSpace", "overflowWrap", "wordBreak", "textAlign", "listStyleType"];
  const style = (el) => Object.fromEntries(STYLE.map((k) => [k, getComputedStyle(el)[k]]));
  const blocks = new Map();
  const blockOf = (node) => {
    let el = node.parentElement;
    while (el !== root && !blockish(el)) el = el.parentElement;
    if (!blocks.has(el)) blocks.set(el, { path: pathOf(el), tag: el.tagName.toLowerCase(), rect: rel(el.getBoundingClientRect()), style: style(el), chars: [] });
    return blocks.get(el);
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // A block is counted from its first drawn character: the newlines react-markdown puts
    // between blocks are text of the root, and draw nothing.
    let block = null;
    const inline = node.parentElement;
    const tag = inline.tagName.toLowerCase();
    const chars = [...node.data];
    let at = 0;
    for (const ch of chars) {
      range.setStart(node, at);
      range.setEnd(node, at + ch.length);
      at += ch.length;
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
      if (!rects.length) continue;
      const r = rects[rects.length - 1];
      block ??= blockOf(node);
      block.chars.push({ ch, x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height, tag });
    }
  }
  const out = [];
  for (const block of blocks.values()) {
    const lines = [];
    for (const c of block.chars) {
      // A new line where the characters go down (or, with a break, back to the left).
      let line = lines[lines.length - 1];
      if (!line || c.y > line.y + line.h * 0.6) lines.push((line = { x: c.x, y: c.y, w: 0, h: c.h, text: "", right: c.x + c.w }));
      line.text += c.ch;
      // The box of what is drawn: white space (a hanging space, a tab) is left out. Right
      // to left text puts later characters further left: the box spans them all.
      if (/\s/.test(c.ch)) continue;
      if (!line.seen) {
        line.seen = true;
        line.x = c.x;
        line.right = c.x + c.w;
      }
      line.right = Math.max(line.right, c.x + c.w);
      line.x = Math.min(line.x, c.x);
      line.w = line.right - line.x;
      line.h = Math.max(line.h, c.h);
      line.y = Math.min(line.y, c.y);
    }
    out.push({
      path: block.path,
      tag: block.tag,
      rect: block.rect,
      style: block.style,
      lines: lines.map((l) => ({ rect: [+l.x.toFixed(2), +l.y.toFixed(2), +l.w.toFixed(2), +l.h.toFixed(2)], text: l.text })),
    });
  }
  // The decorations: markers' boxes, checkboxes, rules, code and table boxes, inline code.
  const decorations = [];
  for (const el of [...root.querySelectorAll("li, input, hr, pre, table, .table-wrap, th, td, blockquote, code, a, ul, ol, strong, em, del")].concat(role === "user" ? [host.querySelector(".user-message")] : [])) {
    const s = getComputedStyle(el);
    const item = { tag: el.tagName.toLowerCase(), path: pathOf(el), rect: rel(el.getBoundingClientRect()) };
    if (item.tag === "code" && el.parentElement.tagName !== "PRE") item.rects = [...el.getClientRects()].map(rel);
    if (item.tag === "li") item.marker = getComputedStyle(el, "::marker").content;
    item.style = style(el);
    decorations.push(item);
  }
  // `::marker` has no box: its text and its font are what there is.
  return { rect: rel(origin), blocks: out, decorations, text: root.innerText };
}

async function platformFonts(contents) {
  const cdp = contents.debugger;
  try {
    cdp.attach("1.3");
  } catch {}
  await cdp.sendCommand("DOM.enable");
  await cdp.sendCommand("CSS.enable");
  const { root } = await cdp.sendCommand("DOM.getDocument", { depth: -1 });
  const fonts = {};
  for (const selector of ['[data-proto-host="assistant"] *', '[data-proto-host="user"] .user-text']) {
    const { nodeIds } = await cdp.sendCommand("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
    for (const nodeId of nodeIds) {
      const { node } = await cdp.sendCommand("DOM.describeNode", { nodeId });
      const { fonts: used } = await cdp.sendCommand("CSS.getPlatformFontsForNode", { nodeId });
      for (const f of used) {
        const key = `${node.localName}: ${f.familyName} (${f.postScriptName})`;
        fonts[key] = (fonts[key] ?? 0) + f.glyphCount;
      }
    }
  }
  return fonts;
}

async function run(address) {
  const rpc = async (method, params = {}) => {
    const response = await fetch(`${address.origin}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" },
      body: JSON.stringify({ method, ...params }),
    });
    const answer = await response.json();
    if (answer.error) throw new Error(`${method}: ${JSON.stringify(answer.error)}`);
    return answer.result ?? null;
  };
  if (theme === "light") {
    const saved = await rpc("appearance.get").catch(() => null);
    await rpc("appearance.save", { appearance: { ...(saved ?? {}), theme: "light" } });
  }
  const chat = await rpc("conversation.create", { provider: "demo", projectless: true, title: "Timeline probe" });
  await rpc("run.start", { conversationId: chat.id, text: "Ciao" });
  const transcripts = inputs.map(readTranscript);
  // One page, made as wide as each column in turn: a second load of the same address fails.
  const window = new BrowserWindow({ show: false, width: widths[0], height: 1400, useContentSize: true, webPreferences: { backgroundThrottling: false } });
  await window.loadURL(`${address.origin}/?surface=chat&conversation=${chat.id}#${address.token}`);
  window.webContents.setZoomFactor(1);
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    await wait(100);
    ready = await window.webContents.executeJavaScript(
      `!!document.querySelector(".work-prose.markdown") && !!document.querySelector(".user-turn") && document.fonts.status === "loaded" && !document.querySelector("[data-item-status=running]")`,
    );
  }
  if (!ready) throw new Error("the diagnostic turn did not show");
  await wait(500);
  if (!(await window.webContents.executeJavaScript(`(${prepare})()`))) throw new Error("no hosts");
  for (const width of widths) {
    window.setContentSize(width, 1400);
    await wait(400);
    await window.webContents.executeJavaScript("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))");
    for (const transcript of transcripts) {
      const rows = [];
      for (const message of transcript.messages) {
        const role = message.role === "user" ? "user" : "assistant";
        const html = role === "assistant" ? markup(message.text) : "";
        const row = await window.webContents.executeJavaScript(`(${measure})(${JSON.stringify(role)}, ${JSON.stringify(html)}, ${JSON.stringify(message.text)})`);
        row.kind = role;
        // What a copy of the whole message holds, as the selection serializes it (Chromium's
        // copy writes the same text, with no-break spaces made spaces). The system's
        // clipboard is left alone: the machine is someone's.
        row.copied = await window.webContents.executeJavaScript(`(() => {
          const host = document.querySelector('[data-proto-host="${role}"]');
          const r = document.createRange();
          r.selectNodeContents(${role === "user" ? "host.querySelector('.user-text')" : "host"});
          getSelection().removeAllRanges();
          getSelection().addRange(r);
          const text = getSelection().toString();
          getSelection().removeAllRanges();
          return text;
        })()`);
        row.fonts = await platformFonts(window.webContents);
        rows.push(row);
        if (shot) {
          const image = await window.webContents.capturePage();
          writeFileSync(join(out, `${transcript.name}-${rows.length - 1}-${width}-${theme}.web.png`), image.toPNG());
        }
      }
      const file = join(out, `${transcript.name}-${width}-${theme}.web.json`);
      writeFileSync(file, JSON.stringify({ source: "web", name: transcript.name, width, theme, rows }, null, 1));
      console.log(file);
    }
  }
  window.destroy();
}

app.setPath("userData", mkdtempSync(join(tmpdir(), "cadrega-proto-profile-")));
app.dock?.hide();
app.whenReady().then(async () => {
  const data = mkdtempSync(join(tmpdir(), "cadrega-proto-"));
  const { core, address } = startCore(data);
  let code = 0;
  try {
    await run(await address);
  } catch (error) {
    console.error(error);
    code = 1;
  }
  await new Promise((done) => {
    core.once("exit", done);
    core.kill();
  });
  rmSync(data, { recursive: true, force: true });
  app.exit(code);
});
