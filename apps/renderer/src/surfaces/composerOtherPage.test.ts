// P5, «la rete cade», as it stays after stage 3: this Mac's pages send as before, and the words of
// another Computer's page for its link and for a gesture its door did not deliver. What another
// Computer's page inside this window sends now goes by that Computer's arbiter (continuityPage.test.ts).
// The harness is composerBusy.test.ts's (the real `submit` from Composer.tsx, evaluated with a fixture).
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { followUp } from "../attempt";
import { launcherUndelivered, madeLine, notLinkedLine, queuedNotSent, undelivered } from "../inWindow";
import { clearWorktreeDraft, worktreeCreateFields, worktreeDraftOf } from "../ContextBarWorktree";
const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
function real(ctx: any, start: string, end: string, name: string) {
  const text = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", `with(ctx){${js}; return ${name};}`)(ctx);
}
afterEach(() => vi.unstubAllGlobals());
const refused = (status: number) => Object.assign(new Error("Cadrega Connect: synthetic"), { status });
function fixture(other: boolean, answer: (method: string) => Promise<any>) {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: other, computer: "Studio" } });
  const calls: any[] = [], errors: any[] = [];
  const initial = { text: "risposta", files: [], chats: [], selection: { provider: "codex" }, permissions: {} };
  const c: any = {
    sending: { current: false }, sendHeld: () => false, sendToOther: async () => false,
    otherPage: other ? { undelivered: (e: unknown) => undelivered(e, "Studio", { resent: true }) } : null,
    launcherUndelivered, otherComputer: () => "Studio", inOtherWindow: () => other,
    // Delivery 2: no place told (Composer.tsx `place`): as before.
    place: undefined, placeHeldLine: () => "",
    latest: { current: initial }, configuring: { current: null }, conversation: { id: "chat" }, inCall: false, call: {}, voice: { busy: false },
    editing: null, busy: false, loading: false, hasContent: true, cwd: "/synthetic", imagine: null, running: false, reply: null, simple: false, edit: null, key: "chat",
    inChatQuestions: false, dispatch: { current: null }, followUp, isNoProject: () => false, messageSelection: () => ({}), clearWorktreeDraft, worktreeCreateFields, worktreeDraftOf, crypto: { randomUUID: () => `id-${calls.length}` }, botReply: () => ({ set() {} }),
    setBusy(x: boolean) { c.busy = x; }, update(change: any) { c.latest.current = { ...c.latest.current, ...change }; },
    client: { error: { set: (x: any) => errors.push(x) }, request: (m: any) => (calls.push([m.method]), answer(m.method)) },
    queuedMessages: [], approvals: [],
    queue: {
      through: new Set(),
      add: (_id: string, _m: unknown, id: string) => (calls.push(["queue.add", id]), answer("queue.add").then(() => ({ id }))),
      send: (saved: { id: string }, mode: string) => (calls.push(["queue.send", saved.id, mode]), answer("queue.send")),
    },
    onCreated: async () => {}, SURFACE: false, draftChannel: null, keepDraft() {}, drafts: new Map(),
  };
  c.submit = real(c, "  async function submit(", "  const closeStash =", "submit");
  return { c, calls, errors };
}

it("this Mac's page sends on Return to a compatible run with no intermediate queue action", async () => {
  const { c, calls, errors } = fixture(false, async () => ({}));
  c.running = true;
  c.conversation = { id: "chat", runId: "turn", provider: "codex", canSteer: true };
  await c.submit();
  expect(calls).toEqual([["queue.add", "id-0"], ["queue.send", "id-0", "steer"]]);
  expect(errors).toEqual([]);
});

it("this Mac's pages: a queue's failed send is said as it is, as before", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: false } });
  expect(queuedNotSent(refused(503), "Studio")).toBeUndefined();
});

it("this Mac's page: an existing chat not working starts its run as before", async () => {
  const t = fixture(false, async () => ({}));
  await t.c.submit();
  expect(t.calls.map(([m]) => m)).toEqual(["run.start"]);
});

it("the words of another Computer's page: its link down, and a gesture not delivered", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  expect(notLinkedLine("Studio")).toBe("Studio non è raggiungibile ora: la bozza resta qui.");
  expect(undelivered(refused(503), "Studio", { resent: false, gesture: "Lo stop" })).toBe("Studio non è raggiungibile ora: non l'ha ricevuto. Riprova quando torna.");
  expect(undelivered(refused(504), "Studio", { resent: false, gesture: "La risposta al permesso" })).toBe("La risposta al permesso: da verificare, Studio non ha risposto.");
  expect(undelivered(new TypeError("Failed to fetch"), "Studio", { resent: false, gesture: "Lo stop" })).toBe("Lo stop: da verificare, Studio non ha risposto.");
  expect(undelivered(refused(422), "Studio", { resent: true }), "any other error is said as it is").toBeUndefined();
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: false } });
  expect(undelivered(refused(503), "Studio", { resent: true }), "this Mac's pages: as before").toBeUndefined();
});

