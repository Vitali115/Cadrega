/**
 * What the native timeline (crates/transcript) is checked against: the web build's own
 * functions, run on chats of every shape, and what they answered. Nothing here is written by
 * hand except the inputs: hand-made scenarios for each rule, seeded random journals that mix
 * them, a dense chat read back through the core's own Database (as `timeline.page` reads it),
 * and the turns the demo provider (CADREGA_DEMO=1) makes, captured once into
 * crates/transcript/fixtures/demo-journal.json by capture-demo-journal.mjs.
 *
 * `write-transcript-fixtures.mjs` writes one file per area; a renderer test
 * (transcriptNative.test.ts) fails when a written file is no longer what this answers.
 */
import type { Item, ItemPart, Turn } from "../../packages/contracts/src/index";
import {
  activityHeadline,
  activityPhrase,
  activitySummary,
  commandPreview,
  executionName,
  executionNature,
  formatDuration,
  formatElapsed,
  formatTokens,
  groupPhrase,
  joinNames,
  laneBlocks,
  latestChecklist,
  MESSAGE_KIND_LABEL,
  cardDropped,
  cardKind,
  cardText,
  messageEssence,
  messageKind,
  relativeTime,
  runOutputTokens,
  runStatus,
  transcriptRows,
  waitMarksShown,
  waitOrder,
  workDuration,
  workSectionEligible,
  type LaneRow,
  type WorkEntry,
} from "../../packages/client/src/work-log";
import { streamingBlocks } from "../../packages/client/src/streaming-markdown";
import { SmoothText, rollingDeps } from "../../apps/renderer/src/smoothTextModel";
import { windowFixtures } from "./transcript-window";
import {
  TRANSCRIPT_VIEW_LABEL,
  TRANSCRIPT_VIEWS,
  chooseChat,
  cycleChat,
  nextView,
  readDeclined,
  viewOf,
  withDeclined,
  withDefaultView,
} from "../../packages/client/src/transcript-view";
import type { Appearance, TranscriptView } from "../../packages/contracts/src/index";
import {
  agentsRowShape,
  bandLayout,
  chatDisclosures,
  disclosureKeys,
  entryShape,
  eligibleAgainIn,
  formatThought,
  groupDisclosure,
  groupShape,
  initialDisclosure,
  carryDisclosure,
  isFresh,
  itemDisclosure,
  isFreshCard,
  openWidth,
  proseShape,
  pruneDisclosures,
  rowPlaces,
  toggleDisclosure,
  workFallback,
  workDisclosureKey,
  workItemShape,
  workLogShape,
  type DisclosureState,
} from "../../apps/renderer/src/workLogRules";
import demoJournal from "../../crates/transcript/fixtures/demo-journal.json";

import { Core, Journal, T0, denseChat, seeded } from "./transcript-journal";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export const turnOf = (runId: string, patch: Partial<Turn> = {}): Turn => ({
  id: `t-${runId}`,
  conversationId: "c",
  runId,
  selection: { provider: "codex", model: "", effort: "", fast: false },
  effectiveModel: null,
  workspace: "/w",
  providerInstanceId: "codex:default",
  sessionBindingId: null,
  sessionGeneration: null,
  status: "completed",
  startedAt: T0,
  endedAt: T0 + 60_000,
  startSeq: 1,
  endSeq: 99,
  native: {},
  checkpoint: null,
  legacy: false,
  ...patch,
});

/** Hand-made records, as the work-log tests write them: order follows the list. */
function scenario() {
  let order = 0;
  const make = (id: string, kind: Item["kind"] = "tool", patch: Partial<Item> = {}): Item => {
    order++;
    return {
      id,
      kind,
      runId: "r",
      conversationId: "c",
      text: id,
      title: id,
      status: "completed",
      provider: "codex",
      length: id.length,
      order,
      seq: order,
      createdAt: T0 + order * 1000,
      ...patch,
    };
  };
  return make;
}
const goalPart = (text: string, length = Array.from(text).length): ItemPart => ({
  id: "goal",
  kind: "progress",
  format: "json",
  text,
  length,
  revision: 1,
  order: 1,
  seq: 1,
});

interface Case {
  name: string;
  items: Item[];
  turns: Turn[];
  now: number;
  /** What laneBlocks is told per activation, when it is told. */
  live?: Record<string, boolean>;
  /** The window the rows are drawn in, when not the whole chat following its tail (§7 r). */
  window?: { cut: [string, "head" | "tail"][]; live: boolean };
}

