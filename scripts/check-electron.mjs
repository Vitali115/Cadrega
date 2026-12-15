import { requireElectronEntry } from "./electron-entry.cjs";
// Standalone Electron reference renderers use the same native policy as the shell's helper.
import { app } from "electron";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { armCheckShield, createWindow } = require("../dist/desktop/check-shield.cjs");
armCheckShield(() => app.setActivationPolicy("prohibited"));
requireElectronEntry();

export { createWindow };
