// node src/cli.ts [docs/esempio.md]: l'HTML del documento, con un indice dei titoli.
import { readFileSync } from "node:fs";
import { parse, render } from "./block.ts";

const source = readFileSync(process.argv[2] ?? "docs/esempio.md", "utf8");
const headings = parse(source).filter((b) => b.kind === "heading");
console.log("<!-- indice -->");
for (const h of headings) if (h.kind === "heading") console.log(`<!-- ${"  ".repeat(h.level - 1)}${h.text} -->`);
console.log(render(source));
