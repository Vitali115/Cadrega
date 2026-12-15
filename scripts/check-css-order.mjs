// The renderer's stylesheets as Vite really orders them (apps/renderer/src/styles/prelude.ts):
// builds the renderer into a scratch folder and checks that the first page starts with its inline
// style, the prelude's sheets then main.tsx's own, and that no on-demand chunk brings one of
// them later (where it would come after shapes.css and the light theme). The unit test
// (styles/prelude.test.ts) checks the sources; this checks Rollup's own module order, which is
// the order Vite concatenates stylesheets in. With --print it lists the first page's sheets in
// Vite's order, to place a new one in the prelude.
//   node scripts/check-css-order.mjs [--print]
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { wgslVitePlugin } from "@vgpu/wgsl/loader-vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(".");
const src = resolve("apps/renderer/src");
const sheets = (text, from) =>
  [...text.matchAll(/^\s*import\s+["']([^"'?]+\.css)["'];?/gm)].map(([, spec]) => relative(root, resolve(from, spec)));
const prelude = sheets(await readFile(join(src, "styles/prelude.ts"), "utf8"), join(src, "styles"));
const main = sheets(await readFile(join(src, "main.tsx"), "utf8"), src);
// Vite gives <style id="cadrega-first-look"> in index.html its own CSS module.
// Require exactly that proxy before all imports, and check it for lazy duplicates too.
const firstLook = join("apps", "renderer", "index.html?html-proxy&inline-css&index=0.css");
const expected = [firstLook, ...prelude, ...main];

const chunks = [];
const out = await mkdtemp(join(tmpdir(), "cadrega-css-order-"));
try {
  await build({
    root: "apps/renderer",
    logLevel: "warn",
    plugins: [
      react(),
      wgslVitePlugin(),
      {
        name: "css-order",
        generateBundle(_, bundle) {
          for (const chunk of Object.values(bundle))
            if (chunk.type === "chunk")
              chunks.push({
                entry: chunk.isEntry,
                name: chunk.name,
                css: chunk.moduleIds.filter((id) => /\.css$/.test(id)).map((id) => relative(root, id)),
              });
        },
      },
    ],
    worker: { format: "es" },
    resolve: {
      alias: {
        "@cadrega/contracts": resolve("packages/contracts/src/index.ts"),
        "@cadrega/i18n": resolve("packages/i18n/src/index.ts"),
        "@cadrega/client": resolve("packages/client/src/index.ts"),
      },
      dedupe: ["react", "react-dom"],
    },
    build: { outDir: out, emptyOutDir: true, minify: false, chunkSizeWarningLimit: 4096, rollupOptions: { input: { main: resolve("apps/renderer/index.html") } } },
  });
} finally {
  await rm(out, { recursive: true, force: true });
}

const first = chunks.find((c) => c.entry && c.name === "main").css.filter((id) => !id.includes("node_modules"));
if (process.argv.includes("--print")) for (const id of first) console.log(id);
const problems = [];
if (JSON.stringify(first) !== JSON.stringify(expected))
  problems.push(`the first page's stylesheet differs from first look + prelude + main.tsx:\n  vite:     ${first.join(", ")}\n  expected: ${expected.join(", ")}`);
for (const chunk of chunks.filter((c) => !c.entry))
  for (const id of chunk.css.filter((id) => expected.includes(id))) problems.push(`${id} comes again with the on-demand chunk ${chunk.name}`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`css order: ${first.length} stylesheets in the first page, in Vite's order; on-demand chunks bring none of them`);
