import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({
  app: { commandLine: { hasSwitch: vi.fn(() => false) } },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    getSelectedStorageBackend: vi.fn(() => "basic_text"),
    encryptString: vi.fn((text: string) => Buffer.from(`mock:${text}`)),
    decryptString: vi.fn((sealed: Buffer) => sealed.toString().slice(5)),
    encryptStringAsync: vi.fn(async (text: string) => Buffer.from(`async:${text}`)),
    decryptStringAsync: vi.fn(async (sealed: Buffer) => ({ shouldReEncrypt: false, result: sealed.toString().slice(6) })),
  },
}));
vi.mock("./check-shield", () => ({ isShielded: vi.fn(() => false) }));
import { safeStorage } from "electron";
import { isShielded } from "./check-shield";
import { draftsSealAvailable, draftsSealRoad, secretStorageAvailable } from "./secret-storage";
import { app } from "electron";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
it("never persists cookies or passwords with Linux basic_text encryption", () => {
  expect(secretStorageAvailable("linux")).toBe(false);
  vi.mocked(safeStorage.getSelectedStorageBackend).mockReturnValue(
    "gnome_libsecret",
  );
  expect(secretStorageAvailable("linux")).toBe(true);
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(false);
  expect(secretStorageAvailable("darwin")).toBe(false);
});

/**
 * The conductor's rule for P5 (docs/shield-checks.md, «Credential stores»), as the shield's reviewer
 * read it on 16514a3e: in a check only the drafts' store may use safeStorage, and only by the
 * SYNCHRONOUS road with the mock Keychain (never the asynchronous encryptor, whose key provider is not
 * shown to keep to `--use-mock-keychain`); a check without that switch never reaches safeStorage.
 */
it("seals the drafts by the mock road whenever --use-mock-keychain, never asynchronously there", async () => {
  expect(draftsSealRoad(true, false), "a check without the mock Keychain").toBe("none");
  expect(draftsSealRoad(true, true)).toBe("mock");
  expect(draftsSealRoad(false, true), "the Collaudo's helper").toBe("mock");
  expect(draftsSealRoad(false, false), "the person's app").toBe("keychain");
  for (const fn of [safeStorage.isAsyncEncryptionAvailable, safeStorage.isEncryptionAvailable]) vi.mocked(fn).mockClear();
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
  expect(await draftsSealAvailable("none")).toBe(false);
  expect(await draftsSealAvailable("mock")).toBe(true);
  expect(safeStorage.isAsyncEncryptionAvailable, "the asynchronous road in a check").not.toHaveBeenCalled();
  expect(await draftsSealAvailable("keychain")).toBe(true);
  vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockRejectedValueOnce(new Error("no keychain"));
  expect(await draftsSealAvailable("keychain")).toBe(false);
});

it("reads the shield and the switch by their own names, with no argument", () => {
  vi.mocked(isShielded).mockReturnValue(true);
  vi.mocked(app.commandLine.hasSwitch).mockImplementation((name: string) => name === "use-mock-keychain");
  expect(draftsSealRoad()).toBe("mock");
  expect(app.commandLine.hasSwitch).toHaveBeenCalledWith("use-mock-keychain");
  vi.mocked(app.commandLine.hasSwitch).mockReturnValue(false);
  expect(draftsSealRoad(), "a check without the switch").toBe("none");
  // Nothing else is widened: the Wallet, the vault and the cookies stay off in a check.
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
  expect(secretStorageAvailable("darwin")).toBe(false);
  vi.mocked(isShielded).mockReturnValue(false);
});

it("the drafts' store seals by the synchronous road under the mock switch, never the asynchronous one", async () => {
  const { electronSealer } = await import("./drafts-store");
  vi.mocked(isShielded).mockReturnValue(true);
  vi.mocked(app.commandLine.hasSwitch).mockImplementation((name: string) => name === "use-mock-keychain");
  for (const fn of [safeStorage.encryptString, safeStorage.decryptString, safeStorage.encryptStringAsync, safeStorage.decryptStringAsync, safeStorage.isAsyncEncryptionAvailable]) vi.mocked(fn).mockClear();
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true);
  expect(await electronSealer.available()).toBe(true);
  const sealed = await electronSealer.seal("bozza");
  expect(await electronSealer.open(sealed)).toBe("bozza");
  expect(safeStorage.encryptString).toHaveBeenCalled();
  for (const fn of [safeStorage.encryptStringAsync, safeStorage.decryptStringAsync, safeStorage.isAsyncEncryptionAvailable]) expect(fn).not.toHaveBeenCalled();
  vi.mocked(isShielded).mockReturnValue(false);
  vi.mocked(app.commandLine.hasSwitch).mockReturnValue(false);
});

it("with no road (a shielded helper without the switch) the drafts' sealer throws and never reaches safeStorage", async () => {
  const { electronSealer } = await import("./drafts-store");
  vi.mocked(isShielded).mockReturnValue(true);
  vi.mocked(app.commandLine.hasSwitch).mockReturnValue(false);
  const calls = [safeStorage.encryptString, safeStorage.decryptString, safeStorage.encryptStringAsync, safeStorage.decryptStringAsync];
  for (const fn of calls) vi.mocked(fn).mockClear();
  await expect(electronSealer.seal("bozza")).rejects.toThrow("no sealing here");
  await expect(electronSealer.open(Buffer.from("async:bozza"))).rejects.toThrow("no sealing here");
  for (const fn of calls) expect(fn).not.toHaveBeenCalled();
  vi.mocked(isShielded).mockReturnValue(false);
});

/** An inventory, so that the rule stays narrow in time (the shield's reviewer, on 16514a3e). */
it("keeps safeStorage to its files, the drafts' road to the drafts' store, and the store's calls behind its gate", () => {
  const dir = "apps/desktop";
  // Every source under apps/desktop, its subfolders too (the shield's reviewer, on 2c9541b6), by
  // the identifier itself: an alias (`{ safeStorage: s }`), `electron.safeStorage` or a bare
  // reference counts, not only a call written `safeStorage.`.
  const visited: string[] = [];
  const walk = (at: string): string[] =>
    readdirSync(join(dir, at), { withFileTypes: true }).flatMap((entry) => {
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : (visited.push(path), walk(path));
      return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
    });
  const sources = walk("");
  expect(visited, "the walk reaches the subfolders").toContain("native");
  const using = sources.filter((f) => /\bsafeStorage\b/.test(readFileSync(join(dir, f), "utf8")));
  expect(using.sort()).toEqual(["browser-session.ts", "browser-vault.ts", "drafts-store.ts", "secret-storage.ts", "wallet-process.ts"]);
  const roads = sources.filter((f) => f !== "secret-storage.ts" && /draftsSeal(Available|Road)/.test(readFileSync(join(dir, f), "utf8")));
  expect(roads).toEqual(["drafts-store.ts"]);
  // In the store, safeStorage only inside its sealer, which the store calls only once `available` said yes.
  const store = readFileSync(join(dir, "drafts-store.ts"), "utf8");
  const sealer = store.slice(store.indexOf("export const electronSealer"));
  expect(store.split("safeStorage.").length - 1).toBe(sealer.split("safeStorage.").length - 1);
  expect(store).toContain("if (!(await sealer.available())) {");
});
