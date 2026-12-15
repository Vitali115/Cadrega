/**
 * «Segno» (Proposta A): what one notification of the capsule shows. A plain description, with no
 * behaviour in it: the engine (notch/) decides what is said, when and for how long; these pieces
 * only draw it. The shape follows the engine's presentation model field by field, so that one is
 * passed where this is asked.
 */

/** Who speaks, drawn on the left: a provider's logo, Orchestra's circle, or one of Cadrega's own marks. */
export type SegnoSender =
  | { kind: "provider"; provider: string; account?: string; accountLabel?: string }
  | { kind: "orchestra"; root?: string }
  | { kind: "cadrega" | "reminder" | "usage" }
  | { kind: "connect"; computer?: string };

/** How much it matters. Only `error` (×) and `block` (?) put a badge on the mark. */
export type SegnoSeverity = "ok" | "info" | "warn" | "error" | "block";

/** One account's usage window: a segment of five ticks in the capsule, a meter in the card. */
export interface SegnoUsage {
  provider: string;
  account?: string;
  /** The account's name: «Claudio», «Codex 2». */
  label: string;
  /** Share used, 0–100. */
  pct: number;
  /** The window: a usage window's kind or id (`session`, `five_hour`…) or words already («5 h»). */
  window?: string;
  /** When it resets (Unix ms), or null when the provider gives none. */
  resetsAt?: number | null;
  /** Said after the reset, in the card only: «3 chat ferme». */
  note?: string;
}

/** Something the person can do about it: text in the capsule, a full button in the card. */
export interface SegnoAction {
  id: string;
  label: string;
  /** Also offered on the capsule, as coloured text (the one thing to do). */
  compact?: boolean;
  disabled?: boolean;
}

export interface SegnoNotice {
  sender: SegnoSender;
  severity: SegnoSeverity;
  /** In bold: who or what it is about («Refactor del core», «Claude · Refactor del core»). */
  subject: string;
  /** What happened, after the subject. */
  text?: string;
  /** The state in one word, tinted, before the text: «Fermata», «Non riuscita». */
  word?: string;
  /** The word's tint when it is not the severity's own (a failed update among news). */
  wordTone?: "danger" | "warn" | null;
  /** Usage segments in place of the text (limits): one per account. */
  usage?: readonly SegnoUsage[];
  /** How many more wait behind this one: the capsule's «+2». */
  count?: number;
  actions?: readonly SegnoAction[];
  /** The card's paragraph. */
  detail?: string;
  /** The card's command or code, as it is. */
  code?: string;
}

/** The time left on screen, for the ring round the mark. Requests that stay have none. */
export interface SegnoLife {
  /** The whole time it is given (ms). */
  totalMs: number;
  /** What is left of it now (ms). */
  leftMs: number;
  /** False while time stands still (the pointer over it, the window out of sight). */
  running: boolean;
}
