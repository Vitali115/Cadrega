/**
 * The rows Orchestra writes for the cards of messages between chats (docs/timeline.md, «Carte»):
 * what a chat sends and receives carries its kind, a bounded text, and the call it tells.
 */
import { expect, it } from "vitest";
import { boundMessageText, MESSAGE_BYTES, MESSAGE_CHARS, type Item } from "@cadrega/contracts";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import { transcriptRows } from "../../client/src/work-log";
import { setup, chat, page, say, until, idle, children, texts, PACE, type Fake } from "./orchestra.harness";

const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text));

/** A tool call as a provider shows it: its item at work, its input, then the call, then its end. */
async function called(c: ProviderContext, o: Fake, key: string, tool: "orchestra_send" | "orchestra_note", args: Record<string, unknown>) {
  const e = new TurnEmitter(c);
  e.start(key, "tool", `mcp__cadrega_orchestra__${tool}`, "", {}, { activity: { kind: "mcp", server: "cadrega_orchestra", tool } });
  e.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args));
  const result = await o.call(c.conversationId, tool, args);
  e.complete(key);
  return { result, id: e.id(key) };
}

it("bounds a message's text in characters and in JSON bytes, at a character's boundary", () => {
  expect(boundMessageText("breve")).toEqual({ text: "breve" });
  const ascii = boundMessageText("a".repeat(40_000));
  expect(ascii).toEqual({ text: "a".repeat(MESSAGE_CHARS), cut: true });
  const cjk = boundMessageText("字".repeat(11_000));
  expect(cjk.cut).toBe(true);
  expect(jsonBytes(cjk.text)).toBeLessThanOrEqual(MESSAGE_BYTES);
  expect(jsonBytes(cjk.text + "字")).toBeGreaterThan(MESSAGE_BYTES);
  // A pair is never halved; quotes and line ends count as JSON writes them.
  const emoji = boundMessageText("😀".repeat(5_000));
  expect(Array.from(emoji.text).every((p) => p === "😀")).toBe(true);
  expect(jsonBytes(emoji.text)).toBeLessThanOrEqual(MESSAGE_BYTES);
  const escaped = boundMessageText('"\n\\\u0001'.repeat(4_000));
  expect(jsonBytes(escaped.text)).toBeLessThanOrEqual(MESSAGE_BYTES);
  expect(escaped.cut).toBe(true);
});

it("a start carries its task, the answer its kind and the whole share the agent read", async () => {
  const answer = `**Fatto.** ${"riga di risposta lunga. ".repeat(300)}`;
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Revisore", prompt: "# Leggi\n\nRivedi il modulo." });
      say(c, "a", "Avviato.");
    } else if (c.text.includes("Rivedi il modulo")) say(c, "r", answer);
    else say(c, "w", "Letto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => texts(seen, parent.id).length === 2, "the wake");
  await idle(engine);
  const [child] = children(engine, parent.id);
  const rows = await page(engine, parent.id);
  const start = rows.find((i) => i.activity?.chat)!;
  expect(start.botMessage).toEqual({ direction: "out", peers: [child!.id], text: "# Leggi\n\nRivedi il modulo.", hop: 0, kind: "task" });
  // Its activity stays: the card reads the chat's state from it.
  expect(start.activity).toMatchObject({ kind: "agent", agentStatus: "completed", chat: { id: child!.id } });
  const got = rows.find((i) => i.botMessage?.direction === "in")!;
  expect(got.botMessage).toMatchObject({ direction: "in", peers: [child!.id], kind: "answer", hop: 0 });
  // Longer than the old 4,000: what the agent itself received, uncut.
  expect(answer.length).toBeGreaterThan(4_000);
  expect(got.botMessage!.text).toBe(answer.trim());
  expect(got.botMessage!.cut).toBeUndefined();
  // In the started chat: its task, as a task.
  const task = (await page(engine, child!.id)).find((i) => i.botMessage)!;
  expect(task.botMessage).toMatchObject({ direction: "in", peers: [parent.id], kind: "task", text: "# Leggi\n\nRivedi il modulo." });
});

