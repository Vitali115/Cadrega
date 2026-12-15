import { expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { HtmlField, WidgetStreams } from "./widget-stream";
import { visualHead, WIDGET_HEAD } from "./canvas-show";

const html = `<!doctype html><html><head><title>"Q" \\ é</title></head><body><p>😀 line\none\ttab</p><script>a="</sc"+"ript>"</script></body></html>`;
const input = JSON.stringify({ title: "Queue", html, extra: { html: "no" } });

it("decodes the html string as the JSON grows, whatever the cuts", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const field = new HtmlField();
    let text = "",
      out = "",
      at = 0,
      r = seed;
    while (at < input.length) {
      r = (r * 1103515245 + 12345) % 2 ** 31;
      at = Math.min(input.length, at + 1 + (r % 9));
      text = input.slice(0, at);
      out += field.feed(text)!;
    }
    expect(out).toBe(html);
    expect(field.done).toBe(true);
  }
});

it("stops when a provider rewrites what it already sent", () => {
  const field = new HtmlField();
  expect(field.feed('{"html":"<p>one')).toBe("<p>one");
  expect(field.feed('{"html":"<p>two and more')).toBeNull();
});

function listen() {
  const res: any = new PassThrough();
  let body = "";
  res.on("data", (c: Buffer) => (body += c));
  res.writeHead = (status: number, headers: Record<string, string>) => {
    res.status = status;
    res.headers = headers;
    return res;
  };
  return { res, body: () => body, ended: () => res.writableEnded };
}

it("serves a document as it comes, the gate's script after its doctype", () => {
  const streams = new WidgetStreams("none");
  // Its call announced it (providers/src/types.ts, at the item's start).
  streams.feed("item-1", "");
  const early = listen();
  streams.serve("item-1", early.res);
  expect(early.body()).toBe("");
  streams.feed("item-1", input.slice(0, 40));
  streams.feed("item-1", input.slice(0, 90));
  expect(early.body()).toBe(`<!doctype html>${visualHead()}` + html.slice(15, early.body().length - visualHead().length));
  expect(early.ended()).toBe(false);
  streams.feed("item-1", input);
  expect(early.body()).toBe(`<!doctype html>${visualHead()}${html.slice(15)}`);
  expect(early.ended()).toBe(true);
  expect(early.res.headers["Content-Security-Policy"]).toContain("https://cdn.jsdelivr.net");
  // A frame that asks late gets the whole page at once.
  const late = listen();
  streams.serve("item-1", late.res);
  expect(late.body()).toBe(early.body());
  expect(late.ended()).toBe(true);
});

it("gives a fragment the same head show_widget gives it, and ends with the call", () => {
  const streams = new WidgetStreams("none");
  // Its call announced it (providers/src/types.ts, at the item's start).
  streams.feed("item-2", "");
  const frame = listen();
  streams.serve("item-2", frame.res);
  streams.feed("item-2", '{"title":"Chart","html":"<svg width=\\"10\\"');
  expect(frame.body()).toBe(`${WIDGET_HEAD}${visualHead()}</head><body><svg width="10"`);
  streams.feed("item-2", null);
  expect(frame.ended()).toBe(true);
});

it("lets what arrives fade in, waits at 70 % once a script is in, and ends the wait with the call", () => {
  const streams = new WidgetStreams("progressive");
  // Its call announced it (providers/src/types.ts, at the item's start).
  streams.feed("item-3", "");
  const frame = listen();
  streams.serve("item-3", frame.res);
  streams.feed("item-3", '{"html":"<!doctype html><p>a</p>');
  expect(frame.body()).toMatch(/^<!doctype html><style>:root\{color-scheme:light dark\}<\/style><script data-cadrega>.*<\/script><style id="cadrega-theme">.*<\/style><style>:where\(body \*:not\(svg \*\)\)\{animation:cadrega-in/);
  expect(frame.body()).toContain('<style id="cadrega-stream-state">html:has(script:not([data-cadrega])) body{opacity:.7;pointer-events:none}</style>');
  expect(frame.body()).not.toMatch(/sheen|cadrega-scan/);
  streams.feed("item-3", null);
  expect(frame.body().endsWith("<script data-cadrega>document.getElementById('cadrega-stream-state')?.remove()</script>")).toBe(true);
});

// GPT-6.2 Astra's third reading (review-tests/third-lifecycle.controls.test.ts showed a first GET
// making an entry kept ten minutes): a GET makes nothing; a name no call announced is 404.
it("serves only a stream its call announced or fed: an early GET of another name is 404 and keeps nothing", () => {
  const streams = new WidgetStreams("none");
  const entries = (streams as unknown as { streams: Map<string, unknown> }).streams;
  const stranger = listen();
  streams.serve("preview-fixture", stranger.res);
  expect(stranger.res.status).toBe(404);
  expect(stranger.ended()).toBe(true);
  expect(entries.size).toBe(0);
  streams.feed("item-4", "");
  const frame = listen();
  streams.serve("item-4", frame.res);
  expect(frame.res.status).toBe(200);
  expect(entries.size).toBe(1);
});
