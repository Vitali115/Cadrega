import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  handle: vi.fn(),
  openExternal: vi.fn(async () => {}),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: mock.handle },
  shell: { openExternal: mock.openExternal },
}));
import { installCodexLogin } from "./codex-login";
afterEach(() => vi.clearAllMocks());
it("opens a Codex login through the desktop bridge and propagates browser failures", async () => {
  installCodexLogin(() => true);
  expect(mock.handle.mock.calls[0]![0]).toBe("codex.openLogin");
  const open = mock.handle.mock.calls[0]![1];
  const url = "https://auth.openai.com/oauth/authorize?state=fixture";
  await open({}, url);
  expect(mock.openExternal).toHaveBeenCalledExactlyOnceWith(url);
  mock.openExternal.mockRejectedValueOnce(new Error("No browser"));
  await expect(open({}, url)).rejects.toThrow("No browser");
});
it("rejects untrusted callers, external domains and non-HTTPS schemes before opening anything", async () => {
  installCodexLogin(() => false);
  await expect(
    mock.handle.mock.calls[0]![1]({}, "https://auth.openai.com/authorize"),
  ).rejects.toThrow("Untrusted");
  installCodexLogin(() => true);
  const open = mock.handle.mock.calls[1]![1];
  for (const url of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "http://auth.openai.com/authorize",
    "https://auth.openai.com.evil.test/",
    "https://auth.openai.com@evil.test/",
    "https://user@auth.openai.com/",
    "https://auth.openai.com:444/",
    "https://example.test/",
  ])
    await expect(open({}, url)).rejects.toThrow();
  expect(mock.openExternal).not.toHaveBeenCalled();
});
