import { afterEach, expect, it, vi } from "vitest";

/**
 * The browser's pages go into the workspace of the core whose Mac the browser is on (shell-host.ts
 * `syncBrowser`). The helper of a window on another Computer holds this Mac's browser and talks to
 * that Computer's core: it publishes nothing there. Its `browser.sync` took away every tab of that
 * Computer whose page this Mac's browser does not hold, that Computer's own helper put them back,
 * and the document was left with two tabs of one id, which the window closed and opened twice a
 * frame (2026-11-21; packages/client/src/workspace-browser-two-helpers.test.ts has the reducer's side).
 */
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** A helper as its shell started it: for this Mac's own core, or for a window on a Computer. */
async function host(computer?: string) {
  vi.resetModules();
  // The shell names the pairing's file to its helper (helper.rs); one that cannot be read is
  // still another Computer (computer.ts `fromEnvironment`).
  if (computer) vi.stubEnv("CADREGA_COMPUTER", computer);
  else vi.stubEnv("CADREGA_COMPUTER", "");
  const { ShellHost } = await import("./shell-host");
  const shell = new ShellHost("preload.cjs", async () => true);
  const inside = shell as unknown as { line: (m: unknown) => void; receive: (line: string) => void; syncBrowser: (state: unknown) => void; url: string; token: string; browser: unknown };
  const state = { tabs: [{ id: "page-1", conversationId: "chat-1", url: "https://example.com/", title: "Esempio" }] };
  inside.line = () => {};
  inside.url = "http://127.0.0.1:1";
  inside.token = "t";
  inside.browser = { state: () => state };
  return {
    hear: (message: unknown) => inside.receive(JSON.stringify(message)),
    /** The browser's pages changed (`onState`). */
    changed: (tabs: typeof state.tabs) => inside.syncBrowser({ tabs }),
  };
}

function core() {
  const asked: Array<{ method: string; ops: Array<{ type: string; scope: string; pages: Array<{ id: string }> }> }> = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    asked.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: {} }), { status: 200 });
  });
  return asked;
}
const settled = () => new Promise((done) => setTimeout(done, 20));

it("publishes this Mac's pages to this Mac's own core", async () => {
  const asked = core();
  const { hear } = await host();
  hear({ type: "shell.front", conversationId: "chat-1" });
  await settled();
  expect(asked.map((body) => [body.method, body.ops[0]!.type, body.ops[0]!.pages.map((page) => page.id)])).toEqual([["workspace.apply", "browser.sync", ["page-1"]]]);
});

it("asks another Computer's core nothing about this Mac's pages: not at its start, not when a chat comes in front, not when they change", async () => {
  const asked = core();
  const { hear, changed } = await host("/nowhere/pairing.json");
  hear({ type: "shell.front", conversationId: "chat-1" });
  // Its pages change (one opened here, one closed, none left): what took away that Computer's tabs.
  changed([{ id: "page-1", conversationId: "chat-1", url: "https://example.com/", title: "Esempio" }, { id: "page-2", conversationId: "chat-1", url: "https://example.org/", title: "Altro" }]);
  changed([]);
  hear({ type: "shell.front", conversationId: "chat-2" });
  await settled();
  expect(asked).toEqual([]);
});
