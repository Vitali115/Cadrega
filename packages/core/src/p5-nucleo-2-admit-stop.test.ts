// Second adversarial reading of rule 3b (wire 4): «Ferma le chat avviate» and its sibling controls.
// Synthetic adapters and data only.
// Copied into the branch by the builder from the second independent reading (Claude Opus 5.5,
// p5-nucleo-verifica-2.md), and adapted to the conductor's decision D
// («Adapted (D)»): the press names the starter's last turn as drawn (`Conversation.lastTurnId`) and
// is refused, stopping and marking nothing, once the starter has moved on; «Ferma tutte»
// (`orchestra.stop`) stays the installed line's, declared.
import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { shownStopTarget, type Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Adapter, ProviderContext } from "../../providers/src/types";
import { setup, chat, say, until, children, texts, PACE, type Fake } from "./orchestra.harness";

const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
/** The chat as the page is told it (bootstrap): what the composer draws its controls from. */
const drawn = async (engine: Engine, id: string) => ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === id)!;
/** The code of a refusal, or "admitted". */
const outcome = (promise: Promise<unknown>) => promise.then(() => "admitted", (error: { code?: string }) => error?.code ?? String(error));
const own: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const f of own.splice(0).reverse()) await f(); });

function barrier() {
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { release = resolve; });
  return { entered, release };
}

async function seeded(adapter: Adapter) {
  const root = await mkdtemp(join(tmpdir(), "r2-admit-stop-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  const db = new Database(":memory:");
  const base = { title: "Work", cwd, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1 };
  db.append([
    { type: "conversation", conversation: { ...base, id: "root" } as Conversation },
    { type: "conversation", conversation: { ...base, id: "starter", orchestra: { parent: "root", root: "root", depth: 1, key: "starter", context: "prompt" } } as unknown as Conversation },
    { type: "conversation", conversation: { ...base, id: "child", orchestra: { parent: "starter", root: "root", depth: 2, key: "child", context: "prompt" } } as unknown as Conversation },
  ]);
  const storage = Object.fromEntries(methods.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const e = new Engine(storage, { codex: adapter }, { defaultCwd: cwd, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await e.init();
  own.push(async () => { await e.close().catch(() => {}); db.close(); await rm(root, { recursive: true, force: true }); });
  return e;
}

// Adapted (D): was «RED». «Ferma tutte» in the Orchestra rows goes through `orchestra.stop`, on local
// pages only (the door refuses it), exactly as on the installed line: on a starter another agent
// started, it stops the starter's own run too. Declared, not changed.
it("F1 unchanged from the installed line: «Ferma tutte» of a nested starter's Orchestra card stops the starter's own run too", async () => {
  // The control as drawn: the card's owner is the chat whose started chats it lists
  // (ActivityChats.tsx owner = chats[0].conversationId; nested starters handled: `first = owner === rootId`),
  // documented «Ferma tutte stops every chat it started»; it sends orchestra.stop on the owner.
  const rows = readFileSync(new URL("../../../apps/renderer/src/OrchestraRows.tsx", import.meta.url), "utf8");
  const chats = readFileSync(new URL("../../../apps/renderer/src/orchestraChats.tsx", import.meta.url), "utf8");
  expect(rows).toMatch(/key: "stop-all", label: t\("chat\.shared\.stopAll"\).*stopChat\(client, owner\)/);
  expect(JSON.parse(readFileSync(new URL("../../i18n/locales/it/chat.json", import.meta.url), "utf8"))["chat.shared.stopAll"]).toBe("Ferma tutte");
  expect(rows).toMatch(/The chat in front: «Ferma tutte» stops every chat it started/);
  expect(chats).toMatch(/export async function stopChat[\s\S]{0,120}method: "orchestra\.stop", conversationId: id/);

  const started = { starter: barrier(), child: barrier() };
  const aborted: string[] = [];
  const release = barrier();
  const e = await seeded(async (ctx) => {
    const id = ctx.conversationId as keyof typeof started;
    ctx.signal.addEventListener("abort", () => { aborted.push(id); }, { once: true });
    started[id].release();
    await Promise.race([release.entered, new Promise((r) => ctx.signal.addEventListener("abort", r, { once: true }))]);
  });
  try {
    await e.request({ method: "run.start", conversationId: "child", text: "child work" });
    await started.child.entered;
    // The person writes in the nested starter (its own tab, or another window): its own run.
    await e.request({ method: "run.start", conversationId: "starter", text: "starter's own work" });
    await started.starter.entered;
    // «Ferma tutte» in the starter's card (working: a chat under it works).
    await e.request({ method: "orchestra.stop", conversationId: "starter" });
    expect(aborted).toContain("child");
    expect(aborted).toContain("starter");
  } finally {
    release.release();
  }
});

/** A starter P whose first turn started A (at work until stopped); P idle afterwards. */
async function starterWithA(onNew: (c: ProviderContext, o: Fake) => Promise<void>) {
  let holdB = true;
  const seen: ProviderContext[] = [];
  const aborted: string[] = [];
  const hold = (c: ProviderContext, key: string) => new Promise<void>((resolve) => {
    c.signal.addEventListener("abort", () => { aborted.push(key); resolve(); }, { once: true });
  });
  const ctx = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      say(c, "ok", "Avviata A.");
    } else if (c.text === "nuovo") await onNew(c, o);
    else if (c.text.includes("compito a")) await hold(c, "A");
    else if (c.text.includes("compito b")) {
      if (holdB) await hold(c, "B");
      else say(c, "r", "risposta b");
    } else say(c, "w", "Ricevuto.");
  });
  const parent = await chat(ctx.engine, ctx.root);
  await ctx.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => !ctx.engine.runs.has(parent.id) && children(ctx.engine, parent.id)[0]?.orchestra?.live, "A at work, P idle");
  // What the page draws: P idle (no Stop target), its chats at work: the composer's «Ferma le chat avviate».
  expect(shownStopTarget(ctx.engine.conversations.get(parent.id)!)).toBeUndefined();
  // Adapted (D): the press names P's last turn as drawn.
  const turnId = (await drawn(ctx.engine, parent.id)).lastTurnId;
  expect(turnId).toBeTypeOf("string");
  const press = { method: "orchestra.stopStarted", conversationId: parent.id, turnId };
  return { ...ctx, seen, aborted, parent, press, answerB: () => { holdB = false; } };
}

// Adapted (D): was «RED ... stops a chat the starter's successor turn started». Now refused.
it("F2 a stale «Ferma le chat avviate» is refused once the starter's successor turn runs: neither A nor B is stopped", async () => {
  const bStarted = barrier(), t2 = barrier();
  const s = await starterWithA(async (c, o) => {
    await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    bStarted.release();
    await Promise.race([t2.entered, new Promise((r) => c.signal.addEventListener("abort", r, { once: true }))]);
    say(c, "n", "Avviata B.");
  });
  try {
    // Before the press's RPC arrives, another window writes in P: its turn T2 starts B.
    await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
    await bStarted.entered;
    await until(() => children(s.engine, s.parent.id).find((c) => c.orchestra?.key === "b")?.orchestra?.live, "B at work");
    const b = children(s.engine, s.parent.id).find((c) => c.orchestra?.key === "b")!;
    expect(await outcome(s.engine.request(s.press))).toBe("state");
    // Nothing is stopped: neither B (a successor turn's work the press never saw) nor A.
    expect({ aborted: s.aborted, bReport: s.engine.conversations.get(b.id)!.orchestra?.report?.status, paused: s.engine.conversations.get(s.parent.id)!.orchestraPaused }).toEqual({ aborted: [], bReport: undefined, paused: undefined });
  } finally {
    t2.release();
  }
});

// Adapted (D): was «RED ... marks the running successor paused». Now refused, nothing marked.
it("F3 a stale «Ferma le chat avviate» is refused while the successor runs: nothing is marked, B's answer wakes P", async () => {
  const go = barrier();
  const s = await starterWithA(async (c, o) => {
    await go.entered;
    await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    say(c, "n", "Avviata B, aspetto la sua risposta.");
  });
  s.answerB();
  // The other window's message opens T2 (personWrote clears any mark) ...
  await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
  // ... then the press drawn on the idle P arrives: refused.
  expect(await outcome(s.engine.request(s.press))).toBe("state");
  expect(s.aborted).toEqual([]);
  go.release();
  await until(() => children(s.engine, s.parent.id).find((c) => c.orchestra?.key === "b")?.orchestra?.report, "B's answer");
  // Adapted (D): A works on (the refused press stopped nothing), so the wait is for P alone: B's
  // answer wakes it for a third turn.
  await until(() => texts(s.seen, s.parent.id).length === 3 && !s.engine.runs.has(s.parent.id), "P woken by B's answer");
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 150));
  expect({
    paused: s.engine.conversations.get(s.parent.id)!.orchestraPaused,
    turns: texts(s.seen, s.parent.id).length,
  }).toEqual({ paused: undefined, turns: 3 });
});

