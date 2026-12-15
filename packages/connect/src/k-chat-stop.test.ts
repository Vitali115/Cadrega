import { afterEach, expect, it, vi } from "vitest";
import { t } from "@cadrega/i18n";
import { Engine } from "../../core/src/engine";
import { Database } from "../../persistence/src/database";
import { TurnEmitter } from "../../providers/src/types";
import { shownStopTarget } from "../../contracts/src/continuity";
import { inOtherWindow, otherComputer, undelivered } from "../../../apps/renderer/src/inWindow";
import { chatMovedOn, composerStop, STOP_CHANGED, STOP_WAITS, stopAnswerLine } from "../../../apps/renderer/src/stopSubject";
import { between, code, composer, latch, localPage, studio, type Studio } from "./k-chat-rig";
import { until } from "./rig";

/**
 * Stop in a chat of another Computer, and in one of this Mac (Composer.tsx `stopping`): once asked,
 * a Stop is under way until its turn ends; the round button says so («Arresto in corso…», a
 * spinner) and cannot send a second `run.cancel` (S1 of GPT-6.2 Sol's verification of ba312eb0:
 * a click during `cancelling` sent a second one). A Stop not received (503) or not known (502)
 * leaves the button pressable again, and is said. This Mac's chats: the same, and nothing else of
 * Stop and Resume changes.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

/** The round button as the composer draws it for `conversation` (its own code, Composer.tsx). */
function roundButton(conversation: any, stopAsked: string | null, chatsAtWork = false) {
  const ctx: any = {
    conversation, stopAsked, chatsAtWork, draft: { text: "", files: [], chats: [] }, edit: null,
    inOtherWindow, inCall: false, callBusy: false, callElsewhere: false, call: { phase: "idle" }, dictating: false, editing: null,
    realtime: false, busy: false, voice: { busy: false }, cwd: "/tmp", imagine: null, dictation: true,
    resetLabel: () => "", dictationTitle: "",
    // Wire 4 (stage 3, point 7): the Stop drawn names its subject (stopSubject.ts), and says what it waits for when none.
    composerStop, STOP_WAITS,
    // Artefatti v3: the artifacts of a queued row of another Computer being edited, counted as content; none here.
    keptArtifacts: [],
  };
  Object.assign(ctx, composer(ctx, "  const running = !!conversation", "  // A sent message", "({ stoppable, stoppingChats, stopping, stopSubject, resumable, loading, hasContent })"));
  ctx.action = composer(ctx, "  const action = !inOtherWindow()", "  const round =", "action");
  const round = composer(ctx, "  const round = {", "  const startVoice =", "round");
  const disabled = code(ctx, "const disabled = " + between("Composer.tsx", 'action === "voiceStopping"\n                  ? true', "\n              }\n              onClick="), "disabled");
  const spinner = code(ctx, "const spinner = " + between("Composer.tsx", 'action === "voiceStopping" || (action === "stop" && stopping)', ' ? <span className="voice-spinner"'), "spinner");
  return { action: ctx.action as string, label: round.label as string, disabled: !!disabled, spinner: !!spinner };
}

/** The Stop click of the round button (its own handler), with the page's state for `stopAsked`. */
function stopClick(client: any, conversation: any, state: { stopAsked: string | null }) {
  // Wire 4 (stage 3, point 7): the branch calls `stopShown` with the subject drawn and the run shown.
  const branch = between("Composer.tsx", "? () => stopShown(stopSubject, conversation!.runId ?? null)", "\n                    : action === \"resume\"");
  const shown = between("Composer.tsx", "  function stopShown(", "\n  /**\n   * A Return in a page of another Computer");
  const setStopAsked = (value: any) => { state.stopAsked = typeof value === "function" ? value(state.stopAsked) : value; };
  const stopSubject = composerStop(conversation, { stoppingChats: false });
  return code({ client, conversation, setStopAsked, undelivered, otherComputer, shownStopTarget, stopSubject, chatMovedOn, STOP_CHANGED, stopAnswerLine, redrawStop: () => {} }, shown + "\nconst handler = " + branch.slice(2), "handler") as () => void;
}

const stops = (w: Studio) => w.commands.filter((c) => c.method === "run.cancel");

