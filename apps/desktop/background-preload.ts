// A frame of a Cadrega Collaudo started in the background (background-pages.ts, docs/collaudo.md):
// what a page could do by itself that shows something of the system is a no-op there. alert(),
// confirm() and prompt() answer as dismissed, print() prints nothing, Picture-in-Picture and full
// screen are refused. Asked once per document: a page loaded once the person has the Collaudo is
// left as it is.
import { contextBridge, ipcRenderer } from "electron";

function quiet() {
  const refuse = (what: string) => () => Promise.reject(new DOMException(`${what} is not shown in the background`, "NotAllowedError"));
  const set = (target: object | undefined, name: string, value: unknown) => {
    if (!target) return;
    try {
      Object.defineProperty(target, name, { value, writable: true, configurable: true });
    } catch {
      /* a property the page already locked */
    }
  };
  set(window, "alert", () => undefined);
  set(window, "confirm", () => false);
  set(window, "prompt", () => null);
  set(window, "print", () => undefined);
  set(globalThis.HTMLVideoElement?.prototype, "requestPictureInPicture", refuse("Picture-in-Picture"));
  set(globalThis.Element?.prototype, "requestFullscreen", refuse("Full screen"));
  set(globalThis.Element?.prototype, "webkitRequestFullscreen", refuse("Full screen"));
  const documentPip = (window as unknown as { documentPictureInPicture?: object }).documentPictureInPicture;
  set(documentPip, "requestWindow", refuse("Picture-in-Picture"));
}

try {
  if (ipcRenderer.sendSync("background.quiet") === true) {
    if (process.contextIsolated) contextBridge.executeInMainWorld({ func: quiet });
    else quiet();
  }
} catch {
  /* not a Collaudo in the background, or its helper is gone: nothing to do */
}
