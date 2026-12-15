import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

// This site belongs to the test. The top half takes text and the bottom half a click.
// Studio's site reports counts and which expected IME edit it saw. The text stays on the site.
const document = `<!doctype html><html lang="it"><meta charset="utf-8"><title>Prova Browser</title>
<style>html,body{margin:0;width:100%;height:100%}body{display:grid;grid-template-rows:1fr 1fr}
textarea,button{box-sizing:border-box;width:100%;height:100%;margin:0;min-height:0;font:20px sans-serif}</style>
<textarea aria-label="Testo di prova"></textarea><button type="button">Conta il clic</button>
<script>
const field = document.querySelector("textarea"), button = document.querySelector("button");
const expected = location.pathname.endsWith("/ime") ?
  ["terra mare", "cielo mare", "cielo blu", "cielo bluè", "cielo blué"] : [];
const stamp = { down:0, up:0, clicks:0, length:0, selected:0, copies:0, stage:0, revision:0, visit:T3_DOCUMENT };
function report() {
  ++stamp.revision;
  void fetch(location.pathname + "/observed", { method:"POST", body:JSON.stringify(stamp) }).catch(() => {});
}
document.addEventListener("pointerdown", e => { if(e.isTrusted){ ++stamp.down; report(); } });
document.addEventListener("pointerup", e => { if(e.isTrusted){ ++stamp.up; report(); } });
button.addEventListener("click", e => { if(e.isTrusted){ ++stamp.clicks; report(); } });
function changed() {
  stamp.length = field.value.length;
  stamp.stage = expected.indexOf(field.value) + 1;
  report();
}
field.addEventListener("input", e => { if(e.isTrusted) changed(); });
if (expected.length) {
  field.value = expected[0];
  changed();
}
if (location.pathname.endsWith("/c")) {
  // Only Studio's page knows these four characters. The scene receives counts.
  field.value = crypto.randomUUID().slice(0,4);
  stamp.length = field.value.length;
  report();
  field.addEventListener("select", () => { stamp.selected = field.selectionEnd - field.selectionStart; report(); });
  document.addEventListener("copy", event => {
    if (event.isTrusted && document.activeElement === field) {
      ++stamp.copies;
      stamp.selected = field.selectionEnd - field.selectionStart;
      report();
    }
  });
}
</script></html>`;

/** Run on the Computer serving the site. Both tabs report to their own URL. */
export async function startBrowserInputFixture() {
  const prefix = "/" + randomUUID();
  const initial = visit => ({ down:0, up:0, clicks:0, length:0, selected:0, copies:0, stage:0, revision:0, visit });
  const routes = new Map(["a","b","c","ime"].map(id => [prefix + "/" + id, initial(0)]));
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    const reply = (status, type, body) => {
      res.writeHead(status, { "Content-Type":type, "Cache-Control":"no-store" });
      res.end(body);
    };
    if (routes.has(path) && req.method === "GET") {
      const opened = initial(routes.get(path).visit + 1);
      routes.set(path,opened);
      return reply(200,"text/html;charset=utf-8",document.replace("T3_DOCUMENT",String(opened.visit)));
    }
    const key = path.endsWith("/observed") ? path.slice(0,-9) : "";
    const before = routes.get(key);
    if (!before) return reply(404,"text/plain","");
    if (req.method === "GET") return reply(200,"application/json",JSON.stringify(before));
    if (req.method !== "POST") return reply(405,"text/plain","");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { if (body.length <= 256) body += chunk.slice(0,257); });
    req.on("end", () => {
      try {
        const fields = body.length <= 256 && JSON.parse(body);
        const current = routes.get(key);
        const clean = Object.fromEntries(Object.keys(before).map(k => [k,fields[k]]));
        if (!Object.values(clean).every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error();
        if (clean.visit === current.visit && clean.revision > current.revision) routes.set(key,clean);
        reply(204,"text/plain","");
      } catch { reply(400,"text/plain",""); }
    });
  });
  await new Promise((resolve,reject) => { server.once("error",reject); server.listen(0,"127.0.0.1",resolve); });
  const base = "http://127.0.0.1:" + server.address().port + prefix + "/";
  return {
    a:base+"a", b:base+"b", copy:base+"c", ime:base+"ime",
    async close() {
      const closed = new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

/** The same two sites in simulation or on Studio. close() releases both listening sockets. */
export async function startStudioBrowserGround() {
  const video = await startBrowserFixtures();
  try {
    const input = await startBrowserInputFixture();
    return { video:new URL("video",video.url).href, a:input.a, b:input.b, copy:input.copy,
      async close() { await Promise.all([input.close(),video.close()]); } };
  } catch (error) {
    await video.close();
    throw error;
  }
}
