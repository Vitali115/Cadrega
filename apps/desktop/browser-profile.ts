import type { Cookie, CookiesSetDetails } from "electron";

/**
 * The one browser profile of Cadrega: every page, the person's and the
 * agents', in every chat, on the new chat's page and without a chat. Signed in
 * once, signed in everywhere and after a restart, as in a browser (Codex and
 * Synara share one profile too). Until 2026-10-27 each chat had its own,
 * `persist:cadrega-browser-<sha256 of the chat>`: a sign-in stayed in the chat
 * it was made in (browser-migration.ts brings those over).
 */
export const SHARED_PROFILE = "shared";
export const SHARED_PARTITION = "persist:cadrega-browser";
/** A chat's own profile before the shared one. */
export const LEGACY_PROFILE = /^[0-9a-f]{64}$/;
export const legacyPartition = (profile: string) => `persist:cadrega-browser-${profile}`;
export const isLegacyPartition = (partition: string) =>
  partition.startsWith("persist:cadrega-browser-") && LEGACY_PROFILE.test(partition.slice("persist:cadrega-browser-".length));

/**
 * A cookie as Chromium's store gave it, to set again in another store: its
 * host (or domain), path, flags and expiry; one without an expiry stays a
 * session cookie.
 */
export function cookieDetails(c: Cookie): CookiesSetDetails | null {
  const host = c.domain?.replace(/^\./, "") ?? "";
  if (!host || !c.name) return null;
  return {
    url: `${c.secure ? "https" : "http"}://${host}${c.path ?? "/"}`,
    name: c.name,
    value: c.value,
    ...(c.hostOnly ? {} : { domain: c.domain }),
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(c.session || !c.expirationDate ? {} : { expirationDate: c.expirationDate }),
    ...(c.sameSite && c.sameSite !== "unspecified" ? { sameSite: c.sameSite } : {}),
  };
}
