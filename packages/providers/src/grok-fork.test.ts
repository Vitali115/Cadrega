import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  rpc: null as any,
  changed: false,
  wrongIdentity: false,
  wrongCwd: false,
}));
vi.mock("./json-rpc", () => ({
  JsonRpcProcess: class {
    requests: { method: string; params: any }[] = [];
    dispose = vi.fn(async () => {});
    constructor() {
      mock.rpc = this;
    }
    async request(method: string, params: any) {
      this.requests.push({ method, params });
      if (method === "initialize")
        return { authMethods: [{ id: "cached_token" }] };
      if (method === "_x.ai/session/updates")
        return {
          updates: (params.sessionId === "source" ? [0, 1, 2] : [0, 1]).map(
            (i) => ({
              params: {
                update: {
                  sessionUpdate: "user_message_chunk",
                  content: {
                    type: "text",
                    text:
                      mock.changed && params.sessionId !== "source"
                        ? "changed"
                        : `prompt ${i}`,
                  },
                  _meta: { promptIndex: i },
                },
              },
            }),
          ),
          hasMore: false,
        };
      if (method === "_x.ai/session/fork")
        return {
          result: {
            newSessionId: mock.wrongIdentity ? "source" : "child",
            parentSessionId: "source",
            newCwd: mock.wrongCwd ? "/wrong" : params.newCwd,
          },
        };
      return {};
    }
  },
}));
import { forkGrok } from "./grok-fork";
const seed = {
  provider: "grok" as const,
  sourceSessionId: "source",
  sourceWorkspace: "/tmp/source",
  checkpoint: { kind: "grok-prompt" as const, id: "1" },
};
beforeEach(() => {
  mock.changed = false;
  mock.wrongIdentity = false;
  mock.wrongCwd = false;
});
it("forks the selected inclusive native prefix into the target workspace and verifies its contents", async () => {
  await expect(forkGrok(seed, "/tmp/destination")).resolves.toBe("child");
  expect(mock.rpc.requests).toContainEqual({
    method: "_x.ai/session/fork",
    params: {
      sourceSessionId: "source",
      sourceCwd: "/tmp/source",
      newCwd: "/tmp/destination",
      targetPromptIndex: 1,
      sessionKind: "worktree",
      sourceWorkspaceDir: "/tmp/source",
    },
  });
  expect(mock.rpc.dispose).toHaveBeenCalled();
});
it("rejects a fork that silently changes the original transcript", async () => {
  mock.changed = true;
  await expect(forkGrok(seed, "/tmp/destination")).rejects.toThrow(
    "exactly the selected transcript prefix",
  );
});
it.each(["wrongIdentity", "wrongCwd"] as const)(
  "rejects unconfirmed destination: %s",
  async (flag) => {
    mock[flag] = true;
    await expect(forkGrok(seed, "/tmp/destination")).rejects.toThrow(
      "independent fork",
    );
  },
);
it("does not invoke fork when the checkpoint is absent or malformed", async () => {
  await expect(
    forkGrok({ ...seed, checkpoint: { kind: "grok-prompt", id: "9" } }, "/tmp"),
  ).rejects.toThrow("no longer exists");
  expect(
    mock.rpc.requests.some((r: any) => r.method === "_x.ai/session/fork"),
  ).toBe(false);
  await expect(
    forkGrok(
      { ...seed, checkpoint: { kind: "grok-prompt", id: "NaN" } },
      "/tmp",
    ),
  ).rejects.toThrow("index");
});
