import { contextBridge, ipcRenderer } from "electron";
import { observeComposerInput } from "./check-pano-input";

function lockSystemHandoffs() {
  const refuse = (window as unknown as { __cadregaRefusePrint: () => void }).__cadregaRefusePrint;
  if (typeof refuse !== "function") throw new Error("print refusal bridge unavailable");
  Object.defineProperty(window, "print", { value: refuse, writable: false, configurable: false });
  if (Object.hasOwn(Window.prototype, "print")) {
    Object.defineProperty(Window.prototype, "print", { value: refuse, writable: false, configurable: false });
  }
  const refuseNetwork = (window as unknown as { __cadregaRefusePeerNetwork: () => void }).__cadregaRefusePeerNetwork;
  if (typeof refuseNetwork !== "function") throw new Error("peer network refusal bridge unavailable");
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) {
    if (name in window) Object.defineProperty(window, name, {
      value: function () { refuseNetwork(); }, writable: false, configurable: false,
    });
  }
}

try {
  const refuse = () => ipcRenderer.send("check-shield.print");
  const refuseNetwork = function () { ipcRenderer.send("check-shield.peer-network"); };
  if (process.contextIsolated) {
    // Sandbox preloads run before site scripts. Expose only an exit request to the page.
    contextBridge.exposeInMainWorld("__cadregaRefusePrint", refuse);
    contextBridge.exposeInMainWorld("__cadregaRefusePeerNetwork", refuseNetwork);
    contextBridge.executeInMainWorld({ func: lockSystemHandoffs });
  } else {
    // The standalone reference renderers can deliberately run in the main world.
    Object.defineProperty(window, "__cadregaRefusePrint", { value: refuse });
    Object.defineProperty(window, "__cadregaRefusePeerNetwork", { value: refuseNetwork });
    lockSystemHandoffs();
  }
  if (process.isMainFrame) ipcRenderer.send("check-shield.preload-ready");
  if (process.isMainFrame && process.argv.includes("--cadrega-check-p3-composer")) {
    observeComposerInput(document, sample => ipcRenderer.send("check-shield.p3-input", sample));
    // The recovery scenes: the dispatcher's steps, one line each (shell-host.ts checks its words).
    const step = (line: string) => ipcRenderer.send("check-shield.c3-step", String(line).slice(0, 160));
    if (process.contextIsolated) contextBridge.exposeInMainWorld("__cadregaC3Step", step);
    else Object.defineProperty(window, "__cadregaC3Step", { value: step });
  }
} catch {
  ipcRenderer.send("check-shield.preload-failed");
}
