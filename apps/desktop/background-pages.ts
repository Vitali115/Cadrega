import { app, ipcMain, session, type Session, type WebContents } from "electron";
import { existsSync } from "node:fs";
import { inBackground, refusedInBackground, whenForeground } from "./background";

/**
 * What a page could do by itself in a Cadrega Collaudo started in the background (background.ts,
 * review B1): the same protections the shield gives a check's sessions, without ending anything.
 * Every frame of every session gets background-preload.cjs (no alert, confirm, prompt or print, no
 * Picture-in-Picture, no full screen), every download is refused before it asks where to go, and
 * every page is muted. Full screen and every other permission are also refused by the sessions'
 * own handlers (powers.ts, `refusePermissions`). Undone once the person has the Collaudo: the
 * guard is no longer given to new documents, and the pages are heard again.
 */
export function quietPages(preload: string) {
  if (!inBackground()) return;
  if (!existsSync(preload)) console.error(`helper: the background's page guard is missing (${preload}): pages may still show a dialog or print`);
  const given = new Map<Session, string>();
  const muted = new Set<WebContents>();
  ipcMain.on("background.quiet", (event) => {
    event.returnValue = inBackground();
  });
  const protect = (profile: Session) => {
    if (given.has(profile) || !inBackground()) return;
    try {
      given.set(profile, profile.registerPreloadScript({ type: "frame", filePath: preload }));
    } catch (error) {
      console.error("helper: the background's page guard could not be given to a session", error);
    }
    profile.on("will-download", (event) => {
      if (refusedInBackground("a download")) event.preventDefault();
    });
  };
  app.on("session-created", protect);
  app.once("ready", () => protect(session.defaultSession));
  app.on("web-contents-created", (_event, contents) => {
    if (!inBackground()) return;
    contents.setAudioMuted(true);
    muted.add(contents);
  });
  whenForeground(() => {
    for (const [profile, id] of given) {
      try {
        profile.unregisterPreloadScript(id);
      } catch {
        /* a session gone */
      }
    }
    for (const contents of muted) if (!contents.isDestroyed()) contents.setAudioMuted(false);
    muted.clear();
  });
}
