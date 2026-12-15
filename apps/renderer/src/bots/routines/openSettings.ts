import { shell } from "../../surfaces/bridge";

/** Opens Settings at a section (the voice rows of «Attività»): the shell's own Settings page. */
export async function openSettings(section = "voice") {
  try {
    await shell.request({ action: "settings.open", section } as never);
  } catch {
    /* The web build has no shell: Settings stays where the person opens it. */
  }
}
