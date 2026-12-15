import { build } from "esbuild";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
const dir = await mkdtemp(join(tmpdir(), "cadrega-parity-ui-"));
await build({
  entryPoints: ["scripts/parity-ui-fixture.tsx"],
  outfile: join(dir, "fixture.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "chrome130",
});
const server = createServer(async (req, res) => {
  const file =
    req.url === "/fixture.js"
      ? "fixture.js"
      : req.url === "/fixture.css"
        ? "fixture.css"
        : null;
  res.setHeader(
    "Content-Type",
    file?.endsWith("js") ? "text/javascript" : file ? "text/css" : "text/html",
  );
  res.end(
    file
      ? await readFile(join(dir, file))
      : '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cadrega parity fixture</title><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
  );
});
server.listen(0, "127.0.0.1", () =>
  console.log(`http://127.0.0.1:${server.address().port}`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () =>
    server.close(async () => {
      await rm(dir, { recursive: true, force: true });
      process.exit(0);
    }),
  );