function scenarios(): Case[] {
  const out: Case[] = [];
  const add = (name: string, items: Item[], turns: Turn[], now = T0 + 120_000, live?: Record<string, boolean>) =>
    out.push({ name, items, turns, now, ...(live ? { live } : {}) });
  const running = (runId = "r", patch: Partial<Turn> = {}) => turnOf(runId, { status: "running", endedAt: null, endSeq: null, ...patch });
  {
    const i = scenario();
    const items = [
      i("q", "user"),
      i("think", "reasoning", { text: "Reading the store first." }),
      i("read1", "tool", { activity: { kind: "file.read", files: [{ path: "src/store.ts" }] } }),
      i("read2", "tool", { activity: { kind: "file.read", files: [{ path: "src\\win\\view.tsx" }, { path: "dir/" }] } }),
      i("grep", "tool", { activity: { kind: "search", queries: ["fitWindow", "cutRuns"] } }),
      i("test", "tool", { status: "failed", activity: { kind: "command", command: "cd /w && pnpm   vitest\nrun" } }),
      i("edit", "tool", { activity: { kind: "file.change", files: [{ path: "src/store.ts" }, { path: "src/store.ts" }] } }),
      i("diff", "tool", { activity: { kind: "file.change", scope: "turn" } }),
      i("answer", "assistant", { native: { messageId: "m1" }, responsePhase: "final" }),
    ];
    for (const status of ["completed", "running", "failed", "interrupted", "unknown"] as const)
      add(`plain turn, ${status}`, items, [status === "running" ? running() : turnOf("r", { status })]);
    add("plain turn, no clock", items, []);
    add("plain turn, legacy", items, [turnOf("r", { legacy: true })]);
    add("plain turn, waiting for agents", items, [running("r", { phase: "waiting_for_agents" })]);
  }
  {
    const i = scenario();
    const items = [
      i("intro", "assistant"),
      i("todo", "tool", { activity: { kind: "plan", planActionable: false }, parts: [{ ...goalPart("[]"), id: "p", kind: "plan" }] }),
      i("plan", "tool", { activity: { kind: "plan", planActionable: true } }),
      i("answer", "assistant"),
    ];
    add("actionable plan before the answer", items, [turnOf("r")]);
    add("actionable plan, live", items, [running()]);
    add("actionable plan after the answer", [items[0]!, items[1]!, items[3]!, { ...items[2]!, order: 9 }], [turnOf("r")]);
    add("actionable plan alone, running record", [items[0]!, { ...items[2]!, status: "running" }], [turnOf("r")]);
  }
  {
    const i = scenario();
    const items = [
      i("original", "user"),
      i("t1"),
      i("steer", "user", { userInput: { queueId: "q1", delivery: "input_channel" } }),
      i("t2"),
      i("again", "user"),
      i("t3"),
      i("ans", "assistant"),
      i("asked", "tool", { questionnaire: { requestId: "x", questions: [], state: "pending" } as never }),
      i("asked2", "tool", { questionnaire: { requestId: "y", questions: [], state: "answered" } as never }),
      i("answer", "user", { questionnaire: { requestId: "y", questions: [], state: "answered" } as never }),
      i("t4"),
      i("final", "assistant"),
    ];
    add("steers and answers mid-run, running", items, [running()]);
    add("steers and answers mid-run, completed", items, [turnOf("r")]);
  }
  {
    const i = scenario();
    const items = [
      i("spawn", "tool", { activity: { kind: "agent", agentStatus: "running" } }),
      i("standby", "assistant"),
      i("commentary", "assistant", { responsePhase: "commentary" }),
      i("wait", "tool", { status: "running" }),
    ];
    add("waiting for agents: last record", items.slice(0, 2), [running("r", { phase: "waiting_for_agents" })]);
    add("waiting for agents: commentary", items, [running("r", { phase: "waiting_for_agents" })]);
    add("working: nothing final", items.slice(0, 2), [running("r", { phase: "working" })]);
    add(
      "waiting for agents: a final reply",
      [items[0]!, i("reply", "assistant", { responsePhase: "final" }), i("more")],
      [running("r", { phase: "waiting_for_agents" })],
    );
  }
  {
    const i = scenario();
    const write = i("write", "tool", { native: { itemId: "native", threadId: "root" }, activity: { kind: "file.change", files: [{ path: "conferma.md" }] } });
    const items = [
      i("u", "user"),
      write,
      i("approval", "tool", { native: { itemId: "native", threadId: "root" }, activity: { kind: "approval", decision: "allowed" } }),
      i("other-receipt", "tool", { native: { itemId: "native", threadId: "child" }, activity: { kind: "approval", decision: "denied" } }),
      i("loose", "tool", { native: { itemId: "native" }, activity: { kind: "approval", decision: "pending" } }),
      i("old", "tool", { activity: { kind: "approval", decision: "interrupted" } }),
      i("asked", "tool", { native: { itemId: "native" }, questionnaire: { requestId: "z", questions: [], state: "pending" } as never, activity: { kind: "approval" } }),
      i("permission-answer:native", "tool", { activity: { kind: "approval", decision: "allowed" } }),
      i("grok", "tool", { provider: "grok", native: { itemId: "native" }, activity: { kind: "approval", decision: "allowed" } }),
      i("read", "tool", { native: { itemId: "r2" }, activity: { kind: "file.read" } }),
      i("read-ok", "tool", { native: { itemId: "r2" }, activity: { kind: "approval", decision: "allowed" } }),
      i("agent-start", "tool", { native: { itemId: "a1" }, activity: { kind: "agent", agentStatus: "running" } }),
      i("agent-start-2", "tool", { native: { itemId: "a2" }, activity: { kind: "agent", agentStatus: "running" } }),
      i("agent-ok", "tool", { native: { itemId: "a2" }, activity: { kind: "approval", decision: "allowed" } }),
    ];
    add("approvals under their tool", items, [turnOf("r")]);
  }
  {
    const i = scenario();
    const start = (id: string, agentId: string, runId = "r") => i(id, "tool", { runId, activity: { kind: "agent", agentId, agentStatus: "running" } });
    const finish = (id: string, agentId: string, agentStatus?: "completed" | "failed" | "stopped") =>
      i(id, "tool", { activity: { kind: "tool", agentId, ...(agentStatus ? { agentStatus } : {}), collaboration: { operation: "finished" } } });
    const lane = (id: string, kind: Item["kind"], agent: string, activation: string, patch: Partial<Item> = {}) =>
      i(id, kind, { agent: { id: agent, activationId: activation, name: `Agente ${agent}` }, parentItemId: activation, ...patch });
    const items = [
      i("u", "user"),
      i("read"),
      start("s1", "uno"),
      start("s2", "due"),
      start("s3", "tre"),
      lane("uno-read", "tool", "uno", "s1", { activity: { kind: "file.read", files: [{ path: "a.ts" }] } }),
      lane("uno-grep", "tool", "uno", "s1", { activity: { kind: "search" } }),
      lane("uno-say", "assistant", "uno", "s1", { text: "Found it." }),
      lane("uno-send", "tool", "uno", "s1", { title: "SendMessage", activity: { kind: "tool" } }),
      lane("uno-msg", "tool", "uno", "s1", { activity: { kind: "tool", collaboration: { operation: "sendInput" } } }),
      lane("uno-bash", "tool", "uno", "s1", { activity: { kind: "command", command: "ls" } }),
      lane("uno-silent", "reasoning", "uno", "s1", { text: " \n" }),
      lane("uno-report1", "assistant", "uno", "s1", { native: { messageId: "m" } }),
      lane("uno-report2", "assistant", "uno", "s1", { native: { messageId: "m" } }),
      lane("due-read", "tool", "due", "s2", { activity: { kind: "file.read" } }),
      lane("due-think", "reasoning", "due", "s2", { status: "running", text: "" }),
      i("grep"),
      i("cat"),
      finish("f2", "due", "completed"),
      start("s2b", "due"),
      finish("f1", "uno", "completed"),
      finish("f2b", "due", "completed"),
      finish("f3", "tre", "failed"),
      finish("f4", "quattro"),
      finish("f5", "cinque"),
      start("s4", "quattro", "other"),
      i("root-answer", "assistant"),
    ];
    add("agents started and finished together, with their lanes", items, [turnOf("r"), turnOf("other")]);
    add("agents, lanes told live", items, [turnOf("r"), running("other")], T0 + 120_000, { s1: true, s2: false });
  }
  {
    const i = scenario();
    const items = [
      i("u", "user"),
      i("a"),
      i("silent", "reasoning", { text: "" }),
      i("b"),
      i("bom", "reasoning", { text: "﻿ 　" }),
      i("c"),
      i("nel", "reasoning", { text: "\u0085" }),
      i("d"),
      i("summary", "reasoning", { text: "", parts: [{ id: "s", kind: "summary", format: "text", text: " ok ", length: 4, revision: 1, order: 1, seq: 1 }] }),
      i("e"),
      i("last", "reasoning", { text: "" }),
    ];
    add("silent thoughts regroup the tools around them", items, [turnOf("r")]);
    add("a silent thought is the live indicator while it is the newest", items, [running()]);
  }
  {
    const i = scenario();
    const goal = (id: string, text: string, length?: number) => i(id, "tool", { activity: { kind: "goal", goalStatus: "cleared" }, parts: [goalPart(text, length)] });
    const items = [
      goal("empty", '{"status":"cleared"}'),
      goal("real", '{"objective":"Verify","status":"cleared"}'),
      goal("cut", '{"status":"cleared"}', 99),
      goal("broken", '{"status":'),
      goal("array", '["status"]'),
      goal("null", "null"),
      goal("twice", '{"status":"cleared","status":"cleared"}'),
      goal("other", '{"status":"active"}'),
      i("active", "tool", { activity: { kind: "goal", goalStatus: "active" } }),
    ];
    add("cleared goal placeholders", items, [turnOf("r")]);
  }
  {
    // Edits and reads that name no file, grouped with others: worded as what they are.
    const i = scenario();
    const items = [
      i("u", "user"),
      i("edit", "tool", { activity: { kind: "file.change" } }),
      i("cmd", "tool", { activity: { kind: "command", command: "ls" } }),
      i("say1", "assistant"),
      i("named", "tool", { activity: { kind: "file.change", files: [{ path: "src/a.ts" }] } }),
      i("edit2", "tool", { activity: { kind: "file.change" } }),
      i("say2", "assistant"),
      i("named2", "tool", { activity: { kind: "file.change", files: [{ path: "src/b.ts" }] } }),
      i("read", "tool", { activity: { kind: "file.read" } }),
      i("say3", "assistant"),
      i("read2", "tool", { activity: { kind: "file.read" } }),
      i("grep", "tool", { activity: { kind: "search", queries: ["x"] } }),
      i("answer", "assistant"),
    ];
    add("edits and reads that name no file", items, [turnOf("r")]);
  }
  {
    // As the voice test writes them: what is said in a call, where it ends.
    const i = scenario();
    const said = (id: string, kind: Item["kind"], order: number, createdAt: number, saidAt?: number) =>
      i(id, kind, { order, voice: true, text: id, createdAt, ...(saidAt ? { saidAt } : { status: "running" }) });
    const step = (id: string, kind: Item["kind"], order: number, createdAt: number, patch: Partial<Item> = {}) =>
      i(id, kind, { order, createdAt, native: { turnId: "job" }, ...patch });
    const voiceTurn = running("r", { startedAt: 0 });
    const question = said("u1", "user", 1, 1_000, 1_500);
    const note = step("note", "assistant", 3, 3_000, { responsePhase: "commentary" });
    const working = step("cmd", "tool", 4, 3_500, { status: "running" });
    const cmd = step("cmd", "tool", 4, 3_500);
    const answer = step("answer", "assistant", 5, 9_000, { responsePhase: "final" });
    add("voice: a long sentence while Codex works", [question, said("a1", "assistant", 2, 2_000), note, working], [voiceTurn], 60_000);
    add("voice: a sentence ending now stays above", [question, said("a1", "assistant", 2, 2_000), note, working], [voiceTurn], 3_600);
    add("voice: a short sentence ended", [question, said("a1", "assistant", 2, 2_000, 3_600), note, working], [voiceTurn], 60_000);
    add("voice: Codex answered", [question, said("a1", "assistant", 2, 2_000, 12_000), note, cmd, answer], [voiceTurn], 60_000);
    add("voice: said together", [question, said("a1", "assistant", 2, 2_000, 3_100), note, cmd, answer], [voiceTurn], 60_000);
    add("voice: speaking while Codex works", [question, note, said("a1", "assistant", 2, 2_000, 5_000), step("later", "tool", 7, 6_000, { status: "running" })], [voiceTurn], 60_000);
    add(
      "voice: thinking starts the clock",
      [question, step("think", "reasoning", 2, 2_900, { text: "" }), note, said("a1", "assistant", 6, 3_100, 6_000), cmd, answer],
      [voiceTurn],
      60_000,
    );
    add(
      "voice: Codex moved on",
      [question, note, said("a1", "assistant", 6, 3_100, 4_000), step("next", "tool", 7, 5_000, { native: { turnId: "other" }, status: "running" })],
      [voiceTurn],
      60_000,
    );
    add("voice: a silent thought between sentences", [question, i("think", "reasoning", { order: 2, createdAt: 1_600, text: "" }), said("a2", "assistant", 3, 1_700, 4_000)], [voiceTurn], 60_000);
    add("voice: interrupted", [question, note, cmd], [turnOf("r", { status: "interrupted", endedAt: 7_000 })], 60_000);
    add("voice: ended without an answer", [question, note, cmd], [turnOf("r", { status: "completed", endedAt: 8_000 })], 60_000);
    const segments = [
      i("v1", "user", { order: 1, voice: true }),
      i("v2", "assistant", { order: 2, voice: true }),
      i("v3", "user", { order: 3, voice: true }),
      i("v4", "assistant", { order: 4, voice: true }),
      i("v5", "tool", { order: 5 }),
      i("v6", "assistant", { order: 6 }),
      i("v7", "user", { order: 7, voice: true }),
    ];
    add("voice: every segment its own row", segments, [running()]);
  }
  {
    const i = scenario();
    const items = [
      i("first", "user"),
      i("t1"),
      i("again", "user"),
      i("t2"),
      i("work:r", "user", { runId: "x" }),
      i("x1", "tool", { runId: "x" }),
      i("first", "user"),
      i("t3"),
      i("", "user", { runId: "" }),
      i("e1", "tool", { runId: "" }),
      i("e2", "assistant", { runId: "" }),
    ];
    add("row keys never repeat", items, [running(), turnOf("x"), turnOf("")]);
  }
  {
    const i = scenario();
    const items = [
      i("u", "user"),
      i("say1", "assistant", { native: { messageId: "m" } }),
      i("child", "assistant", { agent: { id: "A" }, native: { messageId: "m" } }),
      i("say2", "assistant", { native: { messageId: "m" } }),
      i("say3", "assistant", { native: { messageId: "m" } }),
      i("child-root", "assistant", { parentItemId: "spawn" }),
      i("empty-parent", "assistant", { parentItemId: "" }),
    ];
    add("a final answer in pieces, a child's message is not the root's", items, [turnOf("r")]);
    add("a final answer in pieces, interrupted", items.slice(0, 5), [turnOf("r", { status: "interrupted" })]);
  }
  out.push(...cardScenarios());
  return out;
}

