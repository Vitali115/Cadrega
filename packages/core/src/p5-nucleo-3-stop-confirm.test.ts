// Copied into the branch by the builder from the confirmation reading (Claude Opus 5.5,
// p5-nucleo-verifica-2.md, «Conferma»), as it was.
// Confirmation reading of rule 3b at f7f19305: «Ferma le chat avviate» names the turn drawn
// (`orchestra.stopStarted {conversationId, turnId}`). Synthetic adapters only.
import { expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import type { Engine } from "./engine";
import type { ProviderContext } from "../../providers/src/types";
import { setup, chat, say, until, idle, children, texts, PACE, type Fake } from "./orchestra.harness";

function barrier() {
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { release = resolve; });
  return { entered, release };
}
/** What a page is told of P: its last turn as published (bootstrap). */
async function drawnTurn(e: Engine, id: string) {
  const boot = (await e.request({ method: "bootstrap" })) as { conversations: Conversation[] };
  return boot.conversations.find((c) => c.id === id)?.lastTurnId;
}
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
    } else if (c.text.includes("nuovo")) await onNew(c, o);
    else if (c.text.includes("compito a")) await hold(c, "A");
    else if (c.text.includes("compito b")) {
      if (holdB) await hold(c, "B");
      else say(c, "r", "risposta b");
    } else say(c, "w", "Ricevuto.");
  });
  const parent = await chat(ctx.engine, ctx.root);
  await ctx.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => !ctx.engine.runs.has(parent.id) && children(ctx.engine, parent.id)[0]?.orchestra?.live, "A at work, P idle");
  const turnId = await drawnTurn(ctx.engine, parent.id);
  expect(turnId, "the page is told P's last turn").toBeTypeOf("string");
  const press = { method: "orchestra.stopStarted", conversationId: parent.id, turnId };
  return { ...ctx, seen, aborted, parent, press, answerB: () => { holdB = false; } };
}
const refusal = (p: Promise<unknown>) => p.then(() => "admitted", (e: { code?: string; name?: string; message?: string }) => (e as { body?: () => { conflict?: { code?: string } } }).body?.().conflict?.code ?? e.code ?? e.message);

it("F2 now: a press drawn on T1 arriving while T2 runs is refused, nothing stopped", async () => {
  const bStarted = barrier(), t2 = barrier();
  const s = await starterWithA(async (c, o) => {
    await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    bStarted.release();
    await Promise.race([t2.entered, new Promise((r) => c.signal.addEventListener("abort", r, { once: true }))]);
    say(c, "n", "Avviata B.");
  });
  try {
    await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
    await bStarted.entered;
    expect(await refusal(s.engine.request(s.press))).toBe("state");
    expect(s.aborted).toEqual([]);
    expect(s.engine.conversations.get(s.parent.id)!.orchestraPaused).toBeUndefined();
  } finally {
    t2.release();
  }
});

it("F2 after T2 ended: a press drawn on T1 is refused although P is idle again", async () => {
  const s = await starterWithA(async (c, o) => {
    await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    say(c, "n", "Avviata B.");
  });
  await s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
  await until(() => !s.engine.runs.has(s.parent.id) && children(s.engine, s.parent.id).find((c) => c.orchestra?.key === "b")?.orchestra?.live, "T2 ended, B at work");
  expect(await refusal(s.engine.request(s.press))).toBe("state");
  expect(s.aborted).toEqual([]);
  // The press drawn now (on T2) is admitted and stops A and B.
  const fresh = { ...s.press, turnId: await drawnTurn(s.engine, s.parent.id) };
  expect(fresh.turnId).not.toBe(s.press.turnId);
  const answer = (await s.engine.request(fresh)) as { stopped: string[] };
  expect(answer.stopped.length).toBe(2);
});

it("F3 during T2's admission: a press drawn on T1 is admitted (no run yet) but leaves no pause on the turn that opens", async () => {
  const go = barrier(), admitted = barrier(), resume = barrier();
  const s = await starterWithA(async (c, o) => {
    await go.entered;
    const r = await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" }).then((x) => JSON.stringify(x).slice(0, 300), (e) => "ERR " + String(e?.message ?? e).slice(0, 300));
    console.log("PROBE start B ->", r);
    say(c, "n", "Avviata B, aspetto la sua risposta.");
  });
  s.answerB();
  // Hold T2's admission at one of its waits before openTurn (the started chats' news).
  const eng = s.engine as unknown as { orchestraNews: (id: string) => Promise<unknown> };
  const real = eng.orchestraNews.bind(s.engine);
  let held = false;
  eng.orchestraNews = async (id: string) => {
    if (!held && id === s.parent.id) { held = true; admitted.release(); await resume.entered; }
    return real(id);
  };
  const t2 = s.engine.request({ method: "run.start", conversationId: s.parent.id, text: "nuovo" });
  await admitted.entered;
  expect(s.engine.runs.has(s.parent.id)).toBe(false);
  const verdict = await refusal(s.engine.request(s.press));
  resume.release();
  const opened = await t2.then((x) => JSON.stringify(x).slice(0, 160), (e) => "T2 refused: " + String(e?.message ?? e).slice(0, 200));
  console.log("PROBE verdict", verdict, "| T2", opened, "| aborted", s.aborted, "| runs", s.engine.runs.has(s.parent.id), "| paused", s.engine.conversations.get(s.parent.id)!.orchestraPaused);
  go.release();
  await until(() => children(s.engine, s.parent.id).find((c) => c.orchestra?.key === "b")?.orchestra?.report, "B's answer");
  await idle(s.engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 150));
  await idle(s.engine);
  expect({ verdict, aborted: s.aborted, paused: s.engine.conversations.get(s.parent.id)!.orchestraPaused, turns: texts(s.seen, s.parent.id).length })
    .toEqual({ verdict: "admitted", aborted: ["A"], paused: undefined, turns: 3 });
});
