/**
 * Delivery 3, the measures of the picture (t3-incarico-mini.md «Report»): what Chromium's screencast,
 * as the helper uses it (browser-stream.ts: JPEG quality 70 at the viewer's size, one frame in flight,
 * the next asked when the viewer acknowledged), gives on a page that changes and on a still one, and
 * the delay from an injected click to the frame that shows it. Run in a headless Chromium (the test
 * harness's own, the same engine as the helper's pages), never a window; only under
 * turno.sh. Bundled and run:
 *   esbuild scripts/measure/browser-picture.ts --bundle --platform=node --format=esm --outfile=<tmp>/m.mjs && node <tmp>/m.mjs
 * Prints one JSON line.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drivePage, headless } from "../../apps/renderer/src/test/headless-chromium";

// The fixture's /video drawing (scripts/browser-fixtures/server.mjs), on a canvas shown directly: a
// page that really changes, 30 times a second; the still page: text; the click page: a button that
// changes its colour on the press.
const MOVING = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#101418;display:grid;place-items:center;height:100vh}</style>
<canvas id="c" width="640" height="360"></canvas><script>
const c=document.getElementById('c'),g=c.getContext('2d');let t=0;
setInterval(()=>{t++;const h=(t*4)%360;g.fillStyle='hsl('+h+' 70% 45%)';g.fillRect(0,0,640,360);g.fillStyle='hsl('+((h+180)%360)+' 80% 70%)';g.beginPath();g.arc(320+220*Math.sin(t/12),180+110*Math.cos(t/9),46,0,7);g.fill();g.fillStyle='#fff';g.font='700 64px system-ui';g.fillText(String(t),24,80)},33);
</script>`;
const STILL = `<!doctype html><meta charset="utf-8"><body style="font:20px system-ui;padding:40px"><h1>Pagina ferma</h1><p>Niente si muove qui.</p></body>`;
const CLICK = `<!doctype html><meta charset="utf-8"><body style="margin:0"><button id="b" style="position:absolute;left:100px;top:100px;width:300px;height:120px;font:30px system-ui;background:#ddd">Premi</button>
<script>document.getElementById('b').addEventListener('mousedown',()=>{document.getElementById('b').style.background='hsl('+Math.floor(Math.random()*360)+' 80% 50%)'})</script></body>`;

const WIDTH = 1280,
  HEIGHT = 800,
  QUALITY = 70;

async function page(html: string) {
  const dir = mkdtempSync(join(tmpdir(), "measure-picture-"));
  const file = join(dir, "page.html");
  writeFileSync(file, html);
  const driven = await drivePage(file, { limitMs: 60_000 });
  await driven.send("Page.enable");
  await driven.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  return driven;
}

/** Frames for `ms`, each acknowledged `viewerMs` after it came (a viewer drawing it, the road's time). */
async function stream(driven: Awaited<ReturnType<typeof page>>, ms: number, viewerMs: number) {
  let frames = 0,
    bytes = 0;
  const off = driven.on((method, params) => {
    if (method !== "Page.screencastFrame") return;
    frames++;
    bytes += Buffer.from(params.data, "base64").length;
    setTimeout(() => void driven.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {}), viewerMs);
  });
  await driven.send("Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
  // The first frame (the page as it is) is not a change: the measure starts after it.
  await new Promise((r) => setTimeout(r, 800));
  const [f0, b0] = [frames, bytes];
  await new Promise((r) => setTimeout(r, ms));
  await driven.send("Page.stopScreencast").catch(() => {});
  off();
  return { fps: +(((frames - f0) * 1000) / ms).toFixed(1), bytesPerSecond: Math.round(((bytes - b0) * 1000) / ms), meanFrameBytes: frames - f0 ? Math.round((bytes - b0) / (frames - f0)) : 0 };
}

/** From a press injected as the holder's to the first frame after it (the page still before it). */
async function clickToFrame(driven: Awaited<ReturnType<typeof page>>, tries: number) {
  const delays: number[] = [];
  let waiting: ((at: number) => void) | null = null;
  const off = driven.on((method, params) => {
    if (method !== "Page.screencastFrame") return;
    void driven.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
    waiting?.(performance.now());
  });
  await driven.send("Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
  await new Promise((r) => setTimeout(r, 800));
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const seen = new Promise<number>((resolve) => (waiting = resolve));
    const at = performance.now();
    await driven.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 250, y: 160, button: "left", buttons: 1, clickCount: 1 });
    await driven.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 250, y: 160, button: "left", buttons: 0, clickCount: 1 });
    const shown = await Promise.race([seen, new Promise<number>((r) => setTimeout(() => r(NaN), 2000))]);
    waiting = null;
    delays.push(shown - at);
  }
  await driven.send("Page.stopScreencast").catch(() => {});
  off();
  const ok = delays.filter(Number.isFinite).sort((a, b) => a - b);
  return { tries, seen: ok.length, medianMs: ok.length ? +ok[Math.floor(ok.length / 2)]!.toFixed(1) : null, maxMs: ok.length ? +ok.at(-1)!.toFixed(1) : null };
}

async function main() {
  if (!headless.binary) throw new Error(`no headless browser: ${headless.why}`);
  const out: Record<string, unknown> = { size: `${WIDTH}x${HEIGHT}`, quality: QUALITY };
  const moving = await page(MOVING);
  try {
    out.moving = await stream(moving, 4000, 5);
    out.movingSlowViewer = await stream(moving, 4000, 80);
  } finally {
    await moving.close();
  }
  const still = await page(STILL);
  try {
    out.still = await stream(still, 4000, 5);
  } finally {
    await still.close();
  }
  const click = await page(CLICK);
  try {
    out.click = await clickToFrame(click, 15);
  } finally {
    await click.close();
  }
  console.log(JSON.stringify(out));
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
