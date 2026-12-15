import { existsSync } from "node:fs";

/**
 * A Cadrega Collaudo its scripts started in the background (docs/collaudo.md, «In sottofondo»):
 * nothing of the helper shows on any screen and nothing of the whole Mac is taken. No pill, no
 * picture-in-picture deck, no global shortcut, no dialog or sheet, no file chooser, no handoff to
 * another app (a URL, a file, a folder, printing), no microphone request, no stealing of the focus.
 * The helper's own surface windows stay as they always are: transparent to the eye (opacity 0) and
 * to the pointer, drawn for the shell only.
 *
 * One mode, decided in one place: the shell that starts the helper says so in
 * `CADREGA_HELPER_BACKGROUND` (apps/shell/src/helper.rs, from collaudo.rs), read once here and taken
 * out of the environment, and says once, on its socket (`app.foreground`), that it is over, when
 * the person takes the Collaudo over. Nothing else turns it on or off, and it never comes back.
 * What was asked meanwhile and is the person's to see (the pill as Settings › Voice has it, its
 * shortcuts) is done then (`whenForeground`).
 */
let quiet = process.env.CADREGA_HELPER_BACKGROUND === "1";
delete process.env.CADREGA_HELPER_BACKGROUND;
const waiting: Array<() => void> = [];
const said = new Set<string>();

/**
 * An error nothing caught, in the background: said in the log, and that is all. Without a listener
 * Electron shows its own modal box («A JavaScript error occurred in the main process») and the
 * helper waits for a click (review A1). Taken away when the person has the Collaudo: then the
 * helper behaves as the person's app does.
 */
const quietError = (error: unknown) => {
  console.error("helper: in the background, an error nothing caught (logged, no box shown):", error);
};
export function installQuietErrors() {
  process.on("uncaughtException", quietError);
  process.on("unhandledRejection", quietError);
}
if (quiet) installQuietErrors();

/** Whether the helper is in the background now. */
export function inBackground() {
  return quiet;
}

/**
 * True when `what` is not done because the helper is in the background (said once in the log, by
 * name); false when it may go on. Every gate of this mode calls it.
 */
export function refusedInBackground(what: string) {
  if (!quiet) return false;
  if (!said.has(what)) {
    said.add(what);
    console.error(`helper: in the background, nothing shows and nothing of the Mac is taken: ${what} not done`);
  }
  return true;
}

/** `run` now, or once the person takes the Collaudo over (in the order asked). */
export function whenForeground(run: () => void) {
  if (quiet) waiting.push(run);
  else run();
}

/** The shell's word (`app.foreground`): the person has the Collaudo now. Once; never back. */
export function endBackground() {
  if (!quiet) return;
  quiet = false;
  process.off("uncaughtException", quietError);
  process.off("unhandledRejection", quietError);
  console.error("helper: the person took the Collaudo over: it shows as an app");
  for (const run of waiting.splice(0)) {
    try {
      run();
    } catch (error) {
      console.error("helper: after the background", error);
    }
  }
}

/** For the tests: the mode as a fresh helper would start in it. */
export function resetBackgroundForTests(on: boolean) {
  quiet = on;
  waiting.length = 0;
  said.clear();
  process.off("uncaughtException", quietError);
  process.off("unhandledRejection", quietError);
}

/**
 * Whether this helper is a Cadrega Collaudo's (its bundle's marker beside it, or its name): such a
 * helper runs only under its own shell, which admitted its installation (main.ts, review B2).
 */
export function collaudoHelper(execPath = process.execPath, exists: (path: string) => boolean = existsSync) {
  const name = execPath.split("/").at(-1) ?? "";
  // <app>/Contents/Helpers/<name> Helper.app/Contents/MacOS/<name> Helper → <app>/Contents/Resources
  const resources = execPath.split("/").slice(0, -5).join("/") + "/Resources/cadrega-collaudo-v1";
  return name.toLowerCase() === "cadrega collaudo helper" || exists(resources);
}
