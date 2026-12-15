import { actor } from "./computer";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { openSignIn } from "./powers";
import { antigravityLoginUrl } from "@cadrega/contracts";

export function installAntigravityLogin(
  trusted: (event: IpcMainInvokeEvent) => boolean,
) {
  ipcMain.handle("antigravity.openLogin", async (event, value: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted Antigravity login sender");
    await openSignIn(actor(), antigravityLoginUrl(value));
    return true;
  });
}
