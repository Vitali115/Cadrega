import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * bot-remoto (REVISION 1 of rule 4): a paired Computer's Bot chat in this Mac's window, in the
 * repository's isolated headless test shell, real React and DOM, every RPC answered by this fixture:
 * - the Bot's timeline page (`ComputerBotChatSurface`, tab@<pin>/<chat>/bot-chat): the Bot's bubbles
 *   as this Mac draws them, the room left under the last one for the composer band (the fallback,
 *   then the shell's `inset`), the waiting question left to the composer page, «Rispondi» handed to
 *   it, a dropped file refused, parked follows nothing, no field of its own;
 * - the composer page's footer for that Bot (ChatColumn `ChatFooter` in its `.bot-chat` band, as
 *   ComposerSurface lays it): «Scrivi a <Bot>», no microphone (voice refused from here), the waiting
 *   question drawn over the composer and answered by a still press, a handed «Rispondi» shown.
 */
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { ComputerBotChatSurface } from "./apps/renderer/src/surfaces/BotChatPage";
import { ChatFooter } from "./apps/renderer/src/ChatColumn";
import { REPLY_CHANNEL, botReply, useHandedReplies } from "./apps/renderer/src/bots/BotReactions";
import { useArming } from "./apps/renderer/src/surfaces/arming";
import { botThread } from "./apps/renderer/src/bots/BotThread";
import { threadsElsewhere, useThreadsElsewhere } from "./apps/renderer/src/bots/threadElsewhere";
import { useCell } from "./apps/renderer/src/ui";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
// The pages' channel (one origin's BroadcastChannel) in this document: the browser's own crosses its
// browser process, which the shell's virtual time does not wait for (a message could land after the
// read: Sol's two failed runs). This one delivers in the page's own task queue, as the real one does
// between the pages: every other open channel of the name hears a copy, never the one that posted.
const rooms = new Map();
class PageChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.closed = false;
    if (!rooms.has(name)) rooms.set(name, new Set());
    rooms.get(name).add(this);
  }
  postMessage(data) {
    if (this.closed) throw new DOMException("closed", "InvalidStateError");
    const copy = structuredClone(data);
    for (const other of rooms.get(this.name)) if (other !== this) setTimeout(() => { if (!other.closed) other.onmessage?.({ data: copy }); }, 0);
  }
  close() {
    this.closed = true;
    rooms.get(this.name)?.delete(this);
  }
}
window.BroadcastChannel = PageChannel;
const $ = (s, root = document) => root.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const until = async (done) => {
  for (let i = 0; i < 200 && !done(); i++) await after(10);
};
const bot = {
  id: "bot-mini-1", cwd: "/w/ada", title: "Ada", provider: "codex", model: "", effort: "", fast: false, state: "approval",
  runId: "r1", updatedAt: 1, botRevision: 1,
  bot: { name: "Ada", label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
};
const question = { requestId: "req-1", state: "pending", questions: [{ id: "q", question: "Quale formato?", options: ["Breve", "Lungo"] }] };
const item = (id, kind, text, order, extra = {}) => ({
  id, conversationId: bot.id, runId: "r1", kind, title: "", text, status: "completed", provider: "codex",
  order, seq: order, length: text.length, createdAt: 1764460000000 + order, ...extra,
});
const fixture = () => {
  const sent = [];
  const client = new Client({
    request: (cmd) => {
      sent.push(cmd);
      if (cmd.method === "models.list") return Promise.resolve({ models: [], errors: {} });
      if (cmd.method === "approval.resolve") return Promise.resolve({});
      return new Promise(() => {});
    },
    subscribe: () => () => {},
  });
  client.connected.set(true);
  client.conversations.set([bot]);
  client.bootstrap.set({ conversations: [bot], executions: [], approvals: [], unread: {}, activeId: null });
  return { client, sent };
};
const seen = {};
(async () => {
  try {
    // ── The timeline page ─────────────────────────────────────────────────────────────────────
    {
      const { client, sent } = fixture();
      for (const it of [item("u1", "user", "Ciao Bro :D", 1), item("a1", "assistant", "Ciao! Sono Ada.", 2), item("q1", "assistant", "", 3, { questionnaire: question })])
        client.items.set(it.id, new Cell(it));
      client.ids.set(["u1", "a1", "q1"]);
      const context = new Cell({ visible: true, sight: "shown", theme: "dark" });
      window.botChatFixture = { client, context, followed: [], selected: [] };
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      flushSync(() => root.render(<ComputerBotChatSurface chat={bot.id} />));
      await after(80);
      const messages = $(".bot-messages");
      seen.leaf = !!$(".leaf.only-pane.bot-chat .chat-body .bot-scroll");
      seen.bubbles = [...document.querySelectorAll(".bot-message")].map((m) => m.textContent.trim());
      seen.questionHere = !!$(".bot-question");
      seen.fields = document.querySelectorAll("textarea, input").length;
      seen.fallback = getComputedStyle(messages).paddingBottom;
      seen.tint = $(".bot-scroll").style.getPropertyValue("--bot-bubble-own") !== "";
      context.set({ ...context.get(), inset: { bottom: 140 } });
      await after();
      seen.inset = getComputedStyle($(".bot-messages")).paddingBottom;
      // «Rispondi» on Ada's bubble: handed to the composer page on its channel.
      const heard = [];
      const ear = new BroadcastChannel(REPLY_CHANNEL);
      ear.onmessage = (e) => heard.push(e.data);
      const reply = [...document.querySelectorAll('[aria-label="Rispondi a questo messaggio"]')];
      seen.replyButtons = reply.length;
      reply[0]?.click();
      await until(() => heard.length > 0);
      ear.close();
      seen.handed = heard;
      // A file dragged over the timeline: nothing takes it.
      const over = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      $(".bot-scroll").dispatchEvent(over);
      seen.drag = { effect: over.dataTransfer.dropEffect, accepted: over.defaultPrevented };
      const drop = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
      $(".bot-scroll").dispatchEvent(drop);
      seen.dropDefault = drop.defaultPrevented;
      // Parked: it follows nothing.
      context.set({ ...context.get(), visible: false, sight: "away" });
      await after();
      seen.followed = window.botChatFixture.followed.slice(-2);
      seen.sight = $("[data-bot-chat-sight]").dataset.botChatSight;
      seen.requests = sent.map((c) => c.method);
      seen.read = sent.filter((c) => c.method === "conversation.read");
      root.unmount();
      host.remove();
    }
    // ── The read-only exchange between Bots: open in the timeline page, its footer in the composer page ──
    {
      const timeline = fixture();
      const first = item("u1", "user", "Ciao", 1);
      timeline.client.items.set(first.id, new Cell(first));
      timeline.client.ids.set(["u1"]);
      window.botChatFixture = { client: timeline.client, context: new Cell({ visible: true, sight: "shown", theme: "dark" }), followed: [], selected: [] };
      const composer = fixture();
      function Band() {
        useThreadsElsewhere();
        const conversation = useCell(composer.client.conversations)[0];
        return <section className="leaf only-pane bot-chat"><ChatFooter client={composer.client} conversation={conversation} onSelect={() => {}} /></section>;
      }
      const a = document.createElement("div"), b = document.createElement("div");
      document.body.append(a, b);
      const ra = createRoot(a), rb = createRoot(b);
      flushSync(() => ra.render(<ComputerBotChatSurface chat={bot.id} />));
      flushSync(() => rb.render(<Band />));
      await after();
      seen.exchangeBefore = !!b.querySelector("[data-bot-thread-footer]");
      // A draft in the composer before the exchange opens.
      const field = b.querySelector("textarea.composer-input");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "Bozza da tenere");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await after();
      botThread(timeline.client).set({ conversationId: bot.id, peers: ["peer-1"] });
      await until(() => !!b.querySelector("[data-bot-thread-footer]"));
      const wraps = [...b.querySelectorAll(".followup-wrap")];
      // Sol's :417: the Bot switched to the whole activity (drawn natively now): no exchange here, the
      // composer back with its draft; back to its page's view, the exchange (still open there) again.
      composer.client.conversations.set([{ ...bot, bot: { ...bot.bot, display: "full" } }]);
      await after();
      seen.fullExchange = {
        footer: !!b.querySelector("[data-bot-thread-footer]"),
        composer: [...b.querySelectorAll(".followup-wrap")].some((w) => !w.hidden && !!w.querySelector("textarea.composer-input")),
        draft: b.querySelector("textarea.composer-input")?.value ?? null,
      };
      composer.client.conversations.set([bot]);
      await until(() => !!b.querySelector("[data-bot-thread-footer]"));
      seen.exchangeOpen = {
        footer: !!b.querySelector("[data-bot-thread-footer]"),
        composerHidden: wraps[1]?.hidden ?? null,
        footerInTimeline: !!a.querySelector(".bot-thread-footer"),
      };
      // A composer page that starts while the exchange is open asks, and hears it.
      rb.unmount();
      threadsElsewhere.set(new Set());
      const rb2 = createRoot(b);
      flushSync(() => rb2.render(<Band />));
      await until(() => !!b.querySelector("[data-bot-thread-footer]"));
      seen.exchangeAsked = !!b.querySelector("[data-bot-thread-footer]");
      // «Chiudi chat» on the composer page closes it in the timeline page; the composer is back.
      b.querySelector("[data-bot-thread-footer] button").click();
      await until(() => botThread(timeline.client).get() === null && !b.querySelector("[data-bot-thread-footer]"));
      const back = b.querySelectorAll(".followup-wrap")[0];
      seen.exchangeClosed = {
        timeline: botThread(timeline.client).get(),
        footer: !!b.querySelector("[data-bot-thread-footer]"),
        composer: !!back?.querySelector("textarea.composer-input") && !back.hidden,
      };
      ra.unmount();
      rb2.unmount();
      a.remove();
      b.remove();
    }
    // ── REVISION 3: the page certifies only what a timeline read it drew holds, after reading its tail ──
    {
      // Sol's case: the document visible and focused, an unread preview, no timeline answered yet.
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.hasFocus = () => true;
      const log = [];
      let pageOutcome = 3;
      let gate = null;
      const sent = [];
      const watched = [];
      const client = new Client({
        request: async (cmd) => {
          sent.push(cmd);
          if (cmd.method === "timeline.page") {
            log.push("read");
            if (gate) await gate;
            return { items: [], before: null, state: { outcome: pageOutcome, seen: 0 } };
          }
          if (cmd.method === "models.list") return { models: [], errors: {} };
          return new Promise(() => {});
        },
        subscribe: () => () => {},
        watch: async (id) => void watched.push(id),
      });
      client.connected.set(true);
      const record = (outcome) => ({ ...bot, outcome, seen: 2, preview: { text: "Non ancora caricata", at: outcome } });
      client.conversations.set([record(3)]);
      client.bootstrap.set({ conversations: [record(3)], executions: [], approvals: [], unread: {}, activeId: null });
      const context = new Cell({ visible: true, sight: "shown", theme: "dark" });
      window.botChatFixture = { client, context, followed: [], selected: [], requests: [], log, selects: true, watched };
      const said = () => log.filter((l) => l.startsWith("said:")).map((l) => Number(l.slice(5)));
      const steps = () => log.splice(0);
      let release;
      gate = new Promise((r) => (release = r));
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      flushSync(() => root.render(<ComputerBotChatSurface chat={bot.id} />));
      await after();
      // Its first read asked, not answered: no word, and no read mark of its own (Sol's :420).
      seen.presentedBeforeRead = said();
      const painted = () => [!!host.querySelector("[data-content-ready]"), !!host.querySelector(".bot-welcome")];
      seen.waiting = painted();
      seen.directBeforeRead = sent.filter((c) => c.method === "conversation.read").map((c) => c.through);
      gate = null;
      release();
      await until(() => said().length > 0);
      seen.presentedFirst = window.botChatFixture.requests.filter((r) => r.action === "chat.presented");
      seen.firstSteps = steps();
      seen.confirmedEmpty = painted();
      const scroller = host.querySelector(".bot-scroll");
      // Only the record grows (Sol's :414): the tail is read again, and what it holds (3) is said, never 4.
      client.conversations.set([record(4)]);
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.recordOnly = steps();
      // The tail now holds 4, the record says 5: read again, 4 said.
      pageOutcome = 4;
      client.conversations.set([record(5)]);
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.newerRead = steps();
      // Hidden: nothing; shown again: its tail read first, then the word (Sol's third reading).
      context.set({ visible: false, sight: "away", theme: "dark" });
      await after();
      seen.hidden = steps().filter((l) => l.startsWith("said:"));
      context.set({ visible: true, sight: "shown", theme: "dark" });
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.shownAgain = steps();
      seen.sameScroller = !!scroller && scroller === host.querySelector(".bot-scroll");
      // Near, then shown: read again, then the word.
      context.set({ visible: true, sight: "near", theme: "dark" });
      await after();
      context.set({ visible: true, sight: "shown", theme: "dark" });
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.uncovered = steps();
      // Sol's fourth reading: near, then shown while the reader is in earlier messages: nothing read
      // (a read replaces the records with the latest page), nothing said.
      client.followTail = false;
      context.set({ visible: true, sight: "near", theme: "dark" });
      await after();
      context.set({ visible: true, sight: "shown", theme: "dark" });
      await after(80);
      seen.uncoveredAway = steps();
      // Hidden, then shown, still in earlier messages: followed again, not read; nothing said.
      context.set({ visible: false, sight: "away", theme: "dark" });
      await after();
      context.set({ visible: true, sight: "shown", theme: "dark" });
      await after(80);
      seen.shownAway = steps();
      seen.watchedAway = window.botChatFixture.watched.slice(-1)[0];
      // Back at the tail (its scroll): the tail read, then said.
      $(".bot-scroll").dispatchEvent(new Event("scroll"));
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.backAtTail = steps();
      // The read-only exchange covers the transcript: no read, no word, whatever grows; closed: read, then said.
      botThread(client).set({ conversationId: bot.id, peers: ["peer-1"] });
      await after();
      pageOutcome = 5;
      client.conversations.set([record(6)]);
      await after();
      seen.underExchange = steps();
      botThread(client).set(null);
      await until(() => log.some((l) => l.startsWith("said:")));
      seen.afterExchange = steps();
      root.unmount();
      host.remove();
    }
    // A chat that is no Bot there: said, nothing drawn.
    {
      const { client } = fixture();
      window.botChatFixture = { client, context: new Cell({ visible: true, sight: "shown" }), followed: [], selected: [] };
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      flushSync(() => root.render(<ComputerBotChatSurface chat="plain-1" />));
      await after();
      seen.missing = $("[data-bot-chat-missing]")?.textContent ?? null;
      root.unmount();
      host.remove();
    }
    // ── The composer page's footer for that Bot ───────────────────────────────────────────────
    {
      const { client, sent } = fixture();
      client.approvals.set([{ id: "req-1", conversationId: bot.id, runId: "r1", title: "", detail: "", questions: question.questions }]);
      function Band() {
        useArming(true);
        useHandedReplies(client);
        return <section className="leaf only-pane bot-chat"><ChatFooter client={client} conversation={bot} onSelect={() => {}} /></section>;
      }
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      flushSync(() => root.render(<Band />));
      await after(80);
      const field = $("textarea.composer-input");
      seen.placeholder = field?.getAttribute("placeholder") ?? null;
      const mic = $(".dictation-button");
      seen.mic = mic ? mic.hidden : "none";
      seen.voice = !!$('[aria-label*="voce" i], [aria-label*="voice" i]');
      seen.footerQuestion = $("[data-bot-footer-question] .bot-question h3")?.textContent ?? null;
      // A press on an option before the card has been still: refused, nothing sent.
      const option = () => [...document.querySelectorAll(".bot-question-option")].find((b) => b.textContent.includes("Breve"));
      option().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      option().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      await after();
      seen.earlyAnswer = sent.filter((c) => c.method === "approval.resolve").length;
      await after(500);
      option().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      option().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      await after(80);
      seen.answer = sent.find((c) => c.method === "approval.resolve") ?? null;
      // A «Rispondi» handed by the timeline page: the composer answers that bubble.
      const probe = new BroadcastChannel(REPLY_CHANNEL);
      seen.probe = [];
      probe.onmessage = (e) => seen.probe.push(e.data);
      const mouth = new BroadcastChannel(REPLY_CHANNEL);
      mouth.postMessage({ conversationId: bot.id, ref: { itemId: "a1", text: "Ciao! Sono Ada.", author: bot.id } });
      mouth.postMessage({ conversationId: bot.id, ref: { itemId: 7 } });
      mouth.close();
      await until(() => seen.probe.length >= 2 && !!botReply(client).get());
      await after();
      seen.replyPlaceholder = $("textarea.composer-input")?.getAttribute("placeholder") ?? null;
      seen.replyCell = botReply(client).get();
      probe.close();
      root.unmount();
      host.remove();
    }
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

// The page's words to the shell, recorded.
const bridge = `
  export const shell = {
    request: async (r) => {
      (window.botChatFixture.requests ??= []).push(r);
      if (r.action === "chat.presented") window.botChatFixture.log?.push("said:" + r.outcome);
      return {};
    },
  };
`;
// The page's hooks to the shell and its client are this fixture's; the rest is the real code.
const hooks = `
  import { useEffect, useSyncExternalStore } from "react";
  import { useFollowedChat as useRead } from "./apps/renderer/src/surfaces/hooks";
  const preloaded = { select: async () => {}, transport: {} };
  export const useSurfaceClient = () => window.botChatFixture.client;
  export const useSurfaceContext = () => {
    const cell = window.botChatFixture.context;
    return useSyncExternalStore((f) => cell.subscribe(f), () => cell.get());
  };
  export const useFollowedChat = (client, chat, visible, rereadWhen) => {
    useEffect(() => {
      window.botChatFixture.followed.push([chat, visible]);
    }, [chat, visible]);
    return useRead(window.botChatFixture.selects ? client : preloaded, chat, visible, rereadWhen);
  };
  export const selectChat = (id) => void window.botChatFixture.selected.push(id);
  export const useObstacleReport = () => {};
  export const useOccludedReport = () => {};
  export const useScrollerReport = () => {};
  export const useShellShortcuts = () => {};
`;

const check = it.skipIf(!headless.binary);

check("a paired Bot's timeline page and its composer page draw the Bot's chat as this Mac does", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-chat-page-"));
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
      alias: {
        react: join(process.cwd(), "node_modules/react"),
        "react-dom": join(process.cwd(), "node_modules/react-dom"),
        "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
      },
      plugins: [
        {
          name: "bot-chat-fixture",
          setup(plugin) {
            plugin.onResolve({ filter: /^\.\/(hooks|bridge)$/ }, (args) =>
              args.importer.endsWith("/surfaces/BotChatPage.tsx") ? { namespace: "bot-chat-fixture", path: args.path.slice(2) } : undefined,
            );
            plugin.onLoad({ filter: /.*/, namespace: "bot-chat-fixture" }, ({ path }) => ({ contents: path === "bridge" ? bridge : hooks, resolveDir: process.cwd(), loader: "tsx" }));
            // Vite's own imports (a worker, a file's URL), which the bundle of this page never runs.
            plugin.onResolve({ filter: /\?(worker|url)/ }, (args) => ({ namespace: "vite-import", path: args.path }));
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
    const html = join(dir, "page.html");
    await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
    const out = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 30_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
    expect(encoded, out.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error, out.stderr.slice(-1600)).toBeUndefined();

    // The timeline page: the Bot's chat as a local Bot chat page draws it, and nothing else.
    expect(seen.leaf).toBe(true);
    expect(seen.bubbles).toEqual(["Ciao Bro :D", "Ciao! Sono Ada."]);
    expect(seen.tint, "your bubbles in the Bot's colour").toBe(true);
    expect(seen.questionHere, "the waiting question is the composer page's").toBe(false);
    expect(seen.fields, "no field: the page never holds the keyboard").toBe(0);
    expect(seen.fallback, "12 px + the 96 px fallback before the shell says the band").toBe("108px");
    expect(seen.inset, "12 px + the band the shell says").toBe("152px");
    expect(seen.replyButtons).toBeGreaterThan(0);
    expect(seen.handed).toEqual([{ conversationId: "bot-mini-1", ref: { itemId: "u1", text: "Ciao Bro :D", author: "person" } }]);
    expect(seen.drag).toEqual({ effect: "none", accepted: false });
    expect(seen.dropDefault).toBe(true);
    expect(seen.followed).toEqual([["bot-mini-1", true], ["bot-mini-1", false]]);
    expect(seen.sight).toBe("away");
    // Nothing that Computer's door refuses (no read of its Bots' settings), and no read mark of its own:
    // there the shell marks read, after the page's chat.presented (REVISION 3).
    expect(seen.requests).not.toContain("bots.settings.get");
    expect(seen.read).toEqual([]);
    expect(seen.missing).toBe("Questa chat non è più disponibile su Mac mini.");

    // REVISION 3: «chat.presented» certifies only what a read of its tail drew, after that read.
    expect(seen.presentedBeforeRead).toEqual([]);
    expect(seen.waiting, "an unanswered page is not an empty chat").toEqual([false, false]);
    expect(seen.confirmedEmpty, "a real empty reply can show the welcome").toEqual([true, true]);
    expect(seen.sameScroller, "parking and refreshing preserve the mounted scroll area").toBe(true);
    expect(seen.directBeforeRead, "the remote transcript never marks read itself (Sol's :420)").toEqual([]);
    expect(seen.presentedFirst).toEqual([{ action: "chat.presented", conversationId: "bot-mini-1", outcome: 3 }]);
    expect(seen.firstSteps).toEqual(["read", "said:3"]);
    expect(seen.recordOnly, "a grown record alone is never certified: read again, what it holds said (Sol's :414)").toEqual(["read", "said:3"]);
    expect(seen.newerRead).toEqual(["read", "said:4"]);
    expect(seen.hidden).toEqual([]);
    expect(seen.shownAgain, "shown again: read first, then said").toEqual(["read", "said:4"]);
    expect(seen.uncovered, "near → shown: read first, then said").toEqual(["read", "said:4"]);
    expect(seen.uncoveredAway, "an older window is not replaced with the tail on near → shown (Sol's :467)").toEqual([]);
    expect(seen.shownAway, "hidden → shown in earlier messages: not read, nothing said").toEqual([]);
    expect(seen.watchedAway, "followed again all the same").toBe("bot-mini-1");
    expect(seen.backAtTail, "back at the tail: its tail read, then said").toEqual(["read", "said:4"]);
    expect(seen.underExchange, "nothing while the exchange covers the transcript").toEqual([]);
    expect(seen.afterExchange).toEqual(["read", "said:5"]);

    // REVISION 3: the read-only exchange takes the composer's place on the composer page, as ChatColumn does here.
    expect(seen.exchangeBefore).toBe(false);
    expect(seen.exchangeOpen).toEqual({ footer: true, composerHidden: true, footerInTimeline: false });
    expect(seen.fullExchange, "a Full Bot is drawn natively: its composer is never hidden by an exchange (Sol's :417)").toEqual({ footer: false, composer: true, draft: "Bozza da tenere" });
    expect(seen.exchangeAsked, "a composer page that starts asks the timeline pages").toBe(true);
    expect(seen.exchangeClosed).toEqual({ timeline: null, footer: false, composer: true });

    // The composer page's footer for that Bot.
    expect(seen.placeholder).toBe("Scrivi a Ada");
    expect(seen.mic, "no microphone: the voice is refused from here").toBe(true);
    expect(seen.voice).toBe(false);
    expect(seen.footerQuestion).toBe("Quale formato?");
    expect(seen.earlyAnswer, "a press on a card not yet still sends nothing").toBe(0);
    expect(seen.answer).toMatchObject({ method: "approval.resolve", id: "req-1", allow: true, answers: { q: ["Breve"] }, skipped: [] });
    expect(seen.probe).toHaveLength(2);
    expect(seen.replyCell).toEqual({ conversationId: "bot-mini-1", ref: { itemId: "a1", text: "Ciao! Sono Ada.", author: "bot-mini-1" } });
    expect(seen.replyPlaceholder).toBe("Rispondi…");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
