import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import MarkdownContent from "../MarkdownContent";
import ReplyMarkdown from "../ReplyMarkdown";
import { inlineReplyFile, replyTarget } from "../ReplyLink";
import { dumpDom, headless } from "./headless-chromium";
import citations from "../../../shell/src/timeline/fixtures/citations.json";

afterEach(() => vi.unstubAllGlobals());

const client = { transport: { attachmentURL: (id: string) => "/attachments/" + id } } as Client;
const reply = (text: string, streaming = false) => renderToStaticMarkup(createElement(ReplyMarkdown, {
  client, conversationId: "chat", text, streaming,
  media: [{ id: "icon", src: "file:///tmp/icon.png", type: "image/png", name: "icon.png", size: 12, origin: "agent", action: "read" }],
}));

it.each(citations)("marks the same sources as the native chat — $case", ({ text, tips, group }) => {
  for (const streaming of [false, true]) {
    const html = reply(text, streaming);
    expect([...html.matchAll(/aria-description="Fonte · ([^"]+)"/g)].map(m => m[1])).toEqual(tips);
    expect(html.match(/class="reply-link reply-citation"/g) ?? []).toHaveLength(tips.length);
    expect(html.includes('class="reply-sources"')).toBe(!!group);
  }
  expect(renderToStaticMarkup(createElement(MarkdownContent, { text }))).not.toContain("reply-citation");
});

it("recognizes chat files, explicit web links and Spazio pages without routing arbitrary schemes", () => {
  expect(replyTarget("./docs/a%20b.md#L7-L9")).toEqual({ kind: "file", path: "./docs/a b.md" });
  expect(replyTarget("README.md:4:7")).toEqual({ kind: "file", path: "README.md" });
  expect(replyTarget("/tmp/icon.png")).toEqual({ kind: "file", cwd: "/tmp", path: "icon.png" });
  expect(replyTarget("file://localhost/tmp/a.md:3")).toEqual({ kind: "file", cwd: "/tmp", path: "a.md" });
  expect(replyTarget("spazio:page/a_b-12")).toEqual({ kind: "page", id: "a_b-12" });
  expect(replyTarget("https://example.org/a?q=1#test")).toEqual({ kind: "web", url: "https://example.org/a?q=1#test" });
  for (const bad of ["%2e%2e/file", "//cdn.example.com", "file://evil/a", "javascript:1", "data:text/html,X", "spazio:page/../x",
    "https://user@evil.test/", "a%00.txt", "foo/%2e%2e/a", "mailto:a@b.c", "foo%5c..%5cbar", "a%xx", "%2ffoo.md"]) {
    expect(replyTarget(bad), bad).toBeUndefined();
  }
  expect(inlineReplyFile("apps/desktop/main.ts:7")).toBe(true);
  for (const text of ["cat apps/desktop/main.ts", "node.env", "a/b", "https://example.org/a.md"]) expect(inlineReplyFile(text)).toBe(false);
});

it("limits controls to replies, avoiding nested links or viewing arbitrary images", () => {
  const text = "[`README.md`](https://example.org) [![Icona](file:///tmp/icon.png)](spazio:page/abc) ![Sito](https://site.test/a.png)\n\n```text\nREADME.md\n```";
  const html = reply(text);
  expect(html.match(/<a /g)).toHaveLength(3);
  expect(html.match(/<img /g)).toHaveLength(1);
  expect(html).toContain('src="/attachments/icon"');
  expect(html).not.toContain("reply-image-open");
  expect(html).toContain("<pre><code>README.md</code></pre>");
  expect(html).toContain(">Testo</span>");
  expect(reply("![Icona](file:///tmp/icon.png)")).toContain("reply-image-open");
  expect(renderToStaticMarkup(createElement(MarkdownContent, { text }))).not.toContain("reply-block");
  expect(reply("[Vuoto](javascript:alert(1)) [Fuori](..%2fother.md)")).not.toContain("<a ");
});

it("does not promote files, evidence or pages of another computer into local actions", () => {
  const evidence = "cadrega-evidence:" + "a".repeat(64) + "/1-0123abcd-0123-4567-89ab-0123456789ab.png";
  expect(replyTarget(evidence)).toEqual({ kind: "evidence" });
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  const html = reply("[Documento](file:///tmp/x.txt) `README.md` [Pagina](spazio:page/abc) [Fonte](https://example.org) [Foto](" + evidence + ")");
  expect(html.match(/data-local-link-elsewhere/g)).toHaveLength(4);
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).toContain('href="https://example.org/"');
});

