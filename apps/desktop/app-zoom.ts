import { ipcMain, Menu, webContents, type MenuItemConstructorOptions, type WebContents } from "electron";
import { zoomPercent, type ZoomCommand } from "../renderer/src/appZoom";
import { watchViewerZoom, zoomViewer } from "./media-files";

/** Only the standalone app window installs this. GPUI owns both the menu and the zoom of its surfaces. */
export function installAppZoom(page: WebContents) {
  const percent = () => Math.round(page.getZoomFactor() * 100);
  const change = (command: ZoomCommand) => {
    if (zoomViewer(page, command)) return percent();
    const next = zoomPercent(percent(), command);
    page.setZoomFactor(next / 100);
    page.send("app-zoom.changed", next);
    return next;
  };
  watchViewerZoom(page, change);

  // The host window alone. In particular a tab, an embedded Computer and the floating
  // pages cannot read or change the window's zoom, even if they share the preload.
  ipcMain.handle("app-zoom", (event, command: unknown) => {
    if (event.sender !== page || event.senderFrame !== page.mainFrame) return;
    if (command === "get") return percent();
    if (command === 1 || command === -1 || command === 0) return change(command);
  });
  page.once("destroyed", () => ipcMain.removeHandler("app-zoom"));

  // Keep the standard View commands. The three built-in zoom roles bypass the
  // application's increments and its viewer, so these items share the keyboard path.
  const item = (label: string, key: string, command: ZoomCommand): MenuItemConstructorOptions => ({
    label, accelerator: "CmdOrCtrl+" + key,
    click() {
      const focused = webContents.getFocusedWebContents();
      if (focused && focused !== page) {
        // A Browser tab or DevTools has its own Chromium zoom.
        focused.setZoomLevel(command ? focused.getZoomLevel() + command * 0.5 : 0);
      } else if (!page.isDestroyed()) change(command);
    },
  });
  const menu: MenuItemConstructorOptions[] = [
    { role: "fileMenu" }, { role: "editMenu" },
    { role: "viewMenu", submenu: [
      { role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" },
      item("Dimensioni reali", "0", 0), item("Ingrandisci", "Plus", 1), item("Riduci", "-", -1),
      { type: "separator" }, { role: "togglefullscreen" },
    ] },
    { role: "windowMenu" }, { role: "help" },
  ];
  if (process.platform === "darwin") menu.unshift({ role: "appMenu" });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}
