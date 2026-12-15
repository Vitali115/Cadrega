import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// A picture of the web build, to hold the shell's kit to it (docs/shell.md, "The kit"):
//
//   pnpm build
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/capture-web.mjs out.png \
//     [width height] [light] [style=fume] [data=<dir>] [select=<title>] [click=<selector>] [zoom=1] [--pano] [--chrome] [--measure gpui.json]
//
// Starts the core alone on a data folder of its own (CADREGA_DEMO=1; with `data=`, a copy of
// that one, as demo-panel.mjs makes it), loads the renderer in a window nobody sees, and
// saves what it draws at the display's scale, as the shell's `--shot` does. `select=` brings
// the chat with that title in front, `click=` presses an element (a menu's button), `zoom=` sets the page's zoom (1 unless given), `--pano` opens the Panoramica (⌃⌘↑). `--probe` prints
// where the panel's chrome is (the strip, its tabs and buttons, the divider, the browser's
// row, the Panoramica's bar) and its type, in CSS pixels, to hold the shell's to. `light` saves Settings › Appearance's light theme first, `style=` puts a
// style in use. `--chrome` adds a menu, a tip and a tab strip to the empty page, in the
// renderer's own markup and with the gallery's contents (`--kit primitives`). `--measure` takes
// what `cadrega-shell --kit --measure` printed, sets each sample in the page with the app's
// own font and tracking, and prints both widths.
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2).filter((a) => a !== "--");
const measureFrom = args.includes("--measure") ? args.splice(args.indexOf("--measure"), 2)[1] : null;
const chrome = args.includes("--chrome");
const pano = args.includes("--pano"),
  probe = args.includes("--probe");
const option = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const style = option("style"),
  seeded = option("data"),
  select = option("select"),
  click = option("click");
const [out = "web.png", width = "1640", height = "1004", theme = "dark"] = args.filter((a) => !a.startsWith("--") && !a.includes("="));

/** The core on a folder of its own, and the address it says. */
function startCore(data) {
  const core = spawn("node", ["dist/core/core.mjs"], {
    env: { ...process.env, CADREGA_DATA_DIR: data, CADREGA_DEMO: "1", ELECTRON_RUN_AS_NODE: undefined },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const address = new Promise((resolve, reject) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /Cadrega 3: (\S+)/.exec(text);
      if (found) resolve(found[1]);
    });
    core.on("exit", (code) => reject(new Error(`the core stopped (${code})`)));
  });
  return { core, address };
}

