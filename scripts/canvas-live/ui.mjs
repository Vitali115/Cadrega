import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { app, BrowserWindow } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const root = process.env.CADREGA_CANVAS_LIVE_DIR;
async function main() {
  app.setPath("userData", join(root, "ui-electron"));
  app.setName("Cadrega Canvas live — UI observation");
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const ready = JSON.parse(await readFile(join(root, "ready.json"), "utf8"));
  const window = new BrowserWindow({
    show: false,
    width: 1450,
    height: 950,
    title: "Cadrega — Canvas live resource test",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const wc = window.webContents;
  await wc.loadURL(ready.url + "/#" + ready.token);
  window.showInactive();
  await wc.executeJavaScript(
    `window.__livePerf={frames:[],long:[],mutations:0};let last=performance.now();function tick(t){const p=window.__livePerf;p.frames.push(t-last);if(p.frames.length>2000)p.frames.shift();last=t;requestAnimationFrame(tick)}requestAnimationFrame(tick);new PerformanceObserver(l=>window.__livePerf.long.push(...l.getEntries().map(e=>({at:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});new MutationObserver(l=>window.__livePerf.mutations+=l.length).observe(document.body,{subtree:true,childList:true,characterData:true});`,
  );
  const rows = [];
  for (let i = 0; i < 36; i++) {
    const provider = ["codex", "claude", "grok"][Math.floor(i / 4) % 3];
    if (i % 4 === 0)
      await wc.executeJavaScript(
        `(()=>{const el=[...document.querySelectorAll('.sb-thread')].find(e=>e.textContent.includes('Canvas live matrix · ${provider}'));el?.click();return !!el;})()`,
      );
    await delay(5000);
    const row = await wc.executeJavaScript(
      `(()=>{const p=window.__livePerf,a=p.frames.sort((a,b)=>a-b);const r={nodes:document.querySelectorAll('*').length,heap:performance.memory?{used:performance.memory.usedJSHeapSize,total:performance.memory.totalJSHeapSize}:null,frames:a.length,p50:a[Math.floor(a.length*.5)],p95:a[Math.floor(a.length*.95)],p99:a[Math.floor(a.length*.99)],long:p.long.splice(0),mutations:p.mutations,selected:document.querySelector('.sb-thread.is-active')?.textContent?.trim()};p.frames=[];p.mutations=0;return r})()`,
    );
    rows.push({ at: new Date().toISOString(), provider, ...row });
    await writeFile(
      join(root, "ui-samples.json"),
      JSON.stringify(rows, null, 2),
    );
  }
  await writeFile(join(root, "ui-final.png"), (await wc.capturePage()).toPNG());
  window.destroy();
  app.exit(0);
}
main().catch((e) => {
  console.error(e);
  app.exit(1);
});
