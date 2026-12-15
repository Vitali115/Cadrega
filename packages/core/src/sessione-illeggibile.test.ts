/**
 * A chat whose native session cannot be resumed because the resume's answer is larger than the
 * channel reads (docs/limits.md › «Frame dei provider»). Before 26 Nov 2026 every «riprendi»
 * failed the same way (the Orchestra chat 3b9c9050, 2026-11-24: an 18.8 MB thread/resume
 * answer); now the turn goes on in a fresh session of the same provider, said once, bound as the
 * next generation, and the turn after resumes that one. A started chat's starter reads that it
 * went on, not that it failed. The adapter here stands for Codex's (codex.ts → codex-session.ts
 * `start`), with the real engine and archive.
 */
import { expect, it } from "vitest";
import { resolve } from "node:path";
import { MAX_FRAME_BYTES, ProviderFrameTooLarge } from "../../providers/src/json-rpc";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import { chat, idle, page, say, setup, task, until, children } from "./orchestra.harness";

const BYTES = 18_823_861; // the real answer's size, measured on a copy of the thread
/** A provider that cannot read back the sessions named, as Codex could not that thread. */
function provider(unreadable: Set<string>, seen: ProviderContext[], fresh: string[]) {
  return (c: ProviderContext) => {
    seen.push(c);
    let id = c.session?.nativeId;
    if (id && unreadable.has(id)) {
      const answer = c.sessionLost?.({ reason: "frame_too_large", method: "thread/resume", bytes: BYTES, limit: MAX_FRAME_BYTES });
      if (!answer) throw new ProviderFrameTooLarge("thread/resume", BYTES, MAX_FRAME_BYTES, "response");
      // Asked once a turn: a fresh session's own answer is never replaced again.
      expect(c.sessionLost!({ reason: "frame_too_large", method: "thread/resume", bytes: BYTES, limit: MAX_FRAME_BYTES })).toBeUndefined();
      fresh.push(answer.instruction);
      id = `native-fresh-${fresh.length}`;
    }
    new TurnEmitter(c).session(id ?? "native-long");
  };
}

it("goes on in a fresh session when the resume cannot be read, says it once, and resumes the fresh one after", async () => {
  const seen: ProviderContext[] = [];
  const fresh: string[] = [];
  const read = provider(new Set(["native-long"]), seen, fresh);
  const { engine, db, root } = await setup(async (c) => {
    read(c);
    say(c, "r", `ok ${c.text}`);
  });
  const c = await chat(engine, root, "codex");
  for (const text of ["uno", "due", "tre", "quattro"]) {
    await engine.request({ method: "run.start", conversationId: c.id, text });
    await idle(engine);
  }
  // Every turn went through: no «riprendi» fails, the second one least of all.
  expect(db.turns(c.id).map((turn) => turn.status)).toEqual(["completed", "completed", "completed", "completed"]);
  expect(seen.map((s) => s.session?.nativeId ?? null)).toEqual([null, "native-long", "native-fresh-1", "native-fresh-1"]);
  expect(seen[2]!.session!.generation).toBe(2);
  expect(db.session(c.id, "codex", resolve(root))).toMatchObject({ nativeId: "native-fresh-1", generation: 2 });
  // The fresh session's model is told it remembers nothing, and how to read the chat (here, with an
  // archive that gives no session bridge, in its instruction); no sequence line any more (D6).
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toContain("earlier native Codex session could not be resumed: its resume answer (18.8 MB)");
  expect(fresh[0]).toContain("scoped history CLI");
  expect(fresh[0]).not.toContain("Cadrega sequence");
  // The chat says it once, in its own words.
  const notices = (await page(engine, c.id)).filter((item) => item.kind === "notice");
  expect(notices.map((item) => item.title)).toEqual(["Sessione nuova"]);
  expect(notices[0]!.text).toContain("risposta di ripresa (18,8 MB) supera quanto Cadrega legge (16,8 MB)");
  expect(notices[0]!.text).toContain("legge i turni precedenti dalla cronologia di Cadrega");
});

it("tells a started chat's starter that it went on in a fresh session, not that it failed", async () => {
  const seen: ProviderContext[] = [];
  const fresh: string[] = [];
  const read = provider(new Set(["native-a"]), seen, fresh);
  let told = "";
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
      return say(c, "ok", "Avviata.");
    }
    if (t === "compito a") {
      new TurnEmitter(c).session("native-a");
      return say(c, "r", "prima risposta");
    }
    if (t === "ancora") {
      read(c);
      return say(c, "r", "seconda risposta");
    }
    if (c.text.includes("[Orchestra:") && c.text.includes("seconda risposta")) told = c.text;
    else if (c.text.includes("[Orchestra:") && c.text.includes("prima risposta")) {
      await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" });
      return say(c, "ok", "Ancora.");
    }
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root, "codex");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => told, "the starter told of the second turn");
  await idle(engine);
  const a = children(engine, parent.id).find((child) => child.orchestra!.key === "a")!;
  expect(a.orchestra!.report).toMatchObject({ status: "completed", freshSession: { provider: "codex", bytes: BYTES, limit: MAX_FRAME_BYTES } });
  expect(told).toContain("finished in");
  expect(told).toContain("its earlier codex session could not be resumed (its resume answer, 18.8 MB, is more than Cadrega reads), so this turn ran in a fresh codex session");
  expect(told).not.toContain("failed");
  expect(fresh).toHaveLength(1);
});

