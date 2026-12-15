import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Engine } from "./engine";
import { serveBotsMcp, type BotsToolRunner } from "./bots-mcp";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  MAX_BOT_HOPS,
  type BotPulse,
  type Conversation,
  type Item,
  type Push,
} from "@cadrega/contracts";
import {
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** A stand-in for the MCP server: the token is the conversation id, calls go straight to the engine. */
function fakeBotsMcp() {
  let runner: BotsToolRunner | undefined;
  const revoked: string[] = [];
  const issued: { conversationId: string; kind?: string }[] = [];
  return {
    revoked,
    issued,
    call: ((owner, name, args) => runner!(owner, name, args)) as BotsToolRunner,
    mcp: {
      issue: (owner: { conversationId: string; kind?: "bot" | "chat" }) => {
        issued.push(owner);
        return {
          access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId },
          revoke: () => void revoked.push(owner.conversationId),
        };
      },
      bind: (run: BotsToolRunner) => void (runner = run),
    },
  };
}
type Fake = ReturnType<typeof fakeBotsMcp>;

async function setup(
  adapter: (c: ProviderContext, bots: Fake) => Promise<void>,
  settings: { chatMessages: boolean; botColor: boolean } = { chatMessages: false, botColor: true },
) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-bot-messages-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions"].map(
      (method) => [method, async (...args: any[]) => (db as any)[method](...args)],
    ),
  ) as AsyncPersistence;
  const bots = fakeBotsMcp();
  const options = {
    botsRoot: join(root, "bots"),
    defaultCwd: root,
    botsMcp: bots.mcp,
    botsSettings: {
      get: async () => settings,
      save: async (value: { chatMessages: boolean; botColor: boolean }) => void Object.assign(settings, value),
    },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  };
  const run: Adapter = (c) => adapter(c, bots);
  const engine = new Engine(storage, { codex: run, claude: run }, options);
  await engine.init();
  const pushes: Push[] = [];
  engine.listeners.add((push) => void pushes.push(push));
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, engine, db, storage, options, bots, pushes, run };
}
const create = (e: Engine, name: string) =>
  e.request({
    method: "bot.create",
    profile: { name },
    selection: { provider: "codex" },
  }) as Promise<Conversation>;
/** Every turn has ended, the ones that Bot messages started included. */
async function settle(e: Engine) {
  for (let i = 0; i < 50; i++) {
    const runs = [...e.runs.values()];
    if (!runs.length) break;
    await Promise.all(runs.map((r) => r.done));
    await e.flush();
  }
  await e.flush();
}
const page = async (e: Engine, id: string) =>
  ((await e.request({ method: "timeline.page", conversationId: id })) as { items: Item[] }).items;
const say = (c: ProviderContext, key: string, text: string) => {
  const e = new TurnEmitter(c);
  e.start(key, "assistant", "Answer", text);
  e.complete(key);
};

it("delivers a Bot's message as the recipient's next turn, with a notice on both sides", async () => {
  const seen: ProviderContext[] = [];
  const { engine } = await setup(async (c, bots) => {
    seen.push(c);
    if (c.text === "Saluta Bot2") {
      say(c, "say", "Saluto Bot2.");
      const result = (await bots.call({ conversationId: c.conversationId }, "bots_send", {
        to: ["bot2"],
        text: "Ciao Bot2, ti saluta Bot1!",
      })) as { sent: { name: string; delivery: string }[] };
      expect(result.sent).toEqual([expect.objectContaining({ name: "Bot2", delivery: "started" })]);
      say(c, "after", "Messaggio partito.");
    } else say(c, "reply", "Bot1 mi ha salutato.");
  });
  const one = await create(engine, "Bot1"),
    two = await create(engine, "Bot2");
  await engine.request({ method: "run.start", conversationId: one.id, text: "Saluta Bot2" });
  await settle(engine);

  // The sender got the tools and was told how to use them.
  expect(seen[0]!.bots).toEqual({ url: "http://127.0.0.1:1/mcp", token: one.id });
  expect(seen[0]!.instruction).toContain("cadrega_bots");
  // The recipient's turn opens on the framed message.
  const received = seen.find((c) => c.conversationId === two.id)!;
  expect(received.text).toContain("[Messaggio dal Bot «Bot1»");
  expect(received.text).toContain("Ciao Bot2, ti saluta Bot1!");

  const sent = (await page(engine, one.id)).filter((i) => i.botMessage);
  expect(sent).toEqual([
    expect.objectContaining({
      kind: "notice",
      botMessage: { direction: "out", peers: [two.id], text: "Ciao Bot2, ti saluta Bot1!", hop: 1 },
    }),
  ]);
  const inbound = (await page(engine, two.id)).filter((i) => i.botMessage);
  expect(inbound).toEqual([
    expect.objectContaining({
      kind: "user",
      title: "Bot1",
      text: "Ciao Bot2, ti saluta Bot1!",
      botMessage: { direction: "in", peers: [one.id], text: "Ciao Bot2, ti saluta Bot1!", hop: 1 },
    }),
  ]);
  // Both survive as stored pages, with the time they began.
  expect(typeof inbound[0]!.createdAt).toBe("number");
  // The sender's order in the list moved with what it said, the recipient's with its answer.
  expect(engine.conversations.get(one.id)!.preview?.text).toBe("Messaggio partito.");
  expect(engine.conversations.get(two.id)!.preview?.text).toBe("Bot1 mi ha salutato.");
});

