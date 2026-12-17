import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mobileCommands } from "../../contracts/src/mobile";
import { CORE_ROUTES } from "../../shared/src/core-routes";
import { NOT_YET_FROM_AFAR } from "../../core/src/remote-commands";
import { call } from "./fake-core";
import { EMBEDDED_LOOK_WRITES } from "../../contracts/src/unified-window";
import { counted, embeddedCommand, HELPER_DEADLINES, HELPER_METHODS, HELPER_ROUTES, helperCommand, helperEvents } from "./helper-table";
import { stage } from "./rig";
import { LOST_IN_FLIGHT, NOT_SENT, startDoor } from "./door";
import { PassThrough } from "node:stream";

/**
 * The helper's table (helper-table.ts; connect-finestra-unica-gruppo2-p1a.md): what this Mac lets
 * the single window's helper of another Computer ask that Computer's core. The limit is this Mac's
 * own; these tests hold it to the pages' code and to the reviews' decisions.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { rig } = stage(cleanup);

const ROOT = resolve(import.meta.dirname, "../../..");

/**
 * Every method the composer page's code can ask: the files `?surface=composer` mounts
 * (apps/renderer/src/surfaces/ComposerSurface.tsx), followed through their imports and the
 * client's (`@cadrega/client`), each `method: "…"` they write.
 */
function composerMethods(starts = ["apps/renderer/src/surfaces/ComposerSurface.tsx"]) {
  const alias: Record<string, string> = { "@cadrega/client": join(ROOT, "packages/client/src/index.ts") };
  const fileOf = (from: string, spec: string) => {
    const base = alias[spec] ?? (spec.startsWith(".") ? resolve(dirname(from), spec) : undefined);
    if (!base) return undefined;
    return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((c) => existsSync(c) && statSync(c).isFile());
  };
  const seen = new Set<string>();
  const methods = new Map<string, string>();
  const queue = starts.map((start) => join(ROOT, start));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:import|export)\s[^;]*?from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)/g)) {
      const next = fileOf(file, (m[1] ?? m[2])!);
      if (next && !/\.test\.tsx?$/.test(next)) queue.push(next);
    }
    // `method: "a.b"`, and each name a ternary or a choice there writes.
    for (const m of text.matchAll(/method:\s*([^,}\n]+)/g))
      for (const name of m[1]!.matchAll(/"([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)"/g)) if (!methods.has(name[1]!)) methods.set(name[1]!, file.slice(ROOT.length + 1));
  }
  return { files: seen.size, methods };
}

