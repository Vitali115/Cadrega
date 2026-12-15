import { useEffect, useRef, useState } from "react";
import { Client } from "@cadrega/client";
import {
  answerValues,
  approvalSubject,
  type Answers,
  type Item,
  type Question,
  type Questionnaire,
} from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { armAnchor, armControl, armedFor } from "../surfaces/arming";
import { useT } from "../i18n";

const letter = (i: number) => String.fromCharCode(65 + i);

/**
 * bot-remoto (REVISION 1 of rule 4): a paired Computer's Bot chat is drawn by two pages of that
 * Computer, its timeline (`tab@<pin>/<chat>/bot-chat`, which never holds the keyboard) and the
 * composer page under it. The Bot's question still waiting is that chat's one card that takes keys
 * (a letter picks, a typed answer): the composer page draws it, over the composer, as the timeline
 * draws it (the same card, in the same bubble), from the chat's requests it already follows; the
 * timeline leaves it out meanwhile (BotTranscript `BotQuestionsInFooter`). Its buttons answer that
 * Computer's agent: each acts only on a card that has been still for a moment (arming.ts).
 */
export function BotPendingQuestion({ client, conversationId }: { client: Client; conversationId: string }) {
  const approvals = useCell(client.approvals);
  const waiting = approvals.find((a) => a.conversationId === conversationId && !!a.questions?.length);
  if (!waiting) return null;
  return (
    <div className="bot-item bot-item-assistant is-question bot-footer-question" data-bot-footer-question={waiting.id} {...armAnchor(`question:${waiting.id}`)} {...armControl}>
      <div className="bot-bubble-row">
        <article className="bot-message bot-message-question">
          <OpenQuestion key={waiting.id} id={waiting.id} questions={waiting.questions!} client={client} />
        </article>
      </div>
    </div>
  );
}

/** A question the Bot asks lives in the chat, like any other bubble. Open, it is the
 *  card of the reference recording (2026-09-22 02.10.09); once answered it shrinks in
 *  place to the title and the chosen row, and stays there as the trace of the exchange. */
export function BotQuestionCard({
  item,
  client,
}: {
  item: Item;
  client: Client;
}) {
  const response = item.questionnaire!;
  // The item id is the emitter's; the approval answers to the request id.
  if (response.state === "pending" && item.kind !== "user")
    return (
      <OpenQuestion
        id={response.requestId}
        questions={response.questions}
        client={client}
      />
    );
  return <AnsweredQuestion response={response} />;
}

