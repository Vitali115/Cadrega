// One expression in a held stress window: node scripts/stress-switch/cdp.mjs '<js>'
import { readFile } from "node:fs/promises";
const { port } = JSON.parse(await readFile(".test-data/stress-switch/hold.json", "utf8"));
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const pages = list.filter((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url));
for (const t of pages) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  const ask = (id, method, params) =>
    new Promise((r) => {
      const on = (e) => {
        const m = JSON.parse(e.data);
        if (m.id === id) {
          ws.removeEventListener("message", on);
          r(m);
        }
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const isApp = (await ask(1, "Runtime.evaluate", { expression: "!!window.__moveset", returnByValue: true })).result?.result?.value;
  if (!isApp) {
    ws.close();
    continue;
  }
  const r = await ask(2, "Runtime.evaluate", { expression: process.argv[2], awaitPromise: true, returnByValue: true });
  console.log(r.result?.exceptionDetails ? r.result.exceptionDetails.exception?.description : JSON.stringify(r.result?.result?.value, null, 1));
  ws.close();
  process.exit(0);
}
