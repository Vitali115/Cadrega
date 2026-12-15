import { ipcRenderer } from "electron";

if (process.isMainFrame) {
  /**
   * Between an app's page and the host in the window. The page stays in its sandboxed frame, with its
   * parent to post to as MCP Apps says, and the contents around it hold nothing else: no script of
   * their own, only this.
   */
  const frame = () => document.querySelector("iframe")?.contentWindow;
  addEventListener("message", (event) => {
    if (event.source === frame()) ipcRenderer.sendToHost("app-page", event.data);
  });
  ipcRenderer.on("app-page", (_event, message) => frame()?.postMessage(message, "*"));
}
