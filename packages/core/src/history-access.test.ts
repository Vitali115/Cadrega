import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation, HistorySearchHit, HistorySettings, QueuedMessage } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function setup(historySearch?: { search(request: any): Promise<HistorySearchHit[]>; meaningReady: boolean; engineInUse?: string; log?: { add(event: any): void } }) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-history-")), db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({}, {
    get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args),
  }) as AsyncPersistence;
  const said: { text: string; instruction: string }[] = [];
  let hold: Promise<void> | undefined;
  const steered: string[] = [];
  const adapter: Adapter = async (c) => {
    said.push({ text: c.text, instruction: c.instruction ?? "" });
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.conversationId}`);
    emitter.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
    emitter.start("answer", "assistant", "Answer", "answer about " + (c.text.split("\n")[0] || "chats"));
    emitter.complete("answer");
    const unregister = c.registerSteer?.(async (input) => {
      steered.push(input.text);
      return { delivery: "provider" };
    });
    await hold;
    unregister?.();
  };
  let settings: HistorySettings | null = null;
  const engine = new Engine(storage, { codex: adapter }, {
    defaultCwd: root, maxRuns: 3, botsRoot: join(root, "bots"),
    history: () => ({ instruction: "HISTORY", env: {}, revoke() {} }),
    historySettings: { get: async () => settings, save: async (value) => void (settings = value) },
    ...(historySearch
      ? { historySearch: { ...historySearch, configure() {}, start() {}, changed() {}, cancelInstall() {}, status: async () => ({}) as any, forget: async () => {}, rebuild: async () => {} } as any }
      : {}),
  });
  cleanup.push(async () => { await engine.close(); db.close(); await rm(root, { recursive: true, force: true }); });
  await engine.init();
  const chat = async () => (await engine.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  const run = async (cid: string, text: string, chats?: string[]) => {
    const started = (await engine.request({ method: "run.start", conversationId: cid, text, chats })) as { runId: string; turnId: string };
    await engine.runs.get(cid)?.done;
    await engine.flush();
    return started;
  };
  /** While a turn runs, reads as the /history route does for its provider session. */
  const during = async (cid: string, text: string, chats: string[] | undefined, check: (read: (command: Record<string, unknown>) => Promise<unknown>) => Promise<void>) => {
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    await engine.request({ method: "run.start", conversationId: cid, text, chats });
    for (let i = 0; i < 200 && !engine.runs.get(cid)?.nativeId; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    const run = engine.runs.get(cid)!;
    expect(run.nativeId).toBeTruthy();
    try {
      await check((command) => engine.request({ method: "history", conversationId: cid, action: "show", ...command }, run.id));
    } finally {
      hold = undefined;
      release();
      await run.done;
      await engine.flush();
    }
  };
  return { engine, db, chat, run, during, said, steered, setHold: (value?: Promise<void>) => { hold = value; } };
}

it("reads other chats by default, and only its own and attached ones when the person turns that off", async () => {
  const s = await setup();
  const [reader, other, attached] = [await s.chat(), await s.chat(), await s.chat()];
  await s.run(other.id, "budget of the other chat");
  await s.run(attached.id, "budget of the attached chat");
  // As the app's own views do: no session, no limit.
  const view = (command: Record<string, unknown>) => s.engine.request({ method: "history", conversationId: reader.id, action: "show", ...command });
  expect(await s.engine.request({ method: "history.settings.get" })).toEqual({ enabled: true, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } });
  await s.during(reader.id, "leggi", undefined, async (read) => {
    expect(s.said.at(-1)!.instruction).toContain("reads the person's other chats");
    expect(await read({ chat: other.id })).toMatchObject([{ kind: "assistant" }, { kind: "user" }]);
    // Two chats, the words of each: asked and answered.
    expect(await read({ action: "search", query: "budget", all: true })).toHaveLength(4);
    expect(((await read({ action: "chats" })) as { id: string }[]).map((c) => c.id).sort()).toEqual([reader.id, other.id, attached.id].sort());
    expect(await read({ action: "turns", chat: other.id })).toMatchObject([{ ask: "budget of the other chat" }]);
  });
  await s.engine.request({ method: "history.settings.save", settings: { acrossChats: false } });
  await s.during(reader.id, "ancora", undefined, async (read) => {
    expect(s.said.at(-1)!.instruction).toContain("any chat the person attaches");
    await expect(read({ chat: other.id })).rejects.toThrow(/turned off/);
    await expect(read({ action: "turns", chat: other.id })).rejects.toThrow(/turned off/);
    expect(await read({ action: "search", query: "budget", all: true })).toEqual([]);
    expect(((await read({ action: "chats" })) as { id: string }[]).map((c) => c.id)).toEqual([reader.id]);
    // Its own chat is always there, and the app's views keep reading what they show.
    expect((await read({})) as unknown[]).not.toHaveLength(0);
    expect(await view({ chat: other.id })).toHaveLength(2);
    await expect(read({ chat: "missing" })).rejects.toThrow(/Unknown chat/);
  });
  // An attached chat opens, this one alone, even with the setting off.
  await s.during(reader.id, "leggi questa", [attached.id], async (read) => {
    expect(await read({ chat: attached.id })).toHaveLength(2);
    await expect(read({ chat: other.id })).rejects.toThrow(/turned off/);
    expect(((await read({ action: "chats" })) as { id: string }[]).map((c) => c.id).sort()).toEqual([attached.id, reader.id].sort());
    expect(((await read({ action: "search", query: "budget", all: true })) as { chat: string }[]).map((r) => r.chat)).toEqual([attached.id, attached.id]);
    // The read of another chat is on record, in the chat that read it.
    const session = s.db.session(reader.id, "codex")!;
    expect(s.db.reads(session.bindingId).at(-1)).toMatchObject({ action: "search" });
    expect(JSON.stringify(s.db.reads(session.bindingId))).toContain(attached.id);
  });
  // It stays open in later turns, and a session out of its turn reads nothing.
  await s.during(reader.id, "e poi", undefined, async (read) => {
    expect(await read({ chat: attached.id })).toHaveLength(2);
  });
  await expect(s.engine.request({ method: "history", conversationId: reader.id, action: "show", chat: attached.id }, "expired")).rejects.toThrow(/expired/);
});

it("follows the setting for a Bot until the person chooses for that Bot, either way, one Bot at a time", async () => {
  const s = await setup();
  const other = await s.chat();
  await s.run(other.id, "budget of a chat");
  const bot = async (name: string) =>
    (await s.engine.request({ method: "bot.create", profile: { name }, selection: { provider: "codex", model: "", effort: "", fast: false } })) as Conversation;
  const choose = (id: string, readsChats: boolean) => s.engine.request({ method: "bot.update", conversationId: id, patch: { readsChats } });
  const setting = (acrossChats: boolean) => s.engine.request({ method: "history.settings.save", settings: { acrossChats } });
  const [one, two] = [await bot("Uno"), await bot("Due")];
  const reads = (id: string, text = "leggi", chats?: string[]) => {
    let result = false;
    return s
      .during(id, text, chats, async (read) => {
        await read({ chat: other.id }).then(
          () => void (result = true),
          (error) => expect(String(error)).toMatch(/turned off/),
        );
        // What it is told agrees with what it is allowed; an attached chat opens without changing that.
        if (!chats) expect(s.said.at(-1)!.instruction).toContain(result ? "reads the person's other chats" : "any chat the person attaches");
      })
      .then(() => result);
  };
  // No answer of its own: as the setting says, on by default.
  expect(await reads(one.id)).toBe(true);
  await setting(false);
  expect(await reads(one.id)).toBe(false);
  // Given to this Bot: it reads past the setting, and the other Bot does not.
  await choose(one.id, true);
  expect(await reads(one.id)).toBe(true);
  expect(await reads(two.id)).toBe(false);
  // Taken from this Bot: it stays out with the setting on, and an attached chat still opens.
  await setting(true);
  await choose(one.id, false);
  expect(await reads(one.id)).toBe(false);
  expect(await reads(two.id)).toBe(true);
  expect(await reads(one.id, "questa sì", [other.id])).toBe(true);
  // The rest of the profile stays, and a rebuild keeps the answer.
  expect(s.engine.conversations.get(one.id)!.bot).toMatchObject({ name: "Uno", readsChats: false });
  s.db.rebuild();
  expect(s.db.list().find((c) => c.id === one.id)!.bot!.readsChats).toBe(false);
});

it("masks keys for a provider session, whichever chat it reads, and not for the app's own views", async () => {
  const s = await setup();
  const key = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
  const [reader, other] = [await s.chat(), await s.chat()];
  await s.run(other.id, `la chiave ${key}`);
  await s.during(reader.id, "leggi", undefined, async (read) => {
    expect(JSON.stringify(await read({ chat: other.id }))).not.toContain("abcdefgh");
    expect(JSON.stringify(await read({ chat: other.id }))).toContain("[REDACTED_API_KEY]");
    expect(JSON.stringify(await read({ action: "search", query: "chiave", all: true }))).not.toContain("abcdefgh");
    expect(JSON.stringify(await read({ action: "chats" }))).not.toContain("abcdefgh");
  });
  const { said } = s;
  expect(JSON.stringify(await s.engine.request({ method: "history", conversationId: other.id, action: "show" }))).toContain("abcdefgh");
  // The title of a chat attached to a message is masked in what the model is told.
  await s.run(reader.id, "riassumi", [other.id]);
  expect(said.at(-1)!.text).toContain(`--chat ${other.id}`);
  expect(said.at(-1)!.text).not.toContain("abcdefgh");
  expect(said.at(-1)!.instruction).toContain("[REDACTED]");
  // On until the person turns it off: then the session reads the words as they are.
  await s.engine.request({ method: "history.settings.save", settings: { acrossChats: true, maskSecrets: false } });
  await s.during(reader.id, "ancora", undefined, async (read) => {
    expect(said.at(-1)!.instruction).not.toContain("[REDACTED]");
    expect(JSON.stringify(await read({ chat: other.id }))).toContain("abcdefgh");
  });
  await s.run(reader.id, "e questa", [other.id]);
  expect(said.at(-1)!.text).toContain("abcdefgh");
  // It is checked on every read, so turning it back on holds at once.
  await s.engine.request({ method: "history.settings.save", settings: { acrossChats: true, maskSecrets: true } });
  await s.during(reader.id, "di nuovo", undefined, async (read) => {
    expect(JSON.stringify(await read({ chat: other.id }))).not.toContain("abcdefgh");
  });
});

it("tells the model which chats a message attaches, keeps the transcript to the person's words, and shows them on the message", async () => {
  const s = await setup();
  const [reader, other] = [await s.chat(), await s.chat()];
  await s.run(other.id, "contenuto");
  await s.run(reader.id, "riassumi", [other.id, other.id, reader.id]);
  const note = s.said.at(-1)!.text;
  expect(note.startsWith("riassumi\n\n[The person attached a chat")).toBe(true);
  expect(note).toContain(`--chat ${other.id}`);
  const user = s.db.page(reader.id).items.find((i) => i.kind === "user")!;
  expect(user.text).toBe("riassumi");
  expect(user.chats).toEqual([{ id: other.id, title: "contenuto" }]);
  // A chat attached with no words is a message too, and names a new chat.
  const fresh = await s.chat();
  await s.run(fresh.id, "", [other.id]);
  expect(s.said.at(-1)!.text.startsWith("[The person attached a chat")).toBe(true);
  expect(s.engine.conversations.get(fresh.id)!.title).toBe("contenuto");
  await expect(s.run(fresh.id, "x", ["missing"])).rejects.toThrow(/non esiste più/);
});

it("carries attached chats through the queue, an edit, a later turn and a steer", async () => {
  const s = await setup();
  const [reader, one, two] = [await s.chat(), await s.chat(), await s.chat()];
  await s.run(one.id, "uno");
  await s.run(two.id, "due");
  const selection = { provider: "codex" as const, model: "", effort: "", fast: false };
  const queued = (await s.engine.request({ method: "queue.add", id: crypto.randomUUID(), conversationId: reader.id, text: "", chats: [one.id], selection })) as QueuedMessage;
  expect(queued.chats).toEqual([{ id: one.id, title: "uno" }]);
  const edited = (await s.engine.request({ method: "queue.edit", conversationId: queued.conversationId, id: queued.id, revision: queued.revision, text: "ora", chats: [two.id], selection })) as QueuedMessage;
  expect(edited.chats).toEqual([{ id: two.id, title: "due" }]);
  await s.engine.request({ method: "queue.send", conversationId: edited.conversationId, id: edited.id, revision: edited.revision, mode: "next_turn" });
  await s.engine.runs.get(reader.id)?.done;
  await s.engine.flush();
  expect(s.said.at(-1)!.text).toContain(`--chat ${two.id}`);
  expect(s.db.attachedChats(reader.id)).toEqual([two.id]);
  // While a turn runs, a steer attaches as well.
  let release = () => {};
  s.setHold(new Promise<void>((resolve) => (release = resolve)));
  const running = await s.chat();
  await s.engine.request({ method: "run.start", conversationId: running.id, text: "lavora" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const steer = (await s.engine.request({ method: "queue.add", id: crypto.randomUUID(), conversationId: running.id, text: "guarda", chats: [one.id], selection })) as QueuedMessage;
  await s.engine.request({ method: "queue.send", conversationId: steer.conversationId, id: steer.id, revision: steer.revision, mode: "steer" });
  expect(s.steered.at(-1)).toContain(`--chat ${one.id}`);
  await s.engine.flush();
  expect(s.db.attachedChats(running.id)).toEqual([one.id]);
  release();
  await s.engine.runs.get(running.id)?.done;
});

describe("ranked search, done by a process of its own", () => {
  const withSearch = async (hits: HistorySearchHit[] | ((request: any) => HistorySearchHit[]), meaningReady = true) => {
    const calls: any[] = [];
    const s = await setup({
      search: async (request: any) => {
        calls.push(request);
        return typeof hits === "function" ? hits(request) : hits;
      },
      meaningReady,
    });
    return { ...s, calls };
  };
  it("keeps the plain search when all the words are there, and never asks the process", async () => {
    const s = await withSearch([]);
    const chat = await s.chat();
    await s.run(chat.id, "il contratto di noleggio");
    const rows = (await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto noleggio" })) as any[];
    expect(rows.map((r) => r.by)).toEqual([undefined, undefined]);
    expect(s.calls).toEqual([]);
  });
  it("falls back to the closest when nothing holds all the words, marked partial, by meaning too when it can", async () => {
    let row = "";
    const s = await withSearch((request) => (row ? [{ id: row, chat: request.scope.chains[0][0].id, by: "words" as const }] : []));
    const chat = await s.chat();
    await s.run(chat.id, "il contratto di noleggio");
    row = s.db.page(chat.id).items[0]!.id;
    const rows = (await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto astronave" })) as any[];
    expect(rows).toMatchObject([{ id: row, partial: true, by: "words", excerpt: "il contratto di noleggio" }]);
    expect(s.calls[0]).toMatchObject({ text: "contratto astronave", meaning: true, limit: 18 });
    expect(s.calls[0].scope.chains[0][0].id).toBe(chat.id);
  });
  it("searches by relevance with --any and by meaning with --meaning; off, it says how to turn it on", async () => {
    const s = await withSearch([], false);
    const chat = await s.chat();
    await s.run(chat.id, "il contratto");
    await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto", match: "any" });
    expect(s.calls).toMatchObject([{ meaning: false }]);
    await expect(s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "accordo", meaning: true })).rejects.toThrow(/Settings › Chat history/);
  });
  it("passes the filters to the process, and keeps a turn's search to itself", async () => {
    const s = await withSearch([]);
    const chat = await s.chat();
    await s.run(chat.id, "il contratto");
    await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto", match: "any", dialog: true });
    expect(s.calls.at(-1).scope).toMatchObject({ dialog: true });
    await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto", match: "any", kinds: ["tool"] });
    expect(s.calls.at(-1).scope).toMatchObject({ kinds: ["tool"] });
    const asked = s.calls.length;
    const [turn] = (await s.engine.request({ method: "history", conversationId: chat.id, action: "turns" })) as { id: string }[];
    const rows = (await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto", match: "any", turn: turn!.id })) as unknown[];
    expect(rows.length).toBeGreaterThan(0);
    expect(s.calls).toHaveLength(asked);
  });
  it("reads only what the reader may see: an agent limited to its chat is offered nothing else, and a hit outside it is dropped", async () => {
    const s = await withSearch((request) => request.fake ?? []);
    const [reader, other] = [await s.chat(), await s.chat()];
    await s.run(other.id, "budget riservato");
    const foreign = s.db.page(other.id).items[0]!.id;
    await s.engine.request({ method: "history.settings.save", settings: { acrossChats: false, maskSecrets: true, semantic: { engine: null, paused: false } } });
    await s.during(reader.id, "cerca", undefined, async (read) => {
      await read({ action: "search", query: "budget", match: "any", all: true });
      const scope = s.calls.at(-1).scope;
      expect(scope.chains.flat().map((link: any) => link.id)).toEqual([reader.id]);
    });
    // Even proposed by the search process, a row of another chat does not read under this chat.
    const direct = s.db.history(reader.id, "search", "budget", "", 0, 10, 0, undefined, "", { ranked: [{ id: foreign, chat: reader.id, by: "words" }] });
    expect(direct).toEqual([]);
  });
  it("with History off refuses agents, tells them nothing, and still shows the person their chats", async () => {
    const added: any[] = [];
    const s = await setup({ search: async () => [], meaningReady: true, log: { add: (event: any) => added.push(event) } });
    const chat = await s.chat();
    await s.run(chat.id, "il contratto di noleggio");
    await s.engine.request({ method: "history.settings.save", settings: { enabled: false, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } } });
    await s.during(chat.id, "cerca", undefined, async (read) => {
      await expect(read({ action: "search", query: "contratto" })).rejects.toThrow(/turned Cadrega History off/);
    });
    expect(s.said.at(-1)!.instruction).not.toContain("--meaning");
    expect(s.said.at(-1)!.instruction).not.toContain("history CLI");
    expect(added).toMatchObject([{ type: "refused", chat: chat.id }]);
    expect(await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto" })).not.toEqual([]);
    // An attached chat: the model is told it cannot read it, not how to try.
    const other = await s.chat();
    await s.engine.request({ method: "run.start", conversationId: chat.id, text: "guarda questa", chats: [other.id] });
    await s.engine.runs.get(chat.id)?.done;
    expect(s.said.at(-1)!.text).toContain("turned Cadrega History off");
    expect(s.said.at(-1)!.text).not.toContain("--chat");
  });
  it("logs what an agent searched, masked, how long it took, and where what it opened came", async () => {
    const added: any[] = [];
    let row = "";
    const s = await setup({
      search: async (request: any) => [{ id: row, chat: request.scope.chains[0][0].id, by: "meaning" as const }],
      meaningReady: true,
      engineInUse: "bekko-a8m",
      log: { add: (event: any) => added.push(event) },
    });
    const chat = await s.chat();
    await s.run(chat.id, "il contratto di noleggio");
    row = s.db.page(chat.id).items[0]!.id;
    await s.during(chat.id, "cerca", undefined, async (read) => {
      await read({ action: "search", query: "accordo sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", meaning: true });
      await read({ action: "show", itemId: row });
      // Reading on, or again, is not opening it again.
      await read({ action: "show", itemId: row });
    });
    const search = added.find((event) => event.type === "search");
    expect(search).toMatchObject({ mode: "meaning", engine: "bekko-a8m", hits: 1, chat: chat.id, ms: expect.any(Number) });
    expect(search.query).toContain("[REDACTED");
    expect(search.query).not.toContain("sk-ant");
    expect(added.filter((event) => event.type === "opened")).toMatchObject([{ rank: 1, by: "meaning" }]);
  });
  it("answers with the plain search if the process fails", async () => {
    const s = await setup({ search: async () => { throw new Error("gone"); }, meaningReady: false });
    const chat = await s.chat();
    await s.run(chat.id, "il contratto");
    const rows = (await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto astronave", match: "any" })) as any[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => !row.by)).toBe(true);
    expect(await s.engine.request({ method: "history", conversationId: chat.id, action: "search", query: "contratto astronave" })).toEqual([]);
  });
  it("tells the model about search by meaning only when it works", async () => {
    const on = await withSearch([], true);
    const a = await on.chat();
    await on.run(a.id, "ciao");
    expect(on.said.at(-1)!.instruction).toContain("--meaning");
    const off = await withSearch([], false);
    const b = await off.chat();
    await off.run(b.id, "ciao");
    expect(off.said.at(-1)!.instruction).not.toContain("--meaning");
  });
});