/**
 * Messages between chats (docs/timeline.md, «Carte»): bands at a turn's opening and inside it,
 * out bands, the calls they tell, a run ending with a band, journals older than the cards.
 */
function cardScenarios(): Case[] {
  const out: Case[] = [];
  const add = (name: string, items: Item[], turns: Turn[], now = T0 + 120_000, window?: Case["window"]) => out.push({ name, items, turns, now, ...(window ? { window } : {}) });
  const running = (runId = "r", patch: Partial<Turn> = {}) => turnOf(runId, { status: "running", endedAt: null, endSeq: null, ...patch });
  const waiting = running("r", { phase: "waiting_for_agents" });
  const kinds = ["completed", "running"] as const;
  const turn = (status: (typeof kinds)[number]) => (status === "running" ? running() : turnOf("r"));
  const SEND = "mcp__cadrega_orchestra__orchestra_send";
  const NOTE = "mcp__cadrega_orchestra__orchestra_note";
  {
    const i = scenario();
    const got = (id: string, text: string, kind?: "answer" | "note") =>
      i(id, "user", { text, title: "Revisore", botMessage: { direction: "in", peers: ["child"], text, hop: 0, ...(kind ? { kind } : {}) } });
    const a1 = got("a1", "**MERGE** per `carte/regole`. Niente da cambiare.", "answer");
    const a2 = got("a2", "Nota: Head for your rerun at 8d78c068.", "note");
    const a3 = got("a3", "Nota: secondo appunto, senza tipo.");
    const silent = i("silent", "reasoning", { text: "" });
    const receipt = i("receipt", "tool", { title: "mcp__cadrega_orchestra__orchestra_start", activity: { kind: "mcp", server: "cadrega_orchestra", tool: "orchestra_start" } });
    const work = [i("read", "tool", { activity: { kind: "file.read", files: [{ path: "a.ts" }] } }), i("cmd", "tool", { activity: { kind: "command", command: "pnpm test" } })];
    const answer = i("answer", "assistant", { responsePhase: "final" });
    for (const status of kinds) {
      add(`cards: a turn opened by one message, ${status}`, [a1, ...work, answer], [turn(status)]);
      add(`cards: a turn opened by two messages, ${status}`, [a1, a2, ...work, answer], [turn(status)]);
      add(`cards: three messages, a silent thought and a receipt between them, ${status}`, [a1, silent, a2, receipt, a3, ...work, answer], [turn(status)]);
    }
    add("cards: a turn opened by messages, nothing yet", [a1, a2], [running()]);
    add("cards: a turn opened by messages, waiting for its chats", [a1, a2], [waiting]);
    add("cards: the person's message, then messages before any work", [i("u", "user"), a1, a2, ...work, answer], [turnOf("r")]);
  }
  {
    const i = scenario();
    const got = (id: string, text: string) => i(id, "user", { text, botMessage: { direction: "in", peers: ["child"], text, hop: 0, kind: "note" } });
    const sent = (id: string, call?: string) =>
      i(id, "notice", { title: "Messaggio", text: "Continua.", botMessage: { direction: "out", peers: ["child"], text: "Continua.", hop: 0, kind: "message", joined: true, ...(call ? { call } : {}) } });
    const start = (id: string) =>
      i(id, "tool", {
        title: "Revisore",
        activity: { kind: "agent", agentId: id, agentStatus: "running", chat: { id: "child", title: "Revisore" } as never },
        botMessage: { direction: "out", peers: ["child"], text: "# Leggi il contratto\n\nPoi rispondi.", hop: 0, kind: "task" },
      });
    const items = [
      i("u", "user"),
      i("t1", "tool", { activity: { kind: "command", command: "ls" } }),
      i("say", "assistant", { responsePhase: "commentary" }),
      got("n1", "Nota: primo."),
      got("n2", "Nota: secondo."),
      i("t2", "tool", { activity: { kind: "file.read" } }),
      i("send-call", "tool", { title: SEND, activity: { kind: "mcp", server: "cadrega_orchestra", tool: "orchestra_send" } }),
      sent("s1", "send-call"),
      i("t3", "tool", { activity: { kind: "search", queries: ["x"] } }),
      start("d1"),
      i("t4", "tool", { activity: { kind: "command", command: "pnpm typecheck" } }),
      i("answer", "assistant", { responsePhase: "final" }),
    ];
    for (const status of kinds) add(`cards: bands inside a run, ${status}`, items, [turn(status)]);
    add("cards: bands inside a run, waiting for its chats", items.slice(0, 10), [waiting]);
    add("cards: a run ending with a band, completed", items.slice(0, 10), [turnOf("r")]);
    add("cards: a run ending with a band, running", items.slice(0, 10), [running()]);
    add("cards: an answer followed by a band", [...items.slice(0, 3), i("final", "assistant", { responsePhase: "final" }), start("d2"), sent("s2")], [turnOf("r")]);
    add("cards: an answer followed by bands of both directions", [...items.slice(0, 3), i("final2", "assistant"), got("n3", "Nota: ok."), start("d3")], [turnOf("r")]);
    // The answer's boundary of a run that ended: its last message, whatever follows it.
    const notice = () => i("after", "notice", { title: "Aggiornamento" });
    const diff = () => i("diff", "tool", { activity: { kind: "file.change", scope: "turn" } });
    add("cards: tool, answer, sent card, then a notice", [i("u2", "user"), i("w1"), i("fin-a", "assistant", { responsePhase: "final" }), start("d4"), notice()], [turnOf("r")]);
    add("cards: tool, answer, sent card, then the turn's diff", [i("u3", "user"), i("w2"), i("fin-b", "assistant", { responsePhase: "final" }), start("d5"), diff()], [turnOf("r")]);
    add(
      "cards: a multipart answer followed by a band",
      [i("u4", "user"), i("w3"), i("part1", "assistant", { native: { messageId: "m" } }), i("part2", "assistant", { native: { messageId: "m" } }), start("d6")],
      [turnOf("r")],
    );
    add("cards: the answer, a band, then more work that ended", [i("u5", "user"), i("w4"), i("fin-c", "assistant"), got("n5", "Nota: dopo."), i("w5"), i("w6")], [turnOf("r")]);
    // The news a person's turn opens with: their cards first, then the person's message.
    for (const status of kinds)
      add(`cards: the news, then the person's message that opens the turn, ${status}`, [got("n6", "Nota: prima."), got("n7", "Nota: seconda."), i("u6", "user"), i("w7"), i("fin-d", "assistant")], [turn(status)]);
    add("cards: the person's message splits as before", [...items.slice(0, 2), i("steer", "user", { userInput: { queueId: "q", delivery: "input_channel" } }), i("t5"), got("n4", "Nota: dopo."), i("t6"), i("fin", "assistant")], [turnOf("r")]);
  }
  {
    // The calls an out row tells: hidden once answered, only when named by id.
    const i = scenario();
    const call = (id: string, tool: string, status: Item["status"] = "completed") => i(id, "tool", { status, title: tool, activity: { kind: "mcp", server: "cadrega_orchestra", tool: tool.split("__").at(-1) } });
    const told = (id: string, kind: "message" | "note", callId?: string) =>
      i(id, "notice", { text: id, botMessage: { direction: "out", peers: [kind === "note" ? "starter" : "child"], text: id, hop: 0, kind, ...(callId ? { call: callId } : {}) } });
    const items = [
      i("u", "user"),
      call("c1", SEND),
      told("o1", "message", "c1"),
      call("c2", SEND),
      told("o2", "message"),
      call("c3", SEND, "running"),
      told("o3", "message", "c3"),
      call("c4", NOTE),
      told("o4", "note", "c4"),
      call("c5", SEND, "failed"),
      told("o5", "message", "c5"),
      told("o6", "message", "nowhere"),
      i("answer", "assistant"),
    ];
    add("cards: calls told by id, and the ones that stay", items, [turnOf("r")]);
    add("cards: a send to a score task with no chat keeps its call", [i("u2", "user"), call("c6", SEND), i("score-word", "assistant")], [turnOf("r")]);
  }
  {
    // Journals older than the cards: in-rows with no kind, a Bot's out notice, a delegation row
    // without botMessage (an agents' line as today).
    const i = scenario();
    const items = [
      i("u", "user"),
      i("bot-out", "notice", { title: "Messaggio a Neon", text: "Ciao", botMessage: { direction: "out", peers: ["bot"], text: "Ciao", hop: 1 } }),
      i("old-start", "tool", { title: "Revisore", activity: { kind: "agent", agentId: "x", agentStatus: "completed" } }),
      i("t1"),
      i("old-answer", "user", { text: "Ho finito.", botMessage: { direction: "in", peers: ["child"], text: "Ho finito.", hop: 0 } }),
      i("old-note", "user", { text: "Nota: ancora.", botMessage: { direction: "in", peers: ["child"], text: "Nota: ancora.", hop: 0 } }),
      i("lane", "user", { agent: { id: "A" }, botMessage: { direction: "in", peers: ["child"], text: "lane", hop: 0 } }),
      i("t2"),
      i("ans", "assistant"),
    ];
    add("cards: an old journal without the new fields", items, [turnOf("r")]);
  }
  {
    // §7 q, the reference the shell's port was checked with: a call's request on a provider with no
    // native turn, a card inside it: ONE fold for the request, its clock and answer, then the band.
    const i = scenario();
    const note = (id: string) => i(id, "user", { provider: "claude", text: "Nota: fatto.", botMessage: { direction: "in", peers: ["child"], kind: "note", text: "Nota: fatto.", hop: 0 } });
    add(
      "cards: a voice request without a native turn, a card inside it",
      [i("u", "user", { provider: "claude", voice: true }), i("t", "tool", { provider: "claude", activity: { kind: "command", command: "ls" } }), note("m"), i("a", "assistant", { provider: "claude", responsePhase: "final" })],
      [turnOf("r", { selection: { provider: "claude", model: "", effort: "", fast: false } })],
    );
    // A still-running tool followed by a card: the request goes on, no second (empty) fold.
    add(
      "cards: a voice request at work, a card after its running tool",
      [i("u2", "user", { provider: "claude", voice: true }), i("t2", "tool", { provider: "claude", status: "running", activity: { kind: "command", command: "ls" } }), note("m2")],
      [turnOf("r", { status: "running", endedAt: null, endSeq: null })],
    );
  }
  {
    // §7 s: what draws nothing between two cards of one direction does not split them.
    const i = scenario();
    const out1 = (id: string, runId = "r") => i(id, "notice", { runId, text: id, botMessage: { direction: "out", peers: ["child"], text: id, hop: 0, kind: "message" } });
    add("cards: a settled question between two sent cards", [i("u", "user"), out1("A"), i("asked", "tool", { questionnaire: { requestId: "q", questions: [], state: "answered" } as never }), out1("B"), i("ans", "assistant")], [turnOf("r")]);
    // §7 r: a window cut before the run's end: its last loaded row is no live edge.
    add("cards: a live run read only up to a card", [i("u2", "user", { runId: "s" }), out1("C", "s")], [turnOf("s", { status: "running", endedAt: null, endSeq: null })], T0 + 120_000, { cut: [["s", "tail"]], live: false });
    // §7 t: a message whose first delivery into the turn was dropped, then delivered again.
    const got = (id: string, status: Item["status"]) => i(id, "user", { runId: "t", status, text: "Nota: di nuovo.", botMessage: { direction: "in", peers: ["child"], text: "Nota: di nuovo.", hop: 0, kind: "note" } });
    add("cards: a dropped delivery, then the same message delivered", [i("u3", "user", { runId: "t" }), i("w1", "tool", { runId: "t" }), got("drop", "interrupted"), i("w2", "tool", { runId: "t" }), got("again", "completed"), i("fin", "assistant", { runId: "t" })], [turnOf("t")]);
  }
  {
    // Bands of two runs, one after the other: each run keeps its own.
    const i = scenario();
    const got = (id: string, runId: string) => i(id, "user", { runId, text: id, botMessage: { direction: "in", peers: ["child"], text: id, hop: 0, kind: "answer" } });
    add(
      "cards: a band ends its run, the next run opens with one",
      [i("u", "user"), i("t1"), i("a", "assistant"), got("m1", "r"), got("m2", "s"), i("t2", "tool", { runId: "s" }), i("b", "assistant", { runId: "s" })],
      [turnOf("r"), running("s")],
    );
  }
  return out;
}

