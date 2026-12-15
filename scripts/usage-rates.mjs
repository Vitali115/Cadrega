// node scripts/usage-rates.mjs [litellm.json]
// Writes packages/core/src/usage/rates.json: the API list prices Cadrega ships
// with, trimmed from LiteLLM's public table to the families its harnesses run
// (pricing.ts). Without an argument the table is downloaded.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundled = await build({ entryPoints: [join(root, "packages/core/src/usage/pricing.ts")], bundle: true, write: false, format: "esm", platform: "node" });
const { ratesFromLiteLLM, LITELLM_URL } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
const source = process.argv[2];
let doc;
if (source) doc = JSON.parse(readFileSync(source, "utf8"));
else {
  const response = await fetch(LITELLM_URL);
  if (!response.ok) throw new Error(`LiteLLM answered ${response.status}`);
  doc = await response.json();
}
// A T3 Code cache wraps the document: { fetchedAtMs, document }.
const fetchedAt = typeof doc.fetchedAtMs === "number" ? doc.fetchedAtMs : Date.now();
if (doc.document) doc = doc.document;
const table = ratesFromLiteLLM(doc, fetchedAt);
const round = (v) => Number(v.toPrecision(6));
for (const rates of Object.values(table.models)) for (const k of Object.keys(rates)) rates[k] = rates[k].map(round);
const sorted = Object.fromEntries(Object.entries(table.models).sort(([a], [b]) => a.localeCompare(b)));
const out = join(root, "packages/core/src/usage/rates.json");
writeFileSync(out, JSON.stringify({ fetchedAt, source: "bundled", models: sorted }) + "\n");
console.log(`${Object.keys(sorted).length} models → ${out}`);
