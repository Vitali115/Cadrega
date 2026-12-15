import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ handle: vi.fn(), openExternal: vi.fn(async () => {}) }));
vi.mock("electron", () => ({ ipcMain: { handle: mock.handle }, shell: { openExternal: mock.openExternal } }));
import { installClaudeLogin } from "./claude-login";
afterEach(() => vi.clearAllMocks());

it("opens native Claude login pages only for a trusted renderer", async () => {
  installClaudeLogin(() => true);
  expect(mock.handle.mock.calls[0]![0]).toBe("claude.openLogin");
  const open = mock.handle.mock.calls[0]![1];
  for (const host of ["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"])
    await open({}, `https://${host}/oauth/authorize?state=fixture`);
  expect(mock.openExternal).toHaveBeenCalledTimes(4);
  mock.openExternal.mockRejectedValueOnce(new Error("No browser"));
  await expect(open({}, "https://claude.ai/oauth/authorize")).rejects.toThrow("No browser");
  mock.openExternal.mockClear();
  for (const url of ["https://claude.ai.evil.test/", "https://claude.ai@evil.test/", "https://user@claude.ai/", "https://claude.ai:444/", "http://claude.ai/", "javascript:alert(1)", "file:///etc/passwd"])
    await expect(open({}, url)).rejects.toThrow();
  installClaudeLogin(() => false);
  await expect(mock.handle.mock.calls[1]![1]({}, "https://claude.ai/oauth/authorize")).rejects.toThrow("Untrusted");
  expect(mock.openExternal).not.toHaveBeenCalled();
});