/** The random journals again, some of their messages and agents' rows now cards. */
function withCards(cases: Case[]): Case[] {
  const random = seeded(20261130);
  return cases.map((c) => ({
    ...c,
    name: `${c.name} with cards`,
    items: c.items.map((item) => {
      const roll = random();
      if (item.agent || item.parentItemId) return item;
      if (item.kind === "user" && !item.voice && roll < 0.5)
        return { ...item, botMessage: { direction: "in" as const, peers: ["child"], text: item.text, hop: 0, ...(roll < 0.25 ? { kind: "note" as const } : {}) } };
      if (item.kind === "tool" && item.activity?.kind === "agent" && roll < 0.6)
        return { ...item, botMessage: { direction: "out" as const, peers: ["child"], text: item.text, hop: 0, kind: "task" as const } };
      if (item.kind === "notice" && roll < 0.5) return { ...item, botMessage: { direction: "out" as const, peers: ["bot"], text: item.text, hop: 0 } };
      return item;
    }),
  }));
}

const ESSENCE = [
  "# Esito della lettura\n\nTutto bene.\n\n- uno\n- due",
  "## Titolo con **grassetto**:\nresto",
  "**MERGE** per `collaudo/continuita-due-mac` a `caa23c99`. Non c'è niente da cambiare.",
  "**Una apertura in grassetto** seguita da testo.\nE una seconda riga.",
  "Head for your rerun: `collaudo/continuita-due-mac` at **`8d78c068`**, on `ee9608f6`. Your readings match.",
  "Nota: Reviewer, eighth reading (026e5e85..4f6a8511), first note: nothing so far that should stop the bundle.",
  "Nota: Head for your rerun: collaudo/continuita-due-mac at 8d78c068 (on ee9608f6; machine.sh unchanged, so its digest stands). In it: giro.",
  "Nota:\n\n  \nDopo righe vuote. E poi altro.",
  "Ok. Corto all'inizio. Poi la frase vera finisce qui. E la seconda.",
  "Una frase con (parentesi. dentro) e [quadre: anche] e `codice. qui` che finisce qui. Poi altro.",
  "Fine di riga senza spazio:dopo, poi una frase che finisce a fine riga!",
  "Domanda lunga abbastanza per contare?\nSì.",
  "x".repeat(200),
  `${"parola ".repeat(30)}fine.`,
  "😀".repeat(160),
  "Emoji 😀😀😀😀😀😀😀 contano come un carattere. Davvero.",
  "Una frase che non finisce mai e continua e continua ancora senza punto alcuno fino in fondo",
  "Punti.nel.mezzo.senza.spazio ma poi finisce. Bene.",
  "   \n\n",
  "",
  "Nota: ",
  "#Non un titolo. Perché manca lo spazio.",
  "####### Sette cancelletti non fanno un titolo. Una frase.",
  "**grassetto non chiuso e una frase. Poi.",
  "Due punti alla fine:",
  "Windows\r\nrighe\r\n",
  "`codice non chiuso. e frase. finisce` qui. Sì.",
  "))) parentesi chiuse in eccesso. Poi.",
];

/** What a card draws and its last line (§7 p): sent, its message; received, the longer when whole. */
const CARD_TEXTS: Pick<Item, "text" | "length" | "botMessage">[] = (() => {
  const task = `# Compito\n\n${"Una riga del compito. ".repeat(800)}`;
  const bounded = task.slice(0, 12_000);
  const tail = task.slice(-4_000);
  const m = (text: string, patch: Record<string, unknown> = {}) => ({ direction: "in" as const, peers: ["p"], text, hop: 0, ...patch });
  const out = (text: string, patch: Record<string, unknown> = {}) => ({ ...m(text, patch), direction: "out" as const });
  const cjk = "字".repeat(9_000);
  return [
    // A started chat's task, whole in its row, cut in its message: the row's, nothing more.
    { text: task, length: Array.from(task).length, botMessage: m(bounded, { kind: "task", cut: true }) },
    // The same row read back as a page's latest part: the message, «Testo abbreviato» (no link).
    { text: tail, length: Array.from(task).length, botMessage: m(bounded, { kind: "task", cut: true }) },
    // A later message received whole and longer than its copy: the row's, nothing more.
    { text: task, length: Array.from(task).length, botMessage: m(bounded, { kind: "message", cut: true }) },
    // An answer cut at its share, then bounded: the row's share is drawn, and the rest is in the chat.
    { text: cjk, length: 9_000, botMessage: m("字".repeat(5_332), { kind: "answer", cut: true, rest: true }) },
    // An answer cut at its share, as long as its copy: the copy, and the rest is in the chat.
    { text: bounded, length: Array.from(bounded).length, botMessage: m(bounded, { kind: "answer", cut: true, rest: true }) },
    // A note, whole.
    { text: "Nota: ok.", length: 9, botMessage: m("Nota: ok.", { kind: "note" }) },
    // A sent notice: the same text in both, nothing cut.
    { text: "Continua.", length: 9, botMessage: out("Continua.", { kind: "message" }) },
    // A delegation row of a long CJK task: always its message (5,332), and the rest is in the chat.
    { text: "字".repeat(8_000), length: 8_000, botMessage: out("字".repeat(5_332), { kind: "task", cut: true }) },
    // A fork's copy never started: its row holds the original task and the new send; the card, the send.
    { text: "Il compito di prima.\n\nIl nuovo messaggio.", length: 41, botMessage: out("Il nuovo messaggio.", { kind: "message" }) },
    // A sent message cut: its message, and the rest is in the chat.
    { text: "a".repeat(12_000), length: 12_000, botMessage: out("a".repeat(12_000), { kind: "message", cut: true }) },
    // A Bot's message received cut: the row's whole text.
    { text: "b".repeat(20_000), length: 20_000, botMessage: m("b".repeat(12_000), { cut: true }) },
    // An older row whose own text was the shorter one: the message.
    { text: "Ciao…", length: 5, botMessage: m("Ciao a tutti, ecco il resoconto.") },
    // Code points, not UTF-16 units: an emoji row as long as its message.
    { text: "😀😀", length: 2, botMessage: m("ab") },
    { text: "😀😀😀", length: 3, botMessage: m("ab") },
    { text: "", length: 0, botMessage: m("", { cut: true }) },
  ];
})();