describe("the helper's table", () => {
  it("refuses every mobile RPC including Bot voice, registration, ACK and device administration", () => {
    for (const command of mobileCommands) {
      const method = command.shape.method.value;
      expect(HELPER_METHODS[method]?.kind, method).toBe("refused");
      expect(helperCommand(Buffer.from(JSON.stringify({ method }))).ok, method).toBe(false);
    }
    const change = { method: "bot.update", conversationId: "a", expectedRevision: 0, patch: { voice: { speed: 1 } } };
    expect(helperCommand(Buffer.from(JSON.stringify(change))).ok).toBe(false);
  });

  it("keeps every part of local notification delivery on its own Computer", () => {
    for (const method of ["notifications.claim", "notifications.settle", "notifications.limits"])
      expect(HELPER_METHODS[method]?.kind).toBe("refused");
  });

  it("has a row for every method the composer page's code can ask, and fails on one without", () => {
    const { files, methods } = composerMethods();
    // The page's code, reached: far more than the composer (shared modules), each method listed.
    expect(files).toBeGreaterThan(50);
    expect(methods.size).toBeGreaterThan(60);
    const without = [...methods].filter(([method]) => !Object.hasOwn(HELPER_METHODS, method)).map(([method, file]) => `${method} (${file})`);
    expect(without, "a method the page can ask with no row in helper-table.ts: give it one, admitted or refused, and say why").toEqual([]);
  });

  it("keeps the restricted helper separate from the embedded window's look policy", () => {
    for (const [method, row] of Object.entries(HELPER_METHODS)) {
      const body = Buffer.from(JSON.stringify({ method }));
      if (row.kind === "refused")
        expect(helperCommand(body), method).toEqual({ ok: false, why: `${method} is refused from this window (${row.why})` });
      // The embedded client still passes through the mirror's admission and the core's actor checks.
      expect(embeddedCommand(body).ok, method).toBe(!EMBEDDED_LOOK_WRITES.has(method));
    }
    for (const method of [...NOT_YET_FROM_AFAR, ...EMBEDDED_LOOK_WRITES])
      expect(HELPER_METHODS[method]?.kind, method).toBe("refused");
    for (const method of ["constructor", "__proto__", "new.command"])
      expect(helperCommand(Buffer.from(JSON.stringify({ method }))).ok, method).toBe(false);
  });

  // bot-remoto: a paired Computer's Bot drawn in this window by two more pages of its helper, the
  // Bot's timeline (`tab@<pin>/<chat>/bot-chat`) and its panel (`tab@<pin>/<chat>/bot`, BotPanelBody
  // in its paired mode with the remote editor): every method their code can ask has a row too.
  it("has a row for every method the Bot's timeline and panel pages can ask", () => {
    const { files, methods } = composerMethods(["apps/renderer/src/surfaces/BotChatPage.tsx", "apps/renderer/src/bots/BotPanel.tsx", "apps/renderer/src/bots/RemoteBotPanel.tsx"]);
    expect(files).toBeGreaterThan(40);
    const without = [...methods].filter(([method]) => !Object.hasOwn(HELPER_METHODS, method)).map(([method, file]) => `${method} (${file})`);
    expect(without, "a method the Bot's pages can ask with no row in helper-table.ts: give it one, admitted or refused, and say why").toEqual([]);
  });

  // bot-remoto: the two rows its pages need, each exactly in its fields.
  it("admits a reaction from a Bot's timeline page and its Libreria's list, nothing wider", () => {
    const of = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));
    const itemId = "3a1f5e2d-7b4c-4d8e-a9f0-1b2c3d4e5f60";
    expect(HELPER_METHODS["item.react"]).toEqual({ kind: "chat" });
    expect(HELPER_METHODS["files.list"]).toEqual({ kind: "read" });
    expect(of({ method: "item.react", conversationId: "bot-1", itemId, emoji: "👍", on: true })).toEqual({ ok: true, method: "item.react" });
    expect(of({ method: "item.react", itemId, emoji: "👍", on: true })).toEqual({ ok: false, why: "item.react names no chat of that Computer" });
    expect(of({ method: "item.react", conversationId: "bot-1", itemId, emoji: "👍", on: true, by: "x" }).ok, "nothing beside it").toBe(false);
    for (const bad of [{ itemId: "x" }, { emoji: "" }, { emoji: "e".repeat(33) }, { on: "yes" }])
      expect(of({ method: "item.react", conversationId: "bot-1", itemId, emoji: "👍", on: true, ...bad }).ok, JSON.stringify(bad)).toBe(false);
    expect(of({ method: "files.list", cwd: "/Users/mini/Cadrega/Bots/ada" })).toEqual({ ok: true, method: "files.list" });
    for (const bad of [{ cwd: "Bots/ada" }, { cwd: "/x", path: "y" }, {}])
      expect(of({ method: "files.list", ...bad }).ok, JSON.stringify(bad)).toBe(false);
    // What the Bot's pages reach and never ask from here stays refused.
    for (const method of ["bot.group.members", "bot.delete", "bots.settings.get", "history.settings.get", "voice.settings.save", "files.read", "turns.list"])
      expect(HELPER_METHODS[method]?.kind ?? "refused", method).toBe("refused");
  });

  it("has a row for every route of the registry; what never crosses stays refused", () => {
    for (const route of CORE_ROUTES) {
      expect(Object.hasOwn(HELPER_ROUTES, route.id), route.id).toBe(true);
      if (!route.remote) expect(HELPER_ROUTES[route.id].kind, route.id).toBe("refused");
    }
  });

  it("refuses what would move the other Computer's screen, fork a chat or start the voice, or administer it", () => {
    const refused = (method: string) => HELPER_METHODS[method]?.kind === "refused";
    // «Nothing I do from here moves the mini's screen»: its layout.
    for (const method of ["workspace.apply", "appearance.save", "orchestra.show"]) expect(HELPER_METHODS[method], method).toEqual({ kind: "refused", why: "layout" });
    // Wire 4: of the arrangement, a chat's pin or archive alone (its row's menu); every other op stays refused.
    const of = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));
    expect(of({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: "c-1", pinned: true }] })).toEqual({ ok: true, method: "sidebar.apply" });
    // The op's chat by an id of its Computer's form, as on every row.
    for (const id of ["a/b", "../x", "a b", "é"]) expect(of({ method: "sidebar.apply", ops: [{ type: "chat.pin", id, pinned: true }] }).ok, id).toBe(false);
    for (const op of [{ type: "view.set", view: { groupBy: "status" } }, { type: "width.set", width: 300 }, { type: "projects.order", order: [] }, { type: "family.open", id: "c-1", open: true }])
      expect(of({ method: "sidebar.apply", ops: [op] }).ok, op.type).toBe(false);
    for (const method of ["fork.create", "voice.start", "voice.connect", "terminal.open", "environment.stop", "git.checkout", "git.init", "stash.save", "orchestra.budget"]) expect(refused(method), method).toBe(true);
    // P1a's work: a reply in a chat that is there, and its permission level.
    const reply = { method: "question.reply", conversationId: "c-1", runId: "origin", id: "feff7ef2-a234-428d-b7b9-7adf866bf025", answer: "Estesa" };
    expect(of(reply)).toEqual({ ok: true, method: "question.reply" });
    expect(of({ ...reply, conversationId: undefined }).ok).toBe(false);
    expect(of({ ...reply, runId: undefined }).ok).toBe(false);
    for (const method of ["run.start", "queue.add", "queue.send", "queue.edit", "queue.remove", "run.cancel", "run.resume", "approval.resolve", "conversation.configure", "permissions.configure"]) expect(HELPER_METHODS[method], method).toEqual({ kind: "chat" });
    // What the core refuses from afar anyway is never admitted here either.
    for (const method of NOT_YET_FROM_AFAR) expect(HELPER_METHODS[method]?.kind ?? "refused", method).toBe("refused");
    expect(HELPER_ROUTES["voice.transcribe"]).toEqual({ kind: "refused", why: "voice" });
  });

  // The launcher (that Computer's new chat's page in this window): a chat made there with the
  // fields the page sends, never a permission level (it is born at that Computer's own), never
  // another field; a fork stays refused.
  it("admits a chat made by the launcher with only its fields, never with a permission level", () => {
    const of = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));
    const launchId = "3a1f5e2d-7b4c-4d8e-a9f0-1b2c3d4e5f60";
    expect(of({ method: "conversation.create", launchId, cwd: "/Users/k/orto", provider: "codex", providerInstanceId: "codex", title: "New chat" })).toEqual({ ok: true, method: "conversation.create" });
    expect(of({ method: "conversation.create", launchId, projectless: true, nameHint: "ciao", provider: "claude", selection: { provider: "claude", model: "opus", effort: "", fast: false } })).toEqual({ ok: true, method: "conversation.create" });
    // Wire 4: the model shown is the contract's selection, nothing beside it.
    for (const selection of [{ provider: "claude", model: "opus", extra: 1 }, { provider: "nobody", model: "x" }, "opus", { model: 3 }])
      expect(of({ method: "conversation.create", launchId, projectless: true, provider: "claude", selection }).ok, JSON.stringify(selection)).toBe(false);
    // Wire 4: never without its attempt.
    expect(of({ method: "conversation.create", cwd: "/Users/k/orto", provider: "codex" })).toEqual({ ok: false, why: "conversation.create from this window names its attempt (launchId)" });
    expect(of({ method: "conversation.create", cwd: "/Users/k/orto", provider: "codex", permissions: { codex: "fullAccess" } })).toEqual({
      ok: false,
      why: "conversation.create with a permission level is refused from this window (powers)",
    });
    expect(of({ method: "conversation.create", cwd: "/Users/k/orto", provider: "codex", permissions: {} }).ok, "even an empty one").toBe(false);
    expect(of({ method: "conversation.create", cwd: "/Users/k/orto", provider: "codex", bot: { display: "full" } })).toEqual({ ok: false, why: "conversation.create takes no bot from this window" });
    expect(of({ method: "conversation.create", cwd: "/x", projectless: true, provider: "codex" }).ok, "a folder and no project at once").toBe(false);
    expect(of({ method: "fork.create", conversationId: "c-1" })).toEqual({ ok: false, why: "fork.create is refused from this window (new-chat)" });
  });

  // Delivery 4: a chat's work out on other Computers, read and ONE job stopped as drawn; nothing wider.
  it("admits delegation.list and delegation.stop with exactly their fields, a job of the chat named", () => {
    const of = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));
    const subject = { kind: "job", parent: "c-1", delegationId: "d1a2b3c4-0000-4000-8000-000000000001", phase: "working", since: 5 };
    expect(of({ method: "delegation.list", conversationId: "c-1" })).toEqual({ ok: true, method: "delegation.list" });
    expect(of({ method: "delegation.list" })).toEqual({ ok: false, why: "delegation.list names no chat of that Computer" });
    expect(of({ method: "delegation.list", conversationId: "c-1", all: true })).toEqual({ ok: false, why: "delegation.list takes no all from this window" });
    expect(of({ method: "delegation.stop", conversationId: "c-1", subject })).toEqual({ ok: true, method: "delegation.stop" });
    expect(of({ method: "delegation.stop", conversationId: "c-2", subject })).toEqual({ ok: false, why: "delegation.stop names a job of another chat than its own" });
    expect(of({ method: "delegation.stop", conversationId: "c-1" }).ok, "never without what was drawn").toBe(false);
    expect(of({ method: "delegation.stop", conversationId: "c-1", subject: { ...subject, since: undefined } }).ok, "the whole subject").toBe(false);
    expect(of({ method: "delegation.stop", conversationId: "c-1", subject: { ...subject, extra: 1 } }).ok, "nothing beside it").toBe(false);
    expect(of({ method: "delegation.stop", conversationId: "c-1", subject, all: true })).toEqual({ ok: false, why: "delegation.stop takes no all from this window" });
  });

  // A chat's permission level (the owner's ask, 22 November): admitted for a chat that is there,
  // with the picker's fields alone; that Computer's core checks the mode and the chat.
  it("wire 4: every case of fixtures/continuity.json is let through or refused as the case says", () => {
    const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
      cases: Array<{ name: string; door: "admitted" | "refused"; request: unknown }>;
    };
    expect(fixture.cases.length).toBeGreaterThan(50);
    for (const c of fixture.cases) {
      const verdict = helperCommand(Buffer.from(JSON.stringify(c.request)));
      expect(verdict.ok, `${c.name}: ${verdict.ok ? "" : verdict.why}`).toBe(c.door === "admitted");
    }
    // workspace.apply stays refused on wire 4.
    expect(helperCommand(Buffer.from(JSON.stringify({ method: "workspace.apply", ops: [] }))).ok).toBe(false);
  });

  it("admits a chat's permission level for a chat named by its id, with only the picker's fields", () => {
    const of = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));
    expect(of({ method: "permissions.configure", conversationId: "c-1", provider: "codex", mode: "fullAccess" })).toEqual({ ok: true, method: "permissions.configure" });
    // A mode that is not the provider's crosses: that Computer's core refuses it (engine.ts).
    expect(of({ method: "permissions.configure", conversationId: "c-1", provider: "codex", mode: "acceptEdits" }).ok).toBe(true);
    expect(of({ method: "permissions.configure", provider: "codex", mode: "ask" })).toEqual({ ok: false, why: "permissions.configure names no chat of that Computer" });
    expect(of({ method: "permissions.configure", conversationId: "PIN/chat/c-1", provider: "codex", mode: "ask" }).ok, "a key that names a Computer").toBe(false);
    expect(of({ method: "permissions.configure", conversationId: "c-1", provider: "codex", mode: "ask", permissions: { claude: "fullAccess" } })).toEqual({
      ok: false,
      why: "permissions.configure takes no permissions from this window",
    });
    expect(of({ method: "permissions.configure", conversationId: "c-1", provider: "codex", mode: "ask", chats: [] }).ok, "not even an empty list").toBe(false);
  });

  it("reads each command as parsed: its method's row, a chat by its id alone, no other chat attached", () => {
    const of = (command: unknown) => helperCommand(Buffer.from(typeof command === "string" ? command : JSON.stringify(command)));
    expect(of({ method: "bootstrap" })).toEqual({ ok: true, method: "bootstrap" });
    expect(of({ method: "run.start", conversationId: "c-1", text: "ciao", chats: [] })).toEqual({ ok: true, method: "run.start" });
    expect(of({ method: "run.start", conversationId: "c-1", text: "ciao" }).ok).toBe(true);
    expect(of({ method: "workspace.apply", ops: [] })).toEqual({ ok: false, why: "workspace.apply is refused from this window (layout)" });
    expect(of({ method: "secret.thing" })).toEqual({ ok: false, why: "secret.thing has no row in the helper's table" });
    // A chat dragged from this Mac would carry its id there.
    expect(of({ method: "run.start", conversationId: "c-1", text: "x", chats: [{ id: "here" }] }).ok).toBe(false);
    expect(of({ method: "queue.add", id: "q", conversationId: "c-1", text: "x", chats: ["a"] }).ok).toBe(false);
    // Artefatti v3: an artifact names a page, a canvas, a widget or a file of this Mac; an empty list is none.
    expect(of({ method: "run.start", conversationId: "c-1", text: "x", artifacts: [{ kind: "page", id: "p", title: "t" }] })).toEqual({ ok: false, why: "run.start attaches artifacts" });
    expect(of({ method: "queue.edit", id: "q", conversationId: "c-1", revision: 1, text: "x", artifacts: "x" }).ok).toBe(false);
    expect(of({ method: "run.start", conversationId: "c-1", text: "x", artifacts: [] }).ok).toBe(true);
    // A chat is named by its id on that Computer, never by a key that names a Computer.
    for (const conversationId of ["PIN/chat/c-1", "", 7, "c 1", "x".repeat(65)]) expect(of({ method: "run.cancel", conversationId }).ok, String(conversationId)).toBe(false);
    for (const text of ["not json", "[]", "null", '"run.start"', "{}"]) expect(of(text).ok, text).toBe(false);
    // The catalog as that Computer holds it is read; asked anew (its providers asked) it is refused (R3).
    expect(of({ method: "models.list", refresh: false }).ok).toBe(true);
    expect(of({ method: "models.list" }).ok).toBe(true);
    for (const refresh of [true, 1, "yes"]) expect(of({ method: "models.list", refresh }).ok, String(refresh)).toBe(false);
  });

  it("reads the page's events as the client asks them, never the directory", () => {
    const url = (query: string) => new URL(`http://127.0.0.1:1/events?${query}`);
    expect(helperEvents(url("token=t&conversationId=&client=k&leases=1"))).toEqual({ ok: true });
    expect(helperEvents(url("token=t&conversationId=c-1&client=k"))).toEqual({ ok: true });
    expect(helperEvents(url("catalog=1"))).toEqual({ ok: false, why: "the helper's events take no catalog" });
    expect(helperEvents(url("conversationId=a&conversationId=b")).ok).toBe(false);
    expect(helperEvents(url("conversationId=PIN/chat/c")).ok).toBe(false);
    expect(helperEvents(url("leases=2")).ok).toBe(false);
  });
});

