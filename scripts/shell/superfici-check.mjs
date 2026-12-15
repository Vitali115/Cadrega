// Surfaces that must show (docs/shell.md, «Surfaces that must show»). Requirements: no empty
// frames in split screen or while the right panel moves; the Usage panel's and the media's modals
// show once clicked; the input chat stays visible without a window resize; the floating input chat
// survives heavy stress. Each scene drives the shell through its own script (`--input`) and,
// at its worst moments, stalls one of ITS OWN helper's processes (SIGSTOP, then SIGCONT 100 ms to
// 2 s later: the helper, core or a known page's debugger), so answers come
// late or out of turn, deterministically. What the shell believes of every page it shows is read
// back from its `beliefs` lines (surfaces.rs `beliefs`: placed where, size sent and drawn, ready,
// context), and the net's acts and anomalies from its log (surface_watch.rs).
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/superfici-check.mjs scene=split|switch|overlay|float|queue|queue-overlay [ab=watch]
//        [out=.test-data/superfici] [bin=target/release/cadrega-shell] [keep=1] [load=<seconds of CPU load on two cores>]
//
// `ab=watch`: the same scene with the net only watching (CADREGA_SURFACE_NET=0). The runs of the
// helper as it was before 2026-11-17 (every message waiting for its answer, for good) were made
// at 9e36ed18 with `ab=old` (that switch, CADREGA_SHELL_OLD_QUEUE, is gone with the queue it
// kept): their logs are in .test-data/superfici/*-old.log. Real core, the diagnostic
// provider only (CADREGA_DEMO=1), throwaway data in a temporary folder. The window is a check's:
// shielded (the person's pointer is not the script's, nothing takes their focus), quiet (2 % over
// the others, in sight). Only processes under this script's own shell are ever signalled, each
// checked by its parentage and its path before every signal; all are let go (SIGCONT) before the
// end, and killed with the shell.
import { createCheckData, launchShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import { controlCheck } from "../check-control.mjs";
import { fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { page as cdpPage, portOwner } from "./pill-cdp.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const out = resolve(option("out", ".test-data/superfici"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const sceneName = option("scene", "split");
const ab = option("ab", "new");
const load = Number(option("load", "0"));
mkdirSync(out, { recursive: true });

async function rpc(core, command) {
  const r = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`${command.method}: ${JSON.stringify(body.error ?? r.status)}`);
  return body.result;
}
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(150);
  }
}
const results = [];
let stopOnFailure;
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
  if (!ok) stopOnFailure?.();
};
const demo = (core, conversationId, text) => rpc(core, { method: "run.start", conversationId, text, selection: { provider: "demo", model: "" } });
const workspace = (core, ops) => rpc(core, { method: "workspace.apply", ops, clientId: "superfici-check", seq: Date.now() * 1000 + Math.floor(Math.random() * 1000) });

// ── What the shell believes, line by line ─────────────────────────────────────────────────

/** `beliefs <label>: id: at x,y wxh oO sent WxH drawn WxH ready R context C resting S hosted H episode E; …` */
function parseBeliefs(line) {
  const m = /^beliefs (\S+): (.*)$/.exec(line);
  if (!m) return null;
  const pages = m[2]
    .split("; ")
    .filter(Boolean)
    .map((entry) => {
      const id = entry.slice(0, entry.indexOf(": "));
      const rest = entry.slice(id.length + 2);
      const placed = /^at (-?\d+),(-?\d+) (\d+)x(\d+) o([\d.]+)/.exec(rest);
      const field = (name) => new RegExp(`${name} (\\S+)`).exec(rest)?.[1];
      return {
        id,
        placed: placed ? { x: +placed[1], y: +placed[2], w: +placed[3], h: +placed[4], opacity: +placed[5] } : null,
        sent: field("sent"),
        drawn: field("drawn"),
        ready: field("ready") === "true",
        context: Number(field("context")),
        resting: field("resting") === "true",
        hosted: field("hosted") === "true",
        ground: field("ground"),
        frames: (field("frames") ?? "0/0/0").split("/").map(Number),
        episode: /episode (.*)$/.exec(rest)?.[1] ?? "-",
      };
    });
  return { label: m[1], pages };
}
/** The pages that should show at a look and do not show a frame of their size. */
const unsound = (look) => look.pages.filter((p) => p.placed && p.placed.opacity > 0.01 && !p.resting && !(p.ready && p.context && p.drawn === p.sent));
const due = (look) => look.pages.filter((p) => p.placed && p.placed.opacity > 0.01 && !p.resting);

// ── Our own processes, and only ours ──────────────────────────────────────────────────────

const owned = new CheckProcesses();

async function stall(name, ms, said) {
  if (name === "helper" || name === "core") {
    const pid = await controlCheck(controlFile, name, "stall", ms);
    go(`stalled-${name}-${ms}`);
    said(`stall ${name} (pid ${pid}) ${ms} ms`);
    await delay(ms);
  } else if (name === "composer") {
    const page = await composer();
    const resume = await page.pause();
    go(`stalled-${name}-${ms}`);
    said(`stall ${name} (debugger) ${ms} ms`);
    try {
      await delay(ms);
    } finally {
      await resume();
    }
  } else {
    throw new Error(`no check control channel for ${name}`);
  }
}

// ── Scenes ────────────────────────────────────────────────────────────────────────────────

/** The look after an action: settled, every page that should show must show a frame of its size. */
const look = (label, wait = 2500) => [`wait ${wait}`, `beliefs ${label}`];
/** A look a moment after an action, before the net could have acted: what a person sees then. */
const glance = (label, wait = 150) => [`wait ${wait}`, `beliefs ~${label}`];
const D = 972; // the divider, with the panel open at the window's 1450

const scenes = {
  /**
   * Symptom 1: the panel's pages (the browser's start page, a site) while the divider moves, the
   * panel closes and opens, the window is resized and the chats switch; the tab's renderer and
   * the GPU process stalled right after a size change.
   */
  split: {
    secs: 95,
    async prepare(core, chat) {
      await workspace(core, [{ type: "tab.new", owner: chat, id: randomUUID() }]);
    },
    async started(core, chat) {
      // A site in the panel too: the diagnostic chat opens a page and keeps rewriting it.
      await delay(9000);
      await until(() => demo(core, chat, "pagine 120 1").then(() => true), "the chat's pages");
    },
    input: [
      "wait 16000",
      ...look("start"),
      // The divider dragged, the site's renderer stalled as the drag ends.
      `drag ${D} 500 800 500`, "beliefs do-stall-tab:-700", ...glance("divider-stalled", 300), ...look("divider-800"),
      `drag 800 500 ${D} 500`, ...look("divider-back"),
      // The divider swung for two seconds with the GPU process stalled in the middle.
      `beliefs do-stall-gpu-600`, `swing ${D} 500 140 2000`, ...glance("swing"), ...look("swing-settled"),
      // The panel closed and opened (⇧⌘B), the tab's page stalled as it opens.
      "key shift-cmd-b", "wait 1200", "beliefs do-stall-tab:-900", "key shift-cmd-b", ...glance("panel-reopened-stalled", 300), ...look("panel-reopened"),
      // The window resized, the helper stalled across it (sizes, contexts and answers late).
      "beliefs do-stall-helper-800", "size 1250 850", ...glance("window-small", 400), ...look("window-1250"),
      "size 1450 950", ...look("window-back"),
      // Another chat and back, quickly, with the GPU process stalled across the crossing.
      "key ctrl-cmd-right", "wait 1200", "beliefs do-stall-gpu-500", "key ctrl-cmd-left", ...glance("chat-back"), ...look("chat-back-settled"),
      // And after its pages rested (10 s away).
      "key ctrl-cmd-right", "wait 12000", "key ctrl-cmd-left", ...glance("chat-back-rested", 200), ...look("chat-back-rested-settled"),
      "picture <out>/split-end.png",
      "wait 500",
    ],
  },
  /**
   * Symptoms 3 and 4: the composer's page while the chats switch quickly, with its renderer, the
   * helper or the GPU process stalled at the switch; and the window resized while it is stalled.
   */
  switch: {
    secs: 80,
    input: [
      "wait 14000",
      ...look("start"),
      // Quick switches, the composer's renderer stalled in the middle of them.
      "key ctrl-cmd-right", "wait 250", "beliefs do-stall-composer-1200", "key ctrl-cmd-right", "wait 250", "key ctrl-cmd-left", ...glance("switch-stalled", 400), ...look("switch-1"),
      // The helper stalled at a switch: the context and the band come late, together.
      "beliefs do-stall-helper-1500", "key ctrl-cmd-left", ...glance("switch-helper", 600), ...look("switch-2"),
      // A key typed into a stalled composer (its answer late), then a switch and a resize behind it.
      "click 640 902", "wait 300", "beliefs do-stall-composer-1800", "wait 50", "text abc", "key ctrl-cmd-right", "size 1300 900", ...glance("typed-stalled", 500), ...look("typed-1300", 3500),
      "size 1450 950", "key ctrl-cmd-left", ...look("back"),
      // The GPU process stalled at a switch.
      "beliefs do-stall-gpu-800", "key ctrl-cmd-right", ...glance("switch-gpu", 300), ...look("switch-3"),
      "key ctrl-cmd-left", ...look("end"),
      "picture <out>/switch-end.png",
      "wait 500",
    ],
  },
  /**
   * Symptom 2: the Usage panel (the sidebar's button) and the image viewer (a page's
   * `overlay.open`), opened while the overlay's renderer or the helper is stalled, and after the
   * window was resized while the overlay was away.
   */
  overlay: {
    secs: 75,
    input: [
      "wait 14000",
      ...look("start"),
      // The window resized while no overlay shows, then Usage opened.
      "size 1300 880", "wait 800", "size 1450 950", "wait 600",
      "press sb-usage|tb-usage", ...glance("usage", 400), ...look("usage-open"), "picture <out>/overlay-usage.png", "press sb-usage|tb-usage", "wait 800",
      // Usage opened with the overlay's renderer stalled.
      "beliefs do-stall-overlay-1200", "wait 50", "press sb-usage|tb-usage", ...glance("usage-stalled", 500), ...look("usage-stalled-open"), "picture <out>/overlay-usage-stalled.png", "press sb-usage|tb-usage", "wait 800",
      // The image viewer with the helper stalled.
      "beliefs do-stall-helper-1000", "wait 50", "viewer", ...glance("image-stalled", 500), ...look("image-open"), "picture <out>/overlay-image.png", "key escape", "wait 800",
      // The window resized while the overlay's renderer is stalled, then the image viewer.
      "beliefs do-stall-overlay-1500", "size 1350 900", "wait 300", "size 1450 950", "viewer", ...glance("image-after-resize", 500), ...look("image-after-resize-open", 3000),
      "picture <out>/overlay-image-after-resize.png", "key escape",
      ...look("end", 1500),
    ],
  },
  /**
   * Symptom 4: the floating chat card over a tab in the full view, opened and closed while the
   * composer's renderer, the helper and the GPU process are stalled in turn (and CPU load with
   * `load=`), the window resized under it.
   */
  float: {
    secs: 80,
    async prepare(core, chat) {
      await workspace(core, [{ type: "tab.new", owner: chat, id: randomUUID() }]);
      await workspace(core, [{ type: "view.set", owner: chat, view: "full", id: randomUUID() }]);
    },
    input: [
      "wait 15000",
      ...look("start"),
      "picture <out>/float-start.png",
      "beliefs do-stall-composer-1000", "size 1300 880", ...glance("float-resize-stalled", 400), ...look("float-1300"),
      "beliefs do-stall-helper-1200", "size 1450 950", ...glance("float-back-helper", 500), ...look("float-back"),
      "beliefs do-stall-gpu-900", "key ctrl-cmd-right", "wait 300", "key ctrl-cmd-left", ...glance("float-switch-gpu", 400), ...look("float-switch"),
      "beliefs do-stall-composer-2000", "wait 100", "beliefs do-stall-helper-600", "size 1350 900", "wait 200", "size 1450 950", ...glance("float-double", 600), ...look("float-double-settled", 4000),
      "picture <out>/float-end.png",
      ...look("end", 1500),
    ],
  },
};

