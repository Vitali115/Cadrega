/**
 * The light handoff a started chat may end its answer with (02-orchestra-scale-and-multidevice.md §6.3).
 *
 * Off by default, and then it adds nothing. With "prefer" or "required" the chat is asked for one
 * fenced block `cadrega-handoff` of JSON at the end of its answer; the last such block is read,
 * deterministically: at most 4,096 bytes, a strict schema, its words masked before they travel.
 * No guessing from prose, no command run, no test taken as passed because it is listed.
 *
 * In "prefer" an invalid block is a short diagnostic beside the answer as usual. In "required" a
 * plan moves on only with a real success (not provisional), a valid block, status done and no
 * blocker: otherwise `handoff_invalid` or `handoff_blocked`, apart from the provider's failure,
 * which always prevails. Parse before any cut: the block is at the end, a cut keeps the tail.
 */
import { z } from "zod";
import { scrubSecrets } from "../../shared/src/secrets";

export type HandoffMode = "off" | "prefer" | "required";
export type HandoffStatus = "done" | "partial" | "blocked" | "failed";
export interface Handoff {
  v: 1;
  status: HandoffStatus;
  summary: string;
  commits?: string[];
  tests?: string[];
  blockers?: string[];
}
/** Most bytes of the block's JSON; most characters of its summary, of a test or a blocker; most of each. */
export const HANDOFF_LIMITS = {
  bytes: 4_096,
  summary: 320,
  line: 160,
  commits: 6,
  tests: 6,
  blockers: 4,
  /** A handoff's synthesis as kept beside a result. */
  synthesis: 768,
} as const;
export const HANDOFF_FENCE = "cadrega-handoff";

const line = z.string().trim().min(1).max(HANDOFF_LIMITS.line);
export const handoffSchema = z
  .object({
    v: z.literal(1),
    status: z.enum(["done", "partial", "blocked", "failed"]),
    summary: z.string().trim().min(1).max(HANDOFF_LIMITS.summary),
    commits: z
      .array(z.string().regex(/^[0-9a-f]{7,64}$/i, "a commit is 7 to 64 hexadecimal characters"))
      .max(HANDOFF_LIMITS.commits)
      .optional(),
    tests: z.array(line).max(HANDOFF_LIMITS.tests).optional(),
    blockers: z.array(line).max(HANDOFF_LIMITS.blockers).optional(),
  })
  .strict();

export type HandoffProblem = "missing" | "unclosed" | "too_large" | "invalid_json" | "invalid_schema";
export type HandoffParse =
  | {
      ok: true;
      handoff: Handoff;
      /** Other blocks before it, or words after it: read anyway, said. */
      warnings: Array<"several_blocks" | "not_last">;
      /** UTF-16 range of the block, fences included, in the text read. */
      at: { start: number; end: number };
    }
  | { ok: false; problem: HandoffProblem; detail: string };

/** A fence line: three or more backticks or tildes, then its info word. */
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;

/**
 * The last `cadrega-handoff` block of an answer, parsed. Fences as CommonMark reads them: a block
 * closes on a line of the same character at least as long, nothing else on it.
 */
export function parseHandoff(text: string): HandoffParse {
  const lines = text.split("\n");
  const blocks: Array<{ start: number; end: number; body: string; closed: boolean }> = [];
  let offset = 0;
  let open: { fence: string; start: number; handoff: boolean; body: string[] } | undefined;
  for (const raw of lines) {
    const lineText = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const lineEnd = offset + raw.length;
    if (!open) {
      const m = FENCE.exec(lineText);
      if (m) open = { fence: m[1]!, start: offset, handoff: m[2] === HANDOFF_FENCE, body: [] };
    } else {
      const closing = new RegExp(`^ {0,3}${open.fence[0] === "`" ? "`" : "~"}{${open.fence.length},}[ \\t]*$`).test(lineText);
      if (closing) {
        if (open.handoff) blocks.push({ start: open.start, end: lineEnd, body: open.body.join("\n"), closed: true });
        open = undefined;
      } else open.body.push(lineText);
    }
    offset = lineEnd + 1;
  }
  if (open?.handoff) blocks.push({ start: open.start, end: text.length, body: open.body.join("\n"), closed: false });
  const last = blocks.at(-1);
  if (!last) return { ok: false, problem: "missing", detail: `No \`\`\`${HANDOFF_FENCE} block.` };
  if (!last.closed) return { ok: false, problem: "unclosed", detail: `The last \`\`\`${HANDOFF_FENCE} block is not closed.` };
  const bytes = Buffer.byteLength(last.body, "utf8");
  if (bytes > HANDOFF_LIMITS.bytes)
    return { ok: false, problem: "too_large", detail: `The handoff block has ${bytes} bytes, more than ${HANDOFF_LIMITS.bytes}.` };
  let value: unknown;
  try {
    value = JSON.parse(last.body);
  } catch {
    return { ok: false, problem: "invalid_json", detail: "The handoff block is not one JSON object." };
  }
  const parsed = handoffSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? issue.path.map(String).join(".") : "the object";
    return {
      ok: false,
      problem: "invalid_schema",
      detail: `The handoff block does not match its schema at ${where}: ${issue?.message ?? "invalid"}.`.slice(0, 240),
    };
  }
  const h = parsed.data;
  const handoff: Handoff = {
    v: 1,
    status: h.status,
    summary: scrubSecrets(h.summary),
    ...(h.commits?.length ? { commits: h.commits.map((c) => c.toLowerCase()) } : {}),
    ...(h.tests?.length ? { tests: h.tests.map(scrubSecrets) } : {}),
    ...(h.blockers?.length ? { blockers: h.blockers.map(scrubSecrets) } : {}),
  };
  const warnings: Array<"several_blocks" | "not_last"> = [];
  if (blocks.length > 1) warnings.push("several_blocks");
  if (text.slice(last.end).trim()) warnings.push("not_last");
  return { ok: true, handoff, warnings, at: { start: last.start, end: last.end } };
}

