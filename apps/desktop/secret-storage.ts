import { isShielded } from "./check-shield";
import { app, safeStorage } from "electron";

/** Cookies and passwords require the same OS secret store. */
export function secretStorageAvailable(
  platform: NodeJS.Platform = process.platform,
) {
  return (
    !isShielded() && safeStorage.isEncryptionAvailable() &&
    (platform !== "linux" ||
      safeStorage.getSelectedStorageBackend() !== "basic_text")
  );
}

/**
 * Which road the drafts of another Computer's chats (drafts-store.ts) are sealed by: the ONE
 * exception to `secretStorageAvailable` under the check shield (P5, the conductor's rule,
 * docs/shield-checks.md «Credential stores»), and nothing else (the Wallet, the browser's vault and
 * kept cookies keep `secretStorageAvailable`: false in a check).
 * - `mock`: whenever the helper has `--use-mock-keychain` (a check, where the shield demands it,
 *   check-shield.ts; the Collaudo's helper, which always has it): Electron's SYNCHRONOUS road, whose
 *   key is Chromium's fixed mock one, the road the shield already lets cookies take. Never the
 *   asynchronous encryptor, whose key provider reading the Keychain is not shown to keep to the mock
 *   switch (the shield's reviewer, on 16514a3e): no Keychain prompt can come. Obfuscated, not
 *   confidential: right for a check and a test installation;
 * - `none`: a shielded helper without that switch: never safeStorage;
 * - `keychain`: the person's app: the OS store, asynchronous, so no main-process wait on it.
 */
export type DraftsSealRoad = "none" | "mock" | "keychain";
export function draftsSealRoad(
  shielded = isShielded(),
  mockKeychain = app.commandLine.hasSwitch("use-mock-keychain"),
): DraftsSealRoad {
  if (mockKeychain) return "mock";
  return shielded ? "none" : "keychain";
}

/** Whether the drafts' store may seal now, by its road (`draftsSealRoad`). */
export function draftsSealAvailable(road: DraftsSealRoad = draftsSealRoad()): Promise<boolean> {
  if (road === "none") return Promise.resolve(false);
  if (road === "mock") return Promise.resolve(safeStorage.isEncryptionAvailable());
  return safeStorage.isAsyncEncryptionAvailable().catch(() => false);
}