function OpenQuestion({
  id,
  questions,
  client,
}: {
  id: string;
  questions: Question[];
  client: Client;
}) {
  const t = useT();
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Answers>({}),
    [skipped, setSkipped] = useState<string[]>([]);
  const [draft, setDraft] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const root = useRef<HTMLElement>(null),
    locked = useRef(false);
  const q = questions[index]!,
    chosen = answerValues(answers[q.id]),
    last = index === questions.length - 1;
  useEffect(() => {
    // Letters answer only when nothing else holds the keyboard: never a draft.
    const active = document.activeElement;
    if (
      active === document.body ||
      (active instanceof HTMLTextAreaElement && !active.value)
    )
      root.current?.focus({ preventScroll: true });
  }, []);
  const submit = async (values: Answers, omitted: string[]) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await client.request({
        method: "approval.resolve",
        ...approvalSubject(client.approvals.get(), id),
        id,
        allow: true,
        answers: values,
        skipped: omitted,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      locked.current = false;
      setBusy(false);
    }
  };
  /** One question settles and the next one takes the card; the last one sends. */
  const settle = (value: string[] | null) => {
    const values = { ...answers, [q.id]: value ?? [] };
    const omitted = value
      ? skipped.filter((s) => s !== q.id)
      : [...new Set([...skipped, q.id])];
    setAnswers(values);
    setSkipped(omitted);
    setDraft("");
    if (last) void submit(values, omitted);
    else setIndex(index + 1);
  };
  const pick = (option: string) => {
    if (busy) return;
    if (!q.multiSelect) return settle([option]);
    setAnswers({
      ...answers,
      [q.id]: chosen.includes(option)
        ? chosen.filter((v) => v !== option)
        : [...chosen, option],
    });
  };
  const typed = q.allowCustomAnswer === false ? "" : draft.trim();
  const canContinue = !busy && (typed || chosen.length);
  return (
    <section
      className="bot-question"
      ref={root}
      tabIndex={0}
      aria-label={t("bots.question.ariaLabel")}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if ((e.target as HTMLElement).matches("input,textarea")) return;
        const n = e.key.length === 1 ? e.key.toUpperCase().charCodeAt(0) - 65 : -1;
        const acts = (n >= 0 && n < q.options.length) || (e.key === "Enter" && q.multiSelect && canContinue);
        if (!acts) return;
        e.preventDefault();
        // On another Computer's page a key answers as a press does: only on a card still for a moment (arming.ts).
        if (!armedFor(e.currentTarget)) return;
        if (n >= 0 && n < q.options.length) pick(q.options[n]!);
        else settle([...chosen, ...(typed ? [typed] : [])]);
      }}
    >
      <header>
        <h3>{q.question}</h3>
        {q.multiSelect && <p>{t("bots.question.multiHint")}</p>}
        <button
          type="button"
          className="bot-question-close"
          aria-label={t("bots.question.skipAria")}
          disabled={busy}
          onClick={() => settle(null)}
        >
          <Icon name="close" />
        </button>
      </header>
      <div
        className="bot-question-options"
        role={q.multiSelect ? "group" : "radiogroup"}
      >
        {q.options.map((option, i) => (
          <button
            type="button"
            key={option}
            className="bot-question-option"
            role={q.multiSelect ? "checkbox" : "radio"}
            aria-checked={chosen.includes(option)}
            disabled={busy}
            onClick={() => pick(option)}
          >
            <kbd>{letter(i)}</kbd>
            <span>
              <strong>{option}</strong>
              {q.descriptions?.[option] && <small>{q.descriptions[option]}</small>}
            </span>
            {q.multiSelect && chosen.includes(option) && <Icon name="check" />}
          </button>
        ))}
      </div>
      <form
        className="bot-question-reply"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canContinue || !armedFor(e.currentTarget)) return;
          settle(q.multiSelect ? [...chosen, ...(typed ? [typed] : [])] : [typed]);
        }}
      >
        {q.allowCustomAnswer !== false && <input
          type="text"
          value={draft}
          disabled={busy}
          placeholder={t("bots.question.customPlaceholder")}
          aria-label={t("bots.question.customAria")}
          onChange={(e) => setDraft(e.target.value)}
        />}
        {(q.multiSelect || questions.length > 1) && (
          <button type="submit" disabled={!canContinue}>
            {last ? t("bots.question.send") : t("bots.question.next")}
          </button>
        )}
      </form>
      {questions.length > 1 && (
        <p className="bot-question-step">
          {t("bots.question.step", { current: index + 1, total: questions.length })}
        </p>
      )}
      {error && (
        <p className="bot-question-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** The trace: title and chosen rows, muted; a skipped question keeps one line. */
function AnsweredQuestion({ response }: { response: Questionnaire }) {
  const t = useT();
  const interrupted = response.state === "interrupted";
  return (
    <section className="bot-question bot-question-done" aria-label={t("bots.question.doneAria")}>
      {response.questions.map((q) => {
        const values = answerValues(response.answers?.[q.id]);
        const skipped = interrupted || !values.length;
        return (
          <div key={q.id} className="bot-question-answer" data-skipped={skipped}>
            <h3>
              {q.question}
              {skipped && (
                <span className="bot-question-status">
                  <i aria-hidden="true" />
                  {interrupted ? t("bots.question.interrupted") : t("bots.question.skipped")}
                </span>
              )}
            </h3>
            {!skipped && (
              <div className="bot-question-options">
                {values.map((value) => {
                  const n = q.options.indexOf(value);
                  return (
                    <div key={value} className="bot-question-option">
                      {n >= 0 && <kbd>{letter(n)}</kbd>}
                      <span>
                        <strong>{value}</strong>
                      </span>
                      <Icon name="check" />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {response.details && (
        <p className="bot-question-details">{response.details}</p>
      )}
    </section>
  );
}