it("a send that opens a turn and a note name the calls they tell; the timeline draws each once", async () => {
  const seen: ProviderContext[] = [];
  const calls: Record<string, string> = {};
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Revisore", prompt: "compito" });
    } else if (c.text === "ancora") {
      calls.send = (await called(c, o, "send", "orchestra_send", { to: "r", text: "Ora controlla i test." })).id;
      say(c, "a", "Inviato.");
    } else if (c.text.includes("Ora controlla i test.")) {
      calls.note = (await called(c, o, "note", "orchestra_note", { text: "A metà strada." })).id;
      say(c, "r", "Test controllati.");
    } else if (c.text.includes("compito")) say(c, "r", "Fatto il compito.");
    else say(c, "w", "Letto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => texts(seen, parent.id).length === 2, "the first wake");
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "ancora" });
  await until(() => texts(seen, parent.id).length === 4, "the second wake");
  await idle(engine);
  const [child] = children(engine, parent.id);
  const rows = await page(engine, parent.id);
  const sent = rows.filter((i) => i.activity?.chat && i.botMessage?.kind === "message");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.botMessage).toEqual({ direction: "out", peers: [child!.id], text: "Ora controlla i test.", hop: 0, kind: "message", call: calls.send });
  // In the started chat: the message, its note as a card, the call named.
  const own = await page(engine, child!.id);
  expect(own.filter((i) => i.botMessage?.direction === "in").map((i) => i.botMessage!.kind)).toEqual(["task", "message"]);
  const note = own.find((i) => i.botMessage?.direction === "out")!;
  expect(note).toMatchObject({ kind: "notice", text: "A metà strada.", botMessage: { direction: "out", peers: [parent.id], text: "A metà strada.", hop: 0, kind: "note", call: calls.note } });
  // The starter received it as a note, its text keeping «Nota: ».
  expect(rows.some((i) => i.botMessage?.direction === "in" && i.botMessage.kind === "note" && i.botMessage.text === "Nota: A metà strada.")).toBe(true);
  // Drawn once: the call's own tool row is not drawn beside its card.
  const drawn = (items: Item[]) =>
    transcriptRows(items, new Map()).flatMap((r) => (r.type === "work" ? [...r.entries, ...r.tail].flatMap((e) => e.ids) : r.type === "messages" ? r.ids : [r.id]));
  expect(drawn(rows)).not.toContain(calls.send);
  expect(drawn(own)).not.toContain(calls.note);
  expect(drawn(rows)).toContain(sent[0]!.id);
});

it("a send to a chat at work is one row, never a second when its turn opens later", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "r", title: "Revisore", prompt: "compito lungo" });
      // While it works (no steer here): the words wait for its next turn.
      await until(() => children(engine, c.conversationId)[0]?.state === "running", "the chat at work");
      const { result } = await called(c, o, "send", "orchestra_send", { to: "r", text: "E poi i test." });
      expect(result.sent.delivery).toContain("opens its next turn");
      release();
    } else if (c.text.includes("compito lungo")) {
      await gate;
      say(c, "r", "Fatto.");
    } else if (c.text.includes("E poi i test.")) say(c, "r", "Test fatti.");
    else say(c, "w", "Letto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(async () => {
    const child = children(engine, parent.id)[0];
    return child && (await page(engine, child.id)).filter((i) => i.botMessage?.direction === "in").length === 2;
  }, "its second turn");
  await idle(engine);
  const rows = await page(engine, parent.id);
  const out = rows.filter((i) => i.botMessage?.direction === "out");
  expect(out.map((i) => [i.kind, i.botMessage!.kind, i.botMessage!.text, !!i.botMessage!.joined])).toEqual([
    ["tool", "task", "compito lungo", false],
    ["notice", "message", "E poi i test.", false],
  ]);
  // Its own text too, for the history CLI; and the row of the turn it opened later sends nothing again.
  expect(out[1]!.text).toBe("E poi i test.");
  expect(rows.filter((i) => i.activity?.chat)).toHaveLength(2);
});

it("a 40,000-character task and its completion, and 11,000 CJK characters, stay within the journal's bounds", async () => {
  const long = "x".repeat(40_000);
  const cjk = "字".repeat(11_000);
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: long });
      await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: cjk });
    } else if (c.text.includes(long)) say(c, "r", "Fatto A.");
    else if (c.text.includes(cjk)) say(c, "r", cjk);
    else say(c, "w", "Letto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).every((c) => c.orchestra?.report?.read) && children(engine, parent.id).length === 2, "both answers read", 8000);
  await idle(engine);
  const rows = await page(engine, parent.id);
  const starts = rows.filter((i) => i.activity?.chat);
  // Their status patches went through: both rows say how the chats ended.
  expect(starts.map((i) => i.activity!.agentStatus)).toEqual(["completed", "completed"]);
  const [a, b] = starts.map((i) => i.botMessage!);
  expect(a).toMatchObject({ kind: "task", cut: true });
  expect(a!.text).toBe("x".repeat(MESSAGE_CHARS));
  expect(b!.cut).toBe(true);
  expect(jsonBytes(b!.text)).toBeLessThanOrEqual(MESSAGE_BYTES);
  // The CJK answer is bounded the same way; the started chat's own first message stays whole.
  const answer = rows.find((i) => i.botMessage?.direction === "in" && i.botMessage.kind === "answer" && i.botMessage.text.startsWith("字"))!;
  expect(answer.botMessage!.cut).toBe(true);
  expect(jsonBytes(answer.botMessage!.text)).toBeLessThanOrEqual(MESSAGE_BYTES);
  const first = (await page(engine, children(engine, parent.id).find((c) => c.orchestra!.key === "a")!.id)).find((i) => i.botMessage)!;
  // The page carries the latest portion of a long text; `length` says the whole is kept.
  expect(first.length).toBe(long.length);
  expect(first.botMessage).toMatchObject({ kind: "task", cut: true });
});