async function capture(address) {
  const [origin, token] = address.split("/#");
  const rpc = (body) =>
    fetch(`${origin}/rpc`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then((r) => r.json());
  if (theme === "light") {
    const saved = await rpc({ method: "appearance.get" }).catch(() => null);
    await rpc({ method: "appearance.save", appearance: { ...(saved?.result ?? {}), theme: "light" } });
  }
  if (style) await rpc({ method: "style.activate", id: style });
  const window = new BrowserWindow({ show: false, width: Number(width), height: Number(height), webPreferences: { backgroundThrottling: false } });
  await window.loadURL(address);
  // Chromium keeps a zoom per host in the profile (⌘− once leaves 127.0.0.1 at 91 %), and the
  // stylesheets' sizes are at 100 %: the picture is of those, as the shell's chrome is drawn.
  window.webContents.setZoomFactor(Number(option("zoom") ?? 1));
  // The first frame of a cold page is not the page: wait for the sidebar, then for its fonts.
  const drawn = await window.webContents.executeJavaScript(`new Promise((ok) => {
    const start = Date.now();
    const t = setInterval(() => {
      const ready = !!document.querySelector("#sidebar .sb-row");
      if (ready || Date.now() - start > 15000) { clearInterval(t); document.fonts.ready.then(() => setTimeout(() => ok(ready), 800)); }
    }, 100);
  })`);
  if (!drawn) console.error("no sidebar after 15 s: saving what there is");
  if (select) {
    const found = await window.webContents.executeJavaScript(`(() => {
      const row = [...document.querySelectorAll("#sidebar .sb-row")].find((r) => r.textContent.includes(${JSON.stringify(select)}));
      row?.click();
      return !!row;
    })()`);
    if (!found) console.error(`no row for «${select}»`);
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  if (click) {
    // A press as the pointer gives it: menus open on pointerdown.
    await window.webContents.executeJavaScript(`(() => {
      const el = document.querySelector(${JSON.stringify(click)});
      if (!el) return;
      const r = el.getBoundingClientRect(), at = { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0, pointerId: 1 };
      el.dispatchEvent(new PointerEvent("pointerdown", at));
      el.dispatchEvent(new PointerEvent("pointerup", at));
      el.dispatchEvent(new MouseEvent("click", { ...at, detail: 1 }));
    })()`);
    await new Promise((ok) => setTimeout(ok, 500));
  }
  if (pano) {
    for (const type of ["keyDown", "keyUp"]) window.webContents.sendInputEvent({ type, keyCode: "Up", modifiers: ["control", "meta"] });
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  if (chrome) {
    await window.webContents.executeJavaScript(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(chromeMarkup())}); new Promise((ok) => setTimeout(ok, 300))`);
  }
  if (probe) console.log(JSON.stringify(await window.webContents.executeJavaScript(`(${probeChrome})()`), null, 1));
  const image = await window.webContents.capturePage();
  writeFileSync(out, image.toPNG());
  console.log(`${out}: ${image.getSize().width}×${image.getSize().height}`);
  if (measureFrom) await measure(window, JSON.parse(readFileSync(measureFrom, "utf8")));
}

/** A menu, a tip and a tab strip as the renderer writes them, over the empty page. */
function chromeMarkup() {
  const svg = (name, cls) => readFileSync(`apps/shell/assets/icons/${name}.svg`, "utf8").trim().replace("<svg ", `<svg class="${cls}" `);
  const item = (glyph, text, on) => `<button class="cx-item${on ? " is-active" : ""}">${svg(glyph, "icon cx-item-icon")}<span>${text}</span></button>`;
  const tab = (glyph, text, on) => `<div class="tool-tab${on ? " active" : ""}">${svg(glyph, "icon is-codex")}<span class="tab-title">${text}</span></div>`;
  return `
    <div class="cx-menu" style="left:1000px;top:120px;width:250px">${item("cxPencil", "Rinomina", true)}${item("cxPin", "Fissa")}<div class="cx-sep"></div>${item("cxArchive", "Archivia")}</div>
    <div class="tip" style="left:1000px;top:290px"><span>Nascondi la barra laterale</span></div>
    <div class="tools-header" style="position:fixed;left:1000px;top:360px;width:560px;z-index:300"><div class="tabs">${tab("codexCanvas", "Canvas", true)}${tab("codexFiles", "Files")}</div></div>`;
}

/** The panel's chrome as the page lays it out: each element's box, and the type of those
 * that hold text. Runs in the page. */
function probeChrome() {
  const selectors = [".workspace-panel", "#workspace > .agent-area", ".tools-header .tabs", ".tab-add-wrap", ".tools-header", ".tools-header .tool-tab", ".tool-tab > .icon", ".tool-tab .tab-title", ".tool-tab .tab-close", ".tool-tab .tab-pin",
    ".tool-tab .tab-more", ".tab-add", ".tools-sep", ".tools-controls .icon-button", ".tools-controls .icon-button .icon", ".workspace-resizer", ".swap-panes",
    ".browser-navigation", ".browser-pill", ".browser-pill > button", ".browser-address", ".browser-address-host", ".browser-more", ".mv-bar", ".mv-chip",
    ".mv-label-lead", ".mv-label-title", ".mv-label-meta"];
  const out = {};
  for (const selector of selectors) {
    const found = [...document.querySelectorAll(selector)].filter((e) => e.getClientRects().length);
    if (!found.length) continue;
    out[selector] = found.slice(0, 12).map((e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      const box = { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
      if (e.children.length === 0 && e.textContent.trim()) Object.assign(box, { text: e.textContent.trim().slice(0, 40), font: `${s.fontWeight} ${s.fontSize}/${s.lineHeight}`, color: s.color });
      if (s.backgroundColor !== "rgba(0, 0, 0, 0)") box.bg = s.backgroundColor;
      if (s.boxShadow !== "none") box.shadow = s.boxShadow;
      if (s.borderTopWidth !== "0px") box.border = `${s.borderTopWidth} ${s.borderTopColor}`;
      if (s.borderBottomWidth !== "0px" && s.borderBottomWidth !== s.borderTopWidth) box.borderBottom = `${s.borderBottomWidth} ${s.borderBottomColor}`;
      if (s.borderRadius !== "0px") box.radius = s.borderRadius;
      if (e instanceof SVGElement) box.color = s.color;
      return box;
    });
  }
  return out;
}

/** Each sample set in the page as the stylesheets set that kind of text, beside GPUI's width. */
async function measure(window, samples) {
  const widths = await window.webContents.executeJavaScript(`(${(samples) => {
    const tracking = { normal: "normal", body: "-0.011em", display: "-0.02em" };
    return samples.map((s) => {
      const span = document.createElement("span");
      Object.assign(span.style, {
        position: "absolute", whiteSpace: "pre", fontFamily: "var(--font-inter)", fontOpticalSizing: "auto",
        fontSize: s.size + "px", fontWeight: String(s.weight), letterSpacing: tracking[s.tracking],
        fontVariationSettings: s.tracking === "display" ? '"opsz" 32' : "normal",
      });
      span.textContent = s.text;
      document.body.append(span);
      const width = span.getBoundingClientRect().width;
      span.remove();
      return width;
    });
  }})(${JSON.stringify(samples)})`);
  console.log("kind        size weight tracking  chromium    gpui   diff  text");
  samples.forEach((s, i) => {
    const d = s.width - widths[i];
    console.log(`${s.kind.padEnd(11)} ${String(s.size).padStart(4)} ${String(s.weight).padStart(6)} ${s.tracking.padEnd(8)} ${widths[i].toFixed(2).padStart(9)} ${s.width.toFixed(2).padStart(7)} ${(d >= 0 ? "+" : "") + d.toFixed(2)}  ${s.text}`);
  });
}

// No top-level await: Electron's ready waits for the entry module to finish.
app.whenReady().then(async () => {
  const data = mkdtempSync(join(tmpdir(), "cadrega-capture-"));
  if (seeded) cpSync(seeded, data, { recursive: true });
  const { core, address } = startCore(data);
  let code = 0;
  try {
    await capture(await address);
  } catch (error) {
    console.error(error);
    code = 1;
  }
  // The core writes until it has gone: its folder goes after it.
  await new Promise((done) => {
    core.once("exit", done);
    core.kill();
  });
  rmSync(data, { recursive: true, force: true });
  app.exit(code);
});
