// node src/server.ts [porta]: l'API su un server vero, per provarla con curl.
import { createServer } from "node:http";
import { createApp } from "./app.ts";

const { router, log } = createApp();
const port = Number(process.argv[2] ?? 8787);

createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : undefined;
  } catch {
    res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "JSON non valido" }));
    return;
  }
  const out = await router.handle({ method: req.method ?? "GET", url: req.url ?? "/", body });
  res.writeHead(out.status, out.headers).end(out.body === null ? undefined : JSON.stringify(out.body));
  console.log(log.at(-1));
}).listen(port, "127.0.0.1", () => console.log(`note su http://127.0.0.1:${port}/note`));