/** The pure shapes of a card, as both timelines draw it. */
function cardsFixtures(cases: Case[]) {
  const items = cases.flatMap((c) => c.items).filter((i) => i.botMessage);
  const seen = new Set<string>();
  return {
    labels: MESSAGE_KIND_LABEL,
    essence: [...ESSENCE, ...items.map((i) => i.botMessage!.text)]
      .filter((text) => !seen.has(text) && !!seen.add(text))
      .map((text) => ({ text, ...messageEssence(text) })),
    kinds: items.map((i) => ({ id: i.id, status: i.status, botMessage: i.botMessage, kind: messageKind(i) ?? null, card: [false, true].map((bot) => cardKind(i, bot) ?? null), dropped: cardDropped(i) })),
    layouts: [0, 100, 209, 210, 229, 230, 449, 450, 460, 500, 669, 670, 680, 712, 800, 1000, 1400].flatMap((width) =>
      [1, 2, 3, 4, 5, 9].map((n) => ({ width, n, ...bandLayout(width, n) })),
    ),
    open: [0, 300, 559, 560, 600, 651, 652, 700, 712, 1000, 1400].map((width) => ({ width, open: openWidth(width) })),
    texts: [...items, ...CARD_TEXTS].map((i) => ({ text: i.text, length: i.length, botMessage: i.botMessage, card: cardText(i) })),
    fresh: [undefined, 0, 1199, 1200, 5000].map((ago) => ({ ago: ago ?? null, fresh: isFreshCard(ago === undefined ? undefined : T0 - ago, T0) })),
  };
}

/**
 * Random journals mixing every rule: runs, steers, questions, a call's voice, agents with
 * their lanes and messages, approvals by native identity, plans, goals, silent thoughts, the
 * final answer in pieces, and turns in every state (or none). Plausible, not realistic.
 */
function randomCases(count: number): Case[] {
  const random = seeded(20261102);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const chance = (p: number) => random() < p;
  const out: Case[] = [];
  for (let n = 0; n < count; n++) {
    const items: Item[] = [];
    const turns: Turn[] = [];
    let order = 0,
      at = T0;
    const runs = 1 + Math.floor(random() * 4);
    for (let r = 0; r < runs; r++) {
      const runId = `r${r}`;
      const voice = chance(0.15);
      const last = r === runs - 1;
      const status = last ? pick(["running", "running", "completed", "failed", "interrupted", "unknown"] as const) : pick(["completed", "completed", "failed", "interrupted"] as const);
      const startedAt = at;
      const make = (kind: Item["kind"], patch: Partial<Item> = {}): Item => {
        order++;
        at += Math.floor(random() * 4000);
        const id = `${runId}-${order}`;
        const item: Item = {
          id,
          conversationId: "c",
          runId,
          kind,
          title: kind === "tool" ? pick(["Read", "Bash", "Edit", "Grep", ""]) : kind,
          text: kind === "reasoning" && chance(0.4) ? pick(["", " ", "\n\t"]) : `${kind} ${order}`,
          status: "completed",
          provider: chance(0.9) ? "codex" : "claude",
          order,
          seq: order + Math.floor(random() * 5),
          length: 8,
          ...(chance(0.95) ? { createdAt: at } : {}),
          ...patch,
        };
        items.push(item);
        return item;
      };
      if (!(r > 0 && chance(0.1))) make("user", voice ? { voice: true, saidAt: at + 500 } : {});
      const agents: { id: string; spawn: string }[] = [];
      const length = 3 + Math.floor(random() * 22);
      const nativeTurn = `n${r}-${Math.floor(random() * 2)}`;
      for (let k = 0; k < length; k++) {
        const roll = random();
        const lane = agents.length && chance(0.25) ? pick(agents) : undefined;
        const laneDetail = lane ? { agent: { id: lane.id, activationId: lane.spawn }, parentItemId: lane.spawn } : {};
        const native = voice ? { native: { turnId: chance(0.8) ? nativeTurn : `n${r}-x` } } : {};
        if (roll < 0.06) make("user", chance(0.5) ? { userInput: { queueId: `q${k}`, delivery: "input_channel" } } : voice ? { voice: true, saidAt: at + 300 } : {});
        else if (roll < 0.12 && voice) make("assistant", { voice: true, ...(chance(0.7) ? { saidAt: at + Math.floor(random() * 6000) } : { status: "running" }) });
        else if (roll < 0.3)
          make("assistant", {
            ...laneDetail,
            ...native,
            ...(chance(0.5) ? { responsePhase: pick(["commentary", "final"] as const) } : {}),
            ...(chance(0.4) ? { native: { messageId: `m${r}-${Math.floor(random() * 2)}`, ...(native.native ?? {}) } } : {}),
          });
        else if (roll < 0.4) make("reasoning", { ...laneDetail, ...native, ...(chance(0.2) ? { activity: { kind: "unknown", durationMs: 3400 } } : {}) });
        else if (roll < 0.47) {
          const spawn = make("tool", { ...native, title: `Agente ${agents.length + 1}`, activity: { kind: "agent", agentId: `ag${r}-${agents.length}`, agentStatus: pick(["running", "completed", "failed"] as const) } });
          agents.push({ id: `ag${r}-${agents.length}`, spawn: spawn.id });
        } else if (roll < 0.51 && agents.length) {
          const agent = pick(agents);
          make("tool", { activity: { kind: "tool", agentId: agent.id, agentStatus: pick(["completed", "failed", "stopped"] as const), collaboration: { operation: "finished" } } });
        } else if (roll < 0.55 && lane) make("tool", { ...laneDetail, title: chance(0.5) ? "SendMessage" : "Send", activity: { kind: "tool", collaboration: { operation: pick(["sendMessage", "sendInput", "interacted", "spawn"]) } } });
        else if (roll < 0.6) {
          const tool = make("tool", { ...laneDetail, native: { itemId: `x${order}`, ...(chance(0.5) ? { threadId: "th" } : {}) }, activity: { kind: "command", command: "pnpm test" } });
          make("tool", {
            ...(chance(0.8) ? { native: { ...tool.native } } : { native: { itemId: `x${order}`, threadId: "other" } }),
            ...(chance(0.15) ? { questionnaire: { requestId: "q", questions: [], state: pick(["pending", "answered"]) } as never } : {}),
            title: "Bash",
            activity: { kind: "approval", decision: pick(["pending", "allowed", "denied", "interrupted"] as const) },
          });
        } else if (roll < 0.63) make("tool", { activity: { kind: "plan", planActionable: chance(0.5) } });
        else if (roll < 0.65) make("tool", { questionnaire: { requestId: "q", questions: [], state: pick(["pending", "answered", "skipped"]) } as never });
        else if (roll < 0.67) make("notice", { title: "Notice" });
        else if (roll < 0.69) make("tool", { activity: { kind: "goal", goalStatus: "cleared" }, parts: [goalPart(chance(0.5) ? '{"status":"cleared"}' : '{"status":"cleared","objective":"x"}')] });
        else
          make("tool", {
            ...laneDetail,
            ...native,
            activity: pick([
              { kind: "file.read", files: [{ path: `src/f${k % 4}.ts` }] },
              { kind: "file.read" },
              { kind: "file.change", files: [{ path: `src/f${k % 3}.ts` }] },
              { kind: "file.change", scope: "turn" as const },
              { kind: "command", command: `step ${k}` },
              { kind: "search", queries: ["a"] },
              { kind: "web" },
              { kind: "mcp" },
              { kind: "compaction" },
            ]),
            ...(chance(0.1) ? { status: "failed" as const } : {}),
          });
      }
      if (status === "running") for (let k = 0; k < 1 + Math.floor(random() * 3) && k < items.length; k++) if (items.at(-1 - k)!.runId === runId) items.at(-1 - k)!.status = "running";
      if (chance(0.85))
        turns.push(
          turnOf(runId, {
            status,
            startedAt,
            endedAt: status === "running" || status === "unknown" ? null : at + 1000,
            ...(status === "running" && chance(0.3) ? { phase: "waiting_for_agents" as const } : {}),
            ...(chance(0.05) ? { legacy: true } : {}),
          }),
        );
    }
    // The odd journal out of order: what the window sorts, the rows must take as it comes.
    if (chance(0.1)) items.reverse();
    out.push({ name: `random ${n}`, items, turns, now: at + Math.floor(random() * 30_000), live: chance(0.3) ? { [items[0]!.id]: true } : undefined });
  }
  return out;
}

const sorted = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const entry = (e: WorkEntry) => ({ ...e, approvals: sorted(e.approvals) });
const laneRow = (r: LaneRow) => (r.type === "event" ? { type: "event", item: r.item.id } : { type: "entry", entry: entry(r.entry) });

