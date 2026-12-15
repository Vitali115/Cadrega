import { actor, localOnly } from "./computer";
import type { CoreChannel } from "../../packages/shared/src/desktop-link";
import { safeStorage } from "electron";
import { checkAppPage } from "./app-check";
import { prepareAppPage, revokeAppPeers } from "./app-frames";
import { openSignIn, openableSignInUrl } from "./powers";
import { secretStorageAvailable } from "./secret-storage";
import { helperWork } from "./helper-quiescence";

/** The Wallet's two needs the core cannot meet alone: the OS secret store and the default browser. */
export function connectWalletProcess(core: CoreChannel) {
  core.on("message", (message: any) => {
    if (message?.type !== "wallet.request") return;
    const reply = (result?: unknown, error?: unknown) => {
      if (core.connected)
        core.send({ type: "wallet.reply", id: message.id, result, error: error ? String(error) : undefined }, () => {});
    };
    // Counted until answered (an app check's hidden window included): no retirement under it (helper-quiescence.ts).
    void helperWork.track("wallet request", (async () => {
      // This Mac's secret store and browser serve only this Mac's own core (computer.ts): a
      // Computer's core never reaches here (its link is the Connect client's, which drops all).
      localOnly("Il wallet di questo Mac", actor());
      switch (message.operation) {
        case "available":
          return secretStorageAvailable();
        case "seal":
          if (!secretStorageAvailable()) throw new Error("OS secret storage is unavailable");
          return safeStorage.encryptString(String(message.value)).toString("base64");
        case "unseal":
          if (!secretStorageAvailable()) throw new Error("OS secret storage is unavailable");
          return safeStorage.decryptString(Buffer.from(String(message.value), "base64"));
        case "open":
          return openSignIn(actor(), openableSignInUrl(message.value));
        case "check":
          return checkAppPage(JSON.parse(String(message.value)));
        case "view":
          return prepareAppPage(JSON.parse(String(message.value)));
        case "revoke":
          return revokeAppPeers(String(message.value));
        default:
          throw new Error("Unknown wallet request");
      }
    })()).then(
      (result) => reply(result),
      (error) => reply(undefined, error),
    );
  });
}
