/**
 * The Orchestra message cards of v7 in the page (MessageBand.tsx, orchestraCard.ts, message-cards.css),
 * held to the native timeline's (apps/shell/src/timeline/worklog/cards.rs): the head's fit order and
 * the arrival with cards.rs's own numbers; the stylesheet's scope (a Bot's or a group's card keeps every
 * rule it had); and, in a real headless Chromium, bands of real cards: the provider's mark in its
 * account's colour with the arrow badge (↗ sent, ↙ received), 162 px closed, the head that opens the
 * chat (none for a chat that is not here) and the sheet that extends the card, their words for a
 * reader, «Apri ↗» on a narrow card, the hover's pieces, the right click's menu and the keys.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { EVERY_STYLE_VAR } from "@cadrega/contracts";
import {
  APPEAR_MS,
  CLOSED,
  FIT,
  HEAD,
  SHEET,
  SLIDE_MS,
  STAGGER_MS,
  accountPreset,
  arrivalKeyframes,
  arrivals,
  bandFit,
  clearAt,
  fitFor,
  headWidths,
  isOrchestraCard,
  nameRoom,
  splitName,
  timeText,
  type Fit,
  type HeadWidths,
} from "./orchestraCard";
import { presetById, type ProviderEntry } from "./providers";
import { drivePage, dumpDom, headless } from "./test/headless-chromium";

const TREE = process.cwd();
const SRC = join(TREE, "apps/renderer/src");

describe("v7 rules (orchestraCard.ts, as cards.rs)", () => {
  it("keeps a closed card 162 px with v7's 22 px head and v4's 118 px sheet", () => {
    expect([HEAD, SHEET, CLOSED]).toEqual([22, 118, 162]);
  });

  it("gives up the counter, then the time (cards.rs's own numbers)", () => {
    const w: HeadWidths = { name: 220, word: 52, time: 38, count: 30 };
    expect(nameRoom(w, 262, 1, FIT.whole)).toBe(262 - 16 - 11 - 24 - 96);
    expect(fitFor(w, 262, 1)).toBe(FIT.whole);
    expect(fitFor(w, 223, 1)).toBe(FIT.noTime); // a lone card has no counter to give up
    expect(fitFor(w, 300, 3)).toBe(FIT.whole);
    expect(fitFor(w, 262, 3)).toBe(FIT.noCount);
    expect(fitFor(w, 223, 3)).toBe(FIT.noTime);
    expect(fitFor({ ...w, name: 40 }, 262, 3)).toBe(FIT.whole);
    expect(fitFor({ ...w, time: 0 }, 160, 3)).toBe(FIT.noTime);
    const rooms = ([FIT.whole, FIT.noCount, FIT.noTime] as Fit[]).map((f) => nameRoom(w, 223, 3, f));
    expect(rooms[1]! - rooms[0]!).toBe(w.count + 6);
    expect(rooms[2]! - rooms[1]!).toBe(w.time);
    // Cards side by side keep the same head: the band takes the furthest step any closed card needed.
    const fits = new Map<string, Fit>([["a", FIT.whole], ["b", FIT.noCount], ["gone", FIT.noTime]]);
    expect(bandFit(fits, ["a", "b", "c"])).toBe(FIT.noCount);
  });

  it("brings cards in as cards.rs `arrivals` does, never across a card already shown", () => {
    // One sent card at the right end of a 728 px band: from the band's left.
    expect(arrivals([{ x: 466, w: 262, sent: true, line: 0 }], [0], 728, 1000)).toEqual([[0, { at: 1000, dx: -466, start: 0, line: 0 }]]);
    // One received at the left: from the band's right end.
    expect(arrivals([{ x: 0, w: 262, sent: false, line: 0 }], [0], 728, 1000)[0]![1].dx).toBe(466);
    // Three received together: each from the right end, the next once the one before has cleared it.
    const three = [0, 233, 466].map((x) => ({ x, w: 223, sent: false, line: 0 }));
    const came = arrivals(three, [0, 1, 2], 699, 0);
    expect(came.map(([, a]) => a.dx)).toEqual([476, 243, 10]);
    expect(came[1]![1].at).toBeGreaterThanOrEqual(STAGGER_MS);
    expect(came[1]![1].at).toBeGreaterThan(came[0]![1].at + APPEAR_MS);
    expect(came[2]![1].at).toBeGreaterThanOrEqual(came[1]![1].at + STAGGER_MS);
    // Three sent together, the first on the left: it slides in, the others enter by the one before.
    const sent3 = [30, 263, 496].map((x) => ({ x, w: 223, sent: true, line: 0 }));
    expect(arrivals(sent3, [0, 1, 2], 719, 0).map(([, a]) => a.dx)).toEqual([-30, 0, 0]);
    expect(arrivals(sent3, [2], 719, 0)[0]![1].dx).toBe(0);
    // The first of a later batch waits its turn after the one still coming in.
    const later = arrivals([{ x: 400, w: 262, sent: true, line: 0 }], [0], 662, 600, { at: 500, dx: -400, start: 0, line: 0 });
    expect(later[0]![1].at).toBeGreaterThanOrEqual(500 + STAGGER_MS);
    expect([clearAt(0), clearAt(1)]).toEqual([0, 1]);
    // Reduced motion: all at once, where they are (none waits its turn invisible).
    expect(arrivals(three, [0, 1, 2], 699, 50, { at: 40, dx: 300, start: 0, line: 0 }, true).map(([, a]) => [a.at, a.dx])).toEqual([[50, 0], [50, 0], [50, 0]]);
    // v7's keyframes: shown and grown from 94 % where it enters, then slid in; reduced motion fades.
    const slide = arrivalKeyframes(-466, false);
    expect(slide.duration).toBe(APPEAR_MS + SLIDE_MS);
    expect(slide.keyframes[0]).toMatchObject({ transform: "translateX(-466px) scale(0.94)", opacity: 0 });
    expect(slide.keyframes[1]).toMatchObject({ offset: APPEAR_MS / (APPEAR_MS + SLIDE_MS), easing: "cubic-bezier(0.55, 0, 0.2, 1)" });
    expect(arrivalKeyframes(0, false).duration).toBe(APPEAR_MS);
    expect(arrivalKeyframes(-466, true)).toEqual({ keyframes: [{ opacity: 0 }, { opacity: 1 }], duration: 200 });
  });

  it("is an Orchestra card only with chats for peers: never a Bot's or a group's", () => {
    const chats = [{ id: "c" }, { id: "bot", bot: { name: "Ada" } }, { id: "grp", group: { members: [] } }];
    expect(isOrchestraCard(["c"], chats)).toBe(true);
    expect(isOrchestraCard(["gone"], chats)).toBe(true);
    expect(isOrchestraCard(["bot"], chats)).toBe(false);
    expect(isOrchestraCard(["c", "grp"], chats)).toBe(false);
    expect(isOrchestraCard([], chats)).toBe(false);
  });

  it("colours the mark with its account's colour, else its provider's (OpenCode's Graphite)", () => {
    const entry = (id: string, provider: ProviderEntry["provider"], preset?: string): ProviderEntry => ({
      id,
      provider,
      name: id,
      preset: presetById(preset),
      hidden: false,
      disabled: false,
      ready: true,
    });
    const entries = [entry("codex:work", "codex", "aqua"), entry("opencode:default", "opencode"), entry("opencode:mine", "opencode", "pink")];
    expect(accountPreset(entries, { provider: "codex", providerInstanceId: "codex:work" })?.id).toBe("aqua");
    expect(accountPreset(entries, { provider: "opencode" })?.id).toBe("graphite");
    expect(accountPreset([], { provider: "opencode" })?.id).toBe("graphite");
    expect(accountPreset(entries, { provider: "opencode", providerInstanceId: "opencode:mine" })?.id).toBe("pink");
    expect(accountPreset([], { provider: "claude" })?.id).toBe("terracotta");
    expect(accountPreset([], { provider: "codex" })?.id).toBe("violet");
    expect(accountPreset(entries, { provider: undefined })).toBeUndefined();
    expect(accountPreset(entries, undefined)).toBeUndefined();
  });

  it("splits the chat's name at « · » (brighter whole without it) and joins the time after the word", () => {
    expect(splitName("Auth · migrazione")).toEqual({ area: "Auth", rest: " · migrazione" });
    expect(splitName("Parser")).toEqual({ area: "Parser", rest: "" });
    expect([timeText("inviato", "03:43"), timeText("", "03:43"), timeText("inviato", "")]).toEqual([" · 03:43", "03:43", ""]);
    const w = headWidths("Auth · migrazione", "inviato", "03:43", 0, 1);
    expect(w.name).toBeGreaterThan(0);
    expect(w.count).toBe(0);
    expect(headWidths("Auth", "inviato", "03:43", 1, 3).count).toBeGreaterThan(12);
  });
});

describe("message-cards.css", () => {
  it("reads only the style's own tokens, with no blur", async () => {
    const css = await readFile(join(SRC, "message-cards.css"), "utf8");
    expect(css).not.toMatch(/backdrop-filter|(^|[\s;{])filter\s*:/m);
    const known = new Set(EVERY_STYLE_VAR);
    for (const m of css.matchAll(/var\((--s-[\w-]+)/g)) expect(known.has(m[1]!), m[1]).toBe(true);
  });
});

// ── In a real page ───────────────────────────────────────────────────────────
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { MessageBand } from "./apps/renderer/src/MessageBand";
import { appearanceStore } from "./apps/renderer/src/appearance";
import { modelStore } from "./apps/renderer/src/models";

const out = {};
const report = (error) => {
  const json = JSON.stringify(error ? { error: String((error && error.stack) || error) } : out);
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(json)));
};
window.addEventListener("error", (e) => report(e.error || e.message));
const after = (ms = 80) => new Promise((r) => setTimeout(r, ms));
// Extending morphs through the browser's view transition; what is checked here is the card's state.
delete Document.prototype.startViewTransition;
const NL = String.fromCharCode(10);

const client = new Client({
  request: (cmd) => (cmd.method === "models.list" ? Promise.resolve({ models: [], errors: {} }) : new Promise(() => {})),
  subscribe: () => () => {},
});
const chat = (id, title, provider, extra = {}) => ({ id, cwd: "/w", title, provider, model: "", effort: "", fast: false, state: "idle", updatedAt: 1, ...extra });
client.conversations.set([
  chat("me", "Conduttore", "claude"),
  chat("agent-codex", "Auth · migrazione sessioni", "codex", { providerInstanceId: "codex:work" }),
  chat("agent-oc", "Parser", "opencode"),
  chat("agent-qa", "QA", "claude"),
  chat("agent-long", "PR-A · Catalogo BC UPRENT: giri lunghi e lunghissimi", "claude"),
  chat("bot-ada", "Ada", "codex", { bot: { name: "Ada", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" } }),
  chat("group-1", "Squadra", "codex", { group: { members: ["bot-ada", "me"] } }),
]);
// The person's colour for the Codex account the agent runs on: Aqua.
modelStore(client).catalog.set({ models: [], errors: {}, accounts: [{ id: "codex:work", provider: "codex", name: "Lavoro", kind: "managed", state: "connected" }] });
const look = appearanceStore(client).state.get();
appearanceStore(client).state.set({ ...look, providers: { ...look.providers, colors: { ...look.providers.colors, "codex:work": "aqua" } } });

const LONG = "## Rapporto finale" + NL + NL + Array.from({ length: 40 }, (_, i) => "Paragrafo " + (i + 1) + ": la migrazione delle sessioni procede, i test passano e il registro dei token è stato riletto con cura.").join(NL + NL);
let order = 0;
const item = (id, direction, peers, text, extra = {}) => {
  order++;
  client.items.set(id, new Cell({ id, conversationId: "me", runId: "r1", kind: "message", title: "", text, status: "completed", provider: "claude", order, seq: order, length: text.length, createdAt: Date.now() - 3600000, botMessage: { direction, peers, text, hop: 0 }, ...extra }));
  return id;
};
// A delegation to a chat this list does not hold yet, whose agent says what it is doing.
client.executions.set([{ id: "agent-elsewhere", kind: "agent", status: "running", chat: { id: "agent-elsewhere", state: "running", doing: "Leggo i file" } }]);
// With reduced motion or not, as the page's media query says it.
let reduce = false;
const media = window.matchMedia.bind(window);
window.matchMedia = (q) => (q.includes("prefers-reduced-motion") ? { matches: reduce, media: q, addEventListener() {}, removeEventListener() {} } : media(q));
const band = (id, direction, ids) => ({ type: "messages", id, runId: "r1", direction, ids });
const bands = [
  ["wide", 800, band("a", "out", [item("o1", "out", ["agent-codex"], LONG), item("o2", "out", ["agent-oc"], "Fatto.")])],
  ["bot", 800, band("b", "in", [item("b1", "in", ["bot-ada"], "Ciao dal Bot." + NL + NL + "Un testo.")])],
  ["group", 800, band("g", "in", [item("g1", "in", ["group-1"], "Dal gruppo, un messaggio.")])],
  ["narrow", 250, band("n", "in", [item("n1", "in", ["agent-codex"], LONG)])],
  ["three", 700, band("t", "out", [item("t1", "out", ["agent-long"], LONG), item("t2", "out", ["agent-long"], LONG), item("t3", "out", ["agent-long"], LONG)])],
  ["short", 800, band("s", "out", [item("s1", "out", ["agent-qa"], "Breve."), item("s2", "out", ["agent-qa"], "Anche questo.")])],
  ["gone", 800, band("x", "out", [item("x1", "out", ["agent-elsewhere"], "A una chat che qui non c'è.")])],
  ["choice", 800, band("c", "out", [item("m1", "out", ["agent-codex", "agent-qa"], "A due chat.")])],
  ["second", 800, band("e", "out", [item("e1", "out", ["agent-elsewhere", "agent-qa"], "A una chat andata e a una qui.")])],
  ["tip", 800, band("d", "out", [item("d1", "out", ["agent-elsewhere"], "Un compito.", { activity: { kind: "agent", chat: { id: "agent-elsewhere" } } })]), new Map([["agent-elsewhere", "d1"]])],
];
const opened = [];
const mount = (name, width, row, latest = new Map()) => {
  const host = document.createElement("div");
  host.style.width = width + "px";
  host.dataset.host = name;
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(React.createElement(MessageBand, { row, client, disclosures: new Map(), latest, onOpen: (id) => opened.push(id) })));
};
for (const [name, width, row, latest] of bands) mount(name, width, row, latest);
// Three received cards that have just come: as v7 brings them, then with reduced motion.
const fresh = (prefix) => [1, 2, 3].map((n) => {
  const id = item(prefix + n, "in", ["agent-qa"], "Fatto.");
  client.items.get(id).set({ ...client.items.get(id).get(), createdAt: Date.now() });
  return id;
});
const arriving = (prefix) => [1, 2, 3].map((n) => {
  const c = card(prefix + n);
  const a = c.getAnimations()[0];
  return { inert: c.inert, delay: a ? a.effect.getTiming().delay : null, duration: a ? a.effect.getTiming().duration : null };
});

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const card = (id) => $('[data-item-id="' + id + '"]');
const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
const cs = (el, pseudo) => getComputedStyle(el, pseudo);
function seen(id) {
  const c = card(id);
  const head = $(".message-card-head", c), sheet = $(".message-card-sheet", c);
  const mark = $(".message-card-mark .provider-mark", c), badge = $(".message-card-badge", c), go = $(".message-card-go", c);
  const count = $(".message-card-count", c), kind = $(".message-card-kind", c);
  return {
    className: c.className,
    fit: c.dataset.fit || null,
    role: c.getAttribute("role"),
    label: c.getAttribute("aria-label"),
    height: c.offsetHeight,
    width: c.offsetWidth,
    headHeight: head.offsetHeight,
    sheetHeight: sheet.offsetHeight,
    cardChildren: [...c.children].map((el) => el.getAttribute("class")),
    headChildren: [...head.children].map((el) => el.getAttribute("class")),
    head: { role: head.getAttribute("role"), label: head.getAttribute("aria-label"), tabIndex: head.tabIndex, cursor: cs(head).cursor, popup: head.getAttribute("aria-haspopup"), keys: head.getAttribute("aria-keyshortcuts"), title: head.getAttribute("title") },
    sheet: { role: sheet.getAttribute("role"), label: sheet.getAttribute("aria-label"), expanded: sheet.getAttribute("aria-expanded"), tabIndex: sheet.tabIndex, cursor: cs(sheet).cursor },
    markLeft: badge ? box($(".message-card-badged", c)).x - box(c).x : null,
    markColor: mark ? cs(mark).color : null,
    badge: badge && { dx: box(badge).x - box($(".message-card-badged", c)).x, dy: box(badge).y - box($(".message-card-badged", c)).y, w: box(badge).w, color: cs(badge).color, ground: cs(badge).backgroundColor, d: $("path", badge).getAttribute("d") },
    hole: $(".message-card-mark", c) ? cs($(".message-card-mark", c)).maskImage || cs($(".message-card-mark", c)).webkitMaskImage : null,
    name: $(".message-card-who", c).textContent,
    area: $(".message-card-area", c) ? { text: $(".message-card-area", c).textContent, weight: cs($(".message-card-area", c)).fontWeight, color: cs($(".message-card-area", c)).color } : null,
    cut: $(".message-card-who", c).scrollWidth > $(".message-card-who", c).clientWidth,
    kind: kind ? kind.textContent : null,
    count: count ? count.textContent : null,
    go: go && { text: go.textContent, opacity: cs(go).opacity },
    lightOpacity: cs(head, "::before").opacity,
    chevron: $(".message-card-chevron", c) ? { d: $(".message-card-chevron path", c).getAttribute("d"), opacity: cs($(".message-card-chevron", c)).opacity } : null,
    more: !!$(".message-card-more", c),
    focusables: [c, ...$$("*", c)].filter((el) => el.tabIndex >= 0).map((el) => el.getAttribute("class").split(" ")[0]),
    blurs: [c, ...$$("*", c)].filter((el) => cs(el).backdropFilter !== "none" || cs(el).filter !== "none").length,
  };
}

(async () => {
  try {
    await after(400);
    out.initial = Object.fromEntries(["o1", "o2", "b1", "g1", "n1", "t1", "t2", "t3", "s1", "s2", "x1", "m1", "e1", "d1"].map((id) => [id, seen(id)]));
    const items = () => $$('[role="menu"] [role="menuitem"]').map((el) => el.textContent.trim().replace(/\\s+/g, " "));
    const escape = async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await after();
    };
    // A card to two chats here: a press on its head is a choice, a row for each, at the head.
    $(".message-card-head", card("m1")).click();
    await after();
    out.choice = { items: items(), open: card("m1").classList.contains("menu-open") };
    await escape();
    out.choiceClosed = !$('[role="menu"]');
    // The first gone, the second here: the second, directly (⌘: in front).
    const second = $(".message-card-head", card("e1"));
    second.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, metaKey: true }));
    second.click();
    out.openedSecond = [...opened];
    opened.length = 0;
    // The menu from the keyboard: ⇧F10 and the Menu key on the head, ⌃Return on the sheet (which
    // does not extend it), each by the card.
    const keyed = async (target, init) => {
      target.focus();
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      await after();
      const result = { open: card("s1").classList.contains("menu-open"), prevented: event.defaultPrevented, items: items(), expanded: $(".message-card-sheet", card("s1")).getAttribute("aria-expanded") };
      await escape();
      return result;
    };
    out.keys = {
      f10: await keyed($(".message-card-head", card("s1")), { key: "F10", shiftKey: true }),
      menu: await keyed($(".message-card-head", card("s1")), { key: "ContextMenu" }),
      ctrlEnter: await keyed($(".message-card-sheet", card("s1")), { key: "Enter", ctrlKey: true }),
      plainF10: await keyed($(".message-card-head", card("s1")), { key: "F10" }),
    };
    // Cards that have just come, one after another: those waiting their turn take nothing.
    mount("arriving", 800, band("w", "in", fresh("w")));
    out.waiting = arriving("w");
    await after(2600);
    out.waited = arriving("w").map((a) => a.inert);
    // With reduced motion: all at once, where they are.
    reduce = true;
    mount("reduced", 800, band("r", "in", fresh("r")));
    out.still = arriving("r");
    reduce = false;
    // A press on the sheet extends the long report, another reduces it.
    $(".message-card-sheet", card("o1")).click();
    await after(200);
    out.extended = seen("o1");
    $(".message-card-sheet", card("o1")).click();
    await after(200);
    out.reduced = seen("o1");
    // A press on the head with ⌘: the chat in front (the transcript's onOpen).
    const head = $(".message-card-head", card("o1"));
    head.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, metaKey: true }));
    head.click();
    out.opened = [...opened];
    // A press in the light's box, 2 px above the head's own: the head's (cards.rs \`light_rect\`).
    // In view: the keys' drive focused a card further down, and a point off the page finds nothing.
    head.scrollIntoView({ block: "center" });
    const hb = head.getBoundingClientRect();
    out.lightHit = document.elementFromPoint(hb.x + 20, hb.y - 2)?.closest(".message-card-head") === head;
    out.gapHit = document.elementFromPoint(hb.x + 20, hb.bottom + 5)?.closest(".message-card-head, .message-card-sheet")?.className ?? null;
    // A press on a head whose chat is not here does nothing.
    $(".message-card-head", card("x1")).click();
    out.openedAfterGone = [...opened];
    // The keyboard: Enter on the sheet extends and reduces; Space too; Enter on the head opens.
    const sheet2 = $(".message-card-sheet", card("o2"));
    sheet2.focus();
    sheet2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await after();
    out.enter = $(".message-card-sheet", card("o2")).getAttribute("aria-expanded");
    $(".message-card-sheet", card("o2")).dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    await after();
    out.space = $(".message-card-sheet", card("o2")).getAttribute("aria-expanded");
    const head2 = $(".message-card-head", card("o2"));
    head2.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true, metaKey: true }));
    out.spaceOnHead = [...opened];
    head2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, metaKey: true }));
    out.enterOnHead = [...opened];
    // A right click: the card's menu at the pointer, not the page's.
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 });
    card("o2").dispatchEvent(right);
    await after();
    out.context = {
      prevented: right.defaultPrevented,
      items: $$('[role="menu"] [role="menuitem"]').map((el) => el.textContent.trim()),
      menuOpen: card("o2").classList.contains("menu-open"),
    };
    const extend = $$('[role="menu"] [role="menuitem"]').find((el) => el.textContent.includes("Estendi"));
    if (extend) extend.click();
    await after(200);
    out.afterMenu = { expanded: $(".message-card-sheet", card("o2")).getAttribute("aria-expanded"), menuGone: !$('[role="menu"]') };
    // A Bot's card has no menu of the right click: the page's own is left alone.
    const botRight = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 });
    card("b1").dispatchEvent(botRight);
    out.botContext = botRight.defaultPrevented;
    report();
  } catch (e) {
    report(e);
  }
})();
`;

const hoverPage = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { MessageBand } from "./apps/renderer/src/MessageBand";

const client = new Client({
  request: (cmd) => (cmd.method === "models.list" ? Promise.resolve({ models: [], errors: {} }) : new Promise(() => {})),
  subscribe: () => () => {},
});
const chat = (id, title, provider) => ({ id, cwd: "/w", title, provider, model: "", effort: "", fast: false, state: "idle", updatedAt: 1 });
client.conversations.set([chat("me", "Conduttore", "claude"), chat("agent-long", "Policy: che cosa aggiungere nella prossima versione", "codex")]);
const text = "Due segnalazioni sono doppioni.";
client.items.set("h1", new Cell({ id: "h1", conversationId: "me", runId: "r1", kind: "message", title: "", text, status: "completed", provider: "claude", order: 1, seq: 1, length: text.length, createdAt: Date.now() - 3600000, botMessage: { direction: "in", peers: ["agent-long"], text, kind: "note", hop: 0 } }));
const host = document.createElement("div");
host.style.width = "800px";
host.style.marginTop = "40px";
document.body.append(host);
flushSync(() => createRoot(host).render(React.createElement(MessageBand, { row: { type: "messages", id: "h", runId: "r1", direction: "in", ids: ["h1"] }, client, disclosures: new Map(), latest: new Map() })));
const $ = (s) => document.querySelector(s);
const cs = (el, pseudo) => getComputedStyle(el, pseudo || null);
window.__t = {
  box: (s) => { const r = $(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; },
  read: () => {
    const head = $(".message-card-head"), sheet = $(".message-card-sheet"), badge = $(".message-card-badge");
    const light = head.getBoundingClientRect(), b = badge.getBoundingClientRect();
    return {
      light: cs(head, "::before").opacity,
      go: cs($(".message-card-go")).opacity,
      goLeft: $(".message-card-go").getBoundingClientRect().left,
      nameRight: $(".message-card-who").getBoundingClientRect().right,
      area: cs($(".message-card-area")).color,
      badgeGround: cs(badge).backgroundColor,
      // The badge inside the head's light's box (3 px past the head, 4 above and below).
      badgeInLight: b.left >= light.left - 3 && b.right <= light.right + 3 && b.top >= light.top - 4 && b.bottom <= light.bottom + 4,
      sheetLight: cs(sheet, "::before").opacity,
      veil: cs($(".message-card-veil")).opacity,
      chevron: cs($(".message-card-chevron")).opacity,
    };
  },
};
setTimeout(() => (window.__ready = true), 200);
`;

/** The page bundled with the cards' sheets beside it in `dir`: its HTML's path. */
async function pageFiles(dir: string, source: string) {
const bundle = await build({
    stdin: { contents: source, resolveDir: TREE, loader: "tsx" },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
    alias: {
      react: join(TREE, "node_modules/react"),
      "react-dom": join(TREE, "node_modules/react-dom"),
      "@cadrega/contracts": join(TREE, "packages/contracts/src/index.ts"),
      "@cadrega/client": join(TREE, "packages/client/src/index.ts"),
    },
    plugins: [
      {
        name: "vite-import",
        setup(plugin) {
          plugin.onResolve({ filter: /\?(worker|url|raw)/ }, (args) => ({ namespace: "vite-import", path: args.path }));
          plugin.onLoad({ filter: /.*/, namespace: "vite-import" }, ({ path }) => ({
            contents: /\?worker/.test(path) ? "export default class Worker {}" : 'export default "data:,"',
            loader: "js",
          }));
        },
      },
    ],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
  // The cards' own sheet, and the two the provider marks are drawn with in the window.
  const css = await Promise.all(["message-cards.css", "orchestra.css", "model-picker.css"].map((f) => readFile(join(SRC, f), "utf8")));
  const html = join(dir, "page.html");
  await writeFile(
    html,
    `<!doctype html><html><meta charset="utf-8"><style>body{margin:0;font:13px/1.4 -apple-system,system-ui,sans-serif;background:#141414;color:#ddd}${css.join("\n")}</style><body><pre id="result"></pre><script src="page.js"></script></body></html>`,
  );
  return html;
}

const check = it.skipIf(!headless.binary);

describe("v7 cards in a real page (headless Chromium)", () => {
  check("draws, sizes and drives Orchestra cards as v7, and leaves Bot and group cards as they were", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-message-band-v7-"));
    try {
      const html = await pageFiles(dir, page);
      const run = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 40_000 });
      const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(run.stdout)?.[1];
      expect(encoded, run.stderr.slice(-1200)).toBeTruthy();
      const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
      expect(seen.error, run.stderr.slice(-1600)).toBeUndefined();
      const { o1, o2, b1, g1, n1, t1, t2, t3, s1, s2, x1, m1, e1, d1 } = seen.initial;

      // The badge sits in the mark's hole, with no ground of its own: behind it the card's own
      // ground at that height, and the head's light when the head is lit (review, point 3).
      expect(o1.badge.ground).toBe("rgba(0, 0, 0, 0)");
      expect(o1.hole).toMatch(/radial-gradient/);
      // The card's menu without the pointer (point 1): the head says it has one, and its keys.
      expect(o1.head).toMatchObject({ popup: "menu", keys: "Shift+F10 Control+Enter" });
      expect(seen.keys.f10).toMatchObject({ open: true, prevented: true, expanded: "false" });
      expect(seen.keys.f10.items).toEqual(expect.arrayContaining([expect.stringContaining("Vai alla chat"), expect.stringContaining("Copia il messaggio")]));
      expect(seen.keys.menu).toMatchObject({ open: true });
      expect(seen.keys.ctrlEnter).toMatchObject({ open: true, expanded: "false" });
      expect(seen.keys.plainF10).toMatchObject({ open: false });
      // A card to two chats here (point 2): a choice, «Apri ↗», a row for each at the head.
      expect(m1.head).toMatchObject({ role: "link", label: "Scegli quale chat aprire: Auth · migrazione sessioni e QA", popup: "menu" });
      expect(m1.go?.text).toBe("Apri");
      expect(seen.choice.open).toBe(true);
      expect(seen.choice.items).toEqual(expect.arrayContaining([expect.stringContaining("Vai a Auth · migrazione sessioni"), expect.stringContaining("Vai a QA")]));
      expect(seen.choiceClosed).toBe(true);
      // The first gone, the second here: the second, directly.
      expect(e1.head).toMatchObject({ role: "link", label: "Apri la chat QA" });
      expect(e1.go?.text).toBe("Apri la chat");
      expect(seen.openedSecond).toEqual(["agent-qa"]);
      // A delegation whose chat is not here (point 5): no target, still what it is doing.
      expect(d1.head).toMatchObject({ role: null, title: "Leggo i file" });
      expect(d1.go).toBeNull();
      // Cards that have just come (point 6): those waiting their turn take nothing until they show;
      // with reduced motion they all fade in at once.
      expect(seen.waiting.map((a: { inert: boolean }) => a.inert)).toEqual([false, true, true]);
      expect(seen.waiting[0].delay).toBe(0);
      expect(seen.waiting[1].delay).toBeGreaterThan(0);
      expect(seen.waited).toEqual([false, false, false]);
      expect(seen.still).toEqual([0, 1, 2].map(() => ({ inert: false, delay: 0, duration: 200 })));

      // v7's head 5: the provider's mark at the frame's 1 + 7 and the head's 5, its badge on its corner.
      for (const c of [o1, o2, n1, t1, s1, x1]) {
        expect(c.className).toContain("orchestra");
        expect(c.role).toBe("article");
        expect(c.headChildren.slice(0, 2)).toEqual(["message-card-badged", "message-card-who"]);
        expect(c.markLeft).toBe(13);
        expect(c.badge).toMatchObject({ dx: 10, dy: 9, w: 13 });
        expect(c.more).toBe(false);
        expect(c.blurs).toBe(0);
      }
      // ↗ sent, ↙ received, in the name's ink.
      expect(o1.badge.d).toBe("M7 17 17 7M9.5 7H17v7.5");
      expect(n1.badge.d).toBe("M17 7 7 17M14.5 17H7V9.5");
      expect(o1.badge.color).toBe("rgb(196, 196, 196)");
      // «Provider a colori»: the mark in its account's colour (Aqua), OpenCode's in its Graphite; the rest neutral.
      expect(o1.markColor).toBe("rgb(63, 191, 206)");
      expect(o2.markColor).toBe("rgb(245, 245, 245)");
      expect(o1.area).toEqual({ text: "Auth", weight: "500", color: "rgb(196, 196, 196)" });
      expect(o1.name).toBe("Auth · migrazione sessioni");
      expect(o2.area?.text).toBe("Parser");

      // 162 px closed: a 22 px head over a 118 px sheet.
      for (const c of [o1, o2, n1, t1, t2, t3, s1, s2, x1]) expect([c.height, c.headHeight, c.sheetHeight]).toEqual([162, 22, 118]);
      // Two targets and their words: the head opens the chat (a link, Enter), the sheet extends (a button).
      expect(o1.head).toMatchObject({ role: "link", label: "Apri la chat Auth · migrazione sessioni", tabIndex: 0, cursor: "pointer" });
      expect(o1.sheet).toMatchObject({ role: "button", label: "Estendi il messaggio", expanded: "false", tabIndex: 0, cursor: "pointer" });
      expect(o1.focusables).toEqual(["message-card-head", "message-card-sheet"]);
      expect(o1.label).toMatch(/^Inviato a Auth · migrazione sessioni, inviato · \d\d:\d\d: Rapporto finale$/);
      // At rest: no light, no «Apri la chat», no chevron; the state and the time shown.
      expect([o1.lightOpacity, o1.go?.opacity, o1.chevron?.opacity]).toEqual(["0", "0", "0"]);
      expect(o1.go?.text).toBe("Apri la chat");
      expect(o1.kind).toMatch(/^inviato · \d\d:\d\d$/);
      expect(o1.chevron?.d).toBe("m6.5 9.5 5.5 5.5 5.5-5.5");
      // A chat that is not here: its head is no target, nothing says «Apri».
      expect(x1.head).toMatchObject({ role: null, label: null, tabIndex: -1 });
      expect(x1.go).toBeNull();
      expect(x1.focusables).toEqual(["message-card-sheet"]);

      // A narrow card (three in 700, a long name): the counter goes, then the time; «Apri ↗»; the name cut.
      for (const c of [t1, t2, t3]) {
        expect(c.width).toBe(216);
        expect(c.fit).toBe("no-time");
        expect(c.count).toBeNull();
        expect(c.kind).toBe("inviato");
        expect(c.go?.text).toBe("Apri");
        expect(c.cut).toBe(true);
      }
      // A short name keeps its counter and its time.
      expect([s1.fit, s1.count, s2.count]).toEqual(["whole", "1/2", "2/2"]);
      expect(s1.go?.text).toBe("Apri la chat");

      // A Bot's card and a group's: their own head and «⋯», none of v7.
      for (const c of [b1, g1]) {
        expect(c.className).toBe("message-card in");
        expect(c.cardChildren).toEqual(["message-card-head", "message-card-sheet", "message-card-more"]);
        expect(c.headChildren).toEqual(["message-card-arrow", "bot-notice-avatars", "message-card-who", "message-card-kind"]);
        expect([c.fit, c.badge, c.go, c.chevron]).toEqual([null, null, null, null]);
        expect([c.height, c.headHeight, c.sheetHeight]).toEqual([178, 18, 138]);
        expect(c.focusables).toEqual(["message-card", "message-card-more"]);
      }
      expect(b1.label).toBe("Da Ada: Ciao dal Bot");
      expect(g1.name).toBe("da Squadra");
      expect(seen.botContext).toBe(false);

      // Extended: «Riduci il messaggio», the whole report on a line of its own, ⌃; reduced: 162 again.
      expect(seen.extended.sheet).toMatchObject({ label: "Riduci il messaggio", expanded: "true" });
      expect(seen.extended.className).toContain("open");
      expect(seen.extended.height).toBeGreaterThan(500);
      expect(seen.extended.width).toBe(660);
      expect(seen.extended.chevron?.d).toBe("m6.5 14.5 5.5-5.5 5.5 5.5");
      expect(seen.reduced).toMatchObject({ height: 162, sheet: { label: "Estendi il messaggio", expanded: "false" } });
      // The head with ⌘ brings the chat in front; a head whose chat is not here opens nothing.
      expect(seen.opened).toEqual(["agent-codex"]);
      expect(seen.openedAfterGone).toEqual(["agent-codex"]);
      expect(seen.lightHit).toBe(true);
      expect(seen.gapHit).toBeNull();
      // Enter and Space on the sheet; on the head Space does nothing and Enter opens (⌘: in front).
      expect([seen.enter, seen.space]).toEqual(["true", "false"]);
      expect(seen.spaceOnHead).toEqual(["agent-codex"]);
      expect(seen.enterOnHead).toEqual(["agent-codex", "agent-oc"]);
      // The right click opens the card's menu at the pointer; its «Estendi» extends the card.
      expect(seen.context.prevented).toBe(true);
      expect(seen.context.menuOpen).toBe(true);
      expect(seen.context.items.map((t: string) => t.replace(/\s+/g, " "))).toEqual(
        expect.arrayContaining([expect.stringContaining("Vai alla chat"), expect.stringContaining("Estendi"), expect.stringContaining("Copia il messaggio")]),
      );
      expect(seen.afterMenu).toEqual({ expanded: "true", menuGone: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // ── Under a real pointer ──────────────────────────────────────────────────
  check("lights the head and the badge with it, and keeps a long name before «Apri la chat ↗»", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-message-band-v7-hover-"));
    let driven: Awaited<ReturnType<typeof drivePage>> | undefined;
    try {
      driven = await drivePage(await pageFiles(dir, hoverPage), { limitMs: 60_000 });
      const evaluate = async (expression: string) => {
        const r = await driven!.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      };
      for (let i = 0; i < 200 && !(await evaluate("window.__ready === true")); i++) await new Promise((r) => setTimeout(r, 25));
      const move = async (x: number, y: number) => {
        await driven!.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await new Promise((r) => setTimeout(r, 400));
        return evaluate("window.__t.read()");
      };
      const head = await evaluate("window.__t.box('.message-card-head')");
      const sheet = await evaluate("window.__t.box('.message-card-sheet')");
      // At rest: no light; the long name runs past where «Apri la chat ↗» will stand.
      const rest = await move(5, 5);
      expect([rest.light, rest.go, rest.veil, rest.chevron]).toEqual(["0", "0", "0", "0"]);
      expect(rest.nameRight).toBeGreaterThan(rest.goLeft - 6);
      // The head under the pointer: lit, the name in the title's ink ending 6 px before the words,
      // the badge with no ground of its own over the lit head (the light shows through it).
      const lit = await move(head.x + 30, head.y + 11);
      expect([lit.light, lit.go]).toEqual(["1", "1"]);
      expect(lit.area).toBe("rgb(233, 233, 233)");
      expect(lit.nameRight).toBeLessThanOrEqual(lit.goLeft - 6 + 0.5);
      expect(lit.badgeGround).toBe("rgba(0, 0, 0, 0)");
      expect(lit.badgeInLight).toBe(true);
      // The sheet under the pointer: its light, its fade, its chevron; the head at rest again.
      const sheetLit = await move(sheet.x + 40, sheet.y + 40);
      expect([sheetLit.sheetLight, sheetLit.veil, sheetLit.chevron, sheetLit.light]).toEqual(["1", "1", "1", "0"]);
    } finally {
      await driven?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