/** What the TypeScript answers for one chat: its rows, its lanes and the words of each row. */
function answer(c: Case) {
  const turns = new Map(c.turns.map((t) => [t.runId, t]));
  const rows = transcriptRows(copy(c.items), turns, c.now).map((row) =>
    row.type === "work" ? { ...row, entries: row.entries.map(entry), tail: row.tail.map(entry) } : row,
  );
  const byId = new Map(c.items.map((i) => [i.id, i]));
  // An agent's lane, as the Subagenti tab reads it: its records in order.
  const lanes = [...new Set(c.items.flatMap((i) => (i.agent ? [i.agent.id] : [])))].map((agent) => {
    const items = c.items.filter((i) => i.agent?.id === agent);
    const live = c.live;
    return {
      agent,
      blocks: laneBlocks(items, live ? (id) => live[id] : undefined).map((b) => ({
        activationId: b.activationId,
        rows: b.rows.map(laneRow),
        tail: b.tail.map(laneRow),
        thinking: b.thinking?.id ?? null,
        live: b.live,
      })),
    };
  });
  const groups = rows.flatMap((row) =>
    row.type === "work"
      ? [...row.entries, ...row.tail]
          .filter((e) => e.ids.length > 1 || e.kind)
          .map((e) => {
            const items = e.ids.map((id) => byId.get(id)!).filter(Boolean);
            return { id: e.id, live: groupPhrase(items, true), done: groupPhrase(items, false), summary: activitySummary(items) };
          })
      : [],
  );
  const runs = [...new Set(c.items.map((i) => i.runId))].map((runId) => {
    const items = c.items.filter((i) => i.runId === runId);
    const turn = turns.get(runId);
    return {
      runId,
      status: runStatus(items, turn),
      tokens: runOutputTokens(items),
      checklist: latestChecklist(items)?.id ?? null,
      duration: workDuration(turn, c.now),
      eligible: [workSectionEligible(turn, true, c.now), workSectionEligible(turn, false, c.now)],
    };
  });
  // How each record is worded, where the records vary (the dense chat repeats a few kinds).
  const words = c.name.startsWith("dense")
    ? []
    : c.items.map((i) => ({ id: i.id, headline: [activityHeadline(i), activityHeadline(i, true)], phrase: [activityPhrase(i), activityPhrase(i, true)] }));
  return { rows, lanes, groups, runs, words };
}

export type Captured = { name: string; text: string; events: { at: number; event: Record<string, unknown> }[] };
export const demoTurns = demoJournal as unknown as Captured[];

/** One chat of the demo provider's turns (CADREGA_DEMO=1), each asked as the person asks. */
export function demoChat(journal: Journal, turns: readonly Captured[] = demoTurns) {
  journal.conversation({ provider: "demo" });
  for (const turn of turns) {
    journal.turn();
    journal.record("user", "You", turn.text);
    journal.replay(turn.events);
    journal.end();
  }
}

/** The demo provider's turns, as the core reads them back: each alone, and all in one chat. */
function demoCases(): Case[] {
  const core = new Core();
  try {
    const chats = [...demoTurns.map((turn, i) => ({ id: `demo-${i}`, name: `demo: ${turn.name}`, turns: [turn] })), { id: "demo-all", name: "demo: every mode in one chat", turns: demoTurns }];
    return chats.map(({ id, name, turns }) => {
      const journal = new Journal(id, seeded(7), "demo");
      demoChat(journal, turns);
      core.append(journal.drafts);
      const page = core.page(id, { limit: 5000, wholeRuns: 5000 });
      return { name, items: page.items, turns: page.turns ?? [], now: journal.at + 1000 };
    });
  } finally {
    core.close();
  }
}

/** Dense chats as the bench's fixture makes them, read back whole through the core's page. */
function denseCases(): Case[] {
  const core = new Core();
  try {
    const journal = new Journal("dense", seeded(20261031));
    denseChat(journal, 8, 30);
    core.append(journal.drafts);
    const page = core.page("dense", { limit: 5000, wholeRuns: 5000 });
    return [{ name: "dense chat, read whole", items: page.items, turns: page.turns ?? [], now: journal.at + 1000 }];
  } finally {
    core.close();
  }
}

export function rowsFixtures(cases: Case[]) {
  return {
    cases: cases.map((c) => ({ ...c, ...answer(c) })),
    tokens: [0, 1, 2, 961, 999, 1000, 1049, 1050, 1250, 1450, 2349, 99_949, 99_950, 100_000, 999_499, 999_500, 999_999, 1_000_000, 1_049_999, 1_250_000, 12_345_678, 2.5, -3].map((count) => ({ count, text: formatTokens(count) })),
    durations: [-5, 0, 999, 4000, 59_999, 60_000, 125_000, 3_600_000, 3_603_000, 90_061_000].map((ms) => ({ ms, duration: formatDuration(ms), elapsed: formatElapsed(ms) })),
    relative: [0, 30_000, 59_999, 60_000, 180_000, 3_599_999, 7_200_000, 86_399_999, 172_800_000, -1000].map((ago) => ({ at: T0 - ago, now: T0, text: relativeTime(T0 - ago, T0) })),
    commands: [
      "pnpm test",
      "  cd /w/app && pnpm   vitest\n run ",
      'cd "/w/my app"; ls -la',
      "cd '/w/x y' &&ls",
      "cd foo&&bar",
      "cd a; cd b; ls",
      "cd /w && x",
      "cdx /w && x",
      "cd /w",
      "﻿cd /w && 　x",
      "echo \u0085 done",
      "",
    ].map((command) => ({ command, preview: commandPreview(command) })),
    names: [[], ["Agente uno"], ["uno", "due"], ["uno", "due", "tre", "quattro"]].map((names) => ({ names, text: joinNames(names) })),
    executions: executionCases(),
  };
}

function executionCases() {
  const base = { conversationId: "c", runId: "r", parentId: null, status: "running" as const, endSeq: null, lastSeq: 1, startedAt: null, endedAt: null, activations: [], items: 0, tools: 0, pending: 0 };
  const list = [
    { ...base, id: "e1", kind: "agent" as const, name: "Agente", startSeq: 5 },
    { ...base, id: "e2", kind: "agent" as const, name: "Agent", taskId: "b44altmd0", startSeq: 3 },
    { ...base, id: "e3", kind: "background-command" as const, name: "Agent", startSeq: 2, tool: "Bash" },
    { ...base, id: "e4", kind: "background-task" as const, name: "Monitor", startSeq: 1, tool: "Monitor" },
    { ...base, id: "e5", kind: "background-task" as const, name: "MCP", startSeq: 4, taskType: "mcp_task" },
    { ...base, id: "e6", kind: "background-task" as const, name: "Flow", startSeq: 6, taskType: "local_workflow" },
    { ...base, id: "e7", kind: "agent" as const, name: "Odd", startSeq: 0, taskType: "novel" },
    { ...base, id: "e8", kind: "background-task" as const, name: "Short id", startSeq: 7, taskId: "k1234567" },
    { ...base, id: "e9", kind: "background-task" as const, name: "Watcher", startSeq: 8, taskId: "s12345678" },
    { ...base, id: "e10", kind: "agent" as const, name: "Agente due", startSeq: 1 },
  ];
  return {
    list,
    natures: list.map((e) => ({ id: e.id, nature: executionNature(e), name: executionName(e) })),
    order: waitOrder(list).map((e) => e.id),
    marks: [0, 3, 7, 8, 20].map((total) => ({ total, shown: waitMarksShown(total) })),
  };
}

const MARKDOWN = [
  "# Title\n\nFirst paragraph.\n\nSecond para",
  "Intro\n\n- one\n\n- two\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter **bold** and more",
  "- one\n\n- two\n\n  nested\n\nAfter",
  "> a\n\n> b\n\nNot a quote",
  "Text\n\n```ts\nconst a = 1;\n\nconst",
  "- item\n\n  ```ts\n  x\n\n  y",
  "````md\n```\ninside\n```\n````\n\nafter",
  "~~~\n```\nstill open\n~~~~ \n\nclosed by tildes",
  "```js\nx\n```js\nnot a close\n```\n\ndone",
  "    ```\n    indented code, no fence\n\npara",
  "   ```\nthree spaces: a fence, but not at the margin\n```\n\nnext",
  "1. one\n\n2) two\n\n1234567890. not a list\n\n123456789. a list",
  "+ plus\n\n*emphasis*, not a list\n\n-no space\n\n* star",
  "para\n\u00a0\nafter a no-break space line\n\n\u3000\n\nafter an ideographic space",
  "a\r\n\r\nb\r\n```\r\ncode\r\n```\r\n",
  "\n\n\nlate start\n\n\n",
  "Ünïcode 日本語 😀\n\n> citazione 𝑥²\n>\n> ancora\n\nfine ✅",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\n## Heading\n\ntext",
  "```\n",
  "```",
  "",
];

/** Markdown as it streams: each document cut at many points, and what the splitter makes of it. */
function markdownFixtures(answers: string[]) {
  const docs = [...MARKDOWN, ...answers];
  return {
    docs: docs.map((text) => {
      const points = Array.from(text);
      const step = Math.max(1, Math.ceil(points.length / 80));
      const ends = new Set<number>();
      for (let end = 0; end <= points.length; end += step) ends.add(end);
      ends.add(points.length);
      return {
        text,
        prefixes: [...ends].map((end) => {
          const prefix = points.slice(0, end).join("");
          return { end, blocks: streamingBlocks(prefix) };
        }),
      };
    }),
  };
}

type ViewStep =
  | { op: "chat"; id: string; view: TranscriptView }
  | { op: "cycle"; id: string }
  | { op: "default"; view: TranscriptView }
  | { op: "decline"; view: TranscriptView };

/**
 * The views as the renderer's transcriptView.ts drives them (the chat's menu, ⌃O, Settings, the
 * offer): each step and what the appearance, the offer and the declined list are after it.
 */