// The launcher (another Computer's new chat's page in this window): as this Mac's launcher, each
// send makes its chat, without a permission level from here; what went only in part is said, and
// nothing is sent again by itself. The reviewer's page probes (guscio-launch-page.test.ts) are here.
function launcher(other: boolean, answer: (command: any) => Promise<any>) {
  const t = fixture(other, async () => ({}));
  const commands: any[] = [];
  const created: string[] = [];
  t.c.conversation = undefined;
  t.c.key = "new";
  t.c.client.request = (command: any) => (commands.push(command), answer(command));
  t.c.onCreated = async (id: string) => void created.push(id);
  return { ...t, commands, created };
}

it("this Mac's new chat page still sends its permission level", async () => {
  const t = launcher(false, async (command) => (command.method === "conversation.create" ? { id: "made" } : {}));
  await t.c.submit();
  expect(t.commands[0]).toHaveProperty("permissions");
});

// The reviewer's probe: create in project A, `run.start` 503, the person picks B: the next send
// goes into a chat of B (it went into A's chat while a made chat took the next send), here and on
// another Computer's page alike.
// Another Computer's launcher: its project is fixed in its attempt at the gesture (continuityPage.test.ts).
for (const [where, other] of [["this Mac's launcher", false]] as const) {
  it(`the first message goes to the project shown at the second press: ${where}`, async () => {
    const projects = new Map<string, string>();
    const sent: string[] = [];
    let reject = true;
    const t = launcher(other, async (command) => {
      if (command.method === "conversation.create") {
        const id = `c${projects.size}`;
        projects.set(id, command.cwd);
        return { id };
      }
      if (command.method === "run.start") {
        if (reject) {
          reject = false;
          throw refused(503);
        }
        sent.push(projects.get(command.conversationId)!);
      }
      return {};
    });
    t.c.cwd = "/A";
    await t.c.submit();
    expect(sent).toEqual([]);
    t.c.cwd = "/B";
    t.c.latest.current = { ...t.c.latest.current, text: "per B" };
    await t.c.submit();
    expect(sent).toEqual(["/B"]);
  });
}

it("the launcher's words when the chat it made did not come in front: its absence from the bar proves nothing (stage 3)", () => {
  expect(madeLine("Studio")).toBe("Chat creata su Studio. Cercala su Studio.");
  expect(madeLine("Studio")).not.toContain("barra");
});

// Stage 3, the cut: the paths part at the first statements of `sendToOther` (`if (!toOther) return
// false`), and `toOther` is STATIC: true only in another Computer's page inside this window with the
// arbiter's calls (surfaces/attempts.ts `ARBITER`). A Return of this Mac's composer, through the REAL
// `submit` and the REAL `sendToOther`, never reads nor asks that arbiter and starts its run as before.
// If a local Return ever entered the new path this fails: the arbiter is touched.
for (const launcher of [false, true]) {
  it(`this Mac's ${launcher ? "launcher" : "chat"}: a Return never enters the arbiter's path, and goes as before`, async () => {
    const t = fixture(false, async (method) => (method === "conversation.create" ? { id: "made" } : {}));
    if (launcher) {
      t.c.conversation = undefined;
      t.c.key = "new";
    }
    const touched: string[] = [];
    const touch = (what: string) => () => {
      touched.push(what);
      throw new Error(`a Return of this Mac's composer reached the arbiter: ${what}`);
    };
    Object.assign(t.c, {
      ARBITER: false,
      toOther: false,
      attemptsNow: touch("read"),
      beginSend: touch("begin"),
      claimHeld: touch("claim"),
      isLocked: touch("lock"),
    });
    t.c.sendToOther = real(t.c, "  async function sendToOther(", "  async function submit(", "sendToOther");
    t.c.submit = real(t.c, "  async function submit(", "  const closeStash =", "submit");
    await t.c.submit();
    expect(t.calls.map(([m]) => m)).toEqual(launcher ? ["conversation.create", "run.start"] : ["run.start"]);
    expect(touched).toEqual([]);
  });
}