it("Studio's chat: one Stop, under way until the turn ends; no second run.cancel can be pressed", async () => {
  const finish = latch(), started = latch();
  const w = await studio(cleanup, { codex: async () => { started.open(); await finish.wait; } });
  cleanup.push(finish.open);
  const client = w.page();
  const a = await w.create();
  await w.engine.request({ method: "run.start", conversationId: a.id, text: "synthetic" });
  await started.wait;
  const state = { stopAsked: null as string | null };
  const running = w.engine.conversations.get(a.id)!;
  expect(roundButton(running, state.stopAsked)).toEqual({ action: "stop", label: t("composer.composer.stopResponse"), disabled: false, spinner: false });
  // The core's answer is held: the click alone makes the Stop under way, before Studio says so.
  const answer = latch();
  w.onRequest(async (c, perform) => { if (c.method === "run.cancel") await answer.wait; return perform(); });
  stopClick(client, running, state)();
  expect(state.stopAsked).toBe(running.runId);
  expect(roundButton(running, state.stopAsked)).toEqual({ action: "stop", label: "Arresto in corso…", disabled: true, spinner: true });
  answer.open();
  await until(() => w.engine.conversations.get(a.id)?.state === "cancelling");
  const cancelling = w.engine.conversations.get(a.id)!;
  expect(cancelling.runId).toBe(running.runId);
  // Studio's `cancelling` alone holds it too (a page drawn again, or the Stop asked elsewhere).
  expect(roundButton(cancelling, null)).toEqual({ action: "stop", label: "Arresto in corso…", disabled: true, spinner: true });
  expect(roundButton(cancelling, state.stopAsked).disabled).toBe(true);
  await client.request({ method: "models.list" });
  expect(stops(w)).toEqual([{ method: "run.cancel", conversationId: a.id, target: { kind: "run", runId: running.runId } }]);
  expect(client.error.get()).toBeNull();
  finish.open();
  await until(() => !w.engine.conversations.get(a.id)?.runId);
  // The turn ended: the button is the chat's again (Send, with nothing to send), and the next
  // turn's Stop is a new one.
  expect(roundButton(w.engine.conversations.get(a.id)!, state.stopAsked)).toEqual({ action: "send", label: t("composer.composer.sendMessage"), disabled: true, spinner: false });
});

for (const status of [503, 502] as const) {
  it(`Studio's chat: a Stop ${status === 503 ? "not received (503)" : "not known (502)"} is said and leaves the button pressable again`, async () => {
    const finish = latch(), started = latch();
    const contexts = new Map<string, any>();
    const w = await studio(cleanup, { codex: async (ctx) => { contexts.set(ctx.conversationId, ctx); started.open(); await finish.wait; } });
    cleanup.push(finish.open);
    const client = w.page();
    const a = await w.create();
    await w.engine.request({ method: "run.start", conversationId: a.id, text: "synthetic" });
    await started.wait;
    const shown = w.engine.conversations.get(a.id)!;
    if (status === 503) w.disconnect();
    else w.onRequest(async (c, perform) => {
      const result = await perform();
      if (c.method === "run.cancel") w.disconnect();
      return result;
    });
    const state = { stopAsked: null as string | null };
    stopClick(client, shown, state)();
    expect(roundButton(shown, state.stopAsked).disabled).toBe(true);
    await until(() => !!client.error.get(), 7000);
    expect(client.error.get()).toBe(status === 503
      ? "Studio non è raggiungibile ora: non l'ha ricevuto. Riprova quando torna."
      : "Lo stop: da verificare, Studio non ha risposto.");
    // What the page knows of the chat is unchanged: Stop is offered again.
    expect(state.stopAsked).toBeNull();
    expect(roundButton(shown, state.stopAsked)).toEqual({ action: "stop", label: t("composer.composer.stopResponse"), disabled: false, spinner: false });
    expect(contexts.get(a.id).signal.aborted).toBe(status === 502);
    if (status === 502) {
      // Studio did stop it: once the page hears so, the button is under way again, by Studio's word.
      expect(roundButton(w.engine.conversations.get(a.id)!, state.stopAsked)).toMatchObject({ label: "Arresto in corso…", disabled: true });
    }
    w.reconnect();
    await client.request({ method: "models.list" });
    expect(stops(w)).toEqual(status === 503 ? [] : [{ method: "run.cancel", conversationId: a.id, target: { kind: "run", runId: shown.runId } }]);
    finish.open();
    await until(() => !w.engine.conversations.get(a.id)?.runId);
  });
}

