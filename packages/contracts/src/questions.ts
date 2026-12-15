export interface Question {
  id: string;
  question: string;
  options: string[];
  descriptions?: Record<string, string>;
  multiSelect?: boolean;
  required?: boolean;
  /** False for native fixed-choice interactions; omitted preserves free-text answers. */
  allowCustomAnswer?: boolean;
}
export type Answers = Record<string, string | string[]>;
export interface Questionnaire {
  requestId: string;
  questions: Question[];
  state: "pending" | "answered" | "skipped" | "interrupted";
  answers?: Answers;
  skipped?: string[];
  details?: string;
}

export function answerValues(answer: string | string[] | undefined): string[] {
  return (Array.isArray(answer) ? answer : [answer ?? ""])
    .map((value) => value.trim())
    .filter(Boolean);
}

export function questionsAnswered(
  questions: Question[],
  answers: Answers,
  skipped: string[] = [],
): boolean {
  return questions.every((q) => {
    const values = answerValues(answers[q.id]);
    return (
      (q.required === false || skipped.includes(q.id) || values.length > 0) &&
      (q.multiSelect || values.length <= 1) &&
      (q.allowCustomAnswer !== false || values.every((value) => q.options.includes(value)))
    );
  });
}
