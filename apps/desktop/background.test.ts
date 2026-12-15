// A Cadrega Collaudo in the background (background.ts, docs/collaudo.md): nothing of the helper
// shows on any screen and nothing of the whole Mac is taken, until the shell says the person took
// it over. The mode itself, and an inventory of every place in the helper that shows a window,
// takes the focus, registers a global shortcut, opens a dialog or hands something to the system:
// each one passes the mode's gate, or is a window nobody can see. A new one fails here.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endBackground, inBackground, refusedInBackground, resetBackgroundForTests, whenForeground } from "./background";

const here = import.meta.dirname;

describe("the background mode", () => {
  afterEach(() => resetBackgroundForTests(false));

  it("refuses while on, says each thing once, and does what waited once the person has it", () => {
    resetBackgroundForTests(true);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(inBackground()).toBe(true);
    expect(refusedInBackground("the pill")).toBe(true);
    expect(refusedInBackground("the pill")).toBe(true);
    expect(said).toHaveBeenCalledTimes(1);
    const done: string[] = [];
    whenForeground(() => done.push("pill"));
    whenForeground(() => done.push("shortcuts"));
    expect(done).toEqual([]);
    endBackground();
    expect(done).toEqual(["pill", "shortcuts"]);
    expect(inBackground()).toBe(false);
    expect(refusedInBackground("the pill")).toBe(false);
    // Once: never back, and what is asked afterwards is done at once.
    endBackground();
    whenForeground(() => done.push("now"));
    expect(done).toEqual(["pill", "shortcuts", "now"]);
    said.mockRestore();
  });

  it("is off for every helper but the one the shell starts in the background", () => {
    resetBackgroundForTests(false);
    expect(refusedInBackground("the pill")).toBe(false);
    const source = readFileSync(join(here, "background.ts"), "utf8");
    // One variable, read once and taken away: nothing else turns it on.
    expect(source.match(/process\.env\.CADREGA_HELPER_BACKGROUND/g)).toHaveLength(2);
    expect(source).toContain('let quiet = process.env.CADREGA_HELPER_BACKGROUND === "1";');
    expect(source).toContain("delete process.env.CADREGA_HELPER_BACKGROUND;");
    // The shell's word that ends it is the one message that calls endBackground.
    const host = readFileSync(join(here, "shell-host.ts"), "utf8");
    expect(host).toMatch(/case "app\.foreground":\s*return endBackground\(\);/);
    const callers = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "background.ts")
      .filter((f) => readFileSync(join(here, f), "utf8").includes("endBackground("));
    expect(callers).toEqual(["shell-host.ts"]);
  });
});

/**
 * Every call in the helper that can put something on a screen, take the focus or something of the
 * Mac, by file: how many there are, and what keeps each from doing so in the background. `gated`:
 * it passes refusedInBackground (directly, or through nativeInteraction, app-host's dialogs or
 * ShellHost.modal, which do). `unseen`: a window at opacity 0 that takes no pointer (shell-host.ts
 * `unseen`), drawn for the shell only. `window mode`: the helper's own window when no shell runs,
 * never in a bundle.
 */
