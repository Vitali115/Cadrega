import type { ServerResponse } from "node:http";
import { VISUAL_POLICY } from "@cadrega/contracts";
import { visualHead, WIDGET_HEAD } from "./canvas-show";

/**
 * A widget drawn while the agent writes it. The provider hands the core the
 * call's input as it streams (ProviderContext.visualStream); this module decodes
 * the "html" string out of the growing JSON and serves it to the block's frame
 * as one HTTP response that grows with it, so the frame's own HTML parser draws
 * the page as it arrives. The bytes go from here to the frame's process: never
 * through the journal, the chat's events, the renderer's thread or React.
 *
 * When the call ends the response ends, the tool stores the page by its hash,
 * and the block keeps this very frame: nothing reloads.
 */

/** The "html" string of a JSON object, decoded as its text grows. */
export class HtmlField {
  private seen = "";
  private pos = -1;
  private held = "";
  done = false;
  /**
   * The input so far, whole. Returns the characters decoded since the last
   * call, or null when the text no longer extends what came before (a provider
   * rewrote its input): what was drawn cannot be taken back.
   */
  feed(text: string): string | null {
    const known = this.seen.length;
    if (
      text.length < known ||
      text.slice(Math.max(0, known - 32), known) !==
        this.seen.slice(Math.max(0, known - 32))
    )
      return null;
    this.seen = text;
    if (this.done) return "";
    if (this.pos < 0) {
      const key = /(?<!\\)"html"\s*:\s*"/.exec(text);
      if (!key) return "";
      this.pos = key.index + key[0].length;
    }
    let out = "";
    const special = /["\\]/g;
    while (this.pos < text.length) {
      special.lastIndex = this.pos;
      const hit = special.exec(text);
      if (!hit) {
        out += text.slice(this.pos);
        this.pos = text.length;
        break;
      }
      out += text.slice(this.pos, hit.index);
      this.pos = hit.index;
      if (hit[0] === '"') {
        this.done = true;
        this.pos++;
        break;
      }
      // An escape: wait until it is whole.
      if (this.pos + 1 >= text.length) break;
      const e = text[this.pos + 1]!;
      if (e === "u") {
        if (this.pos + 6 > text.length) break;
        out += String.fromCharCode(
          parseInt(text.slice(this.pos + 2, this.pos + 6), 16),
        );
        this.pos += 6;
      } else {
        out += ESCAPES[e] ?? e;
        this.pos += 2;
      }
    }
    // Half a surrogate pair waits for its other half.
    out = this.held + out;
    this.held = "";
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.held = out.slice(-1);
      out = out.slice(0, -1);
    }
    return out;
  }
}
const ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  '"': '"',
  "\\": "\\",
  "/": "/",
};

/**
 * How the page shows while it is written, in the streamed response only: a
 * page loaded later, from its still, just is. As Claude's own visuals do, each
 * element fades in as it arrives (SVG insides never one by one: a chart's 400
 * bars would flicker), and from the first script on, the page waits at 70 %,
 * not clickable, until the call's input ends and its scripts have all run. No
 * sheen or scan line: what arrives is the progress. Drawn in the frame's own
 * process, on its compositor: nothing of it reaches the timeline's thread.
 */
export type WidgetEnter = "none" | "progressive";
const FADE =
  ":where(body *:not(svg *)){animation:cadrega-in .18s ease-out backwards}@keyframes cadrega-in{from{opacity:0}}";
const WAITING =
  "html:has(script:not([data-cadrega])) body{opacity:.7;pointer-events:none}";
/** What stays (how each element enters) and what goes when the call's input
 * ends (the waiting state). */
const ENTER: Record<WidgetEnter, { enter: string; state: string }> = {
  none: { enter: "", state: "" },
  progressive: { enter: FADE, state: WAITING },
};
const STATE_END =
  "<script data-cadrega>document.getElementById('cadrega-stream-state')?.remove()</script>";

const MAX = 4_000_000;
/** How long a stream is kept once its call ended, for a frame that asks late. */
const KEEP_MS = 120_000;
/** A frame may ask before the first byte: the stream waits this long for one. */
const WAIT_MS = 600_000;