it("queues a message for a busy Bot and starts its next turn when the current one ends", async () => {
  let release!: () => void;
  const busy = new Promise<void>((r) => (release = r));
  const texts: string[] = [];
  const { engine } = await setup(async (c, bots) => {
    texts.push(`${c.conversationId}:${c.text}`);
    if (c.text === "lavora") {
      await busy;
      say(c, "done", "Fatto.");
    } else if (c.text === "scrivi") {
      const result = (await bots.call({ conversationId: c.conversationId }, "bots_send", {
        to: ["Bot2"],
        text: "Quando hai finito, rispondimi.",
      })) as { sent: { delivery: string }[] };
      expect(result.sent[0]!.delivery).toBe("queued");
    } else say(c, "ok", "Ricevuto.");
  });
  const one = await create(engine, "Bot1"),
    two = await create(engine, "Bot2");
  await engine.request({ method: "run.start", conversationId: two.id, text: "lavora" });
  await engine.request({ method: "run.start", conversationId: one.id, text: "scrivi" });
  await engine.runs.get(one.id)?.done;
  await engine.flush();
  expect(engine.conversations.get(two.id)!.inbox).toHaveLength(1);
  release();
  await settle(engine);
  expect(engine.conversations.get(two.id)!.inbox).toBeUndefined();
  expect(texts.filter((t) => t.startsWith(two.id))).toEqual([
    `${two.id}:lavora`,
    expect.stringContaining("Quando hai finito, rispondimi."),
  ]);
});

it("stops a chain of Bot messages after the hop limit and says why", async () => {
  const names: Record<string, string> = {};
  const { engine } = await setup(async (c, bots) => {
    // Every Bot answers every message: without a limit this never ends.
    const other = names[c.conversationId] === "ping" ? "pong" : "ping";
    try {
      await bots.call({ conversationId: c.conversationId }, "bots_send", {
        to: [other],
        text: `Ping da ${c.conversationId}`,
      });
    } catch (error) {
      say(c, "stop", String(error));
    }
  });
  const ping = await create(engine, "ping"),
    pong = await create(engine, "pong");
  names[ping.id] = "ping";
  names[pong.id] = "pong";
  await engine.request({ method: "run.start", conversationId: ping.id, text: "via" });
  await settle(engine);
  const hops = [...(await page(engine, ping.id)), ...(await page(engine, pong.id))]
    .filter((i) => i.botMessage?.direction === "out")
    .map((i) => i.botMessage!.hop)
    .sort((a, b) => a - b);
  expect(hops).toEqual(Array.from({ length: MAX_BOT_HOPS }, (_, i) => i + 1));
  const stops = [...(await page(engine, ping.id)), ...(await page(engine, pong.id))].filter(
    (i) => i.kind === "assistant" && i.text.includes(String(MAX_BOT_HOPS)),
  );
  expect(stops).toHaveLength(1);
});

