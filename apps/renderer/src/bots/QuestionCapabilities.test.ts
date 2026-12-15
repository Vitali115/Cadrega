import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { Approval, Item, Question } from "@cadrega/contracts";
import { Approvals } from "../Approvals";
import { t } from "../i18n";
import { BotQuestionCard } from "./BotQuestionCard";
vi.mock("../ModelPicker", () => ({ compactLabel: () => "Antigravity" }));

it.each([false, undefined, true])(
  "honors native free-text capability in chat and Bot questions: %s",
  (allowCustomAnswer) => {
    const question: Question = {
      id: "native-choice",
      question: "Choose a target",
      options: ["First target", "Second target"],
      allowCustomAnswer,
    };
    const client = new Client({
      request: async () => {
        throw new Error("Rendering cannot contact a provider");
      },
      subscribe: () => () => {},
    });
    const approval: Approval = {
      id: "request",
      conversationId: "chat",
      runId: "run",
      title: "Choose",
      detail: "",
      questions: [question],
      provider: "antigravity",
    };
    client.approvals.set([approval]);
    const chat = renderToStaticMarkup(
      createElement(Approvals, { client, conversationId: "chat" }),
    );
    const item: Item = {
      id: "question-item",
      conversationId: "chat",
      runId: "run",
      kind: "tool",
      title: "Choose",
      text: "",
      status: "running",
      provider: "antigravity",
      order: 1,
      seq: 1,
      length: 0,
      questionnaire: {
        requestId: "request",
        questions: [question],
        state: "pending",
      },
    };
    const bot = renderToStaticMarkup(
      createElement(BotQuestionCard, { client, item }),
    );
    expect(chat).toContain("First target");
    expect(bot).toContain("Second target");
    expect(chat.includes(t("composer.approvals.otherAnswer", { question: question.question }))).toBe(allowCustomAnswer !== false);
    expect(chat.includes(t("composer.approvals.additionalAnswerDetails"))).toBe(
      allowCustomAnswer !== false,
    );
    expect(chat.includes(t("composer.approvals.attachDetailsToAnswers"))).toBe(
      allowCustomAnswer !== false,
    );
    expect(bot.includes(t("bots.question.customAria"))).toBe(allowCustomAnswer !== false);
  },
);
