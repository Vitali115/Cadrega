import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, inline, safeUrl } from "../src/inline.ts";

test("l'HTML è protetto", () => {
  assert.equal(escapeHtml('<a href="x">&</a>'), "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
});

test("corsivo e grassetto", () => {
  assert.equal(inline("un *poco* di stile"), "un <em>poco</em> di stile");
  assert.equal(inline("molto **forte** qui"), "molto <strong>forte</strong> qui");
  assert.equal(inline("**forte** e *poco*"), "<strong>forte</strong> e <em>poco</em>");
});

test("nel codice la sintassi non vale", () => {
  assert.equal(inline("usa `a *b* c` così"), "usa <code>a *b* c</code> così");
});

test("i link, e quelli pericolosi neutralizzati", () => {
  assert.equal(inline("[sito](https://example.com)"), '<a href="https://example.com">sito</a>');
  assert.equal(safeUrl("javascript:alert(1)"), "#");
});
