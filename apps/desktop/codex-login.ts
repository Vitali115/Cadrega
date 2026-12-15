import { actor } from "./computer";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { openSignIn } from "./powers";
import { codexLoginUrl } from "@cadrega/contracts";

/** External login stays explicit; arbitrary windows and navigation stay blocked. */
export function installCodexLogin(
  trusted: (event: IpcMainInvokeEvent) => boolean,
) {
  ipcMain.handle("codex.openLogin", async (event, value: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted Codex login sender");
    await openSignIn(actor(), codexLoginUrl(value));
  });
}