/** What a turn's end makes of a plan's task. */
export type HandoffOutcome = "ok" | "failed" | "handoff_invalid" | "handoff_blocked";
export interface HandoffVerdict {
  outcome: HandoffOutcome;
  /** Whether the plan moves on from this task (its dependants may start). */
  advance: boolean;
  /** The handoff, valid, as it travels (masked). */
  handoff?: Handoff;
  /** A few words beside the answer when the block was asked for and is not right. */
  diagnostic?: string;
}
/**
 * How a task ended, with its handoff as the mode asks. A provider's failure always prevails; a
 * provisional success (`provisional`: a turn cut, a resumed report not yet whole) never satisfies
 * "required".
 */
export function handoffVerdict(input: {
  mode: HandoffMode | undefined;
  /** The provider's end of the turn. */
  status: "completed" | "failed" | "interrupted" | "stopped" | (string & {});
  provisional?: boolean;
  /** The answer, whole, before any cut. */
  text: string;
}): HandoffVerdict {
  const mode = input.mode ?? "off";
  const succeeded = input.status === "completed";
  if (mode === "off") return { outcome: succeeded ? "ok" : "failed", advance: succeeded };
  const parsed = parseHandoff(input.text);
  if (!succeeded)
    return {
      outcome: "failed",
      advance: false,
      ...(parsed.ok ? { handoff: parsed.handoff } : {}),
    };
  if (mode === "prefer")
    return parsed.ok
      ? { outcome: "ok", advance: true, handoff: parsed.handoff }
      : { outcome: "ok", advance: true, diagnostic: diagnosticOf(parsed) };
  // required
  if (!parsed.ok) return { outcome: "handoff_invalid", advance: false, diagnostic: diagnosticOf(parsed) };
  if (input.provisional)
    return {
      outcome: "handoff_invalid",
      advance: false,
      handoff: parsed.handoff,
      diagnostic: "[handoff: the turn's result is provisional; the plan waits for a whole one.]",
    };
  if (parsed.handoff.status !== "done" || parsed.handoff.blockers?.length)
    return {
      outcome: "handoff_blocked",
      advance: false,
      handoff: parsed.handoff,
      diagnostic: `[handoff: ${parsed.handoff.status}${parsed.handoff.blockers?.length ? `, ${parsed.handoff.blockers.length} blocker${parsed.handoff.blockers.length === 1 ? "" : "s"}` : ""}; the plan does not move on from this task.]`,
    };
  return { outcome: "ok", advance: true, handoff: parsed.handoff };
}
const diagnosticOf = (parsed: Extract<HandoffParse, { ok: false }>) => `[handoff ${parsed.problem}: ${parsed.detail}]`;

/**
 * The instruction a started chat is given for its handoff: nothing when off; compact, once, with
 * prefer or required. Its length is reserved where the prompt's room is counted.
 */
export function handoffInstruction(mode: HandoffMode | undefined): string {
  if (!mode || mode === "off") return "";
  const shape = `{"v":1,"status":"done|partial|blocked|failed","summary":"…","commits":["<hex>"],"tests":["…"],"blockers":["…"]}`;
  const head = `End your answer with one fenced block \`\`\`${HANDOFF_FENCE} holding only JSON: ${shape}. summary 1–${HANDOFF_LIMITS.summary} characters; up to ${HANDOFF_LIMITS.commits} commits, ${HANDOFF_LIMITS.tests} tests and ${HANDOFF_LIMITS.blockers} blockers of ${HANDOFF_LIMITS.line} characters; ${HANDOFF_LIMITS.bytes} bytes at most. List only what you did and ran; no secrets.`;
  return mode === "required"
    ? `${head} The plan moves on from your task only with a valid block whose status is done and with no blockers.`
    : `${head} Write your answer as usual above it.`;
}

/**
 * The handoff in a few words for a reader, at most 768 units: its status, its first risk first
 * (a blocker), then the summary, commits and tests. Never the JSON again: the answer shows it.
 */
export function handoffSynthesis(handoff: Handoff, max: number = HANDOFF_LIMITS.synthesis): string {
  const parts = [
    `handoff ${handoff.status}`,
    ...(handoff.blockers?.length ? [`blocker: ${handoff.blockers[0]}`] : []),
    handoff.summary,
    ...(handoff.blockers && handoff.blockers.length > 1 ? [`more blockers: ${handoff.blockers.slice(1).join("; ")}`] : []),
    ...(handoff.commits?.length ? [`commits: ${handoff.commits.map((c) => c.slice(0, 12)).join(", ")}`] : []),
    ...(handoff.tests?.length ? [`tests (as stated, not run by Cadrega): ${handoff.tests.join("; ")}`] : []),
  ];
  const text = scrubSecrets(parts.join(" · ").replace(/\s+/g, " ").trim());
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}
