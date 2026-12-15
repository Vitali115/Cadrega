// The helper's own windows (the pill, the deck) through the DevTools protocol, for the checks
// that drive and picture them (pill-check.mjs). The helper is started with
// `--remote-debugging-port=<port>` after the shell's `--`; a page is found by its address
// (`overlay=pill`, `overlay=pip`), driven with real Chromium input (`Input.dispatchMouseEvent`,
// through the page's own handlers) and pictured with `Page.captureScreenshot`: the page's own
// pixels and nothing of the screen behind it (no native glass, no other window).
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

/** The pid listening on `port`, and whether it is a process under `root` (never someone else's). */
export function portOwner(port, root) {
  let pid;
  try {
    pid = Number(execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]);
  } catch {
    return { pid: 0, ours: false };
  }
  const rows = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const parent = new Map(rows.map(([p, pp]) => [p, pp]));
  for (let p = pid, hops = 0; p > 1 && hops < 32; p = parent.get(p) ?? 0, hops++) if (p === root) return { pid, ours: true };
  return { pid, ours: false };
}

/**
 * A page of the helper: the one whose document holds `selector` (the pill's `.pl-root`, the
 * deck's `.pip-root`). Not by its address: a page tidies its address once it has its token.
 */
export async function page(port, selector, ms = 30_000, signal) {
  const end = Date.now() + ms;
  for (;;) {
    signal?.throwIfAborted();
    const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal }).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = connect(target.webSocketDebuggerUrl);
      const found = await p.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false);
      if (found) return p;
      p.close();
    }
    if (Date.now() > end) throw new Error(`no page with ${selector} on port ${port}`);
    await delay(400, undefined, { signal });
  }
}

/** A page by its DevTools address (one of `/json/list`'s), for a check that finds it itself. */
export const connectTo = (url) => connect(url);

function connect(url) {
  const ws = new WebSocket(url);
  let next = 0;
  const waiting = new Map();
  let paused;
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.method === "Debugger.paused") paused?.();
    const w = m.id !== undefined && waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(JSON.stringify(m.error)));
    else w.resolve(m.result);
  };
  const open = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const send = async (method, params = {}) => {
    await open;
    const id = ++next;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  /** The centre of the first element `selector` finds, in the page's pixels; null if none. */
  const centre = (selector) =>
    evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1, ...extra });
  return {
    send,
    evaluate,
    async pause() {
      await send("Debugger.enable");
      let timer;
      const arrived = new Promise((resolve, reject) => {
        paused = resolve;
        timer = setTimeout(() => reject(new Error("the page did not pause")), 2000);
      });
      // A debugger statement in this target, through its existing connection.
      const statement = evaluate("debugger");
      statement.catch(() => {});
      try {
        await arrived;
      } finally {
        paused = undefined;
        clearTimeout(timer);
      }
      return async () => {
        await send("Debugger.resume");
        await statement;
        await send("Debugger.disable");
      };
    },
    centre,
    /** The pointer onto a point, as a person's would come: moves on the way. */
    async hover(x, y) {
      await mouse("mouseMoved", x - 20, y - 12, { button: "none" });
      await delay(40);
      await mouse("mouseMoved", x, y, { button: "none" });
      await delay(160);
    },
    async click(x, y) {
      await this.hover(x, y);
      await mouse("mousePressed", x, y);
      await delay(50);
      await mouse("mouseReleased", x, y);
      await delay(120);
    },
    /** A press, moves and a release: a drag of `steps` from one point to another. */
    async drag(from, to, steps = 16) {
      await this.hover(from.x, from.y);
      await mouse("mousePressed", from.x, from.y);
      for (let i = 1; i <= steps; i++) {
        await mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { buttons: 1 });
        await delay(16);
      }
      await mouse("mouseReleased", to.x, to.y);
      await delay(150);
    },
    /** Clicks the element `selector` finds; throws if there is none. */
    async press(selector) {
      const c = await centre(selector);
      if (!c) throw new Error(`nothing matches ${selector}`);
      await this.click(c.x, c.y);
      return c;
    },
    /** The page's picture as PNG bytes: its pixels only, transparent where it paints nothing. */
    async picture(clip) {
      await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
      const r = await send("Page.captureScreenshot", { format: "png", fromSurface: true, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      return Buffer.from(r.data, "base64");
    },
    close: () => ws.close(),
  };
}