it("resolves recipients by id or unambiguous name, and never lets a Bot message itself", async () => {
  const outcomes: string[] = [];
  const { engine } = await setup(async (c, bots) => {
    for (const to of [["Nessuno"], ["Gemello"], [c.conversationId]])
      await bots
        .call({ conversationId: c.conversationId }, "bots_send", { to, text: "x" })
        .then(() => outcomes.push("sent"))
        .catch((e: Error) => outcomes.push(e.message));
    const list = (await bots.call({ conversationId: c.conversationId }, "bots_list", {})) as {
      you: { name: string };
      bots: { name: string }[];
    };
    outcomes.push(`${list.you.name}:${list.bots.map((b) => b.name).sort().join(",")}`);
  });
  const me = await create(engine, "Io");
  await create(engine, "Gemello");
  await create(engine, "Gemello");
  await engine.request({ method: "run.start", conversationId: me.id, text: "prova" });
  await settle(engine);
  expect(outcomes[0]).toMatch(/Nessun Bot “Nessuno”/);
  expect(outcomes[1]).toMatch(/Più Bot si chiamano “Gemello”/);
  expect(outcomes[2]).toMatch(/Nessun Bot/);
  expect(outcomes[3]).toBe("Io:Gemello,Gemello");
});

it("marks a Bot read only when something new was said, and pulses what it is doing", async () => {
  const { engine, pushes } = await setup(async (c, bots) => {
    const e = new TurnEmitter(c);
    e.start("think", "reasoning", "Reasoning", "");
    e.complete("think");
    e.start("write", "assistant", "Answer", "Ecco.");
    e.complete("write");
    if (c.text === "manda")
      await bots.call({ conversationId: c.conversationId }, "bots_send", { to: ["B"], text: "ciao" });
  });
  const a = await create(engine, "A");
  await create(engine, "B");
  await engine.request({ method: "run.start", conversationId: a.id, text: "manda" });
  await settle(engine);
  const pulses = pushes
    .filter((p): p is Extract<Push, { type: "bot.pulse" }> => p.type === "bot.pulse" && p.conversationId === a.id)
    .map((p) => p.pulse as BotPulse);
  expect(pulses.map((p) => p.event?.type ?? p.doing)).toEqual([
    "started",
    "reasoning",
    "idle",
    "writing",
    "idle",
    "sent",
    "ended",
  ]);
  const shown = engine.conversations.get(a.id)!.outcome!;
  const first = (await engine.request({ method: "conversation.read", conversationId: a.id, through: shown })) as { outcome: number; seen: number };
  const again = (await engine.request({ method: "conversation.read", conversationId: a.id, through: shown })) as { outcome: number; seen: number };
  expect(again).toEqual(first);
  expect(first.seen).toBe(first.outcome);
});

it("keeps the Bots token with a kept session and revokes it with the session", async () => {
  const { engine, bots } = await setup(async (c) => say(c, "a", "ok"));
  const a = await create(engine, "A");
  await engine.request({ method: "run.start", conversationId: a.id, text: "uno" });
  await settle(engine);
  expect(bots.revoked).toEqual([a.id]);
});

it("serves the tools over MCP to the conversation that owns the token, and nobody else", async () => {
  const server = await serveBotsMcp();
  cleanup.push(() => server.close());
  const calls: string[] = [];
  server.bind(async (owner, name, args) => {
    calls.push(`${owner.conversationId}:${name}:${JSON.stringify(args)}`);
    return { ok: true };
  });
  const { access, revoke } = server.issue({ conversationId: "owner-1" });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(access.url), {
      requestInit: { headers: { Authorization: `Bearer ${access.token}` } },
    }),
  );
  const tools = await client.listTools();
  expect(tools.tools.map((t) => t.name).sort()).toEqual([
    "bot_call_person",
    "bots_group_create",
    "bots_group_send",
    "bots_list",
    "bots_send",
    "chat_messages",
    "chat_react",
    "chat_reply_to",
  ]);
  expect(tools.tools.every((t) => t.inputSchema.type === "object" && !("anyOf" in t.inputSchema))).toBe(true);
  await client.callTool({ name: "bots_send", arguments: { to: ["Bot2"], text: "  ciao  " } });
  const invalid = await client.callTool({ name: "bots_send", arguments: { to: [], text: "x" } });
  expect(invalid.isError).toBe(true);
  expect(calls).toEqual([`owner-1:bots_send:{"to":["Bot2"],"text":"ciao"}`]);
  await client.close();
  revoke();
  const denied = await fetch(access.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  expect(denied.status).toBe(403);
});

