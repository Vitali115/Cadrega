import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { zoomPercent } from "../appZoom";
import { nextMatch } from "../chatFind";
import { drivePage, headless, type DrivenPage } from "./headless-chromium";

it("wraps in both directions and keeps an empty index stable", () => {
  expect(nextMatch(3, 4, 1)).toBe(0);
  expect(nextMatch(0, 4, -1)).toBe(3);
  expect(nextMatch(0, 1, -1)).toBe(0);
  expect(nextMatch(0, 0, 1)).toBe(0);
});

it("steps from a saved fractional zoom and clamps at Chromium's bounds", () => {
  expect(zoomPercent(91, 1)).toBe(100);
  expect(zoomPercent(109, -1)).toBe(100);
  expect(zoomPercent(25, -1)).toBe(25);
  expect(zoomPercent(500, 1)).toBe(500);
  expect(zoomPercent(25, 0)).toBe(100);
});

// Production React, actual Range/Highlight/MutationObserver, and a real virtualized
// timeline alongside a small deterministic document with split inline formatting.
const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useState } from "react";
import { Cell, Client } from "@cadrega/client";
import { ChatHud } from "./ChatHud";
import { ChatFindPill } from "./ChatFindPill";
import { findText } from "./chatFind";
import { Transcript } from "./Transcript";
import "./activity-panel.css";
import "./workspace-tools.css";
import "./design.css";
import "./runtime.css";
import "./theme-light.generated.css";
import "./theme.css";
const client = new Client({ request: () => new Promise(()=>{}), subscribe: () => () => {} });
const chat = {id:"main", provider:"claude", title:"Main", state:"idle", cwd:"/p"};
client.ids.set(Array.from({length: 50}, (_,i) => {
  const id = "u" + i;
  const text = i === 0 || i === 27 ? "distant" : "row " + i;
  client.items.set(id, new Cell({id, text, conversationId:chat.id, kind:"user", status:"completed", order:i, seq:i, length:text.length, runId:"r"+i, provider:"claude"}));
  return id;
}));
const root = createRoot(document.querySelector("#host"));
const $ = window.$ = s => document.querySelector(s);
window.box = s => $(s).getBoundingClientRect();
window.key = (key, extra = {}) => !document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
  key, bubbles:true, cancelable:true, ...extra
}));
window.type = value => {
  const field = document.activeElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles:true }));
};
window.count = pane => $(pane + " .chat-find-results span")?.textContent ?? "";
window.highlights = name => [...CSS.highlights.get("cadrega-find-" + name) ?? []].map(r => r.toString());
window.hits = query => findText($("#main .message-list"), query).map(hit => hit.join(""));
const Side = ({id}) => <section id={id} className="side-chat">
  <div className="side-chat-head">Side</div>
  <ChatFindPill conversationId={id}>
    <div className="chat-body"><div className="chat-scroll" tabIndex={0}>
      <div className="message-list"><p>Beta Beta Gamma</p></div>
    </div><textarea/></div>
  </ChatFindPill>