function viewsFixtures() {
  const trace = (name: string, views: [string, TranscriptView][], stored: string | null, steps: ViewStep[], open: string[], transcriptView: TranscriptView = "compact") => {
    let appearance = { transcriptView, transcriptViews: Object.fromEntries(views) } as Appearance;
    let nudge: TranscriptView | null = null;
    const start = { transcriptView, transcriptViews: Object.entries(appearance.transcriptViews), stored };
    const state = () => ({
      transcriptView: appearance.transcriptView,
      transcriptViews: Object.entries(appearance.transcriptViews),
      nudge,
      stored,
      open: open.map((id) => viewOf(appearance, id)),
    });
    return {
      name,
      start,
      open,
      steps: steps.map((step) => {
        if (step.op === "chat" || step.op === "cycle") {
          const declined = readDeclined(stored);
          const chosen = step.op === "chat" ? chooseChat(appearance, step.id, step.view, declined) : cycleChat(appearance, step.id, declined);
          appearance = { ...appearance, ...chosen.change };
          nudge = chosen.nudge;
        } else if (step.op === "default") {
          appearance = { ...appearance, ...withDefaultView(appearance, step.view) };
          nudge = null;
        } else {
          const list = readDeclined(stored),
            next = withDeclined(list, step.view);
          if (next !== list) stored = JSON.stringify(next);
          nudge = null;
        }
        return { step, after: state() };
      }),
    };
  };
  const many = Array.from({ length: 300 }, (_, i) => [`k${String(i).padStart(3, "0")}`, TRANSCRIPT_VIEWS[1 + (i % 2)]!] as [string, TranscriptView]);
  return {
    views: TRANSCRIPT_VIEWS.map((view) => ({ view, label: TRANSCRIPT_VIEW_LABEL[view], next: nextView(view) })),
    traces: [
      trace(
        "a chat's choice, the offer, a new default, ⌃O",
        [],
        null,
        [
          { op: "chat", id: "c1", view: "reasoning" },
          { op: "chat", id: "c2", view: "reasoning" },
          { op: "decline", view: "reasoning" },
          { op: "decline", view: "reasoning" },
          { op: "chat", id: "c3", view: "reasoning" },
          { op: "chat", id: "c4", view: "detailed" },
          { op: "chat", id: "c1", view: "detailed" },
          { op: "chat", id: "c2", view: "compact" },
          { op: "default", view: "reasoning" },
          { op: "cycle", id: "c4" },
          { op: "cycle", id: "c4" },
          { op: "cycle", id: "c4" },
          { op: "cycle", id: "c9" },
          { op: "cycle", id: "" },
          { op: "default", view: "detailed" },
        ],
        ["c1", "c2", "c3", "c4", "c9", ""],
      ),
      trace(
        "past 300 chats the oldest choices go",
        many,
        null,
        [
          { op: "chat", id: "new", view: "detailed" },
          { op: "chat", id: "k150", view: "reasoning" },
          { op: "chat", id: "k151", view: "compact" },
          { op: "chat", id: "k152", view: "detailed" },
          { op: "chat", id: "12", view: "detailed" },
          { op: "chat", id: "7", view: "reasoning" },
          { op: "chat", id: "007", view: "reasoning" },
          { op: "chat", id: "4294967295", view: "detailed" },
          { op: "chat", id: "4294967294", view: "detailed" },
          { op: "chat", id: "another", view: "detailed" },
          { op: "default", view: "detailed" },
        ],
        ["k000", "k001", "k150", "new", "12", "7"],
      ),
      ...[null, "not json", '{"reasoning":true}', '["detailed", 3, null]', "[]", '"reasoning"'].map((stored) =>
        trace(
          `offers turned down kept as ${stored}`,
          [["a", "detailed"]],
          stored,
          [
            { op: "chat", id: "b", view: "detailed" },
            { op: "decline", view: "detailed" },
            { op: "chat", id: "c", view: "detailed" },
            { op: "decline", view: "compact" },
          ],
          ["a", "b"],
          "reasoning",
        ),
      ),
    ],
  };
}

const VIEWS: TranscriptView[] = ["compact", "reasoning", "detailed"];

/** How each row, entry and record of a chat is drawn, under each view and state. */
function shapesOf(c: Case) {
  const turns = new Map(c.turns.map((t) => [t.runId, t]));
  const rows = transcriptRows(copy(c.items), turns, c.now);
  const byId = new Map(c.items.map((i) => [i.id, i]));
  const lastRun = c.items.at(-1)?.runId;
  const executions = [...new Set(c.items.flatMap((i) => (i.activity?.agentId ? [i.activity.agentId] : [])))].filter((_, n) => n % 2 === 0).map((id) => ({ id, name: `Esecuzione ${id}` }));
  // Where each run's true end is, in the case's own window (§7 r).
  const tails = rowPlaces(rows, new Map(c.window?.cut ?? []), c.window?.live ?? true, lastRun).map((p) => p ?? { edge: false });
  return {
    name: c.name,
    executions,
    keys: [...disclosureKeys(rows)].sort(),
    places: [
      rowPlaces(rows, new Map(), true, lastRun),
      rowPlaces(rows, new Map(lastRun ? [[lastRun, "head" as const]] : []), false, rows.find((r) => r.type === "work")?.runId),
      ...(c.window ? [rowPlaces(rows, new Map(c.window.cut), c.window.live, lastRun)] : []),
    ],
    rows: rows.flatMap((row, index) => {
      if (row.type !== "work") return [];
      const turn = turns.get(row.runId);
      const last = tails[index]!.edge;
      return [
        {
          id: row.id,
          key: workDisclosureKey(row),
          fallback: workFallback(row, turn),
          last,
          shapes: VIEWS.flatMap((view) => [false, true].map((expanded) => workLogShape(row, turn, view, expanded, c.now, last))),
          // A short live turn: read at its start, and as the time passes.
          again: [turn ? turn.startedAt + 1000 : c.now, turn ? turn.startedAt + 6000 : c.now, c.now].map((now) => eligibleAgainIn(turn, now)),
          early: turn ? [false, true].map((expanded) => workLogShape(row, turn, "compact", expanded, turn.startedAt + 1000, last)) : [],
          entries: [...row.entries, ...row.tail].map((entry) => {
            const items = entry.ids.map((id) => byId.get(id)!).filter(Boolean);
            const live = turn?.status === "running";
            const group = [false, true].map((seen) => {
              const g = groupShape(items, live, seen);
              return { active: g.active?.id ?? null, icon: g.icon?.id ?? null, seenLive: g.seenLive, phrase: g.phrase, liveId: g.liveId ?? null };
            });
            return {
              id: entry.id,
              shape: VIEWS.map((view) => entryShape(entry, view)),
              disclosure: {
                ...groupDisclosure(entry, "compact", false, false),
                // By view, groups open or not, seen at work or not.
                fallback: VIEWS.flatMap((view) => [false, true].flatMap((groupsOpen) => [false, true].map((seen) => groupDisclosure(entry, view, groupsOpen, seen).fallback))),
              },
              group,
              agents: entry.kind
                ? (({ agents, ...rest }) => ({ ...rest, agents: agents.map((a) => ({ ...a, item: a.item.id })) }))(agentsRowShape(entry, items, executions))
                : null,
            };
          }),
        },
      ];
    }),
    items: c.items.map((item, n) => {
      const view = VIEWS[n % 3]!;
      // At work and closed (a live thought previews), at work and open, done and closed.
      const shapes = [
        [true, false],
        [true, true],
        [false, false],
      ].map(([live, open]) => workItemShape(item, live!, view, open!));
      return {
        id: item.id,
        view,
        disclosure: itemDisclosure(item, view),
        shapes,
        fresh: VIEWS.flatMap((v) => [0, 1199, 1200].map((ago) => isFresh(item.createdAt, v, (item.createdAt ?? T0) + ago))),
        prose: [proseShape(item, item.text), proseShape(item, item.text.slice(0, -1))],
      };
    }),
  };
}

type Toggle = { key: string };
interface DisclosureStep {
  /** What the window holds now: records from `from` to `to` of the chat. */
  from: number;
  to?: number;
  view: TranscriptView;
  /** What the person presses before the window moves, by key. */
  press?: Toggle[];
}

/**
 * One chat drawn again and again as its window moves (an older page prepended, the window
 * sliding on) while the person opens and closes things: what every disclosure shows, and what
 * the chat's map keeps once Transcript has pruned it.
 */
function disclosureTrace(name: string, items: Item[], turns: Turn[], now: number, steps: DisclosureStep[]) {
  const state: DisclosureState = new Map();
  const seen = new Map<string, boolean>();
  const turnMap = new Map(turns.map((t) => [t.runId, t]));
  let drawn: { key: string; aliases: string[]; open: boolean }[] = [];
  return {
    name,
    items,
    turns,
    now,
    steps: steps.map((step) => {
      for (const press of step.press ?? []) {
        const d = drawn.find((x) => x.key === press.key)!;
        toggleDisclosure(state, d.key, d.aliases, d.open);
      }
      const window = items.slice(step.from, step.to);
      const rows = transcriptRows(copy(window), turnMap, now);
      const byId = new Map(window.map((i) => [i.id, i]));
      const draw = (key: string, aliases: string[], fallback: boolean) => {
        const value = initialDisclosure(state, key, aliases);
        carryDisclosure(state, key, aliases, value);
        const open = value ?? fallback;
        drawn.push({ key, aliases, open });
        return open;
      };
      drawn = [];
      const groups = new Set<string>();
      for (const row of rows) {
        if (row.type !== "work") continue;
        const turn = turnMap.get(row.runId);
        draw(row.id, [], workFallback(row, turn));
        for (const entry of [...row.entries, ...row.tail]) {
          const members = entry.ids.map((id) => byId.get(id)!);
          if (entryShape(entry, step.view) === "group") {
            const key = `group:${entry.id}`;
            const shape = groupShape(members, turn?.status === "running", seen.get(key) ?? false);
            seen.set(key, shape.seenLive);
            groups.add(key);
            const d = groupDisclosure(entry, step.view, false, shape.seenLive);
            draw(d.key, d.aliases, d.fallback);
          }
          for (const item of members) {
            const d = itemDisclosure(item, step.view);
            draw(d.key, [], d.fallback);
          }
        }
      }
      // A group no longer drawn forgets it was seen at work.
      for (const key of [...seen.keys()]) if (!groups.has(key)) seen.delete(key);
      pruneDisclosures(state, rows);
      return { step, rows: rows.map((r) => r.id), opens: drawn.map((d) => [d.key, d.open]), state: [...state].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) };
    }),
  };
}