describe("what is in flight at the helper's door", () => {
  it("is a request the table admitted and the Computer has not answered: never a refusal, never the page's event stream", async () => {
    const route = (id: string) => CORE_ROUTES.find((r) => r.id === id)!;
    const heard: number[] = [];
    let answer: { refused?: 403; error?: string; done?: () => void } = {};
    const door = counted(async () => answer as never, (n) => heard.push(n));
    const ask = (id: string) => door({} as never, { route: route(id), upgrade: false, local: "http://127.0.0.1:1" });
    answer = { refused: 403, error: "no" };
    await ask("rpc");
    answer = {};
    await ask("events");
    expect(heard).toEqual([]);
    const done = (admitted: Awaited<ReturnType<typeof ask>>) => () => (admitted.refused ? undefined : admitted.done?.());
    const first = done(await ask("rpc"));
    const second = done(await ask("attachments.upload"));
    expect(heard).toEqual([1, 2]);
    first();
    first();
    second();
    expect(heard).toEqual([1, 2, 1, 0]);
  });
});

describe("a request in flight at the helper's door", () => {
  /**
   * R5 of the door's reading of P1a: «in flight» had no limit, so a request could stay there for
   * ever and a page stuck on one was never reopened. Past its deadline (the reader's 30 s, the wait
   * for its answer's headers included) it fails with a clear 504 and is in flight no more.
   */
  it("fails clearly past its deadline, its answer's headers included, and counts no more", async () => {
    const heard: number[] = [];
    const { start } = await rig({ client: { helper: true, inflight: (n) => heard.push(n), deadlines: { answer: 300, upload: 600 } }, core: { rpc: () => {} } });
    const client = await start();
    const began = Date.now();
    const answer = await call(client.origin, "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "bootstrap" }) });
    expect(answer.status).toBe(504);
    expect(JSON.parse(answer.body).error).toMatch(/took too long/);
    expect(Date.now() - began).toBeLessThan(5_000);
    for (let i = 0; i < 50 && heard.at(-1) !== 0; i++) await new Promise((done) => setTimeout(done, 20));
    expect(heard).toEqual([1, 0]);
  });

  /** The second reading of the door (b7a846c6): the deadline started after the wait for the session to
   * the Computer, so «in flight» reached about 55 s, and a session that never came held it for ever. */
  it("counts the wait for the session to the Computer in its deadline", async () => {
    const door = await startDoor({
      session: { get: () => new Promise(() => {}) },
      admit: async () => ({ answerLimit: { bytes: Number.MAX_SAFE_INTEGER, ms: 300 } }),
    });
    cleanup.push(() => door.close());
    const began = Date.now();
    const answer = await call(door.origin, "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "bootstrap" }) });
    expect(answer.status).toBe(504);
    expect(Date.now() - began).toBeLessThan(5_000);
  });

  /**
   * P5, «la rete cade»: nothing delivered later by itself. With no session to the Computer within a
   * reconnection's grace, «not sent» at once (nothing left: it may be pressed again), never held
   * waiting for the link; a request the cut link carried, «lost in flight» (whether it arrived is
   * not known). The «Apri» window's door, with no grace, waits as before.
   */
  it("answers «not sent» at once with no link, and «lost in flight» for what a cut link carried", async () => {
    const answer = async (session: Parameters<typeof startDoor>[0]["session"], notConnectedAfter?: number) => {
      const door = await startDoor({ session, admit: async () => ({ answerLimit: { bytes: Number.MAX_SAFE_INTEGER, ms: 1_500 } }), ...(notConnectedAfter !== undefined ? { notConnectedAfter } : {}) });
      cleanup.push(() => door.close());
      const began = Date.now();
      const got = await call(door.origin, "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "queue.add" }) });
      return { status: got.status, error: JSON.parse(got.body).error as string, ms: Date.now() - began };
    };
    // No session coming, and one refused: «not sent», within the grace.
    for (const session of [{ get: () => new Promise<never>(() => {}) }, { get: () => Promise.reject(new Error("unreachable")) }]) {
      const got = await answer(session, 200);
      expect([got.status, got.error]).toEqual([NOT_SENT.status, NOT_SENT.error]);
      expect(got.ms).toBeLessThan(1_000);
    }
    // A session that comes within the grace (a reconnection under way): the request goes.
    const cut = () => {
      const stream = Object.assign(new PassThrough(), { close() {} });
      setTimeout(() => stream.destroy(), 50);
      return stream;
    };
    const late = { get: () => new Promise<never>((resolve) => setTimeout(() => resolve({ session: { request: cut }, core: { origin: "http://127.0.0.1:9" } } as never), 100)) };
    const lost = await answer(late, 1_000);
    // It left, and the link was cut before its answer: «lost in flight», not «not sent».
    expect([lost.status, lost.error]).toEqual([LOST_IN_FLIGHT.status, LOST_IN_FLIGHT.error]);
    // The session gone between the wait and the request: nothing left, «not sent».
    const gone = await answer({ get: async () => ({ session: { request: () => { throw new Error("destroyed"); } }, core: { origin: "http://127.0.0.1:9" } } as never) }, 200);
    expect(gone.status).toBe(NOT_SENT.status);
    // The «Apri» window's door (no grace): it waits for the session as before, here until its deadline.
    expect((await answer({ get: () => new Promise<never>(() => {}) })).status).toBe(504);
  });

  it("is given the reader's 30 s, and an upload longer", () => {
    expect(HELPER_DEADLINES.answer).toBe(30_000);
    expect(HELPER_DEADLINES.upload).toBeGreaterThan(HELPER_DEADLINES.answer);
  });
});

describe("the client of the single window's helper", () => {
  it("lets through what the table admits and refuses the rest before a byte reaches the Computer, saying so", async () => {
    const said: string[] = [];
    const { start, core } = await rig({ client: { helper: true, log: (line) => said.push(line) } });
    const client = await start();
    const rpc = (body: unknown) => call(client.origin, "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await rpc({ method: "bootstrap" })).status).toBe(200);
    const layout = await rpc({ method: "workspace.apply", ops: [{ type: "activity.set", owner: "c-1", open: true }], seq: 1 });
    expect(layout.status).toBe(403);
    expect(JSON.parse(layout.body).error).toMatch(/workspace\.apply is refused from this window \(layout\)/);
    expect((await rpc({ method: "terminal.open", conversationId: "c-1" })).status).toBe(403);
    // A route the table refuses, even one that takes no credential (an app's page).
    expect((await call(client.origin, "/voice/clean", { method: "POST", body: "{}" })).status).toBe(403);
    expect((await call(client.origin, `/app-views/${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}/`, { headers: { authorization: "" } })).status).toBe(401);
    // Only the admitted command reached the core, as the page sent it.
    expect(core.seen.map((s) => s.body && JSON.parse(s.body).method)).toEqual(["bootstrap"]);
    expect(said.filter((line) => line.includes("(helper table)"))).toHaveLength(3);
  });

  it("keeps the secret and the port the shell gives it, so the pages keep their origin and their drafts", async () => {
    const secret = "a".repeat(64);
    const first = await rig({ client: { helper: true, secret } });
    const one = await first.start();
    expect(one.ready.token).toBe(secret);
    const port = Number(new URL(one.origin).port);
    await one.close();
    const again = await rig({ client: { helper: true, secret, port } });
    const two = await again.start();
    expect(two.ready.token).toBe(secret);
    expect(two.origin).toBe(one.origin);
    // The port taken: another, and the client still starts.
    const taken = await rig({ client: { helper: true, secret, port } });
    const three = await taken.start();
    expect(three.origin).not.toBe(two.origin);
  });

  it("the mirror window keeps its whole admission", async () => {
    const { start, core } = await rig();
    const client = await start();
    const answer = await call(client.origin, "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "workspace.apply", ops: [], seq: 1 }) });
    expect(answer.status).toBe(200);
    expect(core.seen.map((s) => s.body && JSON.parse(s.body).method)).toEqual(["workspace.apply"]);
  });
});