it("bot_call_person can ring only for the calling Bot with explicit consent", async () => {
  const calls: unknown[] = [];
  const { engine } = await setup(async (c,bots) => {
    calls.push(await bots.call({conversationId:c.conversationId},"bot_call_person",{reason:"Promemoria"}).catch((e:Error)=>e.message));
    say(c,"answer","Fatto");
  });
  const {id:conversationId} = await create(engine,"Ada");
  for (const allowIncomingCalls of [false,true]) {
    await engine.request({method:"bot.update",conversationId,patch:{voice:{allowIncomingCalls}}});
    await engine.request({method:"run.start",conversationId,text:"Chiamami"});
    await settle(engine);
  }
  expect(calls[0]).toMatch(/disattivate/);
  expect(calls[1]).toMatchObject({status:"ringing"});
  await engine.request({method:"voice.call.decline",callId:(calls[1] as {callId:string}).callId});
});

it("opens a group chat, shows every post by its author, and lets members answer there", async () => {
  const seen: ProviderContext[] = [];
  const ids: Record<string, string> = {};
  const { engine } = await setup(async (c, bots) => {
    seen.push(c);
    if (c.text === "apri il gruppo") {
      const result = (await bots.call({ conversationId: c.conversationId }, "bots_group_create", {
        members: ["B", "C"],
        title: "Tre amici",
        text: "Ciao a tutti!",
      })) as { group: { id: string; members: string[] }; sent: { delivery: string }[] };
      ids.group = result.group.id;
      expect(result.group.members).toEqual(["A", "B", "C"]);
      expect(result.sent.map((s) => s.delivery)).toEqual(["started", "started"]);
    } else if (c.conversationId === ids.B && c.text.includes("nel gruppo «Tre amici»")) {
      await bots.call({ conversationId: c.conversationId }, "bots_group_send", { group: "Tre amici", text: "Ciao A!" });
    }
  });
  const a = await create(engine, "A"),
    b = await create(engine, "B");
  await create(engine, "C");
  ids.B = b.id;
  await engine.request({ method: "run.start", conversationId: a.id, text: "apri il gruppo" });
  await settle(engine);
  const group = engine.conversations.get(ids.group!)!;
  // Members are told where the message was written and how to answer there.
  expect(seen.find((c) => c.conversationId === b.id)!.text).toContain(`bots_group_send con group "${group.id}"`);
  expect(group.group).toMatchObject({ createdBy: a.id, members: [a.id, b.id, expect.any(String)] });
  const posts = await page(engine, group.id);
  expect(posts.map((p) => [p.kind, p.title, p.text])).toEqual([
    ["assistant", "A", "Ciao a tutti!"],
    ["assistant", "B", "Ciao A!"],
  ]);
  expect(posts[1]!.botMessage).toMatchObject({ direction: "in", peers: [b.id], author: b.id, group: group.id });
  // In A's own chat: what it wrote in the group, and B's answer.
  const inA = (await page(engine, a.id)).filter((i) => i.botMessage);
  expect(inA.map((i) => [i.botMessage!.direction, i.botMessage!.peers[0], i.botMessage!.author ?? null])).toEqual([
    ["out", group.id, null],
    ["in", group.id, b.id],
  ]);
  expect(group.preview).toMatchObject({ text: "Ciao A!", author: b.id });
});

