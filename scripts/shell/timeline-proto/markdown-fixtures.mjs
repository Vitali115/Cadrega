// What the web build makes of Markdown, for the native timeline's parser to be held to
// (apps/shell/src/timeline/markdown.rs, its tests): each case rendered by react-markdown
// with remark-gfm and MarkdownContent's options, as static HTML, and each case's blocks
// as the streaming split cuts them (packages/client/src/streaming-markdown.ts).
//
//   node --experimental-strip-types scripts/shell/timeline-proto/markdown-fixtures.mjs
//
// Writes apps/shell/src/timeline/fixtures/markdown.json.
import { readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { streamingBlocks } from "../../../packages/client/src/streaming-markdown.ts";
import { localFileLink } from "../../../packages/client/src/local-file-link.ts";

const transform = (url) =>
  localFileLink(url) || /^cadrega-evidence:[a-f0-9]{64}\/[0-9]+-[a-f0-9-]{36}\.png$/.test(url) ? url : defaultUrlTransform(url);
const html = (text) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], urlTransform: transform, children: text }));

const CASES = {
  paragraphs: "One paragraph\nwith a soft break.\n\nAnother, with a hard break  \nhere and a backslash\\\nthere.",
  emphasis: "**strong** *em* _em_ __strong__ ***both*** **strong *nested em* strong** ~~strike~~ ~single~ a*b*c snake_case_word",
  code: "Inline `code` and ``code with ` tick`` and `  spaced  ` and `a  b`.",
  headings: "# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6\n\nSetext\n===\n\nTwo\n---\n\n####### seven",
  lists: "- a\n- b\n  - c\n    - d\n- e\n\n1. one\n2. two\n10. ten\n\n7. seven\n8. eight\n\n* star\n+ plus",
  loose: "- a\n\n- b\n\n  para in b\n- c",
  tasks: "- [x] done\n- [ ] todo\n- [X] upper\n- not a task\n\n1. [x] ordered task",
  looseTasks: "- [x] done\n\n- [ ] todo",
  quotes: "> quote **strong**\n> line two\n>\n> > nested\n\n> lazy\ncontinuation",
  fences: "```ts\nconst a = 1;\n```\n\n~~~\ntilde\n~~~\n\n    indented\n    code\n\n```\nno lang\n\n\nblank lines\n```",
  table: "| a | b | c |\n| :- | :-: | -: |\n| 1 | **2** | `3` |\n| x \\| y | | z |",
  tableNoBody: "| h1 | h2 |\n| --- | --- |",
  links: "[text](https://example.com \"Title\") <https://auto.link> [ref][r] [local](/Users/a/b.ts#L3) [file](file:///tmp/x.md) [js](javascript:alert(1)) [rel](docs/a.md)\n\n[r]: https://ref.example",
  autolinks: "Visit https://example.com/path?q=1. Or www.example.com, or http://localhost:5173/x and mail a.b@example.com! (https://paren.example/x) https://example.com/a_(b)",
  html: "Inline <span class=\"x\">html</span> and <br> and &lt;escaped&gt; &amp; &copy; &#169; &nbsp;x\n\n<div>\nblock html\n</div>\n\nafter",
  rule: "a\n\n---\n\n***\n\nb",
  images: "![alt text](https://example.com/a.png) and text",
  breaks: "line one\\\nline two  \nline three",
  entities: "AT&T 4 < 5 > 3 \"quoted\" 'single'",
  nestedList: "1. step\n   - sub a\n   - sub b\n2. step two\n   1. inner\n   2. inner two",
  listParagraphs: "- item\n\n  ```\n  code in item\n  ```\n- next",
  footnote: "Text with a note[^1].\n\n[^1]: The note.",
  emptyItems: "-\n- b\n-",
  longWord: "averyveryverylongwordwithoutanyspacesatallthatneverends",
};

const out = Object.entries(CASES).map(([name, markdown]) => ({
  name,
  markdown,
  html: html(markdown),
  streaming: streamingBlocks(markdown),
}));
// Streaming edges: the text cut at every line, as it arrives.
const stream = readFileSync(new URL("./samples/structure.md", import.meta.url), "utf8") + "\n\n```ts\nconst open = true;\nstill open";
const prefixes = [];
for (let i = 1; i <= stream.length; i += 37) prefixes.push({ text: stream.slice(0, i), blocks: streamingBlocks(stream.slice(0, i)) });
writeFileSync(new URL("../../../apps/shell/src/timeline/fixtures/markdown.json", import.meta.url), JSON.stringify({ cases: out, prefixes }, null, 1) + "\n");
console.log(`${out.length} cases, ${prefixes.length} prefixes`);
