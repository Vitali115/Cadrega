import { checkWebPreferences } from "./check-shield";
import { join } from "node:path";
import { session, webContents, type Session, type WebContents } from "electron";
import { refusePermissions } from "./powers";

const appView = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.pathname.startsWith("/app-views/") ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
};

/** Where whatever a page did not declare goes: nothing listens here, so it goes nowhere. */
const NOWHERE = "http://127.0.0.1:1";
const peersAllowed = new WeakMap<Session, boolean>();

/**
 * A page's network, whatever it asks of the browser: the core and what it declared, and nothing
 * else, before any CSP comes into it. Measured with a page trying STUN, TURN over UDP and TCP, a
 * candidate of its own and a plain fetch (docs/apps.md): this and `withoutPeers` together let
 * nothing out, and either one alone lets something through.
 */
export async function closeNetwork(scoped: Session, core: string, hosts: string[]) {
  refusePermissions(scoped);
  await scoped.setProxy({ proxyRules: NOWHERE, proxyBypassRules: ["<-loopback>", core, ...hosts].join(";") });
}
/** It applies to all a contents holds, which is why pages have contents of their own: Voice lives in the window's. */
export const withoutPeers = (contents: WebContents) => contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");

/** What a page can reach decides its session, so the session is ready before the page asks for it. */
export async function prepareAppPage(input: { partition: string; core: string; hosts: string[]; peers: boolean }) {
  const scoped = session.fromPartition(input.partition);
  await closeNetwork(scoped, input.core, input.hosts);
  peersAllowed.set(scoped, input.peers);
}

/** No more for this session, and none for what is open: a reload ends the connections a page already made. */
export function revokeAppPeers(partition: string) {
  const scoped = session.fromPartition(partition);
  peersAllowed.set(scoped, false);
  for (const contents of webContents.getAllWebContents()) {
    if (contents.session !== scoped || contents.getType() !== "webview") continue;
    withoutPeers(contents);
    contents.reload();
  }
}

/**
 * A sandboxed frame can still navigate itself, and its own CSP does not stop that:
 * `location = "https://…?" + data` would carry out whatever the page read. A frame showing an app's
 * page goes only to another of them, or to nothing. What it frames in turn is under its policy's frame-src.
 */
export function confineAppFrames(contents: WebContents) {
  contents.on("will-frame-navigate", (details) => {
    const from = details.isMainFrame || !details.frame ? undefined : appView(details.frame.url);
    if (from && details.url !== "about:blank" && appView(details.url) !== from) details.preventDefault();
  });
}

/** A window that can hold pages: only those the core prepared, each in contents that can do nothing else. */
export function holdAppPages(contents: WebContents) {
  contents.on("will-attach-webview", (event, webPreferences, params) => {
    // Only the core's own pages, in a session it prepared, and nothing the tag says of itself decides the rest.
    const scoped = session.fromPartition(params.partition ?? "");
    const core = appView(contents.getURL()) ?? new URL(contents.getURL()).origin;
    if (!peersAllowed.has(scoped) || params.webpreferences || appView(params.src ?? "") !== core) return event.preventDefault();
    for (const name of ["preload", "allowpopups", "blinkfeatures", "disableblinkfeatures", "plugins", "httpreferrer", "useragent", "nodeintegration", "nodeintegrationinsubframes", "disablewebsecurity"]) delete params[name];
    Object.assign(webPreferences, { partition: params.partition, preload: join(__dirname, "app-page-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false, enableBlinkFeatures: "", disableBlinkFeatures: "", plugins: false, webviewTag: false, ...checkWebPreferences() });
  });
  contents.on("did-attach-webview", (_event, guest) => {
    if (!peersAllowed.get(guest.session)) withoutPeers(guest);
    guest.setWindowOpenHandler(() => ({ action: "deny" }));
    guest.on("will-navigate", (event) => event.preventDefault());
    confineAppFrames(guest);
  });
}
