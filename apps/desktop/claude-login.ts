import { actor } from "./computer";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { openSignIn } from "./powers";
import { claudeLoginUrl } from "@cadrega/contracts";

export function installClaudeLogin(trusted: (event: IpcMainInvokeEvent) => boolean) {
  ipcMain.handle("claude.openLogin", async (event, value: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted Claude login sender");
    await openSignIn(actor(), claudeLoginUrl(value));
  });
}
