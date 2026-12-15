import type { Question, Answers } from "@cadrega/contracts";
import { answerValues } from "@cadrega/contracts";

/** Keep native labels intact: Claude keys its answers by the original question. */
export function nativeQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.slice(0, 50).flatMap((q, index) => {
    if (!q || typeof q.question !== "string" || !q.question.trim()) return [];
    const candidate =
      typeof q.id === "string" && q.id ? q.id : `question-${index + 1}`;
    let id = candidate;
    while (seen.has(id)) id += `-${index + 1}`;
    seen.add(id);
    const options = Array.isArray(q.options) ? q.options : [];
    return [
      {
        id,
        question: q.question,
        options: options.flatMap((o: any) =>
          typeof o?.label === "string" ? [o.label] : [],
        ),
        descriptions: Object.fromEntries(
          options.flatMap((o: any) =>
            typeof o?.label === "string" && typeof o.description === "string"
              ? [[o.label, o.description]]
              : [],
          ),
        ),
        multiSelect: q.multiSelect === true,
        required: q.required !== false,
      },
    ];
  });
}

export function claudeAnswers(questions: Question[], answers: Answers = {}) {
  return Object.fromEntries(
    questions.map((q) => [q.question, answerValues(answers[q.id]).join(", ")]),
  );
}
