import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { actor, granted, need, needNow, POWERS } from "./computer";

/**
 * Voce & Chiamate 3.5: the call layer (`?surface=call`) and the Voce tab are the app's own pages;
 * a video call asks for the camera as well as the microphone. On this Mac's own window each device
 * is asked of macOS in turn; a window on another Computer is refused the camera and the shared
 * screen (connect-rules.test.ts S2 keeps that a microphone consent covers neither).
 */
const source = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const code = (text: string, bindings: Record<string, unknown>) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function handler(call: string, bindings: Record<string, unknown>) {
  const s = source("apps/desktop/powers.ts");
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(s) === call) text = n.arguments[0]!.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  return code(text, bindings);
}

const page = {};
const who = actor();
const trusted = (contents: unknown, _origin: string, mainFrame: boolean) => contents === page && mainFrame;
const mac = (status: string, answer = true) => ({ getMediaAccessStatus: vi.fn(() => status), askForMediaAccess: vi.fn(async (_device: string) => answer) });
const bindings = (systemPreferences: unknown) => ({
  trusted, who, need, needNow, granted, refusedInBackground: () => false, systemPreferences, process: { platform: "darwin" },
  UI_PERMISSIONS: new Set(["clipboard-sanitized-write", "clipboard-read"]),
});

it("the camera and the shared screen are powers of their own, refused to a window on another Computer", () => {
  expect(POWERS.camera.rule).toBe("refused");
  expect(POWERS["screen.share"].rule).toBe("refused");
  expect(POWERS.microphone.rule).toBe("consent");
});

it("a video call of this Mac's own page asks macOS for the microphone and the camera, each", async () => {
  const prefs = mac("not-determined");
  const request = handler("session.defaultSession.setPermissionRequestHandler", bindings(prefs));
  const result = vi.fn();
  request(page, "media", result, { isMainFrame: true, requestingUrl: "http://127.0.0.1:1", mediaTypes: ["audio", "video"] });
  await vi.waitFor(() => expect(result).toHaveBeenCalledWith(true));
  expect(prefs.askForMediaAccess.mock.calls.map((c) => c[0])).toEqual(["microphone", "camera"]);
  // The camera refused in macOS: no stream at all.
  const refused = mac("denied", false);
  const denied = vi.fn();
  handler("session.defaultSession.setPermissionRequestHandler", bindings(refused))(page, "media", denied, { isMainFrame: true, requestingUrl: "http://127.0.0.1:1", mediaTypes: ["video"] });
  await vi.waitFor(() => expect(denied).toHaveBeenCalledWith(false));
  // Already granted: nothing asked.
  const known = mac("granted");
  const given = vi.fn();
  handler("session.defaultSession.setPermissionRequestHandler", bindings(known))(page, "media", given, { isMainFrame: true, requestingUrl: "http://127.0.0.1:1", mediaTypes: ["video"] });
  await vi.waitFor(() => expect(given).toHaveBeenCalledWith(true));
  expect(known.askForMediaAccess).not.toHaveBeenCalled();
});

it("a page that is not the app's, a sub-frame, or another kind of device gets nothing", async () => {
  const request = handler("session.defaultSession.setPermissionRequestHandler", bindings(mac("granted")));
  for (const [contents, mainFrame, types] of [[{}, true, ["video"]], [page, false, ["video"]], [page, true, ["video", "screen"]], [page, true, []]] as const) {
    const result = vi.fn();
    request(contents, "media", result, { isMainFrame: mainFrame, requestingUrl: "http://127.0.0.1:1", mediaTypes: types });
    await vi.waitFor(() => expect(result).toHaveBeenCalledWith(false));
  }
  const check = handler("session.defaultSession.setPermissionCheckHandler", bindings(mac("granted")));
  expect(check(page, "media", "http://127.0.0.1:1", { isMainFrame: true, mediaType: "video" })).toBe(true);
  expect(check(page, "media", "http://127.0.0.1:1", { isMainFrame: true, mediaType: "audio" })).toBe(true);
  expect(check({}, "media", "http://127.0.0.1:1", { isMainFrame: true, mediaType: "video" })).toBe(false);
});

it("a shared screen is only what the person picks in macOS's own picker", () => {
  const text = readFileSync("apps/desktop/powers.ts", "utf8");
  expect(text).toMatch(/if \(granted\("screen\.share", who\)\)\s+session\.defaultSession\.setDisplayMediaRequestHandler\(/);
  expect(text).toContain("{ useSystemPicker: true }");
  const fallback = handler("session.defaultSession.setDisplayMediaRequestHandler", { console: { warn: () => {} } });
  const callback = vi.fn();
  fallback({ securityOrigin: "http://127.0.0.1:1" }, callback);
  expect(callback).toHaveBeenCalledWith({});
});
