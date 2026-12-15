import type { SettingsSection } from "./sections";

/**
 * Who opens Settings at a section, for a control drawn far from it (the context bar's «Lavora in»
 * menu): the app's window (App.tsx: its catalog) or, in the native shell, the shell (main.tsx:
 * `settings.open`). None in a page that has no Settings (the chat overlay): the control is not drawn.
 */
let opener: ((section: SettingsSection) => void) | undefined;

export function setSettingsOpener(open: (section: SettingsSection) => void) {
  opener = open;
  return () => {
    if (opener === open) opener = undefined;
  };
}

export function settingsOpener() {
  return opener;
}
