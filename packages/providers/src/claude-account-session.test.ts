import { afterEach, expect, it, vi } from "vitest";
import type { ProviderContext } from "./types";
const mock = vi.hoisted(() => ({
  accountInfo: vi.fn(),
  close: vi.fn(),
  consumed: vi.fn(),
  options: undefined as any,
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options, prompt }: any) => {
    mock.options = options;
    return Object.assign((async function* () {
      const input = await prompt[Symbol.asyncIterator]().next();
      mock.consumed(input.value);
      yield { type: "system", subtype: "init", session_id: "native-a" };
      yield { type: "result", subtype: "success" };
    })(), { accountInfo: mock.accountInfo, close: mock.close, getContextUsage: async () => ({}) });
  },
}));
import { claude } from "./claude";
import { claudeAccountIdentity } from "./claude-instance";
const context = (): ProviderContext => ({
  provider: "claude", conversationId: "c", runId: "r", turnId: "t",
  cwd: "/tmp", model: "", text: "go", instruction: "", session: null,
  signal: new AbortController().signal, env: {}, emit: () => {}, approve: async () => ({ allow: false }),
  claudeLaunch: { instanceId: "claude:a", key: "claude:a:3", home: "/tmp/claude-a", kind: "account", identity: claudeAccountIdentity({ email: "a@example.test" }) },
});
afterEach(() => vi.clearAllMocks());

it("waits for the selected account identity before releasing the first model prompt", async () => {
  let resolve!: (account: { email: string; apiProvider: "firstParty" }) => void;
  mock.accountInfo.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const run = claude(context());
  await vi.waitFor(() => expect(mock.accountInfo).toHaveBeenCalledOnce());
  expect(mock.consumed).not.toHaveBeenCalled();
  resolve({ email: "a@example.test", apiProvider: "firstParty" });
  await run;
  expect(mock.consumed).toHaveBeenCalledOnce();
  expect(mock.options.env.CLAUDE_CONFIG_DIR).toBe("/tmp/claude-a");
});

it("closes a mismatched account before sending any prompt", async () => {
  mock.accountInfo.mockResolvedValueOnce({ email: "other@example.test", apiProvider: "firstParty" });
  await expect(claude(context())).rejects.toThrow("non corrisponde");
  expect(mock.consumed).not.toHaveBeenCalled();
  expect(mock.close).toHaveBeenCalled();
});
