import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/block.ts";

test("titoli e paragrafi", () => {
  assert.equal(render("# Uno\n\nprima riga\nseconda riga"), "<h1>Uno</h1>\n<p>prima riga seconda riga</p>");
});

test("elenchi puntati e numerati", () => {
  assert.equal(render("- a\n- b\n\n1. uno\n2. due"), "<ul><li>a</li><li>b</li></ul>\n<ol><li>uno</li><li>due</li></ol>");
});

test("codice recintato con il linguaggio", () => {
  assert.equal(render("```ts\nconst a = 1 < 2;\n```"), '<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>');
});

test("citazioni con dentro altri blocchi", () => {
  assert.equal(render("> # Nota\n> testo"), "<blockquote><h1>Nota</h1>\n<p>testo</p></blockquote>");
});