function disclosureFixtures(cases: Case[]) {
  // A run long enough to be cut inside its groups, as a page read backwards cuts it.
  const make = scenario();
  const items = [
    make("u", "user"),
    ...Array.from({ length: 6 }, (_, k) => make(`read${k}`, "tool", { activity: { kind: "file.read", files: [{ path: `f${k}.ts` }] } })),
    make("note", "assistant", { responsePhase: "commentary" }),
    ...Array.from({ length: 5 }, (_, k) => make(`cmd${k}`, "tool", { activity: { kind: "command", command: `step ${k}` } })),
    make("think", "reasoning", { text: "Long enough to show." }),
    make("answer", "assistant", { responsePhase: "final" }),
    make("u2", "user", { runId: "r2" }),
    make("w0", "tool", { runId: "r2", activity: { kind: "file.read" } }),
    make("w1", "tool", { runId: "r2", status: "running", activity: { kind: "command", command: "pnpm test" } }),
  ];
  const turns = [turnOf("r"), turnOf("r2", { status: "running", endedAt: null, endSeq: null, startedAt: T0 })];
  const chats = new Map<string, DisclosureState>();
  return {
    shapes: cases.map(shapesOf),
    thoughts: [-5, 0, 40, 49, 50, 3_449, 3_450, 9_949, 9_950, 10_000, 10_499, 10_500, 59_499, 59_500, 59_999, 60_000, 87_000, 119_500, 120_000, 3_600_000].map((ms) => ({ ms, text: formatThought(ms) })),
    traces: [
      disclosureTrace("an older page prepended changes a group's first record", items, turns, T0 + 120_000, [
        { from: 4, view: "compact" },
        { from: 4, view: "compact", press: [{ key: "group:read3" }, { key: "work:r" }, { key: "item:cmd2" }] },
        { from: 0, view: "compact" },
        { from: 0, view: "compact", press: [{ key: "group:read0" }] },
        { from: 2, view: "compact" },
        { from: 9, view: "compact" },
        { from: 9, view: "detailed", press: [{ key: "item:cmd3" }] },
        { from: 0, view: "reasoning" },
        { from: 0, to: 16, view: "reasoning", press: [{ key: "group:w0" }] },
        { from: 0, view: "reasoning" },
        { from: 16, view: "compact" },
      ]),
    ],
    chats: (() => {
      const order: string[][] = [];
      const visit = (id: string | undefined) => {
        const { state } = chatDisclosures(chats, id);
        if (id) state.set(`seen:${id}`, true);
        order.push([...chats.keys()]);
      };
      for (let n = 0; n < 55; n++) visit(`chat-${n}`);
      for (const id of ["chat-10", "", undefined, "chat-3", "chat-60", "chat-10"]) visit(id);
      return { visits: [...Array.from({ length: 55 }, (_, n) => `chat-${n}`), "chat-10", "", null, "chat-3", "chat-60", "chat-10"], order, kept: [...chats].map(([id, state]) => [id, [...state.keys()]]) };
    })(),
  };
}

/** What reaches a record's text, and when: appended, replaced, or the record ending. */
type Arrival = { at: number; append?: string; replace?: string; active?: boolean };

/**
 * useSmoothText's rhythm (smoothText.ts) around the TypeScript model: on each display frame the
 * step runs if it was asked for; then one render if the text or `active` changed or the step
 * painted (React batches both into one); then its effect, a moment later, runs again when its
 * dependencies (rollingDeps) changed: it stops the frames, and starts them when something is
 * pending.
 */
function smoothTrace(name: string, start: string, arrivals: Arrival[], period: number, frames: number, options: { reduced?: boolean; commitDelay?: number } = {}) {
  const model = new SmoothText(start, options.reduced ?? false);
  let pending = false,
    committed = rollingDeps(model, false),
    rolling = false;
  let text = start,
    active = true,
    next = 0;
  let renderedText = text,
    renderedActive = active;
  const ticks: unknown[] = [];
  for (let n = 1; n <= frames; n++) {
    const t = n * period;
    while (next < arrivals.length && arrivals[next]!.at <= t) {
      const a = arrivals[next++]!;
      if (a.replace !== undefined) text = a.replace;
      if (a.append !== undefined) text += a.append;
      if (a.active !== undefined) active = a.active;
    }
    let frame: { painted: boolean; more: boolean } | null = null;
    if (rolling) {
      frame = model.frame(t);
      rolling = frame.more;
    }
    const render = text !== renderedText || active !== renderedActive || !!frame?.painted;
    if (render) {
      pending = model.take(text, active);
      renderedText = text;
      renderedActive = active;
      const deps = rollingDeps(model, pending);
      if (deps.some((v, i) => !Object.is(v, committed[i]))) {
        committed = deps;
        rolling = pending;
        if (pending) model.start(t + (options.commitDelay ?? 3));
      }
    }
    if (frame || render) ticks.push({ n, frame, render, shown: model.shown(text).length, length: text.length, hidden: model.hidden, carry: model.carry, rolling });
  }
  return { name, start, arrivals, period, frames, reduced: options.reduced ?? false, commitDelay: options.commitDelay ?? 3, ticks };
}

function smoothFixtures(answers: string[]) {
  const batches = (text: string, size: number, every: number, from = 0): Arrival[] => {
    const points = Array.from(text);
    const out: Arrival[] = [];
    for (let i = 0; i < points.length; i += size) out.push({ at: from + (i / size) * every, append: points.slice(i, i + size).join("") });
    return out;
  };
  // The demo's answer as it streamed: its part events, at the times they came.
  const plain = demoTurns[0]!.events.filter((e) => e.event.type === "item.part" && String(e.event.itemId).endsWith("-3"));
  const began = plain[0]?.at ?? 0;
  const demoArrivals: Arrival[] = plain.map((e) => ({ at: e.at - began, append: String(e.event.text) }));
  const demoEnd = (demoArrivals.at(-1)?.at ?? 0) + 30;
  const long = answers.join("\n\n");
  // The race: a frame that empties the backlog and text that grows again before the render.
  const race = (() => {
    const base: Arrival[] = [{ at: 10, append: "abcdefghij" }];
    const probe = smoothTrace("probe", "", base, 1000 / 120, 120);
    const end = (probe.ticks as { n: number; frame: { more: boolean } | null }[]).find((tick) => tick.frame && !tick.frame.more)!.n;
    return [...base, { at: end * (1000 / 120), append: "klmno" }, { at: end * (1000 / 120) + 200, append: "" }, { at: end * (1000 / 120) + 400, active: false }];
  })();
  return {
    traces: [
      smoothTrace("the demo's answer at 120 Hz, then the record ends", "", [...demoArrivals, { at: demoEnd, active: false }], 1000 / 120, Math.ceil((demoEnd + 1500) / (1000 / 120))),
      smoothTrace("the demo's answer at 60 Hz", "", [...demoArrivals, { at: demoEnd, active: false }], 1000 / 60, Math.ceil((demoEnd + 1500) / (1000 / 60))),
      smoothTrace("a long answer in batches of 60 ms", "", [...batches(long, 40, 60), { at: (Array.from(long).length / 40) * 60 + 60, active: false }], 1000 / 120, 1100),
      smoothTrace("a burst past the backlog", "Intro. ", [{ at: 20, append: "x".repeat(5000) }, { at: 400, append: "tail" }], 1000 / 120, 220),
      smoothTrace(
        "a replacement shrinks, then restarts at the same length",
        "",
        [
          { at: 10, append: "0123456789".repeat(8) },
          { at: 60, replace: "short" },
          { at: 100, append: " and more of it" },
          { at: 130, replace: "SHORT AND MORE OF IT" },
        ],
        1000 / 120,
        90,
      ),
      smoothTrace("pairs are never halved", "", [...batches("😀é𝑥²日本😀😀ab😀".repeat(6), 3, 30), { at: 900, active: false }], 1000 / 60, 120),
      smoothTrace("reduced motion", "", batches("Nothing rolls with reduced motion.", 6, 50), 1000 / 60, 60, { reduced: true }),
      smoothTrace("text that grows while not active appears at once", "Already here. ", [{ at: 20, append: "rolling " }, { at: 40, active: false }, { at: 60, append: "and all of this at once" }], 1000 / 120, 60),
      smoothTrace("a page out of sight for two seconds", "", [{ at: 10, append: "a".repeat(300) }], 2000, 4),
      smoothTrace("a frame that empties the backlog as more arrives", "", race, 1000 / 120, 160),
    ],
  };
}

/** Every fixture file, by name, as the TypeScript answers. */
export async function fixtures(): Promise<Record<string, unknown>> {
  const dense = denseCases();
  const answers = dense[0]!.items.filter((i) => i.kind === "assistant" && i.responsePhase === "final" && !i.agent).slice(0, 3).map((i) => i.text);
  const made = scenarios(),
    random = randomCases(40),
    carded = withCards(random.slice(0, 20)),
    demo = demoCases();
  return {
    "rows.json": rowsFixtures([...made, ...random, ...carded, ...demo, ...dense]),
    "disclosure.json": disclosureFixtures([...made, ...random.slice(0, 8), ...carded.slice(0, 8), ...demo]),
    "cards.json": cardsFixtures(made),
    "markdown.json": markdownFixtures(answers),
    "views.json": viewsFixtures(),
    "smooth.json": smoothFixtures(answers),
    "window.json": await windowFixtures(),
  };
}
