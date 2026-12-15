// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-claude.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ClaudeSession } from "./claude-session";

const sdk = vi.hoisted(() => ({ options: undefined as {onProcessSpawned(pid: number): void} | undefined, close: vi.fn(), hold: vi.fn(), report: vi.fn() }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({options}: {options: typeof sdk.options}) => {
    sdk.options = options;
    return Object.assign((async function* () {})(), {close: sdk.close});
  },
}));
vi.mock("../../terminal/src/held", () => ({
  ownerChat: () => "fixture",
  holdTree: sdk.hold,
}));
vi.mock("../../terminal/src/leftovers", () => ({reportLeftovers: sdk.report}));

const owner = "d".repeat(32) + ":dddddddd-dddd-dddd-dddd-dddddddddddd";
const newSession = () => ClaudeSession.open({
  cwd: "/unused",
  model: "",
  env: {CADREGA_PROCESS_OWNER: owner},
  permissionMode: "default",
  effort: "",
  steer: false,
  instruction: "",
} as never, "go");

beforeEach(() => {
  sdk.close.mockReset();
  sdk.hold.mockReset();
  sdk.report.mockReset().mockResolvedValue(0);
  vi.spyOn(process, "kill").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

it("closes the SDK without scanning, guessing a PID or signalling when SDK gives no PID", async () => {
  const session = await newSession();
  await session.close();
  expect(sdk.close).toHaveBeenCalledOnce();
  expect(sdk.hold).not.toHaveBeenCalled();
  expect(process.kill).not.toHaveBeenCalled();
});

it("awaits an in-progress close when close is called again", async () => {
  const session = await newSession();
  sdk.options!.onProcessSpawned(1450123);
  let scanned!: () => void;
  sdk.hold.mockReturnValue(new Promise<void>(resolve => { scanned = resolve; }));
  const first = session.close();
  const secondFinished = vi.fn();
  const second = session.close().then(secondFinished);
  try {
    await Promise.resolve();
    expect(sdk.close).not.toHaveBeenCalled();
    expect(secondFinished).not.toHaveBeenCalled();
  } finally {
    scanned();
    await Promise.all([first, second]);
  }
});

it("only reports a self-ended SDK session and never attempts held cleanup on its later close", async () => {
  const session = await newSession();
  sdk.options!.onProcessSpawned(1450123);
  await session.start();
  await session.close();
  expect(sdk.report).toHaveBeenCalledOnce();
  expect(sdk.hold).not.toHaveBeenCalled();
  expect(process.kill).not.toHaveBeenCalled();
});

