// Stage 3, the Stop with its subject (wire 4), on the merged tree: Sol's finding 8 and the Stop probes of
// its second reading, rewritten as the conductor set them, and the local Stop pinned as on 161a14ab.
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { t } from "../i18n";
import { expect, it } from "vitest";
import { commandSchema, SubjectRefusal } from "@cadrega/contracts";
import { helperCommand } from "../../../../packages/connect/src/helper-table";
import { chatMovedOn, composerStop, STOP_CHANGED, STOP_WAITS, stopAnswerLine } from "../stopSubject";

const turns = async (n = 40) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

// Sol's finding 8 and the Stop probes of its second reading, on the merged tree (gruppo5/continuita-nucleo
// fc14e5ed): one press stops what one press stopped on 161a14ab, each part by its own named target: the
// started chats by `orchestra.stopStarted` (never the chat itself; the embedded door admits it for the
// page's own chat), the residual work of a turn by `run.cancel` background; the label the installed one.
function stopButton(conversation: { id: string; runId: string | null; backgroundTurnId?: string; lastTurnId?: string }, stoppingChats = true) {
  return readFile("apps/renderer/src/Composer.tsx", "utf8").then((source) => {
    const begin = source.indexOf("              disabled={", source.indexOf("className={`submit-button"));
    const end = source.indexOf("              onClick={", begin);
    const predicate = source.slice(begin, end).trim().slice("disabled={".length, -1);
    const stopSubject = composerStop(conversation, { stoppingChats });
    const disabled = new Function("ctx", `with(ctx){return (${predicate});}`)({
      action: "stop", busy: false, loading: false, stopping: false, stoppable: true, stopSubject,
      resumable: false, hasContent: false, voice: { busy: false },
    });
    return { disabled, stopSubject };
  });
}
/** The REAL `stopShown` of Composer.tsx, with a recording client (a core's refusal reaches it as the client throws it). */
async function pressStop(subject: unknown, conversation: { id: string }, answer: (command: any) => unknown = () => ({ cancelled: true, stop: "requested" })) {
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const start = source.indexOf("  function stopShown(");
  const js = ts.transpileModule(source.slice(start, source.indexOf("  async function submit(", start)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const sent: any[] = [];
  const errors: unknown[] = [];
  let redrawn = 0;
  const stopShown = new Function("ctx", `with(ctx){${js}; return stopShown;}`)({
    t, conversation, setStopAsked: () => {}, otherComputer: () => "Studio", undelivered: () => undefined, stopAnswerLine, chatMovedOn, STOP_CHANGED,
    redrawStop: () => redrawn++,
    client: {
      request: async (command: any) => {
        sent.push(command);
        try {
          return await answer(command);
        } catch (error) {
          // packages/client: a 409 body `{error, conflict: {code}}` thrown as an Error with its status and code.
          if (error instanceof SubjectRefusal) throw Object.assign(new Error(error.message), { status: 409 }, error.body().conflict);
          throw error;
        }
      },
      error: { set: (x: unknown) => errors.push(x) },
    },
  });
  stopShown(subject, null);
  await turns();
  return { sent, errors, redrawn: () => redrawn };
}
/** The core's own `orchestra.stopStarted` (engine.ts), run as it is, on one chat. */
async function core(chat: { id: string; runId: string | null; orchestra?: unknown }, lastTurn: string | undefined, active = false) {
  const engine = await readFile("packages/core/src/engine.ts", "utf8");
  const begin = engine.indexOf('      case "orchestra.stopStarted": {') + '      case "orchestra.stopStarted": '.length;
  const end = engine.indexOf("      case ", begin + 10);
  const includeSelf: boolean[] = [];
  const marked: string[] = [];
  const run = new Function("cmd", "SubjectRefusal", `return (async function () ${engine.slice(begin, end).trim()}).call(this)`).bind({
    require: () => chat,
    runs: new Map(active ? [[chat.id, {}]] : []),
    lastTurnIds: new Map(lastTurn ? [[chat.id, lastTurn]] : []),
    orchestra: {
      personStopped: (id: string) => marked.push(id),
      stop: async (_id: string, _by: string, self: boolean) => (includeSelf.push(self), []),
    },
  });
  return { execute: (command: any) => run(command, SubjectRefusal), includeSelf, marked };
}
/** The Composer's own predicate for «Ferma le chat avviate» (the round button a Stop with the chat idle). */
async function stoppingChatsOf(ctx: { running: boolean; chatsAtWork: boolean; hasContent: boolean; conversation?: { lastTurnId?: string } }) {
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  const at = source.indexOf("    stoppingChats = ") + "    stoppingChats = ".length;
  const predicate = source.slice(at, source.indexOf(",\n", at));
  return new Function("ctx", `with(ctx){return (${predicate});}`)(ctx) as boolean;
}

it("REWRITTEN a local idle parent with a working child keeps its Stop: the chats it started, by their own target", async () => {
  const local = await stopButton({ id: "local-parent", runId: null, lastTurnId: "turn-7" });
  expect(local.disabled).toBe(false);
  expect(local.stopSubject).toEqual({ children: { turnId: "turn-7" } });
  const { sent } = await pressStop(local.stopSubject, { id: "local-parent" });
  expect(sent).toEqual([{ method: "orchestra.stopStarted", conversationId: "local-parent", turnId: "turn-7" }]);
});

it("REWRITTEN local nested idle parent Stop must remain children only (the real core case, never self)", async () => {
  // A chat another chat started, idle, its own started chats at work: the press goes to the core's
  // `orchestra.stopStarted`, run here as the core has it, which never includes the chat itself.
  const nested = { id: "nested-parent", runId: null, orchestra: { parent: "grandparent" }, lastTurnId: "turn-3" };
  const { execute, includeSelf, marked } = await core(nested, "turn-3");
  const { sent, errors } = await pressStop(composerStop(nested, { stoppingChats: true }), nested, execute);
  expect(sent.map((c) => c.method)).toEqual(["orchestra.stopStarted"]);
  expect(errors).toEqual([]);
  expect(includeSelf).toEqual([false]);
  expect(marked, "the person's own Stop is marked on the chat, as on 161a14ab").toEqual(["nested-parent"]);
});

it("REWRITTEN the embedded idle-parent Stop names each part by its own target: the started chats, and the turn's work", async () => {
  // Before: with both subjects the button labelled «Ferma le chat avviate» sent only run.cancel
  // background. Now the started chats go by orchestra.stopStarted (admitted at the embedded door for
  // the page's own chat) and the turn's leftover work by its background target, as one press did on
  // 161a14ab (stop the started chats, retire the session).
  const both = await stopButton({ id: "studio-parent", runId: null, backgroundTurnId: "background-turn", lastTurnId: "turn-9" });
  expect(both.disabled).toBe(false);
  const { sent } = await pressStop(both.stopSubject, { id: "studio-parent" });
  expect(sent).toEqual([
    { method: "orchestra.stopStarted", conversationId: "studio-parent", turnId: "turn-9" },
    { method: "run.cancel", conversationId: "studio-parent", target: { kind: "background", turnId: "background-turn" } },
  ]);
  const source = await readFile("apps/renderer/src/Composer.tsx", "utf8");
  expect(source, "the installed line's label").toContain('? { label: t("composer.composer.stopStartedChats"), title: t("composer.composer.stopTheChatsTheAgentStarted"), icon: "stop" }');
  expect(t("composer.composer.stopStartedChats")).toBe("Ferma le chat avviate");
  expect(t("composer.composer.stopTheChatsTheAgentStarted")).toBe("Ferma le chat che l'agente ha avviato");
});

it("REWRITTEN with nothing it may name, the Stop is off and says what it waits for", async () => {
  const nothing = await stopButton({ id: "chat", runId: null }, false);
  expect(nothing.stopSubject).toBeUndefined();
  expect(nothing.disabled).toBe(true);
  expect(STOP_WAITS).toBe("Lo stop si arma quando si sa di quale turno è il lavoro ancora in corso.");
});

// The conductor, on finding 8: for a LOCAL chat the Stop works as on 161a14ab. There it was armed
// whenever the round button was a Stop (`stoppable`: a run shown, or the chat idle with chats it
// started at work) and nothing else held it (`stopping`, `busy`, `loading`). The one new condition,
// `!stopSubject`, can never hold then: each of those cases names a subject.
const LOCAL_STOPS: Array<[string, { id: string; runId: string | null; backgroundTurnId?: string; lastTurnId?: string }, boolean, unknown[]]> = [
  ["a run shown", { id: "local", runId: "run-1", lastTurnId: "run-1-turn" }, false, [{ method: "run.cancel", conversationId: "local", target: { kind: "run", runId: "run-1" } }]],
  ["a run shown, chats it started at work", { id: "local", runId: "run-1", lastTurnId: "run-1-turn" }, true, [{ method: "run.cancel", conversationId: "local", target: { kind: "run", runId: "run-1" } }]],
  ["idle, chats it started at work", { id: "local", runId: null, lastTurnId: "turn-1" }, true, [{ method: "orchestra.stopStarted", conversationId: "local", turnId: "turn-1" }]],
  ["idle, chats at work and a turn's work published", { id: "local", runId: null, backgroundTurnId: "turn-1", lastTurnId: "turn-1" }, true, [
    { method: "orchestra.stopStarted", conversationId: "local", turnId: "turn-1" },
    { method: "run.cancel", conversationId: "local", target: { kind: "background", turnId: "turn-1" } },
  ]],
];
for (const [what, conversation, stoppingChats, sends] of LOCAL_STOPS) {
  it(`LOCAL the Stop is armed as on 161a14ab, and one press sends each part by its target: ${what}`, async () => {
    const button = await stopButton(conversation, stoppingChats);
    expect(button.disabled).toBe(false);
    const { sent } = await pressStop(button.stopSubject, conversation);
    expect(sent).toEqual(sends);
  });
}

// ── Wire 4, D (the core at f4264c6b): the press names the chat's last turn AS DRAWN ─────────────────

it("the turn id sent is the one drawn, even if a newer turn started before the press: the core refuses it, nothing is stopped", async () => {
  const drawn = { id: "parent", runId: null, lastTurnId: "turn-1" };
  const button = await stopButton(drawn);
  // A newer turn started and ended before the press (another window wrote, a started chat's answer).
  const now = { ...drawn, lastTurnId: "turn-2" };
  const { execute, includeSelf, marked } = await core(now, "turn-2");
  const { sent, errors, redrawn } = await pressStop(button.stopSubject, now, execute);
  expect(sent).toEqual([{ method: "orchestra.stopStarted", conversationId: "parent", turnId: "turn-1" }]);
  expect(includeSelf, "nothing stopped").toEqual([]);
  expect(marked, "nothing marked").toEqual([]);
  expect(errors).toEqual(["La chat è cambiata: guarda di nuovo"]);
  expect(redrawn()).toBe(1);
});

it("a refusal (the chat at work again) shows the line, stops nothing and redraws the control from the chat as it is", async () => {
  const drawn = { id: "parent", runId: null, lastTurnId: "turn-1" };
  const button = await stopButton(drawn);
  const { execute, includeSelf, marked } = await core(drawn, "turn-1", true);
  const { errors, redrawn } = await pressStop(button.stopSubject, drawn, execute);
  expect([includeSelf, marked]).toEqual([[], []]);
  expect(errors).toEqual([STOP_CHANGED]);
  expect(redrawn()).toBe(1);
  // Drawn again from the chat as it is now: at work, the Stop names its run, not the started chats.
  const again = await stopButton({ ...drawn, runId: "run-2", lastTurnId: "turn-2" });
  expect(again.stopSubject).toEqual({ target: { kind: "run", runId: "run-2" } });
  // Any other failure is said as before, and redraws nothing.
  const lost = await pressStop(button.stopSubject, drawn, () => Promise.reject(Object.assign(new Error("HTTP 503"), { status: 503 })));
  expect(lost.errors).toEqual(["Error: HTTP 503"]);
  expect(lost.redrawn()).toBe(0);
});

it("no lastTurnId published: «Ferma le chat avviate» is off", async () => {
  expect(await stoppingChatsOf({ running: false, chatsAtWork: true, hasContent: false, conversation: {} })).toBe(false);
  expect(await stoppingChatsOf({ running: false, chatsAtWork: true, hasContent: false, conversation: { lastTurnId: "turn-1" } })).toBe(true);
  // Even if asked for the started chats, nothing is named without the turn: with no other subject, off.
  expect(composerStop({ runId: null }, { stoppingChats: true })).toBeUndefined();
  const off = await stopButton({ id: "fork-of-this-run", runId: null }, false);
  expect(off.stopSubject).toBeUndefined();
  expect(off.disabled).toBe(true);
});

it("a local idle parent is armed as on 161a14ab whenever its record has a last turn", async () => {
  // 161a14ab: `stoppingChats = !running && chatsAtWork && !hasContent`. Now the same, with the last turn published.
  for (const running of [false, true])
    for (const chatsAtWork of [false, true])
      for (const hasContent of [false, true]) {
        const before = !running && chatsAtWork && !hasContent;
        expect(await stoppingChatsOf({ running, chatsAtWork, hasContent, conversation: { lastTurnId: "turn-1" } }), JSON.stringify({ running, chatsAtWork, hasContent })).toBe(before);
      }
  const local = await stopButton({ id: "local-parent", runId: null, lastTurnId: "turn-1" }, await stoppingChatsOf({ running: false, chatsAtWork: true, hasContent: false, conversation: { lastTurnId: "turn-1" } }));
  expect(local.disabled).toBe(false);
});

it("the embedded page's press is exactly the door's row and the contract's command: {method, conversationId, turnId}", async () => {
  const button = await stopButton({ id: "studio-parent", runId: null, lastTurnId: "turn-1" });
  const { sent } = await pressStop(button.stopSubject, { id: "studio-parent" });
  expect(Object.keys(sent[0]).sort()).toEqual(["conversationId", "method", "turnId"]);
  expect(helperCommand(Buffer.from(JSON.stringify(sent[0])))).toMatchObject({ ok: true });
  expect(() => commandSchema.parse(sent[0])).not.toThrow();
  // Without the turn, the door and the contract refuse it: the page never sends one.
  expect(helperCommand(Buffer.from(JSON.stringify({ method: "orchestra.stopStarted", conversationId: "studio-parent", extra: 1 })))).toMatchObject({ ok: false });
  expect(() => commandSchema.parse({ method: "orchestra.stopStarted", conversationId: "studio-parent" })).toThrow();
});