/**
 * A page whose answers stop coming (CADREGA_CHECK_HANG, a check's switch: from the press that
 * gives the composer the keyboard on, nothing the helper asks that page is answered), then the
 * chat switched and the window resized, whose contexts and sizes go to the same page after it. At
 * 9e36ed18 with the old queue, nothing after the press reached the page; now no answer is waited
 * for in its stream, and each step that needs one waits a bounded while.
 */
scenes.queue = {
  secs: 45,
  env: { CADREGA_CHECK_HANG: "composer:surface.focus" },
  input: [
    "wait 14000",
    ...look("start"),
    "click 640 902", "wait 400",
    "key ctrl-cmd-right", ...glance("switched-1s", 1000), ...glance("switched-2.5s", 1500), ...glance("switched-4s", 1500),
    "size 1300 880", ...glance("resized", 1000), ...look("settled", 4000),
    "size 1450 950", "key ctrl-cmd-left", ...look("back", 3000),
    "picture <out>/queue-end.png",
    "wait 500",
  ],
};
/** The same for the overlay: a press in the Usage panel never answered, then the image viewer. */
scenes["queue-overlay"] = {
  secs: 45,
  env: { CADREGA_CHECK_HANG: "overlay:surface.focus" },
  input: [
    "wait 14000",
    ...look("start"),
    "press sb-usage|tb-usage", "wait 1500", "beliefs usage-open", "click 200 700", "wait 300", "key escape", "wait 600",
    "viewer", ...glance("viewer-0.5s", 500), "picture <out>/queue-overlay-viewer-0.5s.png", ...glance("viewer-2.5s", 2000), "picture <out>/queue-overlay-viewer-2.5s.png",
    ...look("viewer-settled", 3000), "picture <out>/queue-overlay-viewer-settled.png",
    "key escape", ...look("end", 1500),
  ],
};


// ── Typing into the real composer ─────────────────────────────────────────────────────────
//
// The shell's own key and text-input paths into the REAL composer page (scene `typing`): keys as
// key-down events (`type`), marked text and insertions over a range on the window's text input
// (`mark`, `replace`: NSTextInputClient's setMarkedText and insertText:replacementRange:, as input
// methods, dead keys, an accent held down and macOS's corrections call them), the Edit menu's
// Undo and Redo (`edit`) and their shortcuts. Never Paste, Copy or Cut: the system clipboard is
// not touched. After each step the field is read from the composer's page through the DevTools
// protocol (the port's listener checked to be this shell's helper) and compared exactly.

const PLAIN = Array.from({ length: 34 }, (_, i) => `parola${String(i).padStart(2, "0")}`).join(" ");
/** The chats' composers as the composer page has them: chat, whether in front, its field's text. */
const BOXES = `[...document.querySelectorAll("[data-composer-chat]")].map((b) => { const t = b.querySelector("textarea.composer-input"); return { chat: b.dataset.composerChat, front: !b.hasAttribute("inert"), value: t ? t.value : null, focused: !!t && document.activeElement === t }; })`;
/** Every chat's field emptied (its value set and an input event, as React hears typing), the focus left where it was. */
const CLEAR = `(() => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set; for (const t of document.querySelectorAll("[data-composer-chat] textarea.composer-input")) { set.call(t, ""); t.dispatchEvent(new Event("input", { bubbles: true })); } return [...document.querySelectorAll("[data-composer-chat] textarea.composer-input")].every((t) => t.value === ""); })()`;

/** A chat's turns: one more is a message sent there. */
async function turnsOf(id) {
  return id ? (await rpc(core, { method: "turns.list", conversationId: id, limit: 100 })).length : 0;
}

/** Every turn of every chat: one more is a message sent. */
async function turnsNow() {
  const chats = (await rpc(core, { method: "bootstrap" })).conversations;
  let n = 0;
  for (const c of chats) n += (await rpc(core, { method: "turns.list", conversationId: c.id, limit: 100 })).length;
  return n;
}

/**
 * Every focusout of a chat's composer field, with whether the field was disabled or read-only at
 * that moment (the composer's own busy state shows there) and where the focus went: installed in
 * the composer's page, again in a page loaded again.
 */
const FOCUS_LOG = `(() => {
  window.__focusLog ??= [];
  if (!window.__focusLogging) {
    window.__focusLogging = true;
    document.addEventListener("focusout", (e) => {
      const t = e.target;
      if (!t || !t.matches || !t.matches("textarea.composer-input")) return;
      const box = t.closest("[data-composer-chat]");
      __focusLog.push({ at: Math.round(performance.now()), chat: box ? box.getAttribute("data-composer-chat") : null, disabled: t.disabled, readOnly: t.readOnly, to: e.relatedTarget ? e.relatedTarget.tagName : null, front: document.body.dataset.composerFront || null });
    }, true);
  }
  return true;
})()`;
/** The focusouts logged since the last read, named A, B, C. */
async function focusouts(p) {
  const log = (await p.evaluate(`(window.__focusLog || []).splice(0)`)) ?? [];
  const of = { A: typed.a, B: typed.b, C: typed.c };
  const short = (id) => Object.keys(of).find((k) => of[k] === id) ?? (id ? id.slice(0, 8) : "-");
  return log.map((f) => `${short(f.chat)}${f.disabled ? " disabled" : ""}${f.readOnly ? " read-only" : ""} → ${f.to ?? "nothing"} (front ${short(f.front)})`);
}

/** What each read of step 5 and 6 expects in each chat's draft (A, B, C as they come in front). */
const SWITCHED = {
  "read-switch-12": { label: "switch, a key 12 ms after ⌃⌘→", drafts: { A: "alfa", B: "beta" } },
  "read-switch-30": { label: "switch, a key 30 ms after ⌃⌘←", drafts: { B: "uno", A: "due" } },
  "read-switch-80": { label: "switch, a key 80 ms after ⌃⌘→", drafts: { A: "tre", B: "quattro" } },
  "read-switch-abc": { label: "A → B → C, 12 ms after each", drafts: { A: "primo", B: "secondo", C: "terzo" } },
  "read-stall-12": { label: "renderer stopped 600 ms, a key 12 ms after ⌃⌘←", drafts: { C: "gamma", B: "delta" } },
  "read-stall-abc": { label: "renderer stopped 600 ms, A → B → C", drafts: { A: "rosso", B: "verde", C: "blu" } },
};