it("caps what Bots write in a group until the person writes there again", async () => {
  let group = "";
  const refused: string[] = [];
  const { engine } = await setup(async (c, bots) => {
    if (c.text === "apri") {
      group = ((await bots.call({ conversationId: c.conversationId }, "bots_group_create", {
        members: ["B"],
        title: "Coppia",
        text: "Ciao!",
      })) as { group: { id: string } }).group.id;
      return;
    }
    // Both members answer everything: the budget is what stops them.
    await bots
      .call({ conversationId: c.conversationId }, "bots_group_send", { group: "Coppia", text: "Di nuovo ciao" })
      .catch((e: Error) => refused.push(e.message));
  });
  const a = await create(engine, "A");
  await create(engine, "B");
  await engine.request({ method: "run.start", conversationId: a.id, text: "apri" });
  await settle(engine);
  const posts = await page(engine, group);
  expect(posts).toHaveLength(4);
  expect(refused[0]).toMatch(/aspetta che scriva lei/);
  // The person writes in the group: every member reads it, and the budget starts again.
  const turnsBefore = refused.length;
  await engine.request({ method: "run.start", conversationId: group, text: "Tutto bene?" });
  await settle(engine);
  const after = await page(engine, group);
  expect(after[4]).toMatchObject({ kind: "user", text: "Tutto bene?" });
  expect(after.length).toBeGreaterThan(5);
  expect(refused.length).toBeGreaterThan(turnsBefore);
  expect(engine.conversations.get(group)!.readAt).toBeGreaterThan(0);
});

it("keeps ordinary chats away from the Bots unless the person allows it", async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c) => void seen.push(c));
  await create(engine, "Ricerca");
  const chat = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root })) as Conversation;
  await engine.request({ method: "run.start", conversationId: chat.id, text: "ciao" });
  await settle(engine);
  expect(seen[0]!.bots).toBeUndefined();
  expect(seen[0]!.instruction).not.toContain("cadrega_bots");
  expect(await engine.request({ method: "bots.settings.get" })).toEqual({ chatMessages: false, botColor: true });
});

it("lets a chat message a Bot mid-run, and the Bot's answer join that run", async () => {
  const steered: string[] = [];
  const ids: Record<string, string> = {};
  let answered!: () => void;
  const answer = new Promise<void>((r) => (answered = r));
  const outcomes: string[] = [];
  const { engine, root, bots } = await setup(
    async (c, fake) => {
      if (c.conversationId === ids.chat) {
        // The person's run: it asks the Bot and keeps working until the answer arrives.
        const unregister = c.registerSteer!(async (input) => {
          steered.push(input.text);
          answered();
          return { delivery: "input_channel" };
        });
        expect(c.instruction).toContain("You can message the person's Bots");
        await fake.call({ conversationId: c.conversationId }, "bots_group_create", { members: ["Ricerca"], title: "x", text: "y" })
          .catch((e: Error) => outcomes.push(e.message));
        await fake.call({ conversationId: c.conversationId }, "bots_send", { to: ["Ricerca"], text: "Mi trovi la data di uscita?" });
        await answer;
        unregister();
        return;
      }
      if (c.conversationId === ids.bot && c.text.includes("[Messaggio dalla chat «")) {
        // The Bot may answer the chat that wrote to it, and only that one.
        await fake.call({ conversationId: c.conversationId }, "bots_send", { to: [ids.other!], text: "no" })
          .catch((e: Error) => outcomes.push(e.message));
        const list = (await fake.call({ conversationId: c.conversationId }, "bots_list", {})) as { chats: { id: string }[] };
        outcomes.push(`chats:${list.chats.map((x) => x.id === ids.chat).join(",")}`);
        const result = (await fake.call({ conversationId: c.conversationId }, "bots_send", { to: [ids.chat!], text: "Esce il 3 ottobre." })) as { sent: { delivery: string }[] };
        outcomes.push(result.sent[0]!.delivery);
      }
    },
    { chatMessages: true, botColor: true },
  );
  const bot = await create(engine, "Ricerca");
  const chat = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root })) as Conversation;
  const other = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root })) as Conversation;
  Object.assign(ids, { bot: bot.id, chat: chat.id, other: other.id });
  await engine.request({ method: "run.start", conversationId: chat.id, text: "chiedi al Bot Ricerca" });
  await settle(engine);
  expect(bots.issued.find((o) => o.conversationId === chat.id)?.kind).toBe("chat");
  expect(outcomes[0]).toMatch(/solo elencare i Bot e scrivergli/);
  expect(outcomes[1]).toMatch(/Nessun Bot/);
  expect(outcomes.slice(2)).toEqual(["chats:true", "steered"]);
  expect(steered).toEqual([expect.stringContaining("Esce il 3 ottobre.")]);
  expect(engine.conversations.get(bot.id)!.contacts).toEqual([chat.id]);
  const inChat = (await page(engine, chat.id)).filter((i) => i.botMessage);
  expect(inChat.map((i) => [i.kind, i.botMessage!.direction, i.status])).toEqual([
    ["notice", "out", "completed"],
    ["user", "in", "completed"],
  ]);
});

