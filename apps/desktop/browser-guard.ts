import { isShielded } from "./check-shield";
import type { Session } from "electron";

/**
 * Requests no page of the browser makes, whoever drives it. Pages, their
 * frames and their workers may reach the web, this machine (development
 * servers) and the local network (devices, staging): those stay open on
 * purpose, and Chromium's Private Network Access still asks public sites for
 * permission before they reach private addresses. What is closed is what a
 * page has no reason to touch and a prompt-injected agent could be steered
 * to: the cloud metadata addresses (credentials of the machine's cloud
 * account, on a VM) and non-web schemes, which Chromium already refuses to
 * web pages and which this repeats at the request layer.
 *
 * Only these patterns reach JavaScript, so the rest of the traffic pays
 * nothing for the guard.
 */
export const BLOCKED_REQUESTS = [
  "*://169.254.169.254/*",
  "*://[fd00:ec2::254]/*",
  "*://metadata.google.internal/*",
  "*://100.100.100.200/*",
  "file://*/*",
  "chrome://*/*",
  "chrome-extension://*/*",
  "devtools://*/*",
];

export function guardSession(session: Session) {
  if (isShielded()) return;
  session.webRequest.onBeforeRequest({ urls: BLOCKED_REQUESTS }, (_details, callback) =>
    callback({ cancel: true }),
  );
}