interface Stream {
  field: HtmlField;
  /** The page decoded so far. */
  html: string;
  /** How the page opens: decided once its first characters are in. */
  start?: { head: string; from: number };
  /** How much of `html` the listeners already have. */
  sent: number;
  ended: boolean;
  listeners: Set<ServerResponse>;
  timer?: NodeJS.Timeout;
}

export class WidgetStreams {
  private streams = new Map<string, Stream>();
  private readonly style: string;
  constructor(readonly enter: WidgetEnter = "progressive") {
    const { enter: style, state } = ENTER[enter];
    this.style =
      (style ? `<style>${style}</style>` : "") +
      (state ? `<style id="cadrega-stream-state">${state}</style>` : "");
  }

  private stream(id: string) {
    let s = this.streams.get(id);
    if (!s) {
      s = {
        field: new HtmlField(),
        html: "",
        sent: 0,
        ended: false,
        listeners: new Set(),
      };
      this.streams.set(id, s);
      this.expire(id, s, WAIT_MS);
    }
    return s;
  }
  private expire(id: string, s: Stream, ms: number) {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      this.finish(s);
      if (this.streams.get(id) === s) this.streams.delete(id);
    }, ms);
    s.timer.unref?.();
  }

  /** The provider's input so far, whole; "" when its call starts (the stream announced); null when the call ended. */
  feed(id: string, input: string | null) {
    if (input === "") {
      this.stream(id);
      return;
    }
    if (input === null) {
      const s = this.streams.get(id);
      if (!s) return;
      this.finish(s);
      this.expire(id, s, KEEP_MS);
      return;
    }
    const s = this.stream(id);
    if (s.ended) return;
    const more = s.field.feed(input);
    if (more === null || s.html.length + (more?.length ?? 0) > MAX) {
      this.finish(s);
      return;
    }
    if (more) s.html += more;
    this.flush(s);
    if (s.field.done) this.finish(s);
  }

  /**
   * GET /widgets/stream/<item>: the page so far, then the rest as it comes. Only a stream its call
   * announced or fed: a GET makes nothing, so a name nobody was given is 404, never an entry kept
   * waiting (GPT-6.2 Astra's third reading, on the boards' read key).
   */
  serve(id: string, res: ServerResponse) {
    const s = /^[\w:.-]{1,200}$/.test(id) ? this.streams.get(id) : undefined;
    if (!s) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": VISUAL_POLICY,
    });
    if (s.start) res.write(s.start.head + s.html.slice(s.start.from, s.sent));
    if (s.ended) {
      if (s.start && this.style.includes("cadrega-stream-state")) res.write(STATE_END);
      res.end();
      return;
    }
    s.listeners.add(res);
    res.once("close", () => s.listeners.delete(res));
  }

  private flush(s: Stream, final = false) {
    if (!s.start) {
      s.start = opening(s.html, final, this.style);
      if (!s.start) return;
      for (const res of s.listeners) res.write(s.start.head);
      s.sent = s.start.from;
    }
    if (s.sent >= s.html.length) return;
    const chunk = s.html.slice(s.sent);
    s.sent = s.html.length;
    for (const res of s.listeners) res.write(chunk);
  }
  private finish(s: Stream) {
    if (s.ended) return;
    this.flush(s, true);
    s.ended = true;
    const tail =
      s.start && this.style.includes("cadrega-stream-state") ? STATE_END : "";
    for (const res of s.listeners) res.end(tail);
    s.listeners.clear();
  }
}

/**
 * How the streamed page opens, once that can be told: a document gets the
 * gate's script right after its doctype (or its <html> tag); a fragment gets
 * the same head show_widget gives it. Undefined while it cannot be told yet.
 */
function opening(html: string, final: boolean, style: string) {
  const lead = html.length - html.trimStart().length,
    text = html.slice(lead, lead + 16).toLowerCase();
  const could = (word: string) =>
    word.startsWith(text) || text.startsWith(word);
  if (!final && text.length < 9 && (could("<!doctype") || could("<html")))
    return undefined;
  if (text.startsWith("<!doctype") || text.startsWith("<html")) {
    const end = html.indexOf(">", lead);
    if (end < 0)
      return final
        ? { head: html + visualHead() + style, from: html.length }
        : undefined;
    return {
      head: html.slice(0, end + 1) + visualHead() + style,
      from: end + 1,
    };
  }
  return {
    head: WIDGET_HEAD + visualHead() + style + "</head><body>",
    from: 0,
  };
}