it("keeps the person's reactions on a message and tells the Bot at its next turn", async () => {
  const seen: ProviderContext[] = [];
  const { engine } = await setup(async (c) => {
    seen.push(c);
    say(c, `answer-${seen.length}`, seen.length === 1 ? "Eccomi, tutto bene." : "Grazie!");
  });
  const bot = await create(engine, "Bot1");
  await engine.request({ method: "run.start", conversationId: bot.id, text: "ciao" });
  await settle(engine);
  const answer = (await page(engine, bot.id)).find((i) => i.kind === "assistant")!;
  for (const emoji of ["❤️", "👍", "😂"])
    await engine.request({ method: "item.react", conversationId: bot.id, itemId: answer.id, emoji, on: true });
  await engine.request({ method: "item.react", conversationId: bot.id, itemId: answer.id, emoji: "😂", on: false });
  // The same emoji twice is still one reaction.
  await engine.request({ method: "item.react", conversationId: bot.id, itemId: answer.id, emoji: "👍", on: true });
  const reacted = (await page(engine, bot.id)).find((i) => i.id === answer.id)!;
  expect(reacted.reactions?.map((r) => [r.emoji, r.by])).toEqual([
    ["❤️", "person"],
    ["👍", "person"],
  ]);

  await engine.request({ method: "run.start", conversationId: bot.id, text: "e ora?" });
  await settle(engine);
  expect(seen[1]!.text).toBe(
    "[Nel frattempo la persona ha reagito ai tuoi messaggi: ❤️ a «Eccomi, tutto bene.»; 👍 a «Eccomi, tutto bene.»]\ne ora?",
  );
  // What the person reads is their own words only.
  expect((await page(engine, bot.id)).filter((i) => i.kind === "user").at(-1)!.text).toBe("e ora?");
});

it("answers a precise message: the person's quote, and the Bot's through chat_reply_to", async () => {
  const seen: ProviderContext[] = [];
  const { engine } = await setup(async (c, bots) => {
    seen.push(c);
    if (seen.length === 1) return say(c, "first", "Ok, stress test: saluto Bot2 e Bot3.");
    if (seen.length === 2) {
      // The Bot reacts to the person's latest message and answers an older one.
      await bots.call({ conversationId: c.conversationId }, "chat_react", { emoji: "😄", remove: false });
      await bots.call({ conversationId: c.conversationId }, "chat_reply_to", { message: "Mettimi like" });
      return say(c, "reply", "Sì, rispondo proprio a quello.");
    }
  });
  const bot = await create(engine, "Bot1");
  await engine.request({ method: "run.start", conversationId: bot.id, text: "Mettimi like e salutami" });
  await settle(engine);
  const own = (await page(engine, bot.id)).find((i) => i.kind === "assistant")!;
  await engine.request({ method: "run.start", conversationId: bot.id, text: "grande il bro", replyTo: own.id });
  await settle(engine);

  const items = await page(engine, bot.id);
  const mine = items.filter((i) => i.kind === "user");
  expect(mine[1]).toMatchObject({
    text: "grande il bro",
    replyTo: { itemId: own.id, text: "Ok, stress test: saluto Bot2 e Bot3.", author: bot.id },
    reactions: [expect.objectContaining({ emoji: "😄", by: bot.id })],
  });
  expect(seen[1]!.text).toBe("[La persona risponde a questo messaggio tuo: «Ok, stress test: saluto Bot2 e Bot3.»]\ngrande il bro");
  const answer = items.filter((i) => i.kind === "assistant").at(-1)!;
  expect(answer.replyTo).toEqual({ itemId: mine[0]!.id, text: "Mettimi like e salutami", author: "person" });
  // An unknown message says which ones exist.
  await expect(
    engine.request({ method: "run.start", conversationId: bot.id, text: "x", replyTo: "00000000-0000-4000-8000-000000000000" }),
  ).rejects.toThrow("non è più in questa chat");
});

