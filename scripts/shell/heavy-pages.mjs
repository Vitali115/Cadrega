// The local pages the measured fixtures show in their browser tabs (scripts/shell/bench.mjs,
// scripts/shell/load-scene.mjs): stress-switch's, as heavy as a working site. Three scrolling
// columns of a few hundred rows, a picture every eighth row, and work that never stops: the
// title changes every second, a row's outline every 120 ms, and the first picture moves on
// every animation frame. Page `n` is at `/p/<n>`, in a colour of its own.
//
// As a module: `heavyPage(n)` is the page, `servePages(port)` serves them (0, any free port).
// As a command, a server that stays up until it is stopped (load-start.mjs runs it so):
//
//   node scripts/shell/heavy-pages.mjs [--port 47831]
import { createServer } from "node:http";

export function heavyPage(n) {
  return `<!doctype html><title>Pagina ${n}</title><style>body{margin:0;font:13px -apple-system;display:grid;grid-template-columns:220px 1fr 300px;height:100vh;background:hsl(${n * 47},20%,12%);color:#ddd}aside,main,section{overflow:auto;padding:12px}.r{padding:6px 8px;border-radius:6px;margin-bottom:4px;background:rgba(255,255,255,.05)}.i{width:100%;height:120px;border-radius:8px;background:linear-gradient(120deg,hsl(${n * 47},60%,60%),hsl(${n * 47 + 60},60%,40%))}</style><aside>${Array.from({ length: 80 }, (_, i) => `<div class=r>Canale ${i}</div>`).join("")}</aside><main>${Array.from({ length: 160 }, (_, i) => `<div class=r><b>Persona ${i % 9}</b> <span>messaggio ${i} della pagina ${n}: testo abbastanza lungo da andare a capo una volta o due nella colonna</span>${i % 8 ? "" : "<div class=i></div>"}</div>`).join("")}</main><section>${Array.from({ length: 120 }, (_, i) => `<div class=r>Dettaglio ${i}</div>`).join("")}</section><script>let k=0;setInterval(()=>{document.title="Pagina ${n} · "+(++k%100)},1000);setInterval(()=>{const r=document.querySelectorAll('.r')[k%200];if(r)r.style.outline=k%2?'1px solid #555':''},120);const a=document.querySelector('.i');let f=0;(function draw(){f++;if(a)a.style.transform='translateX('+Math.sin(f/30)*10+'px)';requestAnimationFrame(draw)})()</script>`;
}

/** Serves `/p/<n>` on 127.0.0.1; resolves with the listening server. */
export function servePages(port = 0) {
  const server = createServer((req, res) => {
    const n = Number(/\/p\/(\d+)/.exec(req.url ?? "")?.[1] ?? 0);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(heavyPage(n));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const at = process.argv.indexOf("--port");
  const server = await servePages(at >= 0 ? Number(process.argv[at + 1]) : 47831);
  console.log(`heavy pages on http://127.0.0.1:${server.address().port}/p/<n>`);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
}
