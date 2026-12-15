import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { answerValues, instanceId, modelMatches, questionsAnswered } from "@cadrega/contracts";
import { t } from "@cadrega/i18n";
import { CatalogHub } from "../../core/src/catalog-stream";
import { inOtherWindow, keyboardSendHeld } from "../../../apps/renderer/src/inWindow";
import { remoteComputer } from "../../../apps/renderer/src/settings/workWhere";
import { armAnchor, armControl } from "../../../apps/renderer/src/surfaces/arming";
import { HELPER_ROUTES } from "./helper-table";
import { component, find, studio, text } from "./k-chat-rig";
import { until } from "./rig";

/**
 * The question card of a chat of another Computer (Approvals.tsx `QuestionCard`): its answers go
 * through `approval.resolve` to that Computer, letters only select, and the card names where the
 * chat runs as the rest of the page does, the Computer's name (D1 of GPT-6.2 Sol's verification of
 * ba312eb0: it said «This Mac»). This Mac's chats keep «This Mac».
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

function questionCard(approval: any, client: any, conversation: unknown) {
  const draw = component("Approvals.tsx", "function QuestionCard(", "\n  );\n}", "QuestionCard", {
    React, answerValues, questionsAnswered, modelMatches, instanceId, remoteComputer, inOtherWindow,
    // The card's marks for the arming rule (surfaces/arming.ts): plain attributes here, where no gate is installed.
    armAnchor, armControl,
    modelStore: () => ({ catalog: { get: () => ({ models: [] }) } }),
    useVoiceRecorder: () => ({ state: "idle" }),
    Icon: () => null, Attachments: () => null, ContextUsage: () => null, compactLabel: () => "",
  });
  return () => draw({ approval, client: { ...client, request: client.request, conversations: { get: () => [conversation] } } });
}

const where = (tree: unknown) => text(find(tree, (node) => node.props?.className === "question-environment")).trim();

it("the question card of Studio's chat names Studio", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const c = await w.create();
  expect(inOtherWindow()).toBe(true);
  const draw = questionCard({
    id: "synthetic-approval", conversationId: c.id,
    questions: [{ id: "fruit", question: "Which?", options: ["Pear", "Plum"] }],
  }, client, c);
  expect(where(draw())).toBe("Studio");
});

it("the question card of this Mac's chat still says This Mac", () => {
  vi.stubGlobal("window", { cadregaDesktop: {} });
  const draw = questionCard({
    id: "synthetic-approval", conversationId: "synthetic-chat",
    questions: [{ id: "fruit", question: "Which?", options: ["Pear", "Plum"] }],
  }, { request: async () => undefined }, { id: "synthetic-chat" });
  expect(where(draw())).toBe(t("composer.approvals.thisMac"));
});

/**
 * E: the question card of a Bot chat has a microphone for its details; in Studio's page it is not
 * shown (its dictation is Studio's: the door refuses `voice.transcribe`), as the composer's.
 */
it("the question card of Studio's Bot chat shows no microphone; this Mac's keeps it", () => {
  const card = () => questionCard({
    id: "synthetic-approval", conversationId: "synthetic-bot",
    questions: [{ id: "fruit", question: "Which?", options: ["Pear", "Plum"] }],
  }, { request: async () => undefined, transport: { transcribe: () => undefined } }, { id: "synthetic-bot", bot: { display: "bubbles" } });
  const mic = (tree: unknown) => find(tree, (node) => node.props?.className === "question-mic");
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  expect(mic(card()())).toBeUndefined();
  expect(HELPER_ROUTES["voice.transcribe"]).toEqual({ kind: "refused", why: "voice" });
  vi.stubGlobal("window", { cadregaDesktop: {} });
  expect(mic(card()())).toBeDefined();
});

it("a live questionnaire of Studio's chat: letters only select, the buttons answer through approval.resolve", async () => {
  const answer: any[] = [];
  const w = await studio(cleanup, { codex: async (ctx) => {
    answer.push(await ctx.approve({ title: "Synthetic question", detail: "", questions: [
      { id: "fruit", question: "Which?", options: ["Pear", "Plum"] },
    ] }));
  } });
  const client = w.page();
  const c = await w.create();
  const frames: any[] = [];
  const catalog = new CatalogHub(w.engine.catalogSource());
  const leave = catalog.attach({ send: (frame: string) => { frames.push(JSON.parse(frame)); }, backlog: 0 } as never);
  const push = catalog.push.bind(catalog);
  w.engine.listeners.add(push);
  cleanup.push(() => { w.engine.listeners.delete(push); leave(); });
  const waiting = () => frames.flatMap((f) => f.upsert ?? f.rows ?? []).filter((r) => r.id === c.id).at(-1)?.waiting;
  await w.engine.request({ method: "run.start", conversationId: c.id, text: "synthetic" });
  await until(() => w.engine.approvals.size === 1);
  await until(() => waiting() === true);
  const a = [...w.engine.approvals.values()][0]!.data;
  expect(keyboardSendHeld([a], c.id)).toBe(false);
  const draw = questionCard(a, client, w.engine.conversations.get(c.id));
  expect(where(draw())).toBe("Studio");
  const section = find(draw(), (node) => node.type === "section");
  section.props.onKeyDown({ key: "b", target: { matches: () => false }, preventDefault() {} });
  expect(find(draw(), (node) => node.props?.className === "question-option" && node.props["aria-checked"] === true).key).toBe("Plum");
  expect(w.commands).toHaveLength(0);
  find(draw(), (node) => node.key === "Pear").props.onClick();
  find(draw(), (node) => node.props?.className === "question-continue").props.onClick();
  await until(() => answer.length === 1);
  expect(answer[0]).toMatchObject({ allow: true, answers: { fruit: ["Pear"] } });
  expect(w.commands.map((x) => x.method)).toEqual(["approval.resolve"]);
  expect(w.engine.approvals.size).toBe(0);
  await until(() => waiting() === false);
});
