import { expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  handle: vi.fn(),
  openExternal: vi.fn(async () => {}),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: mock.handle },
  shell: { openExternal: mock.openExternal },
}));
import { installAntigravityLogin } from "./antigravity-login";
it("opens the native login only from a trusted app frame", async () => {
  installAntigravityLogin((event) => event.sender.id === 7);
  const callback = mock.handle.mock.calls.at(-1)![1];
  // The page agy acp 1.5 asks, with its localhost /auth/callback listener.
  const url =
    "https://accounts.google.com/o/oauth2/auth?response_type=code&state=nonce&code_challenge_method=S256&redirect_uri=http%3A%2F%2Flocalhost%3A60954%2Fauth%2Fcallback";
  await callback({ sender: { id: 7 } }, url);
  expect(mock.openExternal).toHaveBeenCalledExactlyOnceWith(url);
  await expect(callback({ sender: { id: 8 } }, url)).rejects.toThrow(
    "Untrusted",
  );
  await expect(
    callback({ sender: { id: 7 } }, "https://evil.invalid"),
  ).rejects.toThrow();
  expect(mock.openExternal).toHaveBeenCalledTimes(1);
});