it("names a call only by its exact arguments: two sends of the same words to two chats, in both orders", async () => {
  const seen: ProviderContext[] = [];
  const named: Record<string, string> = {};
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    const e = new TurnEmitter(c);
    const input = (key: string, args: Record<string, unknown>) => e.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args));
    const start = (key: string) => e.start(key, "tool", "mcp__cadrega_orchestra__orchestra_send", "", {}, { activity: { kind: "mcp", server: "cadrega_orchestra", tool: "orchestra_send" } });
    const words = "Stesse parole.";
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "compito b" });
    } else if (c.text === "prima a") {
      // A's call journaled with its input, B's not yet: B's card names nothing; then A's names A's.
      start("to-a");
      input("to-a", { to: "a", text: words });
      start("to-b");
      await o.call(c.conversationId, "orchestra_send", { to: "b", text: words });
      await o.call(c.conversationId, "orchestra_send", { to: "a", text: words });
      input("to-b", { to: "b", text: words });
      named.firstA = e.id("to-a");
      e.complete("to-a");
      e.complete("to-b");
    } else if (c.text === "prima b") {
      start("to-b2");
      input("to-b2", { to: "b", text: words });
      start("to-a2");
      await o.call(c.conversationId, "orchestra_send", { to: "a", text: words });
      await o.call(c.conversationId, "orchestra_send", { to: "b", text: words });
      input("to-a2", { to: "a", text: words });
      named.firstB = e.id("to-b2");
      e.complete("to-b2");
      e.complete("to-a2");
    } else if (c.text.startsWith("compito") || c.text.includes(words)) say(c, "r", "Fatto.");
    else say(c, "w", "Letto.");
  });
  const parent = await chat(engine, root);
  // A turn of the starter, then everything it set going, until every answer was read.
  const turn = async (text: string) => {
    await engine.request({ method: "run.start", conversationId: parent.id, text });
    await until(async () => {
      await engine.flush();
      const kids = children(engine, parent.id);
      return kids.length === 2 && !engine.runs.size && kids.every((k) => k.orchestra?.report?.read);
    }, `the end of «${text}»`, 8000);
  };
  await turn("delega");
  await turn("prima a");
  await turn("prima b");
  const [a, b] = ["a", "b"].map((key) => children(engine, parent.id).find((c) => c.orchestra!.key === key)!);
  const sends = (await page(engine, parent.id)).filter((i) => i.botMessage?.direction === "out" && i.botMessage.kind === "message");
  // In journal order: «prima a» sent to B then A, «prima b» to A then B.
  expect(sends.map((i) => [i.botMessage!.peers[0], i.botMessage!.call ?? null])).toEqual([
    [b!.id, null],
    [a!.id, named.firstA],
    [a!.id, null],
    [b!.id, named.firstB],
  ]);
});

it("the answers a person's message carries are its turn's cards, before the message, once", async () => {
  const seen: ProviderContext[] = [];
  let n = 0;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text.includes("compito")) return say(c, "r", `fatto ${c.text.match(/compito (\d)/)?.[1]}`);
      // Every turn of the starter, woken or not, starts one more chat; past two wakes the answer waits.
      if (!c.text.endsWith("basta")) await o.call(c.conversationId, "orchestra_start", { key: `k${n}`, title: `K${n}`, prompt: `compito ${n++}` });
      else say(c, "ok", "Va bene.");
    },
    { wakes: 2 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "via" });
  await until(() => children(engine, parent.id).length === 3 && !engine.runs.size, "three chats");
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 100));
  await idle(engine);
  expect(children(engine, parent.id).filter((c) => !c.orchestra!.report?.read)).toHaveLength(1);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "basta" });
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 100));
  await idle(engine);
  // The agent was told the answer with the person's words: the person sees its card, then the bubble.
  expect(texts(seen, parent.id).at(-1)).toContain("fatto 2");
  const rows = await page(engine, parent.id);
  const person = rows.find((i) => i.kind === "user" && i.text === "basta")!;
  const turn = rows.filter((i) => i.runId === person.runId && i.kind === "user");
  expect(turn.map((i) => (i.botMessage ? `card:${i.botMessage.kind}:${i.botMessage.text}` : i.text))).toEqual(["card:answer:fatto 2", "basta"]);
  // Once: no later wake tells it again, and every answer has exactly one card.
  expect(rows.filter((i) => i.botMessage?.direction === "in").map((i) => i.botMessage!.text).sort()).toEqual(["fatto 0", "fatto 1", "fatto 2"]);
  // Drawn as the band that opens the turn, then the person's message, then its work.
  const drawn = transcriptRows(rows, new Map()).filter((r) => r.type !== "work" || r.runId === person.runId);
  const at = drawn.findIndex((r) => r.type === "user" && r.id === person.id);
  expect(drawn[at - 1]).toMatchObject({ type: "messages", direction: "in", runId: person.runId });
});