it("preserves completed blocks as the next fence streams, with no copy action for the partial block", () => {
  const html = reply("~~~ts\n  a\n~~~\n\n```txt\n  b", true);
  expect(html.match(/<button /g)).toHaveLength(1);
  expect(html).toContain(">ts</span>");
  expect(html).toContain(">Testo</span>");
  expect(html).toContain("<pre><code>  b</code></pre>");
});

it.skipIf(!headless.binary)("copies the exact block and opens File, Browser and Pagina in the right chat", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-reply-"));
  const body = "  <strong>è</strong>  \n\t🪑\n";
  const text = [
    '[W3C](https://example.org/a "Source: Tutorial") [MDN](https://two.test/b "Fonte: Immagini")',
    "[README](file:///tmp/README.md) `app/main.ts:2` [Note](spazio:page/abc)",
    "```html\n" + body + "\n```",
    "```text\n" + "a".repeat(900) + "\n```",
    "| Prima | Seconda | Terza | Quarta | Quinta |\n|---|---|---|---|---|\n|a|b|c|d|e|",
  ].join("\n\n");
  try {
    const bundle = await build({
      stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import ReplyMarkdown from "./apps/renderer/src/ReplyMarkdown";
        import { TooltipLayer } from "./apps/renderer/src/Tooltip";
        import { workspaceStore } from "./apps/renderer/src/workspaceState";
        import "./apps/renderer/src/work-log.css";
        import "./apps/renderer/src/design.css";
        import "./apps/renderer/src/runtime.css";
        const seen = { files: [], web: [] };
        const client = {
          transport: {}, pushes: new Set(), error: { set: (e) => seen.error = e },
          conversations: { get: () => [{ id: "other", cwd: "/other" }, { id: "side", cwd: "/right" }] },
        };
        workspaceStore(client).showSpazioPage = (...args) => { seen.page = args; };
        window.cadregaDesktop = {
          files: { openLocal: async (...args) => { seen.files.push(args); } },
          browser: { action: async (...args) => { seen.web.push(args); } },
        };
        Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { seen.text = text; } } });
        const el = document.getElementById("root");
        const root = createRoot(el);
        flushSync(() => root.render(<><ReplyMarkdown text={${JSON.stringify(text)}} streaming={false} client={client} conversationId="side" /><TooltipLayer /></>));
        const group = el.querySelector(".reply-sources");
        const sources = [...group.querySelectorAll("a")];
        seen.labels = group.textContent;
        seen.clipped = [...group.querySelectorAll(".reply-source-label")].some(e => e.scrollWidth > e.clientWidth);
        seen.suffix = el.querySelector(".reply-line")?.textContent;
        seen.icons = sources.map(a => getComputedStyle(a.firstChild).display);
        seen.before = seen.web.length;
        el.querySelectorAll("a").forEach(a => a.click());
        const buttons = el.querySelectorAll("button");
        buttons[0].click();
        sources[1].focus();
        setTimeout(() => {
          seen.tip = [...document.querySelectorAll('[role="tooltip"] > span')].map(e => e.textContent);
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }, 600);
        seen.width = [el.clientWidth, el.scrollWidth];
        const table = el.querySelector(".table-wrap");
        seen.table = [getComputedStyle(table).overflowX, table.scrollWidth > table.clientWidth];
        setTimeout(() => { seen.feedback = [...buttons].map(b => b.textContent); }, 100);
        setTimeout(() => {
          seen.after = buttons[0].textContent;
          seen.closed = !document.querySelector('[role="tooltip"]');
          document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
        }, 1550);
      ` },
      bundle: true, platform: "browser", format: "iife", jsx: "automatic", write: false, outdir: dir,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    for (const file of bundle.outputFiles) await writeFile(file.path, file.contents);
    await writeFile(join(dir, "page.html"), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="stdin.css">
      <div id="root" class="work-prose markdown" style="width:270px"></div><pre id="result"></pre><script src="stdin.js"></script>`);
    const run = await dumpDom(join(dir, "page.html"), { virtualTimeMs: 4000, limitMs: 15000 });
    const data = /<pre id="result">([^<]+)<\/pre>/.exec(run.stdout)?.[1];
    expect(data, run.stderr.slice(-800)).toBeTruthy();
    expect(JSON.parse(Buffer.from(data!, "base64").toString())).toEqual({
      files: [["/tmp", "README.md"], ["/right", "app/main.ts"]],
      before: 0, labels: "W3C MDN", clipped: false, suffix: ":2", icons: ["inline-block", "none"], tip: ["two.test", "Immagini"], closed: true,
      web: ["https://example.org/a", "https://two.test/b"].map(url => [
        { conversationId: "side", cwd: "" }, { action: "open", newTab: true, url },
      ]),
      page: ["abc", "Note", "side"],
      text: body, feedback: ["Copiato", "Copia"], after: "Copia", width: [270, 270], table: ["auto", true],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
