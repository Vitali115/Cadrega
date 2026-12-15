// The desktop app's bridge, as far as the window's chrome looks at it: its presence alone
// (the titlebar is the system's, so the page's own traffic lights hide).
const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("cadregaDesktop", { platform: process.platform });
