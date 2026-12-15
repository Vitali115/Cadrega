// The pill over every app (docs/voice.md, «Pill») on the real core and the native shell, on
// throwaway data: the shell with its own helper and core, the diagnostic provider only
// (CADREGA_DEMO=1). Each scene drives real work with the diagnostic provider's words and drives
// the helper's own windows, the pill and the deck, through the DevTools protocol (pill-cdp.mjs):
// real Chromium input through the pages' own handlers, and pictures of the pages' own pixels,
// never of the screen. The pill's corner is put where the live app's is not (pill.json), so the
// two are never confused; the shell is shielded, so nothing takes the person's focus
// (`window.show` is only logged).
//
// A picture is the pill's own page laid over the test window's own picture (`picture` in the
// shell's `--input`) where the pill floats over it. Native glass is in neither (a page's capture
// holds its pixels only): under each of the pill's glass surfaces the window's picture is
// blurred and tinted, as an approximation of it, and said so in the file name (`-vetro`).
//
// The deck's own motion over the chat (docs/browser.md, «Picture-in-Picture delle pagine
// dell'agente»): `deckdrag` (a drag always ends, wherever its release goes), `deckpanel` (under
// the activity panel at 18 pt whatever it does; `zoom=0.5` at the app's 110 %), `deckwindow`
// (the shell's window moved and resized by its script: the deck steps aside and comes back in
// place). CDP's input goes to the page past the window's letting clicks through
// (`setIgnoreMouseEvents`): what the window server would do with a real pointer is not in it.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/pill-check.mjs scene=deck|single|small|ask|asklong|large|deckdrag|deckpanel|deckwindow
//        [out=.test-data/pill] [bin=target/release/cadrega-shell] [theme=dark|light] [keep=1] [zoom=<level>]
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { page, portOwner } from "./pill-cdp.mjs";
import { anchor, deckBox, landing, rest } from "../../apps/renderer/src/pip/deck.ts";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const out = resolve(option("out", ".test-data/pill"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const sceneName = option("scene", "deck");
const theme = option("theme", "dark");
const suffix = theme === "light" ? "-chiaro" : "";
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
    await delay(200);
  }
}
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
const say = (what, value) => console.log(`     ${what}${value === undefined ? "" : ` ${typeof value === "string" ? value : JSON.stringify(value)}`}`);

/** What a deck page shows now. */
const deckState = (p) => p.evaluate(`({ cards: document.querySelectorAll(".pip-card:not(.is-leaving)").length })`);
/** What the pill page shows now. */
const pillState = (p) =>
  p.evaluate(`(() => { const r = document.querySelector(".pl-root")?.getBoundingClientRect(); return {
    deck: document.querySelectorAll(".pl-pip .pip-card:not(.is-leaving)").length,
    back: !!document.querySelector(".pl-pip-back"),
    cards: document.querySelectorAll(".pl-card").length,
    rows: document.querySelectorAll(".pl-tree .od-row").length,
    asks: document.querySelectorAll(".pl-ask").length,
    marks: document.querySelectorAll(".pl-line .wait-mark").length,
    size: r ? [Math.round(r.width), Math.round(r.height)] : null,
    text: document.querySelector(".pl-root")?.innerText.replace(/\\s+/g, " ").slice(0, 400) } })()`);
/** The deck's cards as they stand, front first: where, and how large. */
const deckCards = (p) =>
  p.evaluate(`[...document.querySelectorAll(".pip-card:not(.is-leaving)")].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex)).map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })`);
/** The front card's place, once it has stopped moving (or after `ms`). */
async function deckAtRest(p, ms = 4000) {
  const end = Date.now() + ms;
  let last = null,
    since = Date.now();
  for (;;) {
    const cards = await deckCards(p);
    const key = cards.length ? `${Math.round(cards[0].x)},${Math.round(cards[0].y)}` : "";
    if (key !== last) {
      last = key;
      since = Date.now();
    } else if (Date.now() - since > 350 || Date.now() > end) return cards;
    await delay(50);
  }
}
/** Where the deck's front belongs in `corner`, by the deck's own rules, from what the deck was last told. */
function belongs(told, cards, corner) {
  const box = deckBox(cards.map((c) => ({ w: c.w, h: c.h })));
  const point = anchor(told.area, corner, box, told.obstacles);
  return rest(corner, point, cards[0].w, cards[0].h, 0);
}
const near = (a, b, within = 1.5) => Math.abs(a - b) <= within;
/** The chat the shell has in front, as it last told the deck (CADREGA_DECK_LOG). */
const frontChat = () => front;

const demo = (core, conversationId, text) => rpc(core, { method: "run.start", conversationId, text, selection: { provider: "demo", model: "" } });
const director = async (core, title) => (await rpc(core, { method: "conversation.create", title, cwd: core.cwd, provider: "demo", permissions: { demo: "ask" } })).id;
const tree = (core, id) => rpc(core, { method: "orchestra.chats", conversationId: id });
const chats = async (core) => (await rpc(core, { method: "bootstrap" })).conversations;