const INVENTORY: Record<string, { count: number; why: string }> = {
  "app-host.ts": { count: 8, why: "window mode (WindowHost's show and focus: no shell), and the six dialog calls of dialogs.message/save/open: gated before host.modal" },
  "browser-cursor.ts": { count: 2, why: "the agent's cursor over the app's own window: window mode only (in helper mode the host has no window)" },
  "browser-host.ts": { count: 2, why: "a page's window and the stage: unseen (opacity 0, no pointer)" },
  "main.ts": { count: 5, why: "Computer consent and error boxes: through nativeInteraction (gated); service.show is Settings › Computer «Mostra», a hidden Computer back in the sidebar (computer.show to the shell, no window)" },
  "pill.ts": { count: 3, why: "the pill's show, its focus, its shortcuts' release: gated (the release only undoes)" },
  "pip.ts": { count: 1, why: "the deck's reveal: gated" },
  "powers.ts": { count: 8, why: "files, folders, URLs, shortcuts, the microphone: gated (nativeInteraction or refusedInBackground); a window on another Computer (--computer): refused at the top of openComputerWindow" },
  "shell-cursor.ts": { count: 1, why: "the agent's pointer page: unseen" },
  "shell-host.ts": { count: 11, why: "three surface windows' shows: unseen; the chooser's warning and focus: nativeInteraction; its two open dialogs: the chooser's gate; the sheet's parent and the focus in modal, and a sheet's sibling refocused: behind modal's gate" },
  "unified-window.ts": { count: 1, why: "the selected Computer’s view takes keyboard focus only in the foreground" },
  "standalone.ts": { count: 1, why: "the --computer switch's name, a constant: a standalone window on a Computer (Windows, Linux) is started only by powers.ts openComputerWindow, refused at its top in the background" },
};
// Wide on purpose (review R3): a bound or bracketed show, any focus, a notification, a protocol
// handler, a beep, a window of another Computer spawned with the shell's executable.
const PATTERN = /showInactive\b|\.show\(|\[["']show(Inactive)?["']\]|\.focus\(|globalShortcut\.|dialog\.show|shell\.(open|showItem|beep)|askForMediaAccess|setAlwaysOnTop|moveTop\(|new Notification|setAsDefaultProtocolClient|"--computer"/g;

describe("what the helper can show or take", () => {
  it("is all listed, and every listed place is gated or unseen", () => {
    const found: Record<string, number> = {};
    for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))) {
      if (file === "check-shield.ts" || file === "background.ts") continue;
      const source = readFileSync(join(here, file), "utf8")
        // Code sent to a page as text is the page's, not the helper's; and comments are no calls.
        .replace(/`[^`]*`/gs, "``")
        .split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line)).join("\n");
      const count = source.match(PATTERN)?.length ?? 0;
      if (count) found[file] = count;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(INVENTORY).map(([file, { count }]) => [file, count])));
  });

  it("gates each kind of thing in the one mode", () => {
    const read = (file: string) => readFileSync(join(here, file), "utf8");
    const pill = read("pill.ts");
    expect(pill).toContain('if (refusedInBackground("the pill")) return;');
    expect(pill).toContain('this.wanted && !refusedInBackground("the pill")');
    expect(pill).toContain('if (refusedInBackground("a global shortcut")) return;');
    expect(pill).toContain('if (on && !refusedInBackground("the focus")) this.win!.focus();');
    expect(read("pip.ts")).toContain('!refusedInBackground("the picture-in-picture deck")');
    expect(read("unified-window.ts")).toContain('if (shown && !refusedInBackground("the focus")) runtimes.get(shown)?.view?.webContents.focus();');
    const powers = read("powers.ts");
    expect(powers).toContain('if (refusedInBackground("a global shortcut")) return false;');
    expect(powers).toContain('if (refusedInBackground("a microphone request")) return callback(false);');
    expect(powers).toContain('if (refusedInBackground("a window on another Computer")) throw');
    const host = read("app-host.ts");
    expect(host).toContain('if (refusedInBackground("a dialog"))');
    expect(host.match(/refusedInBackground\("a file chooser"\)/g)).toHaveLength(2);
    const shell = read("shell-host.ts");
    expect(shell).toContain('if (refusedInBackground(sheet ? "a discard sheet" : "a system dialog")) throw');
    expect(shell).toContain('if (refusedInBackground("a file chooser")) return;');
    // The drafts' store of another Computer's page (P5): given the mode's own reading, so in the
    // background it opens no file and writes none (drafts-store.test.ts proves the store with it),
    // unless its seal is the mock key's, which cannot reach the Keychain (stage 3: with no store
    // nothing is sent to that Computer, and the background scenes send).
    const main = read("main.ts");
    expect(read("drafts-store.ts")).toContain('export const quietDrafts = (background: () => boolean) => () => background() && draftsSealRoad() !== "mock";');
    expect(main.match(/draftsStore\([^;]*?, quietDrafts\(inBackground\)(?:, \{[^;]*?\})?\)/g), "the one store, that Computer's arbiter").toHaveLength(1);
    const shield = read("check-shield.ts");
    expect(shield).toContain('handoff !== "unregister a global shortcut" && refusedInBackground(handoff)');
    // Every window the helper makes comes from check-shield.ts's two makers: nothing else makes one.
    for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "check-shield.ts"))
      expect(read(file), file).not.toMatch(/new (BrowserWindow|BaseWindow)\(/);
  });
});

describe("a Collaudo's helper", () => {
  const collaudo = "/x/Cadrega Collaudo.app/Contents/Helpers/Cadrega Collaudo Helper.app/Contents/MacOS/Cadrega Collaudo Helper";
  const person = "/Applications/Cadrega 3.app/Contents/Helpers/Cadrega 3 Helper.app/Contents/MacOS/Cadrega 3 Helper";

  it("is known by its name or by its bundle's marker, and the person's never is", async () => {
    const { collaudoHelper } = await import("./background");
    expect(collaudoHelper(collaudo, () => false)).toBe(true);
    const renamed = "/x/Other.app/Contents/Helpers/Other Helper.app/Contents/MacOS/Other Helper";
    expect(collaudoHelper(renamed, (path) => path === "/x/Other.app/Contents/Resources/cadrega-collaudo-v1")).toBe(true);
    expect(collaudoHelper(person, () => false)).toBe(false);
  });

  it("goes by its own name, and never starts without its shell (review B2)", () => {
    const main = readFileSync(join(here, "main.ts"), "utf8");
    const exit = main.indexOf("if (app.isPackaged && collaudoHelper() && !process.env.CADREGA_SHELL_SOCKET) {");
    expect(exit).toBeGreaterThan(0);
    expect(main.slice(exit, exit + 300)).toContain("process.exit(78);");
    // Before anything names a folder: the data folder, a core of its own.
    expect(exit).toBeLessThan(main.indexOf('app.setPath(\n  "userData"'));
    expect(exit).toBeLessThan(main.indexOf("function forkCore"));
    expect(main).toContain('app.setName(app.isPackaged && collaudoHelper() ? "Cadrega Collaudo" : "Cadrega 3");');
  });

  it("logs an error nothing caught, in the background, and shows no box (review A1)", async () => {
    const { installQuietErrors, endBackground } = await import("./background");
    resetBackgroundForTests(true);
    const before = process.listenerCount("uncaughtException");
    installQuietErrors();
    expect(process.listenerCount("uncaughtException")).toBe(before + 1);
    expect(process.listenerCount("unhandledRejection")).toBeGreaterThan(0);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    (process.emit as (event: string, ...args: unknown[]) => boolean)("uncaughtException", new Error("fixture"), "uncaughtException");
    expect(said.mock.calls.flat().join(" ")).toContain("an error nothing caught");
    // The person's: Electron's own behaviour again.
    endBackground();
    expect(process.listenerCount("uncaughtException")).toBe(before);
    said.mockRestore();
  });

  it("guards every frame of every session, refuses downloads and mutes pages, until the person has it (review B1)", () => {
    const pages = readFileSync(join(here, "background-pages.ts"), "utf8");
    for (const guard of ['app.on("session-created", protect)', "registerPreloadScript({ type: \"frame\", filePath: preload })", 'profile.on("will-download"', "contents.setAudioMuted(true)", "unregisterPreloadScript(id)", "setAudioMuted(false)"])
      expect(pages, guard).toContain(guard);
    const preload = readFileSync(join(here, "background-preload.ts"), "utf8");
    for (const name of ['"alert"', '"confirm"', '"prompt"', '"print"', '"requestPictureInPicture"', '"requestFullscreen"', '"requestWindow"'])
      expect(preload, name).toContain(name);
    expect(readFileSync(join(here, "../../scripts/build.mjs"), "utf8")).toContain('"background-preload": "apps/desktop/background-preload.ts"');
    expect(readFileSync(join(here, "main.ts"), "utf8")).toContain('if (helper) quietPages(join(__dirname, "background-preload.cjs"));');
  });
});

it("in the background every page's frames, iframes and child windows too, have no dialog and the frame guard (review B1, second reading)", async () => {
  const { checkWebPreferences } = await import("./check-shield");
  resetBackgroundForTests(false);
  expect(checkWebPreferences({})).toEqual({});
  resetBackgroundForTests(true);
  // A sandboxed renderer: the frame preloads reach every frame (Electron loads them in subframes
  // only with nodeIntegrationInSubFrames), and no alert, confirm or prompt shows in any of them.
  const guarded = { disableDialogs: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: true };
  expect(checkWebPreferences({})).toEqual(guarded);
  expect(checkWebPreferences({ sandbox: true, contextIsolation: true })).toEqual(guarded);
  // A renderer with Node (sandbox off by Electron's default then) gets no preload in its frames.
  expect(checkWebPreferences({ nodeIntegration: true })).toEqual({ disableDialogs: true });
  // One that is not sandboxed never gets the preloads in its subframes (they would run with Node): no dialogs only.
  expect(checkWebPreferences({ sandbox: false })).toEqual({ disableDialogs: true });
  resetBackgroundForTests(false);
  // Every window the helper makes, and every view and webview that spreads checkWebPreferences, takes it.
  const shield = readFileSync(join(here, "check-shield.ts"), "utf8");
  expect(shield).toContain("inBackground() ? { ...options, webPreferences: { ...options.webPreferences, ...checkWebPreferences(options.webPreferences) } } : options");
  for (const [file, at] of [["browser-host.ts", "...checkWebPreferences(),"], ["browser-host.ts", "overrideBrowserWindowOptions: { webPreferences: checkWebPreferences() }"], ["chat-overlay.ts", "...checkWebPreferences(),"], ["app-frames.ts", "...checkWebPreferences() });"], ["shell-cursor.ts", "...checkWebPreferences()"]] as const)
    expect(readFileSync(join(here, file), "utf8"), `${file}: ${at}`).toContain(at);
  // No other way to make contents: every new WebContentsView spreads it.
  for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const source = readFileSync(join(here, file), "utf8");
    for (const view of source.matchAll(/new WebContentsView\(\{/g)) {
      const body = source.slice(view.index, source.indexOf("});", view.index));
      expect(body, `${file}: a view without checkWebPreferences`).toContain("checkWebPreferences(");
    }
  }
});

it("a probe of the shield never lets the background go on (review A4)", () => {
  // `nativeInteraction(() => {}, …)` ends a shielded check, but in the background it only logs:
  // every one of them has the background's refusal right before it.
  for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "check-shield.ts")) {
    const source = readFileSync(join(here, file), "utf8");
    for (const probe of source.matchAll(/nativeInteraction\(\(\) => \{\s*\}/g)) {
      const before = source.slice(Math.max(0, probe.index - 400), probe.index);
      expect(before, `${file}: a probe without the background's refusal before it`).toMatch(/refusedInBackground\(/);
    }
  }
  expect(readFileSync(join(here, "browser-host.ts"), "utf8")).toContain('if (refusedInBackground("open video Picture-in-Picture")) return false;');
});
