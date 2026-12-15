import { randomUUID } from "node:crypto";
import type { DesktopLink, WalletChannel } from "../../../shared/src/desktop-link";

/** The core persists only ciphertext. The shell or Electron owns the OS key. */
export interface WalletSealer {
  available(): Promise<boolean>;
  seal(text: string): Promise<string>;
  unseal(sealed: string): Promise<string>;
  /** Only the native shell upgrades previously opened Electron ciphertext. */
  resealLegacy?(text: string): Promise<string>;
}

/** A sealer for a core with no desktop around it: the Wallet then refuses to keep a secret. */
export const noSealer: WalletSealer = {
  available: async () => false,
  seal: async () => {
    throw new Error("This computer has no secure place for secrets.");
  },
  unseal: async () => {
    throw new Error("This computer has no secure place for secrets.");
  },
};

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };

/** The trusted desktop link, as the browser's: nothing here goes through the core's public API. */
function walletRequests(link: WalletChannel) {
  const pending = new Map<string, Pending>();
  link.onMessage((message: any) => {
    if (message?.type !== "wallet.reply") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.result);
  });
  link.onDown(() => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Desktop disconnected"));
    }
    pending.clear();
  });
  return <T>(operation: "available" | "seal" | "unseal" | "open" | "check" | "view" | "revoke", value?: string) =>
    new Promise<T>((resolve, reject) => {
      const id = randomUUID();
      // The first seal can wait on the person allowing the Keychain.
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("The secure store did not answer"));
      }, 120_000);
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      link.send({ type: "wallet.request", id, operation, value }).catch((error) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    });
}

/** Electron-forked cores keep their original store. Native shells supply an independent,
 * authenticated channel, including while their web helper is asleep. */
export function walletDesktopBridge(link: DesktopLink, channel?: WalletChannel) {
  const request = walletRequests(link);
  const native = channel && walletRequests(channel);
  const os = native ?? request;
  const sealer: WalletSealer = {
    ...(native ? { resealLegacy: (text: string) => native<string>("seal", text) } : {}),
    available: () => os<boolean>("available"),
    seal: (text) => os<string>("seal", text),
    unseal: async (sealed) => {
      if (sealed.startsWith("v2-native:")) {
        if (!native) throw new Error("This secret needs the native Wallet");
        return native<string>("unseal", sealed);
      }
      if (native && !(await native<boolean>("available"))) throw new Error("OS secret storage is unavailable");
      return request<string>("unseal", sealed);
    },
  };
  return {
    sealer,
    open: (url: string) => os<void>("open", url),
    /** An agent-made app's page in a hidden window (apps/desktop/app-check.ts). */
    checkPage: (input: { url: string; hosts: string[]; checks: unknown[] }) => request<{ errors: string[]; checks: { id: string; ok: boolean; detail?: string }[] }>("check", JSON.stringify(input)),
    /** The session an app's page opens in (apps/desktop/app-frames.ts). */
    prepareView: (input: { partition: string; core: string; hosts: string[]; peers: boolean }) => request<void>("view", JSON.stringify(input)),
    revokePeers: (partition: string) => request<void>("revoke", partition),
  };
}