const scenes = {
  /**
   * The deck sent to the pill and brought back three ways: «Riporta nella chat» on its bar, the
   * deck's own control, and dragging its front card out of the pill. Each time the pages and the
   * chats stay, the deck is over the chat again, and the app is asked to come in front.
   */
  deck: {
    title: "Prenota il volo per Lisbona",
    // Low enough on the screen for the deck to dock over the bar; `pillTop=40` has no room above.
    pillTop: 520,
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "orchestra 2 150 pagine 2 subagenti 1");
      const pip = await page(port, ".pip-root", 40_000);
      await until(async () => (await deckState(pip)).cards >= 2, "the deck's cards over the chat", 40_000);
      check("the deck shows over the chat", true, await deckState(pip));
      const send = async () => {
        // The deck over the chat settles first (its cards spring into their corner).
        await until(async () => (await deckState(pip)).cards >= 2, "the deck over the chat", 10_000);
        for (let attempt = 0; attempt < 3 && !(await pillState(pill)).deck; attempt++) {
          await delay(700);
          const front = await pip.centre(".pip-card.is-front");
          await pip.hover(front.x, front.y);
          await pip.press('.pip-control[aria-label="Invia il Picture-in-Picture alla pillola"]');
          await until(async () => (await pillState(pill)).deck >= 1, "the deck under the pill", 5000).catch(() => undefined);
        }
        await until(async () => (await pillState(pill)).deck >= 1, "the deck under the pill", 5000);
        await until(async () => ((await deckState(pip)).cards === 0 ? 1 : 0), "the deck to leave the chat", 8000);
        await delay(1400);
      };
      /** After a way back was taken; `asked`, the app's `window.show` asks counted before it. */
      const backOver = async (how, asked) => {
        const after = await until(async () => {
          const s = await pillState(pill);
          return s.deck === 0 ? s : undefined;
        }, "the deck to leave the pill", 8000).catch(() => undefined);
        check(`${how}: the deck leaves the pill`, !!after, after ?? (await pillState(pill)));
        const over = await until(async () => {
          const s = await deckState(pip);
          return s.cards > 0 ? s : undefined;
        }, "the deck back over the chat", 8000).catch(() => undefined);
        check(`${how}: the deck is back over the chat, its pages kept`, over && over.cards >= 2, over ?? (await deckState(pip)));
        await until(async () => (shows > asked ? 1 : 0), "window.show", 5000).catch(() => 0);
        const shown = shows > asked;
        check(`${how}: the app is asked to come in front (shielded here)`, shown, shown ? "" : log.split("\n").filter((l) => !/^deck /.test(l)).slice(-8).join(" | ").slice(0, 900));
        check(`${how}: over the chat whose pages they are`, frontChat() === ctx.chat, frontChat());
      };

      await send();
      const inPill = await pillState(pill);
      check("«Invia alla pillola» puts the deck in the pill, with its way back in sight", inPill.deck >= 2 && inPill.back, inPill);
      const placed = await pill.evaluate(`(() => { const box = (q) => document.querySelector(q)?.getBoundingClientRect();
        const deck = box(".pl-pip"), bar = box(".pl-bar"), tray = box(".pl-tray");
        return { where: document.querySelector(".pl-root").dataset.deck, deckBottom: deck && Math.round(deck.bottom), deckTop: deck && Math.round(deck.top), barTop: Math.round(bar.top), barBottom: Math.round(bar.bottom), trayTop: tray && Math.round(tray.top), trayBottom: tray && Math.round(tray.bottom), cards: document.querySelectorAll(".pl-tray:not(.is-hidden) .pl-card").length } })()`);
      const expected = option("expect", "above");
      check(`the deck docks ${expected === "above" ? "over the bar" : "under the cards (no room above)"}, the chats' cards in sight under the bar`,
        placed.where === expected && placed.cards >= 1 && (expected === "above" ? placed.deckBottom <= placed.barTop : placed.deckTop >= placed.trayBottom), placed);
      await picture(pill, "deck-1-nella-pillola");
      // 1. «Riporta nella chat», on the deck's bar: in sight without any hover.
      const bar = await pill.evaluate(`(() => { const b = document.querySelector(".pl-pip-back"); const s = b && getComputedStyle(b); return b ? { text: b.innerText, opacity: s.opacity, visibility: s.visibility } : null })()`);
      check("«Riporta nella chat» is in sight before any hover", bar && bar.opacity === "1" && bar.visibility === "visible", bar);
      let asked = shows;
      await pill.press(".pl-pip-back");
      await backOver("«Riporta nella chat»", asked);
      await pictureOf(pip, "deck-2-di-nuovo-sulla-chat");

      // 2. The deck's own control over its front card.
      await send();
      const front = await pill.centre(".pl-pip .pip-card.is-front");
      await pill.hover(front.x, front.y);
      await delay(400);
      await picture(pill, "deck-3-controllo");
      asked = shows;
      await pill.press('.pl-pip .pip-control[aria-label="Riporta nella chat"]');
      await backOver("the deck's control", asked);

      // 3. Dragged out of the pill: short of the mark it springs back, past it the deck goes.
      await send();
      const card = await pill.centre(".pl-pip .pip-card.is-front");
      await pill.drag(card, { x: card.x + 6, y: card.y + 30 }, 10);
      await delay(900);
      check("dragged a little, the deck stays in the pill", (await pillState(pill)).deck >= 2);
      const pulled = await pill.centre(".pl-pip .pip-card.is-front");
      asked = shows;
      await pill.drag(pulled, { x: pulled.x + 10, y: pulled.y + 110 }, 18);
      await backOver("dragged out", asked);
      pip.close();
    },
  },

  /**
   * A drag of the deck over the chat always ends: released, its release lost (moves with no
   * button, as the window's forwarded moves come), its capture lost; one by a card at the back
   * goes on while that card leaves the five; one let go after resting goes to the nearest corner.
   */
  deckdrag: {
    title: "Prenota il volo per Lisbona",
    async run({ core, ctx }) {
      // Nine pages: the four behind the front take turns, as a tree's pages do.
      await demo(core, ctx.chat, "pagine 400 9");
      const pip = await page(port, ".pip-root", 40_000);
      await until(async () => (await deckState(pip)).cards >= 5, "five cards over the chat", 60_000);
      await delay(2500);
      const mouse = (type, x, y, extra = {}) => pip.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 0, clickCount: 1, ...extra });
      const told = () => decks.at(-1).told;
      const front = async () => (await deckCards(pip))[0];
      const centre = (c) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });
      const corner = async () => {
        const cards = await deckAtRest(pip);
        const t = told();
        return ["top-left", "top-right", "bottom-left", "bottom-right"].find((c) => {
          const b = belongs(t, cards, c);
          return near(b.x, cards[0].x, 2) && near(b.y, cards[0].y, 2);
        });
      };
      check("the deck rests in the top-right corner", (await corner()) === "top-right", await front());

      // 1. A drag and a release: the deck follows, then flies to the corner the throw points at.
      let c = centre(await front());
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      for (let i = 1; i <= 12; i++) {
        await mouse("mouseMoved", c.x - 50 * i, c.y + 45 * i, { buttons: 1 });
        await delay(16);
      }
      await mouse("mouseReleased", c.x - 600, c.y + 540);
      check("released, the deck lands in the corner the throw points at", (await corner()) === "bottom-left", await front());

      // 2. The release lost: the pointer goes on with no button held. The deck lands; moved over
      // afterwards, it stays.
      c = centre(await front());
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      for (let i = 1; i <= 10; i++) {
        await mouse("mouseMoved", c.x + 40 * i, c.y - 35 * i, { buttons: 1 });
        await delay(16);
      }
      for (let i = 1; i <= 6; i++) {
        await mouse("mouseMoved", c.x + 400 + 10 * i, c.y - 350, { button: "none", buttons: 0 });
        await delay(16);
      }
      const landed = await corner();
      check("its release lost (moves with no button), the drag ends and the deck lands in a corner", !!landed, { landed, front: await front() });
      const rested = await front();
      const r = centre(rested);
      await pip.hover(r.x, r.y);
      for (let i = 1; i <= 15; i++) {
        await mouse("mouseMoved", r.x - 12 * i, r.y + 9 * i, { button: "none", buttons: 0 });
        await delay(20);
      }
      const after = await deckAtRest(pip);
      check("the pointer moved over it with no button, the deck stays where it landed", near(after[0].x, rested.x, 2) && near(after[0].y, rested.y, 2), { before: rested, after: after[0] });

      // 3. The capture lost mid-drag: the drag ends there, the deck lands; moves after it are not followed.
      c = centre(await front());
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      for (let i = 1; i <= 8; i++) {
        await mouse("mouseMoved", c.x - 20 * i, c.y + 20 * i, { buttons: 1 });
        await delay(16);
      }
      const held = await pip.evaluate(`(() => { const e = [...document.querySelectorAll(".pip-deck, .pip-card")].find((e) => e.hasPointerCapture(1)); if (!e) return null; e.releasePointerCapture(1); return e.className })()`);
      await delay(400);
      const cut = await deckAtRest(pip);
      for (let i = 1; i <= 8; i++) {
        await mouse("mouseMoved", c.x - 160 - 30 * i, c.y + 160 + 10 * i, { buttons: 1 });
        await delay(16);
      }
      await delay(600);
      const stayed = await deckAtRest(pip);
      await mouse("mouseReleased", c.x - 400, c.y + 240);
      check("its capture lost, the drag ends and the deck lands; moves after it are not followed", !!held && !!(await corner()) && near(stayed[0].x, cut[0].x, 2) && near(stayed[0].y, cut[0].y, 2), { held, cut: cut[0], stayed: stayed[0] });

      // 4. By a card at the back, for three seconds while the four behind take turns: the deck follows
      // the pointer to the end, whatever card left the five, and lands at the release.
      const back = await pip.evaluate(`(() => { const cards = [...document.querySelectorAll(".pip-card:not(.is-leaving)")].sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex)); const last = cards[0]; const r = last.getBoundingClientRect(); return { x: r.x + 10, y: (r.y + r.bottom) / 2, z: last.style.zIndex } })()`);
      await pip.evaluate(`(() => { window.__left = 0; window.__lost = 0; const seen = new MutationObserver((list) => { for (const m of list) for (const n of m.removedNodes) if (n.classList?.contains("pip-card")) window.__left++ }); seen.observe(document.querySelector(".pip-deck"), { childList: true }); window.addEventListener("lostpointercapture", () => window.__lost++, true) })()`);
      await pip.hover(back.x, back.y);
      await mouse("mousePressed", back.x, back.y, { buttons: 1 });
      const start = Date.now();
      let at = { x: back.x, y: back.y };
      const offset = await (async () => {
        const f = await front();
        return { x: back.x - f.x, y: back.y - f.y };
      })();
      for (let i = 1; Date.now() - start < 3200; i++) {
        at = { x: back.x + 220 * Math.sin(i / 20), y: back.y + 160 * (1 - Math.cos(i / 20)) };
        await mouse("mouseMoved", at.x, at.y, { buttons: 1 });
        await delay(16);
      }
      await delay(500);
      const following = await front();
      const left = await pip.evaluate(`window.__left`);
      check(
        "dragged by a card at the back for 3 s while cards leave the five, the deck still follows the pointer",
        near(following.x, at.x - offset.x, 3) && near(following.y, at.y - offset.y, 3),
        { pointer: at, front: following, expected: { x: at.x - offset.x, y: at.y - offset.y }, cardsLeft: left, capturesLost: await pip.evaluate(`window.__lost`) },
      );
      await mouse("mouseReleased", at.x, at.y);
      check("…and lands at the release", !!(await corner()), await front());

      // 4b. The card pressed laid out again in the middle of a drag (moved in the page, as React moves
      // a card when one leaves the five or comes forward): the drag goes on.
      c = centre(await front());
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      for (let i = 1; i <= 6; i++) {
        await mouse("mouseMoved", c.x - 15 * i, c.y + 12 * i, { buttons: 1 });
        await delay(16);
      }
      const moved = await pip.evaluate(`(() => { const card = document.querySelector(".pip-card.is-front"); const parent = card.parentElement; parent.insertBefore(card, parent.firstChild); return true })()`);
      const goal = { x: c.x - 90 - 300, y: c.y + 72 + 200 };
      for (let i = 1; i <= 10; i++) {
        await mouse("mouseMoved", c.x - 90 - 30 * i, c.y + 72 + 20 * i, { buttons: 1 });
        await delay(16);
      }
      await delay(500);
      const kept = centre(await front());
      check("the card pressed laid out again mid-drag (moved in the page): the deck still follows the pointer", moved && near(kept.x, goal.x, 3) && near(kept.y, goal.y, 3), { pointer: goal, front: kept });
      await mouse("mouseReleased", goal.x, goal.y);
      await corner();

      // 5. Brought near the top-left corner with a fast last move down, then held still before the
      // release: let go, not thrown, the deck goes to the corner nearest to where it is (the old speed
      // would send it to the bottom left).
      const t0 = await front();
      c = centre(t0);
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      const area = told().area;
      const top = { x: area.x + 24 + t0.w / 2 + 40, y: area.y + 24 + t0.h / 2 - 140 };
      for (let i = 1; i <= 8; i++) {
        await mouse("mouseMoved", c.x + ((top.x - c.x) * i) / 8, c.y + ((top.y - c.y) * i) / 8, { buttons: 1 });
        await delay(16);
      }
      const pressedAt = Date.now();
      for (let i = 1; i <= 4; i++) {
        await mouse("mouseMoved", top.x, top.y + 60 * i, { buttons: 1 });
        await delay(16);
      }
      const speed = 240 / ((Date.now() - pressedAt) / 1000);
      await delay(400);
      const still = await front();
      await mouse("mouseReleased", top.x, top.y + 240);
      const cards = await deckAtRest(pip);
      const box = { x: still.x, y: still.y, w: still.w, h: still.h };
      const nearest = landing(told().area, box, { x: 0, y: 0 }, "top-right", deckBox(cards), told().obstacles);
      const thrown = landing(told().area, box, { x: 0, y: speed }, "top-right", deckBox(cards), told().obstacles);
      const got = await corner();
      check("held still before its release, the deck goes to the nearest corner, not where the old speed pointed", thrown !== nearest && got === nearest, { got, nearest, thrownWouldGo: thrown, speed: Math.round(speed), from: still });
      pip.close();
    },
  },

  /**
   * Under the activity panel at 18 pt whatever it does: opened, closed, opened and closed while the
   * deck is mid-spring, grown by a style alone (nothing the page's watch of its DOM sees). At the
   * app's zoom (`zoom=0.5`, 110 %), the deck is told in its window's points.
   */
  deckpanel: {
    title: "Prenota il volo per Lisbona",
    async run({ core, ctx }) {
      await demo(core, ctx.chat, "pagine 400 3");
      const pip = await page(port, ".pip-root", 40_000);
      const composer = await page(port, ".surface-composer", 20_000);
      await until(async () => (await deckState(pip)).cards >= 3, "the deck over the chat", 40_000);
      await delay(2000);
      let seq = 0;
      const activity = (open) => rpc(core, { method: "workspace.apply", ops: [{ type: "activity.set", owner: ctx.chat, open }], clientId: "check", seq: ++seq });
      const told = () => decks.at(-1).told;
      const k = option("zoom", "") ? 1.2 ** Number(option("zoom", "0")) : 1;
      /** The panel as its page lays it out, in the layout's pixels. */
      const panelBox = () => composer.evaluate(`(() => { const r = document.querySelector('.cs-box[data-menu-bounds="front"] .activity-card')?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null })()`);
      /**
       * The front where the deck's rules put it for what it was told, the gap under the panel, and
       * what it was told of the panel against the panel as its page lays it out (times the zoom).
       */
      const placed = async (label, panel) => {
        const cards = await deckAtRest(pip, 5000);
        const t = told();
        const want = belongs(t, cards, "top-right");
        const o = t.obstacles[0];
        const page = await panelBox();
        const gap = o ? cards[0].y - (o.y + o.height) : null;
        const synced = panel ? !!o && !!page && near(o.width, page.w * k, 1.5) && near(o.height, page.h * k, 1.5) : !o;
        const ok = synced && near(cards[0].x, want.x) && near(cards[0].y, want.y) && (panel ? near(gap, 18, 1.5) : near(cards[0].y, t.area.y + 24 * 1));
        check(label, ok, { front: [Math.round(cards[0].x), Math.round(cards[0].y)], want: [Math.round(want.x), Math.round(want.y)], gap: gap === null ? null : Math.round(gap * 10) / 10, told: o && [o.x, o.y, o.width, o.height].map(Math.round), page: page && [page.w, page.h].map(Math.round), zoom: k });
        return cards;
      };
      // The zoom: what the deck was told against the composer's page, which lays out in the layout's pixels.
      const zoom = await composer.evaluate(`(() => { const r = document.querySelector(".cs-box")?.getBoundingClientRect(); return { width: r ? r.width : 0, dpr: devicePixelRatio } })()`);
      await placed("at rest, the deck hangs 24 pt from the chat's corner", false);
      await activity(true);
      await placed(`the panel opens: the deck passes under it, 18 pt below its edge, told it in points (zoom ${k.toFixed(3)})`, true);
      const t = told();
      check(`the deck is told the chat's column in points (zoom ${k.toFixed(3)})`, near(t.area.width, zoom.width * k, 2), { told: t.area.width, layout: zoom.width, zoom: k });
      await activity(false);
      await placed("the panel closes: the deck goes back up to the corner", false);
      // Opened, closed and opened again while the deck is still on its spring.
      await activity(true);
      await delay(140);
      await activity(false);
      await delay(140);
      await activity(true);
      await placed("opened and closed while the deck moves: it ends under the panel, 18 pt below", true);
      // The panel grows by a style alone: nothing the page's watch of its DOM (a mutation of its
      // body, a transition's end) hears, as a font that loads or a picture does.
      const grown = await composer.evaluate(`(() => { const s = document.createElement("style"); s.id = "deck-check-grow"; s.textContent = ".activity-card { padding-bottom: 72px !important }"; document.head.append(s); return document.querySelector('.cs-box[data-menu-bounds="front"] .activity-card')?.getBoundingClientRect().height })()`);
      await delay(300);
      await placed(`the panel grows 72 pt by its style alone (now ${Math.round(grown)} tall): the deck goes down with it`, true);
      await composer.evaluate(`document.getElementById("deck-check-grow")?.remove()`);
      await delay(300);
      await placed("…and back up when it shrinks", true);
      await activity(false);
      pip.close();
      composer.close();
    },
  },

  /**
   * The shell's window moved over 700 ms, resized, moved back at once (its script, `glide`, `size`,
   * `place`): the deck's window does not trail it; it steps aside at the first change and comes back,
   * at the window's frame, once the window is still.
   */
  deckwindow: {
    title: "Prenota il volo per Lisbona",
    input: (dir) => `await ${dir}/go-1; glide 240 90 700; await ${dir}/go-2; size 1300 860; await ${dir}/go-3; place -240 -90; await ${dir}/go-4; size 1450 950; await ${dir}/go-5; place 40 0; await ${dir}/go-6; place -40 0`,
    async run({ core, ctx }) {
      await demo(core, ctx.chat, "pagine 400 3");
      const pip = await page(port, ".pip-root", 40_000);
      await until(async () => (await deckState(pip)).cards >= 3, "the deck over the chat", 40_000);
      await delay(2000);
      // The deck's page records its window as Chromium has it, each frame: where, and whether aside.
      const record = () =>
        pip.evaluate(`(() => { window.__w = []; const tick = () => { window.__w.push([Date.now(), screenX, screenY, innerWidth, innerHeight, document.querySelector(".pip-root")?.classList.contains("is-aside") ? 1 : 0]); window.__wf = requestAnimationFrame(tick) }; tick() })()`);
      const recorded = () => pip.evaluate(`(() => { cancelAnimationFrame(window.__wf); return window.__w })()`);
      const shellFrame = () => {
        const f = frames();
        return { x: f.X, y: f.Y, width: f.Width, height: f.Height };
      };
      const step = async (n, what, ms) => {
        const from = moves.length;
        await record();
        writeFileSync(join(dirOf, `go-${n}`), "");
        await delay(ms);
        const rows = await recorded();
        const said = moves.slice(from).join("\n");
        const began = Number(/place: by .* began at (\d+)/.exec(said)?.[1] ?? 0);
        const ended = Number(/place: ended at (\d+)/.exec(said)?.[1] ?? 0);
        const aside = [...said.matchAll(/deck window aside at (\d+)/g)].map((m) => Number(m[1]));
        const back = [...said.matchAll(/deck window back at (\d+) (\{.*\})/g)].map((m) => ({ t: Number(m[1]), frame: JSON.parse(m[2]) }));
        const jumps = rows.filter((r, i) => i && (r[1] !== rows[i - 1][1] || r[2] !== rows[i - 1][2] || r[3] !== rows[i - 1][3] || r[4] !== rows[i - 1][4]));
        const last = rows.at(-1);
        const shell = shellFrame();
        const aligned = last && last[1] === shell.x && last[2] === shell.y && last[3] === shell.width && last[4] === shell.height;
        say(`${what}: the deck's window`, { moves: jumps.map((r) => [r[0] - (began || rows[0][0]), r[1], r[2], r[3], r[4], r[5]]).slice(0, 40), aside: aside.map((t) => t - (began || t)), back: back.map((b) => ({ ...b, t: b.t - (ended || b.t) })), shell });
        return { rows, moves: jumps, aside, back, aligned, began, ended, shell, last };
      };
      const glide = await step(1, "moved over 700 ms", 1800);
      check("the window moved over 700 ms: the deck's window never trails it (at most its move back in place)", glide.moves.length <= 1, { moves: glide.moves.length });
      check("…it steps aside at the first change, within 50 ms of the window's first move", glide.aside.length === 1 && glide.began && glide.aside[0] - glide.began <= 50, { aside: glide.aside.map((t) => t - glide.began) });
      check("…and comes back once, 150–400 ms after the window is still, at the window's frame", glide.back.length === 1 && glide.back[0].t - glide.ended >= 150 && glide.back[0].t - glide.ended <= 400 && glide.aligned, { back: glide.back.map((b) => b.t - glide.ended), last: glide.last, shell: glide.shell });
      const asideRows = glide.rows.filter((r) => r[5]);
      check("…the page knows it is aside while it is (its cards unseen, then faded in)", asideRows.length > 0 && !glide.rows.at(-1)[5], { asideFrames: asideRows.length });
      const resize = await step(2, "resized to 1300 × 860", 1200);
      check("resized: the deck's window comes back once at the window's new frame", resize.back.length === 1 && resize.aligned && resize.moves.length <= 1, { moves: resize.moves.length, last: resize.last, shell: resize.shell });
      const cards = await deckAtRest(pip);
      const want = belongs(decks.at(-1).told, cards, "top-right");
      check("…and its cards are in the resized chat's corner", near(cards[0].x, want.x) && near(cards[0].y, want.y), { front: cards[0], want });
      const jump = await step(3, "moved back at once", 1000);
      check("moved back at once: aside, then back in place", jump.aside.length === 1 && jump.back.length === 1 && jump.aligned, { aside: jump.aside.length, back: jump.back.length });
      await step(4, "the size it had", 1000);
      // A drag in course when the window moves: the deck steps aside and lets it go, into a corner;
      // the pointer moving on, still pressed, moves nothing.
      const mouse = (type, x, y, extra = {}) => pip.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 0, clickCount: 1, ...extra });
      const f = (await deckAtRest(pip))[0];
      const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
      await pip.hover(c.x, c.y);
      await mouse("mousePressed", c.x, c.y, { buttons: 1 });
      for (let i = 1; i <= 8; i++) {
        await mouse("mouseMoved", c.x - 25 * i, c.y + 20 * i, { buttons: 1 });
        await delay(16);
      }
      await step(5, "moved during a drag", 900);
      const let_go = await deckAtRest(pip);
      for (let i = 1; i <= 8; i++) {
        await mouse("mouseMoved", c.x - 200 - 25 * i, c.y + 160 + 20 * i, { buttons: 1 });
        await delay(16);
      }
      await delay(500);
      const after = await deckAtRest(pip);
      await mouse("mouseReleased", c.x - 400, c.y + 320);
      const corners = ["top-left", "top-right", "bottom-left", "bottom-right"].filter((k) => {
        const b = belongs(decks.at(-1).told, after, k);
        return near(b.x, after[0].x, 2) && near(b.y, after[0].y, 2);
      });
      check("a drag in course when the window moves is let go: the deck rests in a corner, and moves after it are not followed", corners.length === 1 && near(let_go[0].x, after[0].x, 2) && near(let_go[0].y, after[0].y, 2), { corners, letGo: let_go[0], after: after[0] });
      await step(6, "moved back", 900);
      pip.close();
    },
  },

  /** One chat at work with three subagents and a command: its line, every mark its own. */
  single: {
    title: "Rifai il login con le passkey",
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "lavora 60 subagenti 3");
      const s = await until(async () => {
        const v = await pillState(pill);
        return v.marks >= 3 ? v : undefined;
      }, "the line's marks", 30_000);
      check("a chat at work shows its line, a mark for each subagent and terminal", s.marks >= 3, s);
      await delay(1500);
      await picture(pill, "una-chat");
    },
  },

  /** A small orchestrated session: three chats with two subagents each, the starter at rest. */
  small: {
    title: "Rifai il login con le passkey",
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "orchestra 3 90 subagenti 2 spesa 0.40");
      const s = await until(async () => {
        const v = await pillState(pill);
        return v.rows >= 3 && v.marks >= 3 ? v : undefined;
      }, "three started chats in the card", 40_000);
      check("the started chats are rows of their starter's card, not cards of their own", s.cards === 1 && s.rows === 3, s);
      check("the line shows each started chat with the marks of its subagents", s.marks >= 3, s);
      await delay(2500);
      await picture(pill, "sessione-piccola");
      // A row opens its chat in the app: conversation.select, and the app asked in front.
      const first = (await chats(core)).filter((c) => c.orchestra?.parent === ctx.chat).sort((a, b) => a.createdAt - b.createdAt)[0];
      await pill.press(".pl-tree .od-row");
      await until(async () => (frontChat() === first.id ? 1 : 0), "the started chat in front", 8000).catch(() => 0);
      check("a row brings its chat in front in the app", frontChat() === first.id, { front: frontChat(), expected: first.id });
    },
  },

  /** Two chats ask a permission: «Per te» with the answer at hand, given from the pill. */
  ask: {
    title: "Rifai il login con le passkey",
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "orchestra 2 90 permesso subagenti 1");
      await until(async () => ((await chats(core)).find((c) => c.id === ctx.chat)?.orchestraAsks?.length === 2 ? 1 : 0), "two asks", 40_000);
      const s = await until(async () => {
        const v = await pillState(pill);
        return v.asks === 2 ? v : undefined;
      }, "two asks in the pill", 20_000);
      check("«Per te» holds the two asks, each answerable here", s.asks === 2 && /Consenti|Allow/i.test(s.text), s);
      await delay(1500);
      await picture(pill, "chiede");
      await pill.press(".pl-ask .pl-opt.is-main");
      const left = await until(async () => {
        const n = (await chats(core)).find((c) => c.id === ctx.chat)?.orchestraAsks?.length ?? 0;
        return n === 1 ? n : undefined;
      }, "one ask answered", 15_000).catch(() => undefined);
      check("one press on «Consenti» answers the permission", left === 1, { left });
      await delay(1500);
      await picture(pill, "chiede-dopo");
    },
  },

  /** A permission too long to be shown whole: «Per te» offers only «Apri», never «Consenti». */
  asklong: {
    title: "Rifai il login con le passkey",
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "orchestra 1 90 permesso lungo");
      await until(async () => ((await chats(core)).find((c) => c.id === ctx.chat)?.orchestraAsks?.length === 1 ? 1 : 0), "the ask", 40_000);
      const s = await until(async () => {
        const v = await pillState(pill);
        return v.asks === 1 ? v : undefined;
      }, "the ask in the pill", 20_000);
      const labels = await pill.evaluate(`[...document.querySelectorAll(".pl-ask button")].map((b) => b.innerText)`);
      check("a long permission offers only «Apri» in the pill", labels.length === 1 && labels[0] === "Apri", { labels, text: s.text });
      await delay(1500);
      await picture(pill, "chiede-lungo");
      const asked = front;
      await pill.press(".pl-ask .pl-opt.is-main");
      const asking = (await chats(core)).find((c) => c.orchestra?.parent === ctx.chat);
      await until(async () => (front === asking.id ? 1 : 0), "the asking chat in front", 8000).catch(() => 0);
      check("«Apri» brings the asking chat in front, and allows nothing", front === asking.id && (await chats(core)).find((c) => c.id === ctx.chat)?.orchestraAsks?.length === 1, { front, was: asked });
    },
  },

  /** A large session: four branches of three, the first finished while the others work. */
  large: {
    title: "Migrazione a passkey",
    async run({ core, ctx, pill }) {
      await demo(core, ctx.chat, "orchestra 4 12 annidata sfalsata subagenti 1 spesa 0.20");
      await until(async () => {
        const t = await tree(core, ctx.chat);
        const flat = (l) => l.flatMap((c) => [c, ...flat(c.under ?? [])]);
        const all = flat(t.chats ?? []);
        return all.length >= 12 && all.some((c) => c.settled) && all.some((c) => c.state === "running") ? 1 : 0;
      }, "a branch finished while the others work", 90_000);
      await delay(2500);
      const s = await pillState(pill);
      check("a large session folds: three chats in sight, the others at work in one line, the finished in another", /altre \d+ al lavoro|un'altra al lavoro/.test(s.text) && /finit/.test(s.text), s);
      await picture(pill, "sessione-grande");
    },
  },
};

