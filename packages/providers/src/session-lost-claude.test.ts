import { beforeEach, expect, it, vi } from "vitest";
import type { Event, Session } from "@cadrega/contracts";
import type { ProviderContext } from "./types";

// Claude no longer has the session a turn resumes (types.ts `sessionLost`, claude.ts
// `claudeSessionLost`). The SDK below answers as the pinned 0.3.321 did on 13 Dec 2026 to
// `resume` of an id its config dir does not have: one error `result` before any other frame, then
// the query throws.
const mock = vi.hoisted(() => ({
  /** Each query the adapter opens: its options and the first message it sent. */
  queries: [] as { options: any; first?: any }[],
  /** What a query answers, by whether it resumes. */
  answer: undefined as undefined | ((options: any, index: number) => AsyncGenerator<any>),
  close: (() => {}) as () => void,
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options, prompt }: any) => {
    const entry: { options: any; first?: any } = { options };
    const index = mock.queries.push(entry) - 1;
    return Object.assign(
      (async function* () {
        const input = prompt[Symbol.asyncIterator]();
        entry.first = (await input.next()).value;
        yield* mock.answer!(options, index);
      })(),
      {
        close: () => mock.close(),
        getContextUsage: async () => ({}),
        interrupt: async () => {},
        setPermissionMode: async () => {},
      },
    );
  },
}));
import { claude } from "./claude";
import { ProviderFailure } from "./failure";

const OLD_BRIDGE = "[Cadrega session bridge: 2 turns you missed]\nOLD BRIDGE BODY\n\n";
const NEW_BRIDGE = "[Cadrega session bridge: this is a new session]\nNEW BRIDGE BODY\n\n";
const WORDS = "continua da dove eravamo";
const GONE = "11111111-2222-4333-8444-555555555555";
const notFound = (session = GONE) => ({
  type: "result",
  subtype: "error_during_execution",
  duration_ms: 0,
  is_error: true,
  num_turns: 0,
  session_id: session,
  errors: [`No conversation found with session ID: ${session}`],
});
const failed = (message: string) => ({
  type: "result",
  subtype: "error_during_execution",
  is_error: true,
  num_turns: 0,
  session_id: GONE,
  errors: [message],
});
/** A session that answers: init, a word, success. */
async function* answers(session: string) {
  yield { type: "system", subtype: "init", session_id: session, model: "claude-test", permissionMode: "default" };
  yield {
    type: "assistant",
    parent_tool_use_id: null,
    session_id: session,
    message: { id: "m1", role: "assistant", model: "claude-test", content: [{ type: "text", text: "Ripreso." }] },
  };
  yield { type: "result", subtype: "success", is_error: false, num_turns: 1, session_id: session, result: "Ripreso." };
}
/** The CLI's refusal, as the SDK reads it: the frame, then the query's own error. */
async function* refuses(frame: object, message: string) {
  yield frame;
  throw new Error(`Claude Code returned an error result: ${message}`);
}
function context(extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const c: ProviderContext = {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "claude",
    cwd: "/tmp",
    model: "",
    text: OLD_BRIDGE + WORDS,
    bridgePrefix: OLD_BRIDGE,
    instruction: "INSTRUCTION OF THE RESUMED SESSION",
    session: { nativeId: GONE, provider: "claude", conversationId: "c" } as Session,
    signal: new AbortController().signal,
    env: {},
    emit: (event) => events.push(event),
    approve: async () => ({ allow: false }),
    ...extra,
  };
  return { c, events };
}
const sessions = (events: Event[]) => events.filter((e) => e.type === "session").map((e) => (e as { nativeId: string }).nativeId);
const sent = (index: number) => {
  const first = mock.queries[index]!.first;
  return typeof first.message.content === "string" ? first.message.content : JSON.stringify(first.message.content);
};
beforeEach(() => {
  mock.queries = [];
  mock.answer = undefined;
});