scenes.typing = {
  secs: 440,
  cdp: true,
  env: { CADREGA_CHECK_TYPED: "1" },
  input: [
    "wait 14000",
    ...look("start"),
    // The composer of chat A given the keyboard, as a press on it does.
    "click 700 895", "wait 700", "beliefs do-focus", "await <dir>/go-focus",
    // 1. Fast plain typing: 300 characters as key-down events, 12 ms apart.
    `type 12 ${PLAIN}`, "wait 1500", "beliefs do-read-plain", "await <dir>/go-plain",
    // 2. Dead keys (marked text, then the letter that takes its place) and an accent held down
    // (the letter before the caret replaced).
    "mark ´", "wait 120", "text é", "wait 120", "mark ¨", "wait 120", "text ü", "wait 120", "type 20 cafe", "wait 300", "replace 5 1 é", "wait 1200",
    "beliefs do-read-accents", "await <dir>/go-accents",
    // 3a. A correction over a range, applied in time.
    "type 12 the quikc fox", "wait 400", "replace 4 5 quick", "wait 1200", "beliefs do-read-replace", "await <dir>/go-replace",
    // 3b. Refused: the range's text changes in the page while the helper is held, after the shell
    // made the correction (its `was` the old text).
    "type 12 the quikc fox", "wait 400", "beliefs do-change", "await <dir>/go-change", "wait 1200", "replace 4 5 quick", "wait 3500",
    "beliefs do-read-refused", "await <dir>/go-refused",
    // 3c. Applied, its answer held: the helper stopped right after the correction went.
    "type 12 the quikc fox", "wait 400", "replace 4 5 quick", "beliefs do-hold-helper", "wait 3000", "beliefs do-read-late", "await <dir>/go-late",
    // 3d. The page itself held across the deadline: it runs the call late, which changes nothing.
    "type 12 the quikc fox", "wait 400", "beliefs do-stall-composer-1500", "wait 300", "replace 4 5 quick", "wait 3000", "beliefs do-read-latepage", "await <dir>/go-latepage",
    // 4. Undo and redo from the Edit menu and their shortcuts, then (the protocol's own ⌘Z, as the
    // helper sends it) from this check. No Paste: the system clipboard is not touched.
    "wait 600", "type 12 abc", "wait 1500", "beliefs do-read-typed-abc", "await <dir>/go-read-typed-abc",
    "edit undo", "wait 1500", "beliefs do-read-undo-menu", "await <dir>/go-read-undo-menu",
    "edit undo", "wait 1500", "beliefs do-read-undo-menu-2", "await <dir>/go-read-undo-menu-2",
    "edit redo", "wait 1500", "beliefs do-read-redo-menu", "await <dir>/go-read-redo-menu",
    "key cmd-z", "wait 1500", "beliefs do-read-undo-key", "await <dir>/go-read-undo-key",
    "key shift-cmd-z", "wait 1500", "beliefs do-read-redo-key", "await <dir>/go-read-redo-key",
    "beliefs do-undo-cdp", "await <dir>/go-undo-cdp", "beliefs do-clear", "await <dir>/go-clear",
    // 5. The first switch to a chat the composer's page has never laid out (A → B), its renderer
    // stopped 1 s from just before the switch, typing all along. The switch crosses at its limit (switch.rs
    // HOLD, 300 ms) before the page has laid B out, so for a moment the composer was placed nowhere
    // and a letter typed then was given to nobody (seen 2026-11-18 under load: the «e» of «beta»
    // lost, no notice). Every letter is B's or dropped with the notice; none is lost in silence,
    // none lands in A. Then back to A.
    "beliefs do-mark-fresh", "await <dir>/go-mark-fresh",
    "beliefs do-stall-composer-1000", "await <dir>/go-stalled-composer-1000", "key ctrl-cmd-right", "type 40 nuovachatfresca", "wait 3000",
    "beliefs do-read-fresh", "await <dir>/go-read-fresh", "key ctrl-cmd-left", "wait 2000",
    // 5a. A chat switch in the middle of typing, the next key 12, 30 and 80 ms after it (A → B,
    // B → A, A → B); back to A; then A → B → C, a word typed while B is in front (once B is the
    // chat in front for the window too: a second ⌃⌘→ while the first still waits steps from the
    // chat in front, so it would bring B again).
    "type 12 alfa", "key ctrl-cmd-right", "wait 12", "type 12 beta", "wait 2500", "beliefs do-read-switch-12", "await <dir>/go-switch-12",
    "type 12 uno", "key ctrl-cmd-left", "wait 30", "type 12 due", "wait 2500", "beliefs do-read-switch-30", "await <dir>/go-switch-30",
    "type 12 tre", "key ctrl-cmd-right", "wait 80", "type 12 quattro", "wait 2500", "beliefs do-read-switch-80", "await <dir>/go-switch-80",
    "key ctrl-cmd-left", "wait 2000",
    // ⌘Return in the chat in front (A, the first of the row, so a message sent leaves the row's
    // order as it is) does what it did before this branch: it sends the draft.
    "beliefs do-mark-cmd", "await <dir>/go-mark-cmd",
    "type 12 invia", "wait 300", "key cmd-enter", "wait 2000", "beliefs do-read-cmd-return", "await <dir>/go-read-cmd-return",
    // A send held 1.5 s (this check's own core stopped, so the composer stays busy): what is typed
    // meanwhile, a composition and a correction over a range go nowhere and break nothing; after
    // it the field has the keyboard and takes what is typed. Then a composition under way when
    // Return is pressed.
    "type 12 lento", "wait 300", "beliefs do-mark-busy", "await <dir>/go-mark-busy",
    "beliefs do-stall-core-1500", "await <dir>/go-stalled-core-1500", "key enter", "wait 200",
    "type 12 perso", "mark に", "wait 100", "text 日", "wait 100", "replace 0 1 X", "wait 2300",
    "beliefs do-read-busy", "await <dir>/go-read-busy",
    "type 12 dopo", "wait 500", "beliefs do-read-after-busy", "await <dir>/go-read-after-busy",
    "type 12 kana", "mark に", "wait 150", "key enter", "wait 1500", "text 日", "wait 300", "beliefs do-read-ime-enter", "await <dir>/go-read-ime-enter",
    "type 12 fine", "wait 500", "beliefs do-read-after-ime", "await <dir>/go-read-after-ime",
    "type 12 primo", "key ctrl-cmd-right", "wait 12", "type 12 secondo", "wait 400", "key ctrl-cmd-right", "wait 12", "type 12 terzo", "wait 2500",
    "beliefs do-read-switch-abc", "await <dir>/go-switch-abc",
    // 5e. The composer's renderer stopped for 2 s exactly at a switch (C → B), then text and
    // Return: the page cannot say it has B in front, so nothing reaches C, nothing reaches B,
    // nothing is sent, and the notice says so. Then back to C.
    "beliefs do-mark-2s", "await <dir>/go-mark-2s",
    "beliefs do-stall-composer-2000", "await <dir>/go-stalled-composer-2000", "key ctrl-cmd-left", "wait 12", "type 12 fermo", "key enter", "wait 1900",
    "beliefs do-read-stall-2s", "await <dir>/go-stall-2s",
    "key ctrl-cmd-right", "wait 2000",
    // 5f. Return right after a switch (B → A), the composer's document really reloaded in between
    // (Page.reload: the same window, its own identity kept): B's draft holds a word Return would
    // send there. Nothing is sent in any chat. Then A's field given the keyboard again (a document
    // loaded again has none), and a Return in A works again: the new document has its guard,
    // which expects it and lets it through, and A's draft is sent (A, the first of the row, so the
    // row keeps its order).
    "key ctrl-cmd-left", "wait 2000",
    "type 12 invio", "wait 800", "beliefs do-mark-reload", "await <dir>/go-mark-reload",
    "key ctrl-cmd-left", "beliefs do-reload-composer", "await <dir>/go-reload-composer", "key enter", "wait 600",
    // The notice looked for within its three seconds.
    "beliefs do-tip-reload", "wait 2400",
    "beliefs do-read-reload", "await <dir>/go-read-reload",
    "click 700 895", "wait 700", "beliefs do-refocus", "await <dir>/go-refocus",
    "type 12 dopo", "wait 300", "key enter", "wait 2000", "beliefs do-read-return", "await <dir>/go-read-return",
    // 5g. Shift+Return in the composer's field writes a new line.
    "beliefs do-mark-keys", "await <dir>/go-mark-keys",
    "type 12 riga", "key shift-enter", "type 12 due", "wait 800", "beliefs do-read-shift", "await <dir>/go-read-shift",
    // 5h. Return in a textarea of the page that is no composer (one with no handler of its own,
    // made for the check outside every chat's box) writes a new line, as the browser does: two
    // pressed close together, two new lines.
    "beliefs do-area", "await <dir>/go-area", "type 12 nota", "key enter", "key enter", "type 12 fine", "wait 800", "beliefs do-read-area", "await <dir>/go-read-area",
    // 5i. The page's own guard, live: the chat the page marks in front changed under the helper's
    // confirmation (the mark set aside through the protocol): a Return is stopped in the page,
    // nothing is sent, the notice shows within its three seconds.
    "wait 1500", "type 12 nonva", "wait 300", "beliefs do-fault-front", "await <dir>/go-fault-front", "key enter", "wait 600",
    "beliefs do-tip-fault", "wait 1200", "beliefs do-read-fault", "await <dir>/go-read-fault",
    // 5k. A Return in B while the composer's renderer is stopped 2 s, then a switch and a Return
    // in another chat once it runs again (A, the first of the row, so a message sent there keeps
    // the row's order the steps after rely on): nothing is sent in a chat other than the one each
    // Return was typed for.
    "key ctrl-cmd-right", "wait 2000", "type 12 uno", "wait 300", "beliefs do-mark-tags", "await <dir>/go-mark-tags",
    // B's notice looked for after the page's 800 ms to answer, within its three seconds.
    "beliefs do-stall-composer-2001", "await <dir>/go-stalled-composer-2001", "key enter", "wait 1100", "beliefs do-tip-tags", "wait 1300",
    "key ctrl-cmd-left", "wait 2000", "type 12 tre", "wait 300", "key enter", "wait 2000", "beliefs do-read-tags", "await <dir>/go-read-tags",
    // The chat's field given the keyboard again, whatever the demo's answer in A took it for.
    "click 700 895", "wait 700", "beliefs do-refocus", "await <dir>/go-refocus",
    "key ctrl-cmd-right", "wait 2000", "key ctrl-cmd-right", "wait 2000",
    // 6. The same with the composer's renderer stopped 600 ms from the switch: C → B 12 ms after,
    // back to A, then A → B → C.
    "type 12 gamma", "beliefs do-stall-composer-600", "key ctrl-cmd-left", "wait 12", "type 12 delta", "wait 3000", "beliefs do-read-stall-12", "await <dir>/go-stall-12",
    "key ctrl-cmd-left", "wait 2000",
    "type 12 rosso", "beliefs do-stall-composer-600", "key ctrl-cmd-right", "wait 12", "type 12 verde", "wait 400", "key ctrl-cmd-right", "wait 12", "type 12 blu", "wait 3000",
    "beliefs do-read-stall-abc", "await <dir>/go-stall-abc",
    // 6c. Three quick switches with the renderer stopped 600 ms (C → B → A → B): what was typed for C
    // is in C or dropped with the notice, never in B or A.
    "beliefs do-mark-three", "await <dir>/go-mark-three",
    "beliefs do-stall-composer-600", "type 12 zeta", "key ctrl-cmd-left", "key ctrl-cmd-left", "key ctrl-cmd-right", "wait 3000",
    "beliefs do-read-three", "await <dir>/go-read-three",
    // 6d. Undo after typing in B, a switch to A and back: it undoes in B only, A unchanged.
    // (A's field is empty: the switch's own focus moves are no typing.)
    "type 12 bee", "wait 300", "key ctrl-cmd-left", "wait 2000", "key ctrl-cmd-right", "wait 2000",
    "beliefs do-mark-undo", "await <dir>/go-mark-undo", "edit undo", "wait 800", "beliefs do-read-undo-chat", "await <dir>/go-read-undo-chat",
    // 6e. Escape during a send held 1.5 s (this check's own core stopped) changes nothing.
    "type 12 esci", "wait 300", "beliefs do-stall-core-1501", "await <dir>/go-stalled-core-1501", "key enter", "wait 200", "key escape", "wait 2500",
    "beliefs do-read-escape", "await <dir>/go-read-escape",
    // 7. An input method's composition at the caret and its commit: kana, then pinyin.
    "mark に", "wait 100", "mark にほ", "wait 100", "mark にほん", "wait 100", "text 日本", "wait 200",
    "mark n", "wait 100", "mark ni", "wait 100", "mark nihao", "wait 100", "text 你好", "wait 1200", "beliefs do-read-ime",
    "wait 1500",
    // 8. Backspace and ⌘Z right after a switch, the composer's renderer stopped 600 ms: chats hold
    // «pq», «xyz», «mno» as ⌃⌘→ reaches them (the row as the sends before left it: two chats may
    // take turns), then ⌃⌘← and both 12 ms after. Each is a call naming the chat
    // the shell typed it for, checked where it acts: there, or dropped with the notice; every other
    // chat never changes.
    "type 12 pq", "key ctrl-cmd-right", "wait 2000", "type 12 xyz", "key ctrl-cmd-right", "wait 2000", "type 12 mno", "wait 400",
    "beliefs do-mark-delete", "await <dir>/go-mark-delete",
    "beliefs do-stall-composer-600", "await <dir>/go-stalled-composer-600", "key ctrl-cmd-left", "wait 12", "key backspace", "key cmd-z", "wait 3000",
    "beliefs do-read-delete", "await <dir>/go-read-delete",
    // 8b. The composer's document reloaded while text is typed: a letter whose call the page could
    // not answer (its context gone) or that came before it said its chat is dropped and said,
    // never inserted twice. Then its field given the keyboard again.
    "beliefs do-reload-typing", "await <dir>/go-reload-typing", "type 15 ricarica", "wait 3000",
    "beliefs do-read-reload-typing", "await <dir>/go-read-reload-typing", "click 700 895", "wait 1500",
    // 8c. The chat floats on its card and the person minimised it: letters go nowhere and say
    // nothing (no text target, as in any app with no field), and a Return sends nothing.
    "beliefs do-minimise", "await <dir>/go-minimise", "wait 1500", "type 30 nascosta", "key enter", "wait 2000",
    "beliefs do-read-minimised", "await <dir>/go-read-minimised",
  ],
  hooks: {},
};