// ── Pictures ───────────────────────────────────────────────────────────────────────────

/** The shell's window, in screen points (window metadata only, no pixels). */
function frames() {
  const script = `ObjC.import("CoreGraphics");const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));JSON.stringify(l.filter(w=>w.kCGWindowOwnerPID===${shell.pid}&&w.kCGWindowLayer===0).map(w=>w.kCGWindowBounds))`;
  const list = JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" }));
  return list.sort((a, b) => b.Width * b.Height - a.Width * a.Height)[0];
}
/**
 * The pill's own picture over the test window's: under each glass surface the window's picture
 * blurred and tinted (an approximation of the native glass, which no page capture holds), then
 * the page, cropped around the pill.
 */
async function picture(pill, name) {
  const png = await pill.picture();
  const backdrop = join(dirOf, "backdrop.png");
  if (!existsSync(backdrop)) {
    writeFileSync(join(out, `${name}${suffix}.png`), png);
    return say("picture (no backdrop yet)", join(out, `${name}${suffix}.png`));
  }
  const shellFrame = frames();
  const at = await pill.evaluate(`({ x: window.screenX, y: window.screenY })`);
  const surfaces = await pill.evaluate(`[...document.querySelectorAll(".pl-pill, .pl-compose, .pl-card, .pl-x, .pl-pip-head")].flatMap((el) => {
    let o = 1; for (let e = el; e && e !== document.documentElement; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity || "1");
    const r = el.getBoundingClientRect(); if (o < 0.05 || r.width < 1 || r.height < 1) return [];
    const scale = el.offsetWidth ? r.width / el.offsetWidth : 1;
    return [{ x: r.x, y: r.y, w: r.width, h: r.height, r: Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) * scale, r.height / 2), o }];
  })`);
  const glass = await pill.evaluate(`!!document.querySelector(".pl-root[data-glass]")`);
  const composed = await pill.evaluate(`(async () => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const bg = await load("data:image/png;base64,${readFileSync(backdrop).toString("base64")}");
    const fg = await load("data:image/png;base64,${png.toString("base64")}");
    const k = bg.width / ${shellFrame.Width};
    const ox = (${at.x} - ${shellFrame.X}) * k, oy = (${at.y} - ${shellFrame.Y}) * k;
    const pad = 70 * k;
    const crop = { x: Math.max(0, ox - pad), y: Math.max(0, oy - pad * 0.5), w: 0, h: 0 };
    crop.w = Math.min(bg.width - crop.x, fg.width + 2 * pad); crop.h = Math.min(bg.height - crop.y, fg.height + pad);
    const c = document.createElement("canvas"); c.width = crop.w; c.height = crop.h;
    const g = c.getContext("2d");
    g.translate(-crop.x, -crop.y);
    g.drawImage(bg, 0, 0);
    const light = document.body.classList.contains("synara-light");
    if (${glass}) for (const s of ${JSON.stringify(surfaces)}) {
      const x = ox + s.x * k, y = oy + s.y * k, w = s.w * k, h = s.h * k, r = s.r * k;
      const path = new Path2D(); path.roundRect(x, y, w, h, r);
      g.save(); g.globalAlpha = s.o;
      g.shadowColor = light ? "rgba(0,0,0,.14)" : "rgba(0,0,0,.45)"; g.shadowBlur = 28 * k; g.shadowOffsetY = 8 * k;
      g.fillStyle = light ? "rgba(245,245,247,1)" : "rgba(28,28,30,1)"; g.fill(path);
      g.shadowColor = "transparent";
      g.clip(path); g.filter = "blur(" + 22 * k + "px) saturate(1.5)"; g.drawImage(bg, 0, 0); g.filter = "none";
      g.fillStyle = light ? "rgba(250,250,252,.62)" : "rgba(22,22,24,.58)"; g.fill(path);
      g.restore();
      g.save(); g.globalAlpha = s.o; g.lineWidth = 1 * k; g.strokeStyle = light ? "rgba(0,0,0,.10)" : "rgba(255,255,255,.14)"; g.stroke(path); g.restore();
    }
    g.drawImage(fg, ox, oy);
    return c.toDataURL("image/png").slice(22);
  })()`);
  const file = join(out, `${name}${glass ? "-vetro" : ""}${suffix}.png`);
  writeFileSync(file, Buffer.from(composed, "base64"));
  say("picture", file);
}
/** The deck page's own picture, cropped around its cards, over the window's picture where it floats. */
async function pictureOf(pip, name) {
  const png = await pip.picture();
  const backdrop = join(dirOf, "backdrop.png");
  const box = await pip.evaluate(`(() => { const r = [...document.querySelectorAll(".pip-card")].map((e) => e.getBoundingClientRect()); if (!r.length) return null;
    const x = Math.min(...r.map((b) => b.x)), y = Math.min(...r.map((b) => b.y)), x2 = Math.max(...r.map((b) => b.right)), y2 = Math.max(...r.map((b) => b.bottom));
    return { x, y, w: x2 - x, h: y2 - y, W: innerWidth } })()`);
  if (!box || !existsSync(backdrop)) return writeFileSync(join(out, `${name}${suffix}.png`), png);
  const composed = await pip.evaluate(`(async () => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const bg = await load("data:image/png;base64,${readFileSync(backdrop).toString("base64")}");
    const fg = await load("data:image/png;base64,${png.toString("base64")}");
    const k = bg.width / ${box.W}, f = fg.width / ${box.W};
    const pad = 120, x = Math.max(0, ${box.x} - pad * 2.4), y = Math.max(0, ${box.y} - pad * 0.6), w = Math.min(${box.W} - x, ${box.w} + pad * 3), h = ${box.h} + pad * 1.2;
    const c = document.createElement("canvas"); c.width = w * k; c.height = h * k;
    const g = c.getContext("2d");
    g.drawImage(bg, x * k, y * k, w * k, h * k, 0, 0, w * k, h * k);
    g.drawImage(fg, x * f, y * f, w * f, h * f, 0, 0, w * k, h * k);
    return c.toDataURL("image/png").slice(22);
  })()`);
  const file = join(out, `${name}${suffix}.png`);
  writeFileSync(file, Buffer.from(composed, "base64"));
  say("picture", file);
}