// The reviewer's reproductions (pareri/carte-insieme.md, 30 Nov), kept as regression tests.
it("a child's answer delivered with the person's message has its card in that turn (reviewer)", async () => {
  let resolve!: () => void;
  const gate = new Promise<void>((r) => (resolve = r));
  const seen: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delegate") {
        await o.call(c.conversationId, "orchestra_start", { key: "review", title: "Review", prompt: "worker-turn" });
        say(c, "p", "Started");
      } else if (c.text.includes("worker-turn")) {
        await gate;
        say(c, "a", "child-marker-739");
      } else {
        seen.push(c.text);
        say(c, "p", "Done");
      }
    },
    {},
    { orchestraPace: { ...PACE, cohort: 6000, cohortMax: 6500 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delegate" });
  await until(() => children(engine, parent.id).length === 1);
  await until(() => !engine.runs.has(parent.id));
  resolve();
  await until(() => children(engine, parent.id)[0]?.orchestra?.report);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "human-marker-981" });
  await idle(engine);
  const rows = await page(engine, parent.id);
  expect(seen.some((t) => t.includes("child-marker-739") && t.includes("human-marker-981"))).toBe(true);
  expect(children(engine, parent.id)[0]?.orchestra?.report?.read).toBe(true);
  expect(rows.filter((i) => i.botMessage?.direction === "in" && i.botMessage.text.includes("child-marker-739"))).toHaveLength(1);
});

it("a send confirmed after its sender's turn was replaced is a card of the run that sent it (reviewer)", async () => {
  let ack: (() => void) | undefined;
  let endChild!: () => void, endNext!: () => void;
  const childGate = new Promise<void>((r) => (endChild = r)),
    nextGate = new Promise<void>((r) => (endNext = r));
  let send: Promise<unknown> | undefined;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delegate") await o.call(c.conversationId, "orchestra_start", { key: "review", title: "Review", prompt: "keep-worker-turn-open" });
    else if (c.text.includes("keep-worker-turn-open")) {
      c.registerSteer!(async (input) => {
        ack = () => c.inputState?.(input.id, "seen", Date.now());
        return { delivery: "input_channel" as const, awaiting: true };
      });
      await childGate;
    } else if (c.text === "send-now") {
      send = o.call(c.conversationId, "orchestra_send", { to: "review", text: "marker-of-send" }, c.signal);
      await Promise.race([send, new Promise<void>((r) => c.signal.addEventListener("abort", () => r(), { once: true }))]);
    } else if (c.text === "replacement") await nextGate;
  });
  try {
    const parent = await chat(engine, root);
    const run = (text: string) => engine.request({ method: "run.start", conversationId: parent.id, text }) as Promise<{ runId: string }>;
    await run("delegate");
    await until(() => !engine.runs.has(parent.id) && children(engine, parent.id).some((ch) => engine.runs.get(ch.id)?.steer));
    const before = await run("send-now");
    await until(() => ack, "child queued steer");
    await engine.request({ method: "run.cancel", conversationId: parent.id, target: { kind: "run", runId: before.runId } });
    await until(() => !engine.runs.has(parent.id));
    const next = await run("replacement");
    await until(() => engine.runs.get(parent.id)?.emit);
    ack!();
    await send;
    await engine.flush();
    const found = (await page(engine, parent.id)).filter((i) => i.botMessage?.direction === "out" && i.botMessage.text === "marker-of-send");
    expect(found).toHaveLength(1);
    expect(found[0]?.runId).toBe(before.runId);
    expect(found[0]?.runId).not.toBe(next.runId);
    // Written outside the turn at work, it names no call of it.
    expect(found[0]?.botMessage?.call).toBeUndefined();
  } finally {
    endChild();
    endNext();
  }
});