it("answers a precise message in a group, and its members read what it answers", async () => {
  const seen: ProviderContext[] = [];
  let group = "";
  const { engine } = await setup(async (c, bots) => {
    seen.push(c);
    if (c.text === "apri") {
      const created = (await bots.call({ conversationId: c.conversationId }, "bots_group_create", {
        members: ["Bot2"],
        title: "Coppia",
        text: "Primo messaggio del gruppo",
      })) as { group: { id: string } };
      group = created.group.id;
      return say(c, "open", "Aperto.");
    }
    if (c.text.includes("Primo messaggio del gruppo") && !c.text.includes("Risponde al")) {
      await bots.call({ conversationId: c.conversationId }, "bots_group_send", {
        group: "Coppia",
        text: "Rispondo al primo",
        reply_to: "primo messaggio",
      });
      return say(c, "posted", "Fatto.");
    }
    say(c, `note-${seen.length}`, "Letto.");
  });
  const one = await create(engine, "Bot1"),
    two = await create(engine, "Bot2");
  await engine.request({ method: "run.start", conversationId: one.id, text: "apri" });
  await settle(engine);
  const posts = (await page(engine, group)).filter((i) => i.kind === "assistant");
  expect(posts.map((p) => p.text)).toEqual(["Primo messaggio del gruppo", "Rispondo al primo"]);
  expect(posts[1]!.replyTo).toEqual({ itemId: posts[0]!.id, text: "Primo messaggio del gruppo", author: one.id });
  const read = seen.filter((c) => c.conversationId === one.id).at(-1)!;
  expect(read.text).toContain(`Risponde al messaggio di Bot1 «Primo messaggio del gruppo» (id ${posts[0]!.id}).]`);
  expect(two.id).toBeTruthy();
});

it("changes only the profile fields an update names", async () => {
  const { engine } = await setup(async (c) => say(c, "a", "ok"));
  const bot = (await engine.request({
    method: "bot.create",
    profile: { name: "Tutti i Bot", shape: "capsule", color: "magenta" },
    selection: { provider: "codex" },
  })) as Conversation;
  const updated = (await engine.request({
    method: "bot.update",
    conversationId: bot.id,
    patch: { description: "Salutarsi" },
  })) as Conversation;
  expect(updated.bot).toMatchObject({ name: "Tutti i Bot", shape: "capsule", color: "magenta", description: "Salutarsi" });
  expect(updated.title).toBe("Tutti i Bot");
});

it("adds and removes a group's members from its panel, and names an unnamed group after them", async () => {
  let group = "";
  const { engine } = await setup(async (c, bots) => {
    if (c.text === "apri")
      group = ((await bots.call({ conversationId: c.conversationId }, "bots_group_create", {
        members: ["B"],
        title: "Coppia",
        text: "Ciao!",
      })) as { group: { id: string } }).group.id;
  });
  const a = await create(engine, "A"),
    b = await create(engine, "B"),
    c = await create(engine, "C");
  await engine.request({ method: "run.start", conversationId: a.id, text: "apri" });
  await settle(engine);
  const added = (await engine.request({ method: "bot.group.members", conversationId: group, add: [c.id], remove: [] })) as Conversation;
  expect(added.group!.members).toEqual([a.id, b.id, c.id]);
  const removed = (await engine.request({ method: "bot.group.members", conversationId: group, add: [], remove: [b.id] })) as Conversation;
  expect(removed.group!.members).toEqual([a.id, c.id]);
  expect(removed.group!.budget).toBeLessThanOrEqual(4);
  await engine.request({ method: "bot.update", conversationId: group, patch: { name: "" } });
  const renamed = (await engine.request({ method: "bot.group.members", conversationId: group, add: [b.id], remove: [] })) as Conversation;
  expect(renamed.title).toBe("A, C, B");
  // Only live Bots join; a group never empties.
  await expect(engine.request({ method: "bot.group.members", conversationId: group, add: [group], remove: [] })).rejects.toThrow(/Only Bots/);
  await expect(
    engine.request({ method: "bot.group.members", conversationId: group, add: [], remove: [a.id, b.id, c.id] }),
  ).rejects.toThrow(/at least one/);
  await expect(engine.request({ method: "bot.group.members", conversationId: a.id, add: [], remove: [] })).rejects.toThrow(/not a group/);
});