/** This Mac's chat: an Engine of its own, its page with no door. */
async function local(adapters: ConstructorParameters<typeof Engine>[1]) {
  const db = new Database(":memory:");
  const storage = new Proxy({} as any, { get: (_t, k) => async (...args: unknown[]) => (db as any)[k](...args) });
  const engine = new Engine(storage, adapters, {
    defaultCwd: "/tmp",
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    catalog: async () => ({ models: [{ provider: "codex", model: "local-codex", label: "Local Codex", efforts: [], effort: "", fast: false, isDefault: true }], errors: {} }) as never,
  });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const commands: any[] = [];
  const client = localPage(engine);
  const request = client.request;
  client.request = (c: any) => { commands.push(c); return request(c); };
  return { engine, client, commands };
}

it("this Mac's chat: Stop, its Stop under way, then Resume, as before but for the second Stop", async () => {
  const first = latch(), finished = latch();
  const sessions: unknown[] = [];
  const l = await local({ codex: async (ctx) => {
    const emitter = new TurnEmitter(ctx);
    emitter.session("synthetic-native");
    if (!sessions.length) {
      sessions.push(ctx.session?.nativeId);
      first.open();
      await finished.wait;
      emitter.seal("interrupted");
    } else sessions.push(ctx.session?.nativeId);
  } });
  cleanup.push(finished.open);
  expect(inOtherWindow()).toBe(false);
  const c = await l.engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" }) as any;
  await l.engine.request({ method: "run.start", conversationId: c.id, text: "synthetic" });
  await first.wait;
  const state = { stopAsked: null as string | null };
  const running = l.engine.conversations.get(c.id)!;
  expect(roundButton(running, state.stopAsked)).toEqual({ action: "stop", label: t("composer.composer.stopResponse"), disabled: false, spinner: false });
  stopClick(l.client, running, state)();
  await until(() => l.engine.conversations.get(c.id)?.state === "cancelling");
  expect(roundButton(l.engine.conversations.get(c.id)!, state.stopAsked)).toEqual({ action: "stop", label: "Arresto in corso…", disabled: true, spinner: true });
  expect(l.commands.filter((x) => x.method === "run.cancel")).toEqual([{ method: "run.cancel", conversationId: c.id, target: { kind: "run", runId: running.runId } }]);
  finished.open();
  await until(() => !!l.engine.conversations.get(c.id)?.resume);
  const interrupted = l.engine.conversations.get(c.id)!;
  // Resume exactly as before: offered, pressable, its own handler and its busy.
  expect(roundButton(interrupted, state.stopAsked)).toEqual({ action: "resume", label: t("composer.composer.resumeRun"), disabled: false, spinner: false });
  const busy: boolean[] = [];
  const branch = between("Composer.tsx", "                      ? async () => {\n                          setBusy(true);", "                      : (e: React.MouseEvent)");
  const resume = code({ client: l.client, conversation: interrupted, setBusy: (value: boolean) => busy.push(value) }, "const handler = " + branch.trimStart().slice(2), "handler");
  await resume();
  expect(l.commands.at(-1)).toEqual({ method: "run.resume", conversationId: c.id, turnId: interrupted.resume!.turnId });
  expect(busy).toEqual([true, false]);
  await until(() => sessions.length === 2);
  expect(sessions).toEqual([undefined, "synthetic-native"]);
  expect(l.client.error.get()).toBeNull();
});

it("this Mac's chat: a refused Stop is said as it is and the button is pressable again; the started chats' Stop is unchanged", async () => {
  const l = await local({});
  // A chat this core does not know: the core refuses, the page says the core's words.
  const gone = { id: "synthetic-gone", runId: "synthetic-run", state: "running" };
  const state = { stopAsked: null as string | null };
  stopClick(l.client, gone, state)();
  expect(roundButton(gone, state.stopAsked).disabled).toBe(true);
  await until(() => !!l.client.error.get());
  expect(l.client.error.get()).toBe("Error: Conversation not found");
  expect(roundButton(gone, state.stopAsked)).toEqual({ action: "stop", label: t("composer.composer.stopResponse"), disabled: false, spinner: false });
  // No turn, but chats its agent started still work: «Ferma le chat avviate», as before. Wire 4
  // (D): the press names the chat's last turn as the core published it (`lastTurnId`); a chat
  // published without one arms no such press.
  const idle = { id: "synthetic-idle", state: "idle", lastTurnId: "synthetic-turn" };
  expect(roundButton(idle, null, true)).toEqual({ action: "stop", label: "Ferma le chat avviate", disabled: false, spinner: false });
  expect(roundButton({ id: "synthetic-idle", state: "idle" }, null, true).action).not.toBe("stop");
});
