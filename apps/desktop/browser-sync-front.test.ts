import { afterEach, expect, it, vi } from "vitest";

/**
 * The browser's pages go into the workspace of the chat in front (shell-host.ts `syncBrowser`). With
 * a paired Computer's chat in front the shell says no chat of this Mac (`shell.front` with ""):
 * delivery 3, the helper that owns the pages publishes them all the same, scoped to the launcher
 * ("new"), never with the scope "" the core refuses: a page an agent opens while this window looks
 * at another Computer's chat is its chat's at once, and a window elsewhere sees it.
 */
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
const { ShellHost } = await import("./shell-host");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function host() {
  const shell = new ShellHost("preload.cjs", async () => true);
  const inside = shell as unknown as { line: (m: unknown) => void; receive: (line: string) => void; url: string; token: string; browser: unknown };
  inside.line = () => {};
  inside.url = "http://127.0.0.1:1";
  inside.token = "t";
  inside.browser = { state: () => ({ tabs: [{ id: "page-1", conversationId: "chat-1", url: "https://example.com/", title: "Esempio" }] }) };
  return { hear: (message: unknown) => inside.receive(JSON.stringify(message)) };
}

it("publishes the pages also while no chat of this Mac is in front (scoped to the launcher), and again for the chat that comes", async () => {
  const asked: Array<{ ops: Array<{ scope: string; pages: unknown[] }> }> = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    asked.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: {} }), { status: 200 });
  });
  const { hear } = host();
  hear({ type: "shell.front", conversationId: "" });
  await new Promise((done) => setTimeout(done, 20));
  expect(asked.map((body) => body.ops[0].scope)).toEqual(["new"]);
  expect(asked[0]!.ops[0].pages).toEqual([{ id: "page-1", conversationId: "chat-1", url: "https://example.com/", title: "Esempio" }]);
  hear({ type: "shell.front", conversationId: "chat-1" });
  await new Promise((done) => setTimeout(done, 20));
  expect(asked.map((body) => body.ops[0].scope)).toEqual(["new", "chat-1"]);
  // The same chat again: nothing more to say; never a scope "" the core would refuse.
  hear({ type: "shell.front", conversationId: "chat-1" });
  await new Promise((done) => setTimeout(done, 20));
  expect(asked).toHaveLength(2);
  expect(asked.every((body) => body.ops[0].scope !== "")).toBe(true);
});

it("a tab opened from a window elsewhere is published quiet: this Computer's own panel does not come forward for it", async () => {
  const asked: Array<{ ops: Array<{ pages: Array<{ quiet?: boolean }> }> }> = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    asked.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: {} }), { status: 200 });
  });
  const shell = new ShellHost("preload.cjs", async () => true);
  const inside = shell as unknown as { line: (m: unknown) => void; receive: (line: string) => void; url: string; token: string; browser: unknown };
  inside.line = () => {};
  inside.url = "http://127.0.0.1:1";
  inside.token = "t";
  inside.browser = { state: () => ({ tabs: [{ id: "page-2", conversationId: "chat-1", url: "http://localhost:5173/", title: "Vite", quiet: true }] }) };
  inside.receive(JSON.stringify({ type: "shell.front", conversationId: "chat-1" }));
  await new Promise((done) => setTimeout(done, 20));
  expect(asked[0]!.ops[0].pages[0]).toMatchObject({ quiet: true });
});