// From the independent reading of 26 Nov 2026 (GPT-6.2 Sol, protocollo-recovery.test.ts): the switch
// takes effect only when the fresh session is bound; a start that fails before leaves everything as it was.
const unreadable = (c: ProviderContext) => c.sessionLost?.({ reason: "frame_too_large", method: "thread/resume", bytes: BYTES, limit: MAX_FRAME_BYTES });

it("keeps «Riprendi» when the fresh session's start fails before it is bound: the old binding stands", async () => {
  const { engine, db, root } = await setup(async (c) => {
    if (c.session) {
      expect(unreadable(c)).toBeDefined();
      throw new Error("thread/start failed before binding");
    }
    new TurnEmitter(c).session("old");
    throw new Error("interruption of old task");
  });
  const c = await chat(engine, root, "codex");
  await engine.request({ method: "run.start", conversationId: c.id, text: "task" });
  await idle(engine);
  await engine.request({ method: "run.resume", conversationId: c.id, turnId: db.turns(c.id).at(-1)!.id });
  await idle(engine);
  const failed = db.turns(c.id).at(-1)!;
  expect(failed.status).toBe("failed");
  expect(engine.conversations.get(c.id)?.resume?.turnId).toBe(failed.id);
  await expect(engine.request({ method: "run.resume", conversationId: c.id, turnId: failed.id })).resolves.toBeDefined();
  await idle(engine);
  expect(db.session(c.id, "codex", resolve(root))).toMatchObject({ nativeId: "old", generation: 1 });
  expect((await page(engine, c.id)).filter((item) => item.title === "Sessione nuova")).toEqual([]);
});

it("neither says «Sessione nuova» nor reports a fresh session when the fresh start fails, however often it is tried", async () => {
  const ids: (string | undefined)[] = [];
  let parentId = "";
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
    else if (task(c) === "compito a") new TurnEmitter(c).session("old");
    else if (c.conversationId !== parentId) {
      ids.push(c.session?.nativeId);
      expect(unreadable(c)).toBeDefined();
      throw new Error("thread/start failed before binding");
    }
    say(c, "r", "done");
  });
  const parent = await chat(engine, root, "codex");
  parentId = parent.id;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(engine, parent.id).find((child) => child.orchestra?.report?.status === "completed"), "the started chat's first answer");
  for (const text of ["prova", "prova ancora"]) {
    await engine.request({ method: "run.start", conversationId: a.id, text });
    await idle(engine);
  }
  const report = engine.conversations.get(a.id)?.orchestra?.report;
  expect(ids).toEqual(["old", "old"]);
  expect(report?.status).toBe("failed");
  expect(report?.freshSession).toBeUndefined();
  expect((await page(engine, a.id)).filter((item) => item.title === "Sessione nuova")).toEqual([]);
});

it("with History off, tells the starter what is true: the fresh session does not have the earlier turns", async () => {
  let told = "", instruction = "", parentId = "";
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "compito a" });
    else if (task(c) === "compito a") {
      new TurnEmitter(c).session("old");
      return say(c, "r", "prima risposta");
    } else if (c.conversationId !== parentId) {
      instruction = unreadable(c)?.instruction ?? "";
      new TurnEmitter(c).session("fresh");
      return say(c, "r", "seconda risposta");
    } else if (c.text.includes("[Orchestra:") && c.text.includes("seconda risposta")) told = c.text;
    say(c, "ok", "Visto.");
  }, {}, { historySettings: { get: async () => ({ enabled: false }), save: async () => {} } });
  const parent = await chat(engine, root, "codex");
  parentId = parent.id;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  const a = await until(() => children(engine, parent.id).find((child) => child.orchestra?.report?.status === "completed"), "the started chat's first answer");
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: a.id, text: "ancora" });
  await idle(engine);
  // A turn the person gave the started chat is told to its starter with the starter's next turn.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "leggi" });
  await until(() => told, "the starter told of the second turn");
  expect(instruction).toContain("has turned Cadrega History off");
  expect(told).toContain("so this turn ran in a fresh codex session, which does not have the chat's earlier turns (Cadrega History is off)");
  expect(told).not.toContain("reads the chat's earlier turns from Cadrega's history");
});