// ── The run ────────────────────────────────────────────────────────────────────────────

const scene = scenes[sceneName];
if (!scene) throw new Error(`no scene ${sceneName}: ${Object.keys(scenes).join(", ")}`);
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR"));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-pill-"));
const data = join(dirOf, "data"),
  cwd = join(dirOf, "workspace");
for (const d of [data, cwd]) mkdirSync(d, { recursive: true });
const places = {
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dirOf, "bots"),
  CADREGA_CHATS_DIR: join(dirOf, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dirOf, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dirOf, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_USAGE: option("usage", "demo"),
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_LOGIN_SHELL: "0",
};
// The live app's pill hangs top right: this one hangs on the left, over the test window.
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: Number(option("pillRight", 640)), top: Number(option("pillTop", scene.pillTop ?? 150)) }));

// A core of its own first, for the scene's chat and settings, then the shell's on the same data.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token, cwd };
const appearance = (await rpc(pre, { method: "appearance.get" }).catch(() => null)) ?? {};
await rpc(pre, { method: "appearance.save", appearance: { ...appearance, theme } }).catch((e) => say("theme not set:", String(e)));
const settings = await rpc(pre, { method: "orchestra.settings.get" });
await rpc(pre, { method: "orchestra.settings.save", settings: { ...settings, enabled: true, parallel: 9, depth: 2, total: 40, budget: 15 } });
await rpc(pre, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] }).catch(() => {});
const ctx = { chat: await director(pre, scene.title) };
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const port = 9400 + Math.floor(Math.random() * 400);
const coreFile = join(dirOf, "core.txt");
const input = [`wait 7000; picture ${join(dirOf, "backdrop.png")}`, scene.input?.(dirOf)].filter(Boolean).join("; ");
const shell = launchShell(bin, ["--chat", ctx.chat, "--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_DECK_LOG: "1",
    CADREGA_SHELL_SIZE: "1450x950",
    // The app's zoom level (zoom.rs): 0.5 is 110 %.
    ...(option("zoom", "") ? { CADREGA_ZOOM: option("zoom", "") } : {}),
  },
});
let log = "",
  shows = 0,
  front = "",
  pending = "";