it("control: without the stale press, B's answer wakes P after T2", async () => {
  const go = barrier();
  const s = await starterWithA(async (c, o) => {
    await go.entered;
    await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    say(c, "n", "Avviata B, aspetto la sua risposta.");
  });
  s.answerB();
  await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
  go.release();
  await until(() => texts(s.seen, s.parent.id).length === 3, "P woken by B's answer");
  expect(texts(s.seen, s.parent.id)[2]).toContain("risposta b");
});

// Adapted (D): a chat with no turn publishes no last turn; a press naming any is refused.
it("holds: stopStarted on a chat with no turn is refused, stops nothing and marks nothing", async () => {
  const e = await seeded(async () => {});
  expect(await drawn(e, "child")).not.toHaveProperty("lastTurnId");
  expect(await outcome(e.request({ method: "orchestra.stopStarted", conversationId: "child", turnId: "any" }))).toBe("state");
  expect(e.conversations.get("child")!.orchestraPaused).toBeUndefined();
});

// Added (D): the press as drawn, on the chat as drawn, does what it did; drawn on a turn the chat
// has left behind (idle again after a newer turn), it is refused.
it("a press drawn on the starter's last turn stops A and marks P; one drawn before a newer, ended turn is refused", async () => {
  const s = await starterWithA(async (c) => { say(c, "n", "Fatto."); });
  // A newer turn, ended: P idle again, its last turn another.
  await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
  await until(() => !s.engine.runs.has(s.parent.id) && texts(s.seen, s.parent.id).length === 2, "T2 ended");
  await s.engine.flush();
  expect(await outcome(s.engine.request(s.press))).toBe("state");
  expect([s.aborted, s.engine.conversations.get(s.parent.id)!.orchestraPaused]).toEqual([[], undefined]);
  // Drawn again now: admitted.
  const now = { ...s.press, turnId: (await drawn(s.engine, s.parent.id)).lastTurnId };
  expect(now.turnId).not.toBe(s.press.turnId);
  const answer = (await s.engine.request(now)) as { stopped: string[] };
  await until(() => s.aborted.includes("A"), "A stopped");
  expect(answer.stopped).toEqual([children(s.engine, s.parent.id)[0]!.id]);
});
