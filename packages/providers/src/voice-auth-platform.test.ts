// The dictation's sign-in readers off macOS: the Keychain is never asked (no /usr/bin/security is
// started), it reads as empty, and Claude's sign-in is read from its file as Claude Code keeps it
// on Windows and Linux.
import { afterEach, describe, expect, it, vi } from "vitest";

const own = vi.hoisted(() => vi.fn());
vi.mock("../../shared/src/processes", async (importOriginal) => ({ ...(await importOriginal<object>()), own }));

import { claudeDictationAuth, keychainReadable, loginReaders, type LoginReaders } from "./voice-auth";

const platform = process.platform;
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  own.mockReset();
});

describe("keychainReadable", () => {
  it("is macOS only, and never in a check's core", () => {
    expect(keychainReadable("darwin", {})).toBe(true);
    expect(keychainReadable("darwin", { CADREGA_CHECK_CORE: "1" })).toBe(false);
    expect(keychainReadable("win32", {})).toBe(false);
    expect(keychainReadable("linux", {})).toBe(false);
  });
});

describe("the Keychain reader on Windows", () => {
  it("resolves to nothing without starting anything", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await expect(loginReaders.keychain("Claude Code-credentials", "me")).resolves.toBeNull();
    await expect(loginReaders.keychain("Claude Code-credentials")).resolves.toBeNull();
    expect(own).not.toHaveBeenCalled();
  });

  it("lets Claude's sign-in come from its .credentials.json", async () => {
    const files: Record<string, string> = { "C:/Users/me/.claude-profile/.credentials.json": JSON.stringify({ claudeAiOauth: { accessToken: "from-file", expiresAt: 7 } }) };
    const asked: string[] = [];
    const readers: LoginReaders = {
      // What loginReaders.keychain answers off macOS.
      keychain: async () => null,
      file: async (path) => {
        asked.push(path.replaceAll("\\", "/"));
        return files[path.replaceAll("\\", "/")] ?? null;
      },
    };
    await expect(claudeDictationAuth("C:/Users/me/.claude-profile", {}, readers)).resolves.toEqual({ token: "from-file", expiresAt: 7 });
    expect(asked).toEqual(["C:/Users/me/.claude-profile/.credentials.json"]);
  });
});