/** Every message the deck was told (CADREGA_DECK_LOG), with when it came. */
const decks = [];
/** What the shell's script and the deck's window said of the window's moves (`place:`, `deck window`). */
const moves = [];
// What the shell says, kept short; `window.show` asks counted and the chat in front noted as they come.
shell.stderr.on("data", (chunk) => {
  log = (log + chunk).slice(-60000);
  const lines = (pending + chunk).split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) {
    if (line.startsWith("window.show: asked")) shows++;
    if (/^(place:|deck window )/.test(line)) moves.push(line);
    const deck = /^deck (\{.*\})$/.exec(line);
    if (deck) {
      const told = JSON.parse(deck[1]);
      decks.push({ t: Date.now(), told });
      front = told.conversationId ?? front;
    }
  }
});
const gone = new Promise((done) => shell.once("exit", done));
const processes = () => {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const under = new Set([shell.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (under.has(ppid) && !under.has(pid)) grew = !!under.add(pid);
  }
  return [...under];
};
try {
  const [url, token] = await until(async () => {
    const lines = readFileSync(coreFile, "utf8").trim().split("\n");
    return lines.length >= 2 ? lines : undefined;
  }, "the shell's core", 60_000);
  const core = { url, token, cwd };
  // Only a debugger this shell's helper opened is ever spoken to.
  const owner = await until(async () => {
    const o = portOwner(port, shell.pid);
    return o.pid ? o : undefined;
  }, `a listener on ${port}`, 40_000);
  if (!owner.ours) throw new Error(`port ${port} belongs to pid ${owner.pid}, not to this shell's helper`);
  const pill = await page(port, ".pl-root");
  await until(async () => (existsSync(join(dirOf, "backdrop.png")) ? 1 : 0), "the window's picture", 20_000).catch(() => say("no backdrop picture"));
  await scene.run({ core, ctx, pill });
  pill.close();
} catch (error) {
  console.error(String(error?.stack ?? error));
  console.error(log.slice(-3000));
  process.exitCode = 1;
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(6000)]);
  if (option("keep", "")) console.log(`kept: ${dirOf}`);
  else rmSync(dirOf, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}