</section>;
function Tab() {
  const [shown, show] = useState(true);
  window.showTab = value => flushSync(() => show(value));
  return <section className="tool-tab-body" style={{display:"flex"}}>{shown && <Side id="side"/>}</section>;
}
let generation = 0;
window.mount = (mode = "") => {
  window.events = [];
  let onChange, percent = 100;
  window.cadregaDesktop = mode === "desktop" ? {shell: {query:null}, appZoom:{
    onChange: cb => { onChange = cb; return () => {onChange = undefined} },
    step: async delta => { events.push(delta); onChange(percent += 10 * delta); },
    reset: async () => { events.push("reset"); onChange(percent = 100); }
  }} : undefined;
  window.menuZoom = value => onChange(value);
  document.body.className = "";
  flushSync(() => root.render(<ChatHud key={++generation} surface={mode === "surface"}>
    <section id="main" className="leaf">
      <header className="pane-header">Main</header>
      <ChatFindPill conversationId="main">
        <div className="chat-body">
          {mode === "virtual" ? <Transcript client={client} conversation={chat} onFork={()=>{}}/> :
          <div className="chat-scroll" tabIndex={0}>
            <div className="message-list">
              <div role="button" className="user-message">Alpha</div>
              <p>Ma<strong>rk</strong>down <button>Alpha</button><i aria-hidden="true">Alpha</i><span hidden>Alpha</span></p>
              <p>İ [a+b] ALPHA</p><p>alpha</p><div style={{height: 640}}/>
              <p id="last">AlphA</p><div style={{height: 480}}/>
            </div>
          </div>}
          <textarea/>
        </div>
        <div className="activity-clip"><div className="activity-slot"><div className="activity-card">Riepilogo</div></div></div>
      </ChatFindPill>
    </section>
    <Tab/><Side id="other"/>
  </ChatHud>));
};
window.ready = true;
`;

describe.skipIf(!headless.binary)("find and zoom in a standalone window", () => {
  let dir: string, page: DrivenPage;
  async function run(expression: string) {
    const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cadrega-find-"));
    await build({
      stdin: { contents: fixture, resolveDir: join(process.cwd(), "apps/renderer/src"), loader: "tsx" },
      outfile: join(dir, "page.js"), bundle: true, jsx: "automatic", platform: "browser",
      loader: { ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text" },
      alias: { "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts") },
      plugins: [{
        name: "vite-import",
        setup(plugin) {
          plugin.onResolve({ filter: /\?(worker|url|raw)/ }, args => ({ namespace: "vite-import", path: args.path }));
          plugin.onLoad({ filter: /.*/, namespace: "vite-import" }, () => ({ contents: "export default class Worker {}" }));
        },
      }],
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const file = join(dir, "page.html");
    await writeFile(file, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="page.css">
      <style>#host{display:flex;height:550px} #main{width:520px;flex:none} #side,#other{flex:none;width:272px}</style>
      <body><div id="host"></div><script src="page.js"></script>`);
    page = await drivePage(file);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await vi.waitFor(async () => expect(await run("!!window.ready")).toBe(true));
  }, 30_000);
  afterAll(async () => {
    await page?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => { await run("mount()"); });

  it("finds literal text across inline markup and messages, skipping controls and preserving offsets", async () => {
    expect(await run('hits("markdown")')).toEqual(["Markdown"]);
    expect(await run('hits("alpha markdown")')).toEqual(["AlphaMarkdown"]);
    expect(await run('hits("[A+b]")')).toEqual(["[a+b]"]);
    expect(await run('hits("alpha")')).toEqual(["Alpha","ALPHA","alpha","AlphA"]);
    expect(await run('hits("")')).toEqual([]);
  });

  it("grows from an empty field, refocuses, wraps, scrolls and clears without replacing React nodes", async () => {
    expect(await run('window.saved = $("#last").firstChild; $("#main textarea").focus(); key("f",{metaKey:true})')).toBe(true);
    expect(await run('[document.activeElement.placeholder, box(".chat-find-pill").width, box(".chat-find-pill").height, !!$(".chat-find-results")]'))
      .toEqual(["Cerca nella chat…", 220, 36, false]);
    await run('type("missing")');
    expect(await run('[count("#main"),box(".chat-find-pill").width,document.querySelectorAll(".chat-find-pill button:disabled").length]'))
      .toEqual(["0 risultati", 300, 2]);
    await run('type("alpha")');
    await expect.poll(() => run('count("#main")')).toBe("1/4");
    expect(await run('key("f",{ctrlKey:true}); [document.activeElement.selectionStart,document.activeElement.selectionEnd]')).toEqual([0,5]);
    await run('key("Enter",{shiftKey:true})');
    expect(await run('count("#main")')).toBe("4/4");
    expect(await run('highlights("active")')).toEqual(["AlphA"]);
    expect(await run('Math.abs(box("#last").top - box("#main .chat-scroll").top - $("#main .chat-scroll").clientHeight/3)')).toBeLessThan(5);
    expect(await run('$("#side .chat-scroll").scrollTop')).toBe(0);
    for (const [action, result] of [
      ['key("Enter")', "1/4"], ['key("ArrowUp")', "4/4"], ['key("ArrowDown")', "1/4"],
      ['key("G",{ctrlKey:true,shiftKey:true})', "4/4"], ['key("g",{metaKey:true})', "1/4"],
      ['$(".chat-find-results button").click()', "4/4"], ['$(".chat-find-results button:last-child").click()', "1/4"],
    ]) {
      await run(action);
      expect(await run('count("#main")')).toBe(result);
    }
    await run('type("")');
    expect(await run('[box(".chat-find-pill").width,!!$(".chat-find-results"),CSS.highlights.size,saved === $("#last").firstChild,!!$("mark")]'))
      .toEqual([220,false,0,true,false]);
    await run('key("Escape")');
    expect(await run('[!!$(".chat-find-pill"),document.activeElement === $("#main textarea")]')).toEqual([false,true]);
  });

  it("keeps three independent queries, merges highlights, and reindexes a streaming text node and prepended messages", async () => {
    await run('$("#main textarea").focus(); key("f",{ctrlKey:true})');
    await run('type("alpha"); $("#side p").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true})); key("f",{metaKey:true})');
    await run('type("beta"); $("#other textarea").focus(); key("f",{ctrlKey:true})');
    await run('type("gamma")');
    await expect.poll(() => run('["#main","#side","#other"].map(count)')).toEqual(["1/4","1/2","1/1"]);
    expect(await run('highlights("active").sort()')).toEqual(["Alpha","Beta","Gamma"]);
    expect(await run('box("#side .chat-find-pill").width')).toBe(248);
    await run('$("#side p").firstChild.appendData(" Beta"); $("#main .message-list").prepend(Object.assign(document.createElement("p"), {textContent:"Alpha"}))');
    await expect.poll(() => run('["#main","#side","#other"].map(count)')).toEqual(["2/5","1/3","1/1"]);
    await run('$("#side input").focus(); key("Escape")');
    expect(await run('highlights("active").sort()')).toEqual(["Alpha","Gamma"]);
    await run('$("#other input").focus(); type(""); $("#main .chat-find-pill > button").click()');
    expect(await run("CSS.highlights.size")).toBe(0);
  });

  it("remembers a tab's place across unmounts without holding ranges or stealing focus", async () => {
    await run('$("#side textarea").focus(); key("f",{ctrlKey:true})');
    await run('type("beta")');
    await expect.poll(() => run('count("#side")')).toBe("1/2");
    await run('key("Enter")');
    await run('$("#side p").firstChild.data = "Beta Beta Gamma Beta"');
    await expect.poll(() => run('count("#side")')).toBe("2/3");
    await run('showTab(false)');
    expect(await run('CSS.highlights.size')).toBe(0);
    await run('$("#main textarea").focus(); showTab(true)');
    await expect.poll(() => run('count("#side")')).toBe("2/2");
    expect(await run('document.activeElement === $("#main textarea")')).toBe(true);
    await run('$("#side input").focus(); key("Escape")');
    expect(await run('showTab(false); showTab(true); !!$("#side input")')).toBe(false);
  });

  it("reports and navigates even without Custom Highlight, with light and glass materials", async () => {
    await run('window.highlightClass = window.Highlight; window.Highlight = undefined');
    try {
      await run('document.body.className = "synara-light glass-menus"; $("#side textarea").focus(); key("f",{metaKey:true})');
      await run('type("beta")');
      await expect.poll(() => run('count("#side")')).toBe("1/2");
      await run('key("Enter")');
      expect(await run('[count("#side"),CSS.highlights.size,getComputedStyle($(".chat-find-pill")).color,getComputedStyle($(".chat-find-pill")).backdropFilter.includes("blur")]'))
        .toEqual(["2/2",0,"rgb(38, 38, 38)",true]);
      await run('key("Escape")');
    } finally {
      await run('window.Highlight = window.highlightClass');
    }
  });

  it("leaves other shortcuts, tools, modals, global search and GPUI untouched", async () => {
    expect(await run('key("f",{metaKey:true,shiftKey:true})')).toBe(false);
    expect(await run('key("g",{ctrlKey:true,shiftKey:true})')).toBe(false);
    for (const name of ["browser-view", "browser-stage", "browser-find", "terminal-panel", "xterm", "runtime-catalog", "modal-backdrop", "glass-search"]) {
      expect(await run(`(() => {
        const el = document.createElement("div");
        el.className = "` + name + `"; el.tabIndex = 0; document.body.append(el); el.focus();
        const taken = [key("f",{ctrlKey:true}), key("f",{metaKey:true}), key("g",{metaKey:true})];
        el.remove(); return taken;
      })()`)).toEqual([false,false,false]);
    }
    await run('mount("surface"); $("#main textarea").focus()');
    expect(await run('[key("f",{metaKey:true}),key("+",{ctrlKey:true}),!!$(".chat-hud"),!!$(".zoom-pill")]')).toEqual([false,false,false,false]);
  });

  it("keeps loaded virtual rows searchable out of view, then restores virtualization", async () => {
    await run('mount("virtual")');
    await expect.poll(() => run('!!$(".user-message")')).toBe(true);
    expect(await run('document.querySelectorAll(".user-message").length')).toBeLessThan(50);
    await run('$("#main textarea").focus(); key("f",{ctrlKey:true})');
    await run('type("distant")');
    await expect.poll(() => run('count("#main")')).toBe("1/2");
    expect(await run('document.querySelectorAll(".user-message").length')).toBe(50);
    await run('key("Enter")');
    await expect.poll(() => run('$("#main .chat-scroll").scrollTop')).toBeGreaterThan(500);
    await run('key("Escape")');
    await expect.poll(() => run('document.querySelectorAll(".user-message").length')).toBeLessThan(50);
    expect(await run('CSS.highlights.size')).toBe(0);
  });

  it("stacks zoom below Find and outside Riepilogo, supports web +/-/0 and skips the image viewer", async () => {
    await run('$("#main textarea").focus(); key("f",{metaKey:true})');
    await run('key("=",{metaKey:true})');
    expect(await run('[$(".zoom-pill span").textContent,$(".zoom-pill button").textContent,getComputedStyle(document.documentElement).zoom]'))
      .toEqual(["110%","Ripristina","1.1"]);
    expect(await run('Math.round((box(".zoom-pill").top - box(".chat-find-pill").bottom)/1.1)')).toBe(8);
    expect(await run('box(".activity-card").top > box(".zoom-pill").bottom')).toBe(true);
    await run('key("+",{ctrlKey:true,shiftKey:true})');
    expect(await run('$(".zoom-pill span").textContent')).toBe("120%");
    expect(await run('(() => { const el = document.createElement("div"); el.id="shell"; document.body.append(el); const {height,width} = el.getBoundingClientRect(); el.remove(); return [Math.round(width),Math.round(height)]; })()')).toEqual([1440,900]);
    await run('type("alpha")');
    await expect.poll(() => run('count("#main")')).toBe("1/4");
    await run('key("ArrowUp")');
    expect(await run('Math.abs(box("#last").top - box("#main .chat-scroll").top - box("#main .chat-scroll").height/3)')).toBeLessThan(5);
    await run('$(".zoom-pill button").click()');
    expect(await run('[$(".zoom-pill span").textContent,!!$(".zoom-pill button"),getComputedStyle(document.documentElement).zoom]')).toEqual(["100%",false,"1"]);
    await run('$("#main").style.width = "810px"; key("-",{ctrlKey:true})');
    expect(await run('[$(".zoom-pill span").textContent,box(".activity-card").left > box(".chat-find-pill").right]')).toEqual(["90%",true]);
    await run('key("0",{ctrlKey:true})');
    expect(await run('$(".zoom-pill span").textContent')).toBe("100%");
    expect(await run('const viewer = document.createElement("div"); viewer.className="iv"; document.body.append(viewer); const taken = key("+",{metaKey:true}); viewer.remove(); taken')).toBe(false);
  });

  it("listens to Electron changes, resets through the bridge and pauses dismissal while hovered", async () => {
    await run('mount("desktop"); $("#side textarea").focus(); menuZoom(130)');
    await expect.poll(() => run('$("#side .zoom-pill span")?.textContent')).toBe("130%");
    await run('$(".zoom-pill button").click()');
    expect(await run('[events,$(".zoom-pill span").textContent]')).toEqual([["reset"],"100%"]);
    await run('key("+",{metaKey:true})');
    expect(await run('events')).toEqual(["reset",1]);
    const point = await run('({x:box(".zoom-pill").left+10,y:box(".zoom-pill").top+10})');
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await new Promise(resolve => setTimeout(resolve, 2300));
    expect(await run('$(".zoom-pill")?.dataset.leaving')).toBe("false");
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
    await expect.poll(() => run('!!$(".zoom-pill")'), { timeout: 3500 }).toBe(false);
  });
});