/** «abc» typed six times after a pause, each read back: a key the page lost is seen. */
scenes["typing-repeat"] = {
  secs: 95,
  cdp: true,
  env: { CADREGA_CHECK_TYPED: "1" },
  input: [
    "wait 14000", "click 700 895", "wait 700", "beliefs do-focus", "await <dir>/go-focus",
    ...Array.from({ length: 2 }, (_, i) => [`wait ${i % 2 ? 600 : 3500}`, "type 12 abc", "wait 1500", `beliefs do-repeat${i}`, `await <dir>/go-repeat${i}`]).flat(),
    // A notice (`notice=1`): a correction the page runs past its deadline, refused, said by the tip.
    ...(option("notice", "") ? ["type 12 xyz", "wait 400", "beliefs do-stall-composer-1500", "wait 300", "replace 0 1 w", "wait 2500", "beliefs do-clear2", "await <dir>/go-clear2"] : []),
    ...Array.from({ length: 4 }, (_, j) => j + 2).map((i) => [`wait ${i % 2 ? 600 : 3500}`, "type 12 abc", "wait 1500", `beliefs do-repeat${i}`, `await <dir>/go-repeat${i}`]).flat(),
    "wait 500",
  ],
};

// ── The run ───────────────────────────────────────────────────────────────────────────────

const scene = scenes[sceneName];
if (!scene) throw new Error(`no scene ${sceneName}: ${Object.keys(scenes).join(", ")}`);
const unsupportedStall = scene.input.find((step) => /do-stall-(?!helper-|core-|composer-)/.test(step));
if (unsupportedStall) throw new Error(`no owned process or page control for ${unsupportedStall}`);
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && !["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME", "ANTIGRAVITY_HOME", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-superfici-"));
// The data folder is the launcher's own (private, proven): the shield refuses any other
// (scripts/check-shell.mjs `authoriseData`, since 432ca40b).
const data = createCheckData(dirOf),
  cwd = join(dirOf, "workspace"), home = join(dirOf, "home");
for (const d of [cwd, home]) mkdirSync(d, { recursive: true });
const places = {
  HOME: home,
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dirOf, "bots"),
  CADREGA_CHATS_DIR: join(dirOf, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dirOf, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dirOf, "claude-accounts"),
  CADREGA_ANTIGRAVITY_ACCOUNTS_DIR: join(dirOf, "antigravity-accounts"),
  CADREGA_IMPORT: "0",
  CADREGA_PROVIDER_VERSIONS: "0",
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "demo",
  CADREGA_USAGE_RATES: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_LOGIN_SHELL: "0",
};
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: 640, top: 150 }));