it("marks a Bot unread again from its menu, and read when it is opened", async () => {
  const { engine } = await setup(async (c) => say(c, "a", "Fatto."));
  const a = await create(engine, "A");
  await engine.request({ method: "run.start", conversationId: a.id, text: "vai" });
  await settle(engine);
  // A Bot's words and the turn's end: outcomes the person had not seen.
  expect(engine.conversations.get(a.id)!.outcome!).toBeGreaterThan(engine.conversations.get(a.id)!.seen!);
  await engine.request({ method: "conversation.read", conversationId: a.id, through: engine.conversations.get(a.id)!.outcome! });
  const read = engine.conversations.get(a.id)!;
  expect(read.seen).toBe(read.outcome);
  expect(read.readAt!).toBeGreaterThanOrEqual(read.preview!.at);
  await engine.request({ method: "conversation.read", conversationId: a.id, unread: true });
  const unread = engine.conversations.get(a.id)!;
  expect(unread.seen).toBe(unread.outcome! - 1);
  expect(unread.readAt!).toBeLessThan(unread.preview!.at);
  await engine.request({ method: "conversation.read", conversationId: a.id, through: unread.outcome! });
  expect(engine.conversations.get(a.id)!.readAt!).toBeGreaterThanOrEqual(unread.preview!.at);
});

it("bounds a 20,000-character Bot message in its rows' cards, whole for the Bot and its provider", async () => {
  // As long as bots_send allows (bots-mcp.ts).
  const long = `${`Inizio. ${"parola ".repeat(2_856)}`.slice(0, 19_995)}fine.`;
  expect(long.length).toBe(20_000);
  const seen: ProviderContext[] = [];
  const { engine } = await setup(async (c, bots) => {
    seen.push(c);
    if (c.text === "Scrivi a Bot2") {
      await bots.call({ conversationId: c.conversationId }, "bots_send", { to: ["bot2"], text: long });
      say(c, "after", "Mandato.");
    } else say(c, "reply", "Letto.");
  });
  const one = await create(engine, "Bot1"),
    two = await create(engine, "Bot2");
  await engine.request({ method: "run.start", conversationId: one.id, text: "Scrivi a Bot2" });
  await settle(engine);
  // What the recipient's provider read: the whole message.
  expect(seen.find((c) => c.conversationId === two.id)!.text).toContain(long);
  const sent = (await page(engine, one.id)).find((i) => i.botMessage)!;
  const got = (await page(engine, two.id)).find((i) => i.botMessage)!;
  for (const row of [sent, got]) {
    // The card's copy is bounded, and says it was cut; the row's own text, which the Bot's views draw, is whole.
    expect(row.botMessage!.cut).toBe(true);
    expect(row.botMessage!.text).toBe(long.slice(0, 12_000));
    expect(row.text).toBe(long);
  }
});

it("a Bot receives a legal message of 11,000 CJK characters and its row takes a reaction (reviewer)", async () => {
  const full = "字".repeat(11_000);
  const { engine, db } = await setup(async (c, bots) => {
    if (c.text === "dispatch") await bots.call({ conversationId: c.conversationId }, "bots_send", { to: ["Second"], text: full });
    else say(c, "reply", "got it");
  });
  const a = await create(engine, "First"),
    b = await create(engine, "Second");
  await engine.request({ method: "run.start", conversationId: a.id, text: "dispatch" });
  await settle(engine);
  const row = (await page(engine, b.id)).find((i) => i.botMessage?.direction === "in")!;
  // The card's copy within its bound; the row's own text whole.
  expect(Buffer.byteLength(JSON.stringify(row.botMessage!.text))).toBeLessThanOrEqual(16_000);
  expect(row.length).toBe(11_000);
  expect(() => db.append([{ type: "item.update", conversationId: b.id, itemId: row.id, patch: { reactions: [{ emoji: "✅", by: "person", at: Date.now() }] } }] as never)).not.toThrow();
});