it("not_found: asks once, opens a fresh process without resume, with the new instruction and bridge, and completes the turn", async () => {
  mock.answer = (options) =>
    options.resume ? refuses(notFound(), `No conversation found with session ID: ${GONE}`) : answers("fresh-session");
  const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
  const { c, events } = context({ sessionLost });
  await claude(c);
  expect(sessionLost).toHaveBeenCalledTimes(1);
  expect(sessionLost).toHaveBeenCalledWith({
    reason: "not_found",
    method: "sdk.resume",
    said: `No conversation found with session ID: ${GONE}`,
  });
  expect(mock.queries).toHaveLength(2);
  expect(mock.queries[0]!.options.resume).toBe(GONE);
  expect(mock.queries[1]!.options.resume).toBeUndefined();
  expect(mock.queries[1]!.options.systemPrompt.append).toBe("INSTRUCTION OF A FRESH SESSION");
  expect(sent(1)).toBe(NEW_BRIDGE + WORDS);
  // The lost try said nothing on the chat: no notice, no failure, no session of its own.
  expect(sessions(events)).toEqual(["fresh-session"]);
  expect(events.some((e) => e.type === "item.start" && e.item.kind === "notice")).toBe(false);
  expect(events.some((e) => e.type === "item.part" && JSON.stringify(e).includes("No conversation found"))).toBe(false);
});

it("not_found told only by the process's exit (an older CLI on stderr): the same fresh start", async () => {
  mock.answer = (options) =>
    options.resume
      ? (async function* () {
          throw new Error(`Claude Code process exited with code 1. stderr: No conversation found with session ID: ${GONE}`);
        })()
      : answers("fresh-session");
  const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
  const { c, events } = context({ sessionLost });
  await claude(c);
  expect(sessionLost).toHaveBeenCalledTimes(1);
  expect(sent(1)).toBe(NEW_BRIDGE + WORDS);
  expect(sessions(events)).toEqual(["fresh-session"]);
});

for (const [kind, message] of [
  ["auth", "Invalid API key · Please run /login"],
  ["network", "API Error: Connection error."],
  ["rate limit", "API Error: 429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\"}}"],
  ["server", "API Error: 500 {\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Internal server error\"}}"],
] as const)
  it(`${kind}: never asks, and the turn fails as it always has`, async () => {
    mock.answer = () => refuses(failed(message), message);
    const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
    const { c } = context({ sessionLost });
    await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
    expect(sessionLost).not.toHaveBeenCalled();
    expect(mock.queries).toHaveLength(1);
  });

it("not_found twice (the fresh process says it as well): one question, no loop, the turn fails", async () => {
  mock.answer = () => refuses(notFound(), `No conversation found with session ID: ${GONE}`);
  const sessionLost = vi.fn(() => ({ instruction: "INSTRUCTION OF A FRESH SESSION", textPrefix: NEW_BRIDGE }));
  const { c } = context({ sessionLost });
  await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
  expect(sessionLost).toHaveBeenCalledTimes(1);
  expect(mock.queries).toHaveLength(2);
});

it("not_found with the core saying no: the turn fails as it always has, on the one process", async () => {
  mock.answer = () => refuses(notFound(), `No conversation found with session ID: ${GONE}`);
  const sessionLost = vi.fn(() => undefined);
  const { c } = context({ sessionLost });
  await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
  expect(sessionLost).toHaveBeenCalledTimes(1);
  expect(mock.queries).toHaveLength(1);
});

it("never once the model has spoken in the turn", async () => {
  mock.answer = () =>
    (async function* () {
      yield { type: "system", subtype: "init", session_id: GONE, model: "claude-test", permissionMode: "default" };
      yield {
        type: "assistant",
        parent_tool_use_id: null,
        session_id: GONE,
        message: { id: "m1", role: "assistant", model: "claude-test", content: [{ type: "text", text: "Sto lavorando" }] },
      };
      yield notFound();
    })();
  const sessionLost = vi.fn(() => ({ instruction: "NEVER", textPrefix: NEW_BRIDGE }));
  const { c } = context({ sessionLost });
  await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
  expect(sessionLost).not.toHaveBeenCalled();
  expect(mock.queries).toHaveLength(1);
});

it("a fresh chat (nothing to resume) never asks", async () => {
  mock.answer = () => refuses(notFound("other"), "No conversation found with session ID: other");
  const sessionLost = vi.fn(() => ({ instruction: "NEVER" }));
  const { c } = context({ sessionLost, session: null });
  await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
  expect(sessionLost).not.toHaveBeenCalled();
});

it("without sessionLost (the core of today), a lost session fails the turn as before", async () => {
  mock.answer = () => refuses(notFound(), `No conversation found with session ID: ${GONE}`);
  const sessionUnreadable = vi.fn(() => ({ instruction: "NEVER" }));
  const { c } = context({ sessionUnreadable });
  await expect(claude(c)).rejects.toBeInstanceOf(ProviderFailure);
  expect(sessionUnreadable).not.toHaveBeenCalled();
  expect(mock.queries).toHaveLength(1);
});