// A core of its own first, for the scene's chats, then the shell's on the same data.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token };
await rpc(pre, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] }).catch(() => {});
for (const title of ["Terza chat", "Seconda chat", "Altra chat"]) await rpc(pre, { method: "conversation.create", title, cwd, provider: "demo", permissions: { demo: "ask" } });
const chat = (await rpc(pre, { method: "conversation.create", title: `Superfici ${sceneName}`, cwd, provider: "demo", permissions: { demo: "ask" } })).id;
await scene.prepare?.(pre, chat);
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const coreFile = join(dirOf, "core.txt");
const controlFile = join(dirOf, "control.txt");
// Pictures of this run only: a picture whose page never answered must not borrow an older run's.
rmSync(join(out, `${sceneName}-${ab}`), { recursive: true, force: true });
mkdirSync(join(out, `${sceneName}-${ab}`), { recursive: true });
const input = scene.input.join("; ").replaceAll("<out>", join(out, `${sceneName}-${ab}`)).replaceAll("<dir>", dirOf);
const port = 9400 + Math.floor(Math.random() * 400);
const helperArgs = ["--use-mock-keychain", ...(scene.cdp ? [`--remote-debugging-port=${port}`] : [])];
const shell = launchShell(bin, ["--chat", chat, "--shot", join(out, `${sceneName}-${ab}.png`), String(scene.secs), "--input", input, "--", ...helperArgs], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD_CONTROL: controlFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_PICTURE: "0.9999",
    CADREGA_SHELL_CHECK: "1",
    CADREGA_SHELL_SIZE: "1450x950",
    ...(scene.env ?? {}),
    ...(ab === "watch" ? { CADREGA_SURFACE_NET: "0" } : {}),
  },
});
owned.record(shell);
if (option("stop-on-failure", "") === "1") {
  stopOnFailure = () => {
    stopOnFailure = undefined;
    if (shell.exitCode === null && shell.signalCode === null) shell.kill("SIGTERM");
  };
}
console.log(`shell PID ${shell.pid} started ${new Date().toISOString()}`);
let hookChain = Promise.resolve();
let composerPage = null;
const typed = { values: {} };
const go = (name) => writeFileSync(join(dirOf, `go-${name}`), "");
/** The composer's page, through the DevTools protocol, once its listener is known to be this shell's helper. */
async function composer() {
  if (composerPage) return composerPage;
  const owner = portOwner(port, shell.pid);
  if (!owner.pid || !owner.ours) throw new Error(`port ${port}: ${owner.pid ? `pid ${owner.pid} is not this shell's helper` : "no listener"}`);
  composerPage = await cdpPage(port, "body.surface-composer", 20_000);
  return composerPage;
}
const boxes = async () => (await composer()).evaluate(BOXES);
const front = async () => (await boxes()).find((b) => b.front);
/**
 * Every letter the shell's script typed since the last read (`typed: script`), accounted for: it
 * reached the shell's text input (`typed: shell`), and from there the page (the helper's word on it:
 * applied, refused, not answered yet) or it was dropped with the notice (by the shell, given to
 * nobody; by the helper, not delivered or not applied). A letter lost in silence fails here, in
 * every case, whatever the drafts read; and a letter dropped means the notice showed.
 */
function noSilentLoss(name) {
  const since = lines.slice(typed.readLine ?? 0);
  typed.readLine = lines.length;
  // Every occurrence, wherever in a line: the shell's lines and the helper's share one stream, and
  // one written in the middle of the other is glued to it (seen 2026-11-18: «…the page has
  // leftShell: composer#1: surface.commit … not delivered», one letter uncounted).
  const text = since.join("\n");
  const count = (re) => (text.match(new RegExp(re.source.replace(/^\^/, ""), "gm")) ?? []).length;
  const script = count(/^typed: script (?!range )/);
  const shell = count(/^typed: shell (?!range )/);
  const nobody = count(/^typed: shell (?!range ).* for nobody/);
  // With no composer meant to show (a card the person minimised): no target, nothing and no word.
  const noTarget = count(/^typed: shell (?!range ).* for no target/);
  const nobodySaid = count(/^typed: shell (?!range ).* for nobody, dropped with the notice/);
  const applied = count(/^Shell: check: \S+ text ".*" for chat \S+ -> (applied|no answer yet)$/);
  // The composer's field read-only while a message goes: it takes nothing, as a disabled one took
  // none; nor does what is no field (a button pressed), as in a browser.
  const readOnly = count(/^Shell: check: \S+ text ".*" for chat \S+ -> (read-only|not a field)$/);
  const refused = count(/^Shell: check: \S+ text ".*" for chat \S+ -> refused$/);
  const nothing = count(/^Shell: \S+: text for chat \S+ not applied by the page/);
  const unanswered = count(/^Shell: \S+: text for chat \S+ not (answered|known)/);
  const undelivered = count(/^Shell: \S+: surface\.commit .*not delivered/);
  const imeRoad = count(/^Shell: check: \S+ surface\.commit /);
  const dropped = nobodySaid + refused + nothing + undelivered + unanswered;
  const notices = count(/^typed: notice (shown|renewed)/);
  const unshown = since.filter((l) => /^typed: notice not shown/.test(l));
  if (!script) return;
  const detail = `script ${script}, shell ${shell} (${nobody} for nobody, ${nobodySaid} of them said; ${noTarget} with no target), page ${applied} applied, ${readOnly} read-only or no field (taken by nothing, as in a browser), ${refused} refused, ${nothing} taken by no field, ${undelivered} not delivered, ${imeRoad} on the input method's road; notices ${notices}${unshown.length ? `; ${unshown.join(" | ")}` : ""}`;
  check(`typing ${name}: every letter typed reached the shell's text input`, shell === script, detail);
  check(`typing ${name}: no letter lost in silence (each delivered, or dropped with the notice)`, shell - nobody - noTarget === applied + readOnly + refused + nothing + undelivered + imeRoad && nobody === nobodySaid, detail);
  if (dropped) check(`typing ${name}: a letter dropped, the notice showed`, notices > 0 && !unshown.length, detail);
}
/** The steps of the typing scene the shell's script asks for (`beliefs do-<name>`). */
async function typingHook(name) {
  if (name.startsWith("read-")) noSilentLoss(name.slice(5));
  const p = await composer();
  const read = async (label, expected) => {
    const f = await front();
    typed.values[label] = f?.value;
    check(`typing ${label}: the field reads ${JSON.stringify(expected).slice(0, 60)}`, f?.value === expected, `read ${JSON.stringify(f?.value)}`);
    return f;
  };
  const clear = async () => {
    if (!(await p.evaluate(CLEAR))) said("could not empty the field");
  };
  switch (name) {
    case "focus": {
      const f = await front();
      said(`after the press: chat ${f?.chat?.slice(0, 8)} in front, its field ${f?.focused ? "has" : "has not"} the focus`);
      typed.a = f?.chat;
      await p.evaluate(FOCUS_LOG);
      if (!f?.focused) await p.evaluate(`document.querySelector("[data-composer-chat]:not([inert]) textarea.composer-input")?.focus(), true`);
      await clear();
      return go("focus");
    }
    case "read-plain":
      await read("plain", PLAIN);
      await clear();
      return go("plain");
    case "read-accents":
      await read("accents", "éücafé");
      await clear();
      return go("accents");
    case "read-replace":
      await read("replace in time", "the quick fox");
      await clear();
      return go("replace");
    case "change": {
      // In the page, 150 ms from now: the range's text changed as typing changes it (its input
      // events), while the helper is held, so the shell's correction still names the old text.
      await p.evaluate(`setTimeout(() => { const t = document.querySelector("[data-composer-chat]:not([inert]) textarea.composer-input"); t.setSelectionRange(4, 9); const ok = document.execCommand("insertText", false, "QUIKC"); window.__changed = { ok, value: t.value, focused: document.activeElement === t }; }, 250), true`);
      const helper = await controlCheck(controlFile, "helper", "stall", 2500);
      said(`helper (pid ${helper}) held 2500 ms across the change and the correction`);
      go("change");
      await delay(2500);
      return;
    }
    case "read-refused":
      said(`the page's change: ${JSON.stringify(await p.evaluate("window.__changed ?? null"))}`);
      await read("replace refused", "the QUIKC fox");
      await clear();
      return go("refused");
    case "hold-helper": {
      const helper = await controlCheck(controlFile, "helper", "stall", 1200);
      said(`helper (pid ${helper}) held 1200 ms just after the correction`);
      await delay(1200);
      return;
    }
    case "read-late":
      await read("replace answered late", "the quick fox");
      await clear();
      return go("late");
    case "read-latepage":
      await read("replace run late by the page", "the quikc fox");
      await clear();
      return go("latepage");
    case "clear":
    case "clear2":
      await clear();
      return go(name);
    case "undo-cdp": {
      // ⌘Z as the helper sends it (Input.dispatchKeyEvent with the editing command), from this
      // check's own protocol session: its two events waited for one by one (as before
      // 2026-11-17), then sent together (as now).
      const key = { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 6, modifiers: 4 };
      await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: ["undo"] });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      await delay(800);
      check("typing ⌘Z as the helper sends it, its events waited for one by one, undoes", (await front())?.value === "a", JSON.stringify((await front())?.value));
      void p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: ["undo"] });
      void p.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      await delay(800);
      check("typing ⌘Z as the helper sends it, both events sent at once, undoes", (await front())?.value === "", JSON.stringify((await front())?.value));
      return go("undo-cdp");
    }
    case "read-typed-abc":
      await read("abc typed before undo", "abc");
      return go(name);
    case "read-undo-menu":
      await read("Edit › Undo removes the last typed character", "ab");
      return go(name);
    case "read-undo-menu-2":
      await read("Edit › Undo again removes the one before", "a");
      return go(name);
    case "read-redo-menu":
      await read("Edit › Redo puts it back", "ab");
      return go(name);
    case "read-undo-key":
      await read("⌘Z undoes", "a");
      return go(name);
    case "read-redo-key":
      await read("⇧⌘Z redoes", "ab");
      return go(name);
    case "read-switch-12":
    case "read-switch-30":
    case "read-switch-80":
    case "read-switch-abc":
    case "read-stall-12":
    case "read-stall-abc": {
      const all = await boxes();
      const now = all.find((b) => b.front)?.chat;
      // The chats as they come in front: B the first after A, C the first after B.
      if (name === "read-switch-12") typed.b = now;
      if (name === "read-switch-abc") typed.c = now;
      const want = SWITCHED[name];
      const of = { A: typed.a, B: typed.b, C: typed.c };
      const drafts = Object.fromEntries(all.filter((b) => b.value).map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      typed.values[name] = drafts;
      said(`${name}: in front ${Object.keys(of).find((k) => of[k] === now) ?? now?.slice(0, 8)}, drafts ${JSON.stringify(drafts)}`);
      // After a stall of the page, text typed for a chat may come once another is in front: the
      // page refuses it (field.insert), and the helper says so: in that chat as a prefix, the
      // rest dropped with the notice, never anywhere else.
      const stalled = name.startsWith("read-stall");
      const refusedFor = lines.filter((l) => /text for chat .* refused by the page/.test(l)).length;
      for (const [k, text] of Object.entries(want.drafts)) {
        const box = all.find((b) => b.chat === of[k]);
        const ok = box?.value === text || (stalled && !!box && text.startsWith(box.value) && refusedFor > (typed.refusedBefore ?? 0));
        check(`typing ${want.label}: chat ${k}'s draft reads ${JSON.stringify(text)}${stalled ? " (or its start, the rest refused and said)" : ""}`, ok, box ? `read ${JSON.stringify(box.value)}` : "its box is not in the page");
      }
      typed.refusedBefore = refusedFor;
      const elsewhere = all.filter((b) => b.value && !Object.keys(want.drafts).some((k) => of[k] === b.chat));
      check(`typing ${want.label}: nothing typed in any other chat`, elsewhere.length === 0, JSON.stringify(elsewhere.map((b) => [b.chat.slice(0, 8), b.value])));
      await clear();
      return go(name.slice(5));
    }
    case "mark-2s":
      typed.mark2s = { line: lines.length, turns: await turnsNow() };
      return go("mark-2s");
    case "read-stall-2s": {
      const all = await boxes();
      const of = { A: typed.a, B: typed.b, C: typed.c };
      const now = all.find((b) => b.front)?.chat;
      const drafts = Object.fromEntries(all.map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      typed.values[name] = drafts;
      const since = lines.slice(typed.mark2s?.line ?? 0);
      const tip = [...since].reverse().find((l) => l.startsWith("tip do-read-stall-2s: "))?.slice("tip do-read-stall-2s: ".length);
      const dropped = since.filter((l) => /^Shell: composer#\d+: surface\.(commit|input|key) for chat .* not delivered/.test(l));
      const front2s = since.filter((l) => /^Shell: check: composer#\d+ front /.test(l));
      const turns = await turnsNow();
      said(`${name}: in front ${Object.keys(of).find((k) => of[k] === now) ?? now?.slice(0, 8)}, drafts ${JSON.stringify(drafts)}, tip ${tip}, ${dropped.length} keys not delivered, ${front2s.map((l) => l.replace(/^.* front /, "front ")).join("; ")}, turns ${typed.mark2s?.turns} → ${turns}`);
      check("typing renderer stopped 2 s at a switch: nothing reached the chat that left (C)", all.find((b) => b.chat === typed.c)?.value === "", JSON.stringify(drafts));
      check("typing renderer stopped 2 s at a switch: nothing typed in any chat", all.every((b) => !b.value), JSON.stringify(drafts));
      check("typing renderer stopped 2 s at a switch: nothing sent (no new turn in any chat)", turns === typed.mark2s?.turns, `${typed.mark2s?.turns} → ${turns}`);
      check("typing renderer stopped 2 s at a switch: the notice shows", !!tip && tip.includes("surface-dropped") && tip.includes("La pagina non rispondeva"), String(tip));
      check("typing renderer stopped 2 s at a switch: the text and the Return were dropped by the helper", dropped.length >= 6, `${dropped.length} lines`);
      await clear();
      return go("stall-2s");
    }
    case "mark-reload":
      typed.markReload = { line: lines.length, turns: await turnsNow() };
      return go("mark-reload");
    case "reload-composer":
      // This shell's own composer page (its port's owner checked by `composer()`), reloaded as a
      // browser reloads: the same window and its address as the page left it (tidied of its query
      // and token). What it is comes from its window (preload.ts, the helper's argument), its
      // token from the page's session.
      typed.addressBeforeReload = await p.evaluate("location.href.replace(/#.*/, '')");
      await p.send("Page.reload", {});
      said(`the composer's document reloaded through its DevTools protocol (Page.reload of ${typed.addressBeforeReload})`);
      return go("reload-composer");
    case "read-reload": {
      const since = lines.slice(typed.markReload?.line ?? 0);
      const turns = await turnsNow();
      const all = await boxes().catch(() => []);
      const of = { A: typed.a, B: typed.b, C: typed.c };
      const drafts = Object.fromEntries(all.map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      const returns = since.filter((l) => /^Shell: check: composer#\d+ Return for chat /.test(l) || /Return for chat .* not given|surface\.input for chat .* not delivered/.test(l));
      const tip = [...since].reverse().find((l) => l.startsWith("tip do-tip-reload: "))?.slice("tip do-tip-reload: ".length);
      typed.values[name] = { drafts, turns: [typed.markReload?.turns, turns] };
      said(`${name}: drafts ${JSON.stringify(drafts)}, turns ${typed.markReload?.turns} → ${turns}, tip ${tip}, Return: ${returns.map((l) => l.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => Object.keys(of).find((k) => of[k] === id) ?? id.slice(0, 8))).join(" | ") || "no line"}`);
      check("typing Return after a switch with the composer's page reloaded in between: nothing sent in any chat", turns === typed.markReload?.turns, `${typed.markReload?.turns} → ${turns}`);
      // Dropped by the helper or stopped by the page: said, within the notice's three seconds. Let
      // through by a page that expected it (loaded again with B in front, no field focused, so the
      // key did nothing): nothing to say.
      const stopped = since.some((l) => /Return for chat .* (not sent|refused by the page|stopped by the page)|surface\.input for chat .* not delivered/.test(l));
      check(`typing that Return ${stopped ? "was stopped: its notice is seen within its three seconds" : "was expected by the page loaded again and did nothing: no notice owed"}`, stopped ? !!tip && tip.includes("surface-dropped") : !tip || tip === "none", String(tip));
      await clear();
      return go("read-reload");
    }
    case "read-return": {
      const outsRet = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outsRet.map((o) => `after the reload ${o}`)];
      said(`${name}: the composer fields' focusouts since the last read: ${outsRet.join("; ") || "none"}`);
      const since = lines.slice(typed.refocusLine ?? 0);
      const answers = since.filter((l) => /^Shell: check: composer#\d+ Return for chat .*(: expected|: not expected|refused by the page)/.test(l)).map((l) => l.replace(/^Shell: check: composer#\d+ Return for chat \S+ ?/, ""));
      const turns = await turnsNow();
      const f = await front();
      const guards = await p.evaluate(`document.body.dataset.composerFront ?? null`);
      said(`${name}: after the reload, in front ${f?.chat === typed.a ? "A" : f?.chat?.slice(0, 8)} (the page marks ${guards === typed.a ? "A" : guards}); the page about Return: ${answers.join(", ") || "nothing"}; turns ${typed.markReload?.turns} → ${turns}, draft ${JSON.stringify(f?.value)}`);
      check("typing after a real reload, the new document's guard expects a Return in the chat in front and lets it through", answers.length > 0 && answers.every((a) => a.includes("expected") && !a.includes("not")), answers.join(", ") || "nothing");
      check("typing after a real reload, Return in the chat in front sends its draft again", turns === (typed.markReload?.turns ?? 0) + 1 && f?.value === "", `${typed.markReload?.turns} → ${turns}, draft ${JSON.stringify(f?.value)}`);
      await clear();
      return go("read-return");
    }
    case "mark-keys":
      typed.markKeys = { line: lines.length, turns: await turnsNow() };
      return go("mark-keys");
    case "read-shift": {
      const f = await front();
      typed.values[name] = f?.value;
      said(`${name}: chat ${f?.chat?.slice(0, 8)} draft ${JSON.stringify(f?.value)}`);
      check("typing Shift+Return in the composer's field writes a new line", f?.value === "riga\ndue", JSON.stringify(f?.value));
      check("typing Shift+Return sends nothing", (await turnsNow()) === typed.markKeys?.turns, "");
      await clear();
      return go("read-shift");
    }
    case "area":
      // A textarea of the page with no handler of its own, outside every chat's box, given the focus.
      await p.evaluate(`(() => { const t = document.createElement("textarea"); t.id = "superfici-area"; t.style.cssText = "position:fixed;left:0;top:0;width:200px;height:60px"; document.body.appendChild(t); t.focus(); return document.activeElement === t; })()`);
      return go("area");
    case "read-area": {
      const value = await p.evaluate(`document.getElementById("superfici-area")?.value ?? null`);
      typed.values[name] = value;
      said(`${name}: the page's other textarea reads ${JSON.stringify(value)}`);
      check("typing two Returns close together in a textarea of the page that is no composer write two new lines", value === "nota\n\nfine", JSON.stringify(value));
      check("typing Return in that textarea sends nothing", (await turnsNow()) === typed.markKeys?.turns, "");
      // Gone, and the chat's field has the keyboard again.
      await p.evaluate(`(() => { document.getElementById("superfici-area")?.remove(); document.querySelector("[data-composer-chat]:not([inert]) textarea.composer-input")?.focus(); return true; })()`);
      await clear();
      return go("read-area");
    }
    case "fault-front": {
      // The page's mark of its chat in front set aside (as a page changed under the helper's
      // confirmation would have it); put back after the read.
      typed.markFault = { line: lines.length, turns: await turnsNow() };
      typed.realFront = await p.evaluate(`(() => { const was = document.body.dataset.composerFront; document.body.dataset.composerFront = "superfici-nessuna"; return was; })()`);
      return go("fault-front");
    }
    case "read-fault": {
      const since = lines.slice(typed.markFault?.line ?? 0);
      const tip = [...since].reverse().find((l) => l.startsWith("tip do-tip-fault: "))?.slice("tip do-tip-fault: ".length);
      const refused = since.filter((l) => /Return (tag \d+ )?for chat .* refused by the page/.test(l));
      const f = await front();
      const turns = await turnsNow();
      await p.evaluate(`(() => { document.body.dataset.composerFront = ${JSON.stringify(typed.realFront ?? "")}; return true; })()`);
      said(`${name}: ${refused.map((l) => l.replace(/^.*refused by the page: /, "refused: ")).join(", ") || "no refusal"}; tip ${tip}; draft ${JSON.stringify(f?.value)}; turns ${typed.markFault?.turns} → ${turns}`);
      check("typing Return with the page's chat in front changed under the confirmation: stopped by the page", refused.length > 0, refused.length ? "" : "no refusal said");
      check("typing that Return sends nothing", turns === typed.markFault?.turns, `${typed.markFault?.turns} → ${turns}`);
      check("typing that Return's notice is seen within its three seconds", !!tip && tip.includes("surface-dropped"), String(tip));
      await clear();
      return go("read-fault");
    }
    case "mark-tags":
      typed.markTags = { line: lines.length, turns: Object.fromEntries(await Promise.all(["a", "b", "c"].map(async (k) => [k, await turnsOf(typed[k])]))) };
      return go("mark-tags");
    case "read-tags": {
      const since = lines.slice(typed.markTags?.line ?? 0);
      const of = { A: typed.a, B: typed.b, C: typed.c };
      const name8 = (l) => l.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => Object.keys(of).find((k) => of[k] === id) ?? id.slice(0, 8));
      const returns = since.filter((l) => /Return (tag \d+ )?for chat /.test(l)).map(name8);
      const turns = Object.fromEntries(await Promise.all(["a", "b", "c"].map(async (k) => [k, await turnsOf(typed[k])])));
      const all = await boxes();
      const drafts = Object.fromEntries(all.map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      const tip = [...since].reverse().find((l) => l.startsWith("tip do-tip-tags: "))?.slice("tip do-tip-tags: ".length);
      const focus = await p.evaluate(`(() => { const e = document.activeElement; return e ? e.tagName + (e.className ? "." + String(e.className).split(" ")[0] : "") : null; })()`);
      const outs = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outs.map((o) => `5k ${o}`)];
      said(`${name}: the composer fields' focusouts since the last read: ${outs.join("; ") || "none"}`);
      const was = typed.markTags?.turns ?? {};
      typed.values[name] = { drafts, turns: [was, turns] };
      said(`${name}: drafts ${JSON.stringify(drafts)}, turns A ${was.a}→${turns.a} B ${was.b}→${turns.b} C ${was.c}→${turns.c}, tip ${tip}, the page's focus ${focus}; ${returns.join(" | ") || "no Return line"}`);
      // B's Return, made while the page was stopped: never sent (no answer in time), or sent and
      // seen by the page; either way nothing of it in another chat. A's after: A's own.
      const bNotSent = returns.some((l) => /Return for chat B( tag \d+)?: not expected in time|Return for chat B not sent/.test(l));
      check("typing a Return in B while the page is stopped, then one in A once it runs: nothing sent in C", turns.c === was.c, `${was.c} → ${turns.c}`);
      check("typing … B sends nothing it was not asked to (its Return was not sent, so no turn in B)", bNotSent ? turns.b === was.b : turns.b - was.b <= 1, `${was.b} → ${turns.b}${bNotSent ? ", its Return not sent" : ""}`);
      check("typing … A's Return, once the page runs again, sends A's draft there, once", turns.a === was.a + 1 && drafts.A === "", `${was.a} → ${turns.a}, A ${JSON.stringify(drafts.A)}`);
      const lost = (typed.focusouts ?? []).filter((o) => o.includes(" disabled"));
      check("typing a send never takes the keyboard from the composer's field (no focusout while it is disabled)", lost.length === 0, lost.join("; ") || `${(typed.focusouts ?? []).length} focusouts, none while disabled`);
      check("typing after A's send its field still has the keyboard", focus === "TEXTAREA.composer-input", String(focus));
      check("typing … B's draft is still B's", !bNotSent || drafts.B === "uno", JSON.stringify(drafts.B));
      check("typing … B's dropped Return is said, its notice seen after the page's 800 ms", !bNotSent || (!!tip && tip.includes("surface-dropped")), String(tip));
      await clear();
      return go("read-tags");
    }
    case "mark-three":
      typed.markThree = { line: lines.length };
      return go("mark-three");
    case "read-three": {
      const all = await boxes();
      const of = { A: typed.a, B: typed.b, C: typed.c };
      const since = lines.slice(typed.markThree?.line ?? 0);
      const refused = since.filter((l) => /text for chat .* refused by the page/.test(l)).length;
      const drafts = Object.fromEntries(all.filter((b) => b.value).map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      said(`${name}: drafts ${JSON.stringify(drafts)}, ${refused} letters refused by the page`);
      const c = drafts.C ?? "";
      check("typing three quick switches after a stall: what was typed for C is in C or refused, never in B or A", !drafts.A && !drafts.B && "zeta".startsWith(c) && (c === "zeta" || refused > 0), JSON.stringify(drafts));
      await clear();
      return go("read-three");
    }
    case "mark-undo": {
      const all = await boxes();
      const of = { A: typed.a, B: typed.b };
      typed.undoBefore = Object.fromEntries(all.map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      return go("mark-undo");
    }
    case "read-undo-chat": {
      const all = await boxes();
      const of = { A: typed.a, B: typed.b };
      const after = Object.fromEntries(all.map((b) => [Object.keys(of).find((k) => of[k] === b.chat) ?? b.chat.slice(0, 8), b.value]));
      said(`${name}: before ${JSON.stringify(typed.undoBefore)}, after Undo in B ${JSON.stringify(after)}`);
      check("typing Undo in B after a switch to A and back undoes in B only", after.B !== typed.undoBefore?.B && after.A === typed.undoBefore?.A, `before ${JSON.stringify(typed.undoBefore)}, after ${JSON.stringify(after)}`);
      await clear();
      return go("read-undo-chat");
    }
    case "read-escape": {
      const f = await front();
      const focus = await p.evaluate(`(() => { const e = document.activeElement; return e ? e.tagName + (e.className ? "." + String(e.className).split(" ")[0] : "") : null; })()`);
      const outs = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outs.map((o) => `escape ${o}`)];
      said(`${name}: draft ${JSON.stringify(f?.value)}, focus ${focus}, focusouts ${outs.join("; ") || "none"}`);
      check("typing Escape during a held send changes nothing: the send ends as without it, the field keeps the keyboard", f?.value === "" && focus === "TEXTAREA.composer-input", `draft ${JSON.stringify(f?.value)}, focus ${focus}`);
      await clear();
      return go("read-escape");
    }
    case "mark-busy":
      typed.markBusy = { line: lines.length, turns: await turnsNow() };
      return go("mark-busy");
    case "read-busy": {
      const since = lines.slice(typed.markBusy?.line ?? 0);
      const f = await front();
      const turns = await turnsNow();
      const outs = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outs.map((o) => `busy ${o}`)];
      const focus = await p.evaluate(`(() => { const e = document.activeElement; return e ? e.tagName + (e.className ? "." + String(e.className).split(" ")[0] : "") : null; })()`);
      const anomalies = since.filter((l) => /surface\.anomaly|surface trace \(|three Returns' tags/.test(l));
      const notices = since.filter((l) => /^tip |was not delivered/.test(l) && !/: none$/.test(l));
      const replaced = since.filter((l) => /replace .* -> /.test(l)).map((l) => l.replace(/^.* -> /, "replace -> "));
      said(`${name}: turns ${typed.markBusy?.turns} → ${turns}, A's draft ${JSON.stringify(f?.value)}, focus ${focus}, focusouts ${outs.join("; ") || "none"}, ${replaced.join(", ") || "no replace answer"}, notices ${notices.length}, anomalies ${anomalies.length}`);
      // A's answer to «invia» may still be running: then the message is queued behind it, not a new turn yet.
      const through = since.filter((l) => /Return tag \d+ for chat .* let through by the page/.test(l)).length;
      check("typing a send held 1.5 s: its Return let through once, its text gone from the field (sent, or queued behind A's running turn)", through === 1 && f?.value === "", `${through} Returns let through, turns ${typed.markBusy?.turns} → ${turns}, draft ${JSON.stringify(f?.value)}`);
      check("typing what is typed during the send (keys, a composition, a correction) goes nowhere: the field is empty after it", f?.value === "", JSON.stringify(f?.value));
      check("typing after the held send the field has the keyboard", focus === "TEXTAREA.composer-input" && !outs.some((o) => o.includes("→ nothing")), `${focus}; ${outs.join("; ")}`);
      check("typing the shell's text path during the send reports no anomaly", anomalies.length === 0, anomalies.join(" | "));
      return go("read-busy");
    }
    case "read-after-busy":
    case "read-after-ime": {
      const f = await front();
      check(`typing after ${name === "read-after-busy" ? "the held send" : "Return during a composition"} the field takes exactly what is typed`, f?.value === (name === "read-after-busy" ? "dopo" : "fine"), JSON.stringify(f?.value));
      await clear();
      return go(name);
    }
    case "read-ime-enter": {
      const f = await front();
      const turns = await turnsNow();
      const since = lines.slice(typed.markBusy?.line ?? 0);
      const outs = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outs.map((o) => `ime ${o}`)];
      said(`${name}: Return pressed during a composition: turns ${typed.markBusy?.turns} → ${turns}, A's draft ${JSON.stringify(f?.value)}, focusouts ${outs.join("; ") || "none"}, Returns: ${since.filter((l) => /Return (tag \d+ )?for chat /.test(l)).length}`);
      await clear();
      return go("read-ime-enter");
    }
    case "mark-cmd":
      typed.markCmd = { line: lines.length, turns: await turnsNow() };
      return go("mark-cmd");
    case "read-cmd-return": {
      const outsCmd = await focusouts(p);
      typed.focusouts = [...(typed.focusouts ?? []), ...outsCmd.map((o) => `⌘Return ${o}`)];
      said(`${name}: the composer fields' focusouts since the last read: ${outsCmd.join("; ") || "none"}`);
      const turns = await turnsNow();
      const f = await front();
      const said2 = lines.slice(typed.markCmd?.line ?? 0).filter((l) => /Return for chat /.test(l)).map((l) => l.replace(/^Shell: check: composer#\d+ Return for chat \S+ ?/, ""));
      said(`${name}: in front ${f?.chat === typed.a ? "A" : f?.chat?.slice(0, 8)}, the page about it: ${said2.join(", ") || "nothing"}; turns ${typed.markCmd?.turns} → ${turns}, draft ${JSON.stringify(f?.value)}`);
      check("typing ⌘Return in the chat in front sends the draft, as before this branch", turns === (typed.markCmd?.turns ?? 0) + 1 && f?.value === "", `${typed.markCmd?.turns} → ${turns}, draft ${JSON.stringify(f?.value)}`);
      await clear();
      return go("read-cmd-return");
    }
    case "refocus": {
      typed.refocusLine = lines.length;
      await p.evaluate(FOCUS_LOG);
      const f = await front();
      if (!f?.focused) await p.evaluate(`document.querySelector("[data-composer-chat]:not([inert]) textarea.composer-input")?.focus(), true`);
      said(`after the reload: chat ${f?.chat?.slice(0, 8)} in front, its field ${f?.focused ? "had" : "given"} the focus`);
      await clear();
      return go("refocus");
    }
    case "repeat0":
    case "repeat1":
    case "repeat2":
    case "repeat3":
    case "repeat4":
    case "repeat5":
      await read(`abc after a ${Number(name.slice(-1)) % 2 ? "short" : "long"} pause (${name})`, "abc");
      await clear();
      return go(name);
    case "read-ime":
      await read("an input method's compositions committed", "日本你好");
      return void (await clear());
    case "mark-delete": {
      const all = await boxes();
      typed.del = { line: lines.length, front: all.find((b) => b.front)?.chat, was: Object.fromEntries(all.filter((b) => b.value).map((b) => [b.chat, b.value])) };
      said(`mark-delete: ${JSON.stringify(all.map((b) => [b.chat.slice(0, 8), b.value]))} (in front ${all.find((b) => b.front)?.chat?.slice(0, 8)})`);
      return go("mark-delete");
    }
    case "read-delete": {
      const all = await boxes();
      const was = typed.del?.was ?? {};
      const value = (chat) => all.find((b) => b.chat === chat)?.value ?? "";
      const since = lines.slice(typed.del?.line ?? 0);
      const named = since.filter((l) => /^Shell: check: composer#\d+ (delete|undo)\b.* for chat /.test(l));
      const chats = [...new Set(named.map((l) => / for chat (\S+) /.exec(l)?.[1]))];
      const n = chats[0];
      const dropped = since.filter((l) => /surface\.(input|key) for chat .* not delivered|(delete|undo).* refused by the page|(delete|undo).* not (answered|known)/.test(l)).length;
      const notice = since.some((l) => /^typed: notice (shown|renewed)/.test(l));
      const changed = Object.keys(was).filter((c) => c !== n && value(c) !== was[c]);
      const short = (id) => (id ? `${id.slice(0, 8)}${was[id] ? `«${was[id]}»` : ""}` : "none");
      said(`read-delete: named for ${chats.map(short).join(", ") || "none"}; now ${JSON.stringify(all.map((b) => [b.chat.slice(0, 8), b.value]))}; ${dropped} dropped, notice ${notice}`);
      check("typing Backspace and ⌘Z right after a switch under a stall: two chats or more hold text, and the keys followed a switch", Object.keys(was).length >= 2 && (!n || n !== typed.del?.front), `${JSON.stringify(was)}; in front before ${short(typed.del?.front)}, named for ${short(n)}`);
      check("typing Backspace and ⌘Z right after a switch under a stall: named for one chat, all of them", chats.length <= 1, chats.map(short).join(", "));
      check("typing Backspace and ⌘Z right after a switch under a stall: every chat they were not named for never changes", changed.length === 0, JSON.stringify(changed.map((c) => [c.slice(0, 8), value(c)])));
      check("typing Backspace and ⌘Z right after a switch under a stall: the chat named reads its text, or it less its last letter", !n || [was[n], (was[n] ?? "").slice(0, -1)].includes(value(n)), `${short(n)} reads ${JSON.stringify(value(n))}`);
      check("typing Backspace and ⌘Z right after a switch under a stall: each acts where named or is dropped with the notice", named.length + dropped >= 2 && (!dropped || notice), `${named.length} named, ${dropped} dropped, notice ${notice}`);
      await clear();
      return go("read-delete");
    }
    case "reload-typing": {
      typed.reloadTyping = { line: lines.length };
      await p.send("Page.reload", {});
      composerPage = null;
      return go("reload-typing");
    }
    case "read-reload-typing": {
      const all = await boxes().catch(() => []);
      const since = lines.slice(typed.reloadTyping?.line ?? 0);
      const front = all.find((b) => b.front);
      const text = "ricarica";
      let i = 0;
      for (const c of text) if (i < (front?.value ?? "").length && front.value[i] === c) i++;
      const once = !!front && i === front.value.length;
      const elsewhere = all.filter((b) => b.value && b.chat !== front?.chat);
      const notice = since.some((l) => /^typed: notice (shown|renewed)/.test(l));
      said(`read-reload-typing: front ${front?.chat?.slice(0, 8)} reads ${JSON.stringify(front?.value)}, notice ${notice}`);
      check("typing the composer's document reloaded while typing: nothing inserted twice (the field reads the text or a part of it)", once, JSON.stringify(front?.value));
      check("typing the composer's document reloaded while typing: nothing typed in another chat", elsewhere.length === 0, JSON.stringify(elsewhere.map((b) => [b.chat.slice(0, 8), b.value])));
      check("typing the composer's document reloaded while typing: a letter missing, the notice showed", front?.value === text || notice, `${JSON.stringify(front?.value)}, notice ${notice}`);
      await clear().catch(() => {});
      return go("read-reload-typing");
    }
    case "minimise": {
      const f = await front();
      typed.min = { chat: f?.chat, line: lines.length, turns: await turnsNow() };
      await workspace(core, [{ type: "tab.new", owner: f?.chat, id: randomUUID() }]);
      await workspace(core, [{ type: "view.set", owner: f?.chat, view: "full", id: randomUUID() }]);
      await workspace(core, [{ type: "floating.set", floating: { anchor: "right", width: 791, height: 547, minimized: true } }]);
      said(`minimise: ${f?.chat?.slice(0, 8)} floats on its card, minimised`);
      return go("minimise");
    }
    case "read-minimised": {
      const all = await boxes().catch(() => []);
      const since = lines.slice(typed.min?.line ?? 0);
      const turns = await turnsNow();
      const shellGot = since.filter((l) => /^typed: shell /.test(l));
      const noTarget = shellGot.filter((l) => / for no target/.test(l)).length;
      const notices = since.filter((l) => /^typed: notice (shown|renewed)/.test(l)).length;
      const typedAnywhere = all.filter((b) => b.value);
      said(`read-minimised: ${shellGot.length} letters at the shell (${noTarget} with no target), drafts ${JSON.stringify(typedAnywhere.map((b) => [b.chat.slice(0, 8), b.value]))}, notices ${notices}, turns ${typed.min?.turns} → ${turns}`);
      check("typing a minimised card: letters typed go nowhere", typedAnywhere.length === 0, JSON.stringify(typedAnywhere.map((b) => [b.chat.slice(0, 8), b.value])));
      check("typing a minimised card: no notice (no target, nothing lost)", notices === 0, `${notices} notices`);
      check("typing a minimised card: a Return sends nothing", turns === typed.min?.turns, `${typed.min?.turns} → ${turns}`);
      return go("read-minimised");
    }
    case "mark-fresh": {
      const f = await front();
      typed.fresh = { from: f?.chat };
      said(`mark-fresh: ${f?.chat?.slice(0, 8)} in front (A), its field ${JSON.stringify(f?.value)}`);
      await clear();
      return go("mark-fresh");
    }
    case "read-fresh": {
      // B: the chat in front now, not A (the composer's page never laid it out before).
      const all = await boxes();
      const now = all.find((b) => b.front);
      const text = "nuovachatfresca";
      let i = 0;
      for (const c of text) if (i < (now?.value ?? "").length && now.value[i] === c) i++;
      const part = !!now && i === now.value.length;
      const known = [typed.a];
      const elsewhere = all.filter((b) => b.value && b.chat !== now?.chat);
      said(`read-fresh: in front ${now?.chat?.slice(0, 8)} (was ${typed.fresh?.from?.slice(0, 8)}), its field ${JSON.stringify(now?.value)}, others ${JSON.stringify(elsewhere.map((b) => [b.chat.slice(0, 8), b.value]))}`);
      check("typing first switch to a chat never laid out: a chat other than A is in front", !!now && !known.includes(now.chat), now?.chat?.slice(0, 8));
      check(`typing first switch to a chat never laid out: its draft is ${JSON.stringify(text)} or a part of it (the rest dropped with the notice)`, part, `read ${JSON.stringify(now?.value)}`);
      check("typing first switch to a chat never laid out: nothing typed in any other chat", elsewhere.length === 0, JSON.stringify(elsewhere.map((b) => [b.chat.slice(0, 8), b.value])));
      await clear();
      return go("read-fresh");
    }
  }
}
const looks = [];
const lines = [];
let core;
let partial = "";
const said = (text) => lines.push(`check: ${text}`);
const pending = [];
function hookFailed(name, error) {
  check(`the ${name} hook finished`, false, error.message ?? String(error));
  said(`hook ${name} failed: ${error?.stack ?? error}`);
  if (shell.exitCode === null && shell.signalCode === null) shell.kill("SIGTERM");
}

shell.stderr.on("data", (chunk) => {
  const text = partial + chunk;
  const split = text.split("\n");
  partial = split.pop() ?? "";
  for (const line of split) {
    lines.push(line);
    const b = parseBeliefs(line);
    if (b && !b.label.startsWith("do-")) looks.push(b);
    const s = /^beliefs do-stall-(.+)-(\d+): /.exec(line);
    if (s) pending.push(stall(s[1], Number(s[2]), said).catch((error) => hookFailed(s[1], error)));
    const h = /^beliefs do-([a-z0-9-]+): /.exec(line);
    if (h && !s && sceneName.startsWith("typing")) {
      // One after the other, in the order the script asked.
      hookChain = hookChain.then(() => typingHook(h[1])).catch((error) => hookFailed(h[1], error));
      pending.push(hookChain);
    }
  }
});
const gone = new Promise((done) => shell.once("exit", done));
let loadProcs = [];
try {
  core = await until(async () => {
    if (!existsSync(coreFile)) return undefined;
    const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
    await rpc({ url, token }, { method: "bootstrap" });
    return { url, token };
  }, "the shell's core", 60_000);
  if (load > 0) {
    // Short CPU load on two cores, never memory: a busy loop each, for `load` seconds.
    loadProcs = [0, 1].map(() => spawn(process.execPath, ["-e", `const end = Date.now() + ${load * 1000}; while (Date.now() < end) {}`], { stdio: "ignore" }));
  }
  await scene.started?.(core, chat);
  const code = await Promise.race([gone, delay((scene.secs + 40) * 1000, "timeout", { ref: false })]);
  check("the shell exited cleanly", code === 0, code === "timeout" ? "timed out" : { code, signal: shell.signalCode });
} catch (error) {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
} finally {
  for (const p of loadProcs) p.kill("SIGKILL");
  await Promise.allSettled(pending);
  composerPage?.close();
  check("only the owned shell groups were stopped and none remain", await owned.stop(6000), owned.pids().join(","));
  writeFileSync(join(out, `${sceneName}-${ab}.log`), lines.join("\n") + "\n");
  if (option("keep", "")) console.log(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
}

// ── The verdict ───────────────────────────────────────────────────────────────────────────

const acts = lines.filter((l) => /has shown no frame of its size/.test(l));
const recovered = lines.filter((l) => /shows a frame of its size again/.test(l));
const spent = lines.filter((l) => /the net leaves it/.test(l));
const dumps = lines.filter((l) => /^Shell: surface trace/.test(l));
const held = lines.filter((l) => /unanswered after|held for good|answers never come|not delivered|not given|composer has not laid out|composer still has not|composer laid out .* again/.test(l));
const stalls = lines.filter((l) => /^check: stall/.test(l));
console.log(`${sceneName} (${ab}): ${looks.length} looks, ${stalls.length} stalls, ${acts.length} net acts, ${recovered.length} recoveries, ${spent.length} given up, ${dumps.length} trace dumps, ${held.length} queue holds`);
for (const l of [...stalls, ...acts, ...recovered, ...spent, ...held]) console.log(`     ${l.slice(0, 260)}`);
// The page whose answers a scene stops (CADREGA_CHECK_HANG): its word that it drew never comes by
// construction, so it is judged by what shows (placed, and the pictures), not by that word.
const dead = scene.env?.CADREGA_CHECK_HANG?.split(":")[0];
for (const lk of looks) {
  const bad = unsound(lk).filter((p) => p.id !== dead);
  const shown = due(lk).map((p) => `${p.id.replace(/:(\w{8})[\w-]*/, ":$1")} ${p.sent}/${p.drawn}${p.ready ? "" : " unready"}`).join(", ");
  // Frames since the look before, of the pages placed in them: placed / a size behind / nothing shown.
  const frames = lk.pages.filter((p) => p.frames[0] > 0).map((p) => `${p.id.replace(/:(\w{8})[\w-]*/, ":$1")} ${p.frames.join("/")}${p.ground && p.ground !== "none" ? ` ground ${p.ground}` : ""}`).join(", ");
  if (frames) console.log(`     frames before ${lk.label}: ${frames}`);
  if (lk.label.startsWith("~")) console.log(`     glance ${lk.label.slice(1)}: ${bad.length ? `${bad.length} without a frame of their size: ${bad.map((p) => `${p.id} sent ${p.sent} drawn ${p.drawn} ready ${p.ready} ctx ${p.context}`).join("; ")}` : "all shown right"} [${shown}]`);
  else {
    check(`${lk.label}: every page that should show shows a frame of its size`, bad.length === 0, bad.length ? bad.map((p) => `${p.id} sent ${p.sent} drawn ${p.drawn} ready ${p.ready} ctx ${p.context} hosted ${p.hosted} episode ${p.episode}`).join("; ") : shown);
    // The chat in front has its composer: the composer's page is placed only with its footer laid out.
    const composer = lk.pages.find((p) => p.id === "composer");
    if (!sceneName.startsWith("queue-overlay")) check(`${lk.label}: the composer shows`, composer?.placed, composer ? `${composer.placed ? `placed ${composer.placed.w}x${composer.placed.h}` : "unplaced"}, sent ${composer.sent} drawn ${composer.drawn}` : "no composer page");
  }
}
if (!looks.length) check("the shell said what it believes", false, lines.slice(-30).join("\n"));
if (dead) {
  const shown = looks.filter((lk) => !lk.label.startsWith("~") && lk.pages.find((p) => p.id === dead)?.placed).map((lk) => lk.label);
  console.log(`     ${dead}, its answers stopped: placed at the looks ${shown.join(", ") || "none"}`);
}
// Frames in which a page placed showed nothing at all (neither its page nor its picture): a hole.
const holes = looks.flatMap((lk) => lk.pages.filter((p) => p.frames[2] > 0).map((p) => `${lk.label} ${p.id} ${p.frames[2]} of ${p.frames[0]}`));
console.log(`     frames with nothing shown where a page was placed: ${holes.length ? holes.join("; ") : "none"}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} of ${results.length} checks passed; log ${join(out, `${sceneName}-${ab}.log`)}`);
if (failed) process.exitCode = 1;
