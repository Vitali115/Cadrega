import { useT } from "./i18n";
import { answerValues, type Questionnaire } from "@cadrega/contracts";
import "./questions.css";
export function QuestionSummary({ response }: { response: Questionnaire }) {
  const t = useT();
  return (
    <section
      className="question-summary"
      aria-label={
        response.state === "skipped" ? t("chat.questionSummary.questionsSkipped") : t("chat.questionSummary.answers")
      }
    >
      <header>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="M9 12.5V8a6 6 0 0 1 12 0v6h-6a6 6 0 0 1-6-6M9 8a7 7 0 0 0-7 7v7h7a7 7 0 0 0 7-7" />
        </svg>
        {response.state === "skipped" ? t("chat.questionSummary.questionsSkipped") : t("chat.questionSummary.answers")}
      </header>
      <dl>
        {response.questions.map((q) => {
          const values = answerValues(response.answers?.[q.id]),
            skipped = response.skipped?.includes(q.id) || !values.length;
          return (
            <div key={q.id}>
              <dt>{q.question}</dt>
              <dd>{skipped ? <em>{t("chat.questionSummary.skipped")}</em> : values.join(", ")}</dd>
            </div>
          );
        })}
      </dl>
      {response.details && (
        <div className="question-summary-details">{response.details}</div>
      )}
    </section>
  );
}
