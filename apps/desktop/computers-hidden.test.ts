import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { PairingEvent } from "../../packages/contracts/src/computers";

/**
 * The Computers hidden from the shell's sidebar, as Settings › Computer learns them (guscio-centrale.md
 * §23.3, §23.4): the shell says its list (`computers.hidden`), this window's helper keeps the last one
 * and says when it changed; «Mostra» goes back to the shell as `computer.show`. Never a file the page
 * or the helper reads.
 */
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
const { ShellHost } = await import("./shell-host");
const { computers } = await import("./computers");
const { computersDir, identityDir } = await import("../../packages/connect/src/app-files");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { loadIdentity } = await import("../../packages/connect/src/identity");

const NUVOLA = "Nuvola0nuvola1NUVOLA2nuvola3nuvola4nuvola5_";
const STUDIO = "Studio-studio-STUDIO-studio-studio-studio01";

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** The helper's end of the shell's socket: what it writes, as lines, after its own schema let them through. */
function shellHost() {
  const host = new ShellHost("preload.cjs", async () => true);
  // Its socket's two ends, which a test reaches inside.
  const ends = host as unknown as { line: (m: unknown) => void; receive: (line: string) => void };
  const lines: unknown[] = [];
  ends.line = (m: unknown) => void lines.push(m);
  const hear = (message: unknown) => ends.receive(JSON.stringify(message));
  return { host, lines, hear };
}

it("keeps the list the shell said last, says each to who listens, and refuses one that names no pin", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, hear } = shellHost();
  expect(host.hiddenComputers()).toBeUndefined();
  const heard: Array<readonly string[] | undefined> = [];
  const stop = host.onHiddenComputers(() => heard.push(host.hiddenComputers()));
  hear({ type: "computers.hidden", hidden: [NUVOLA, STUDIO] });
  await Promise.resolve();
  expect(host.hiddenComputers()).toEqual([NUVOLA, STUDIO]);
  // A name is no pin: the whole message is refused, the last list stands.
  hear({ type: "computers.hidden", hidden: [NUVOLA, "Mac-mini"] });
  await Promise.resolve();
  expect(host.hiddenComputers()).toEqual([NUVOLA, STUDIO]);
  hear({ type: "computers.hidden", hidden: [] });
  await Promise.resolve();
  expect(heard).toEqual([[NUVOLA, STUDIO], []]);
  stop();
  hear({ type: "computers.hidden", hidden: [STUDIO] });
  await Promise.resolve();
  expect(heard).toHaveLength(2);
});

it("keeps whether the window lists paired Computers as the shell said last, and says each change (Astra's fourth reading)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, hear } = shellHost();
  expect(host.pairedComputers()).toBe(false);
  const heard: boolean[] = [];
  const stop = host.onPairedComputers(() => heard.push(host.pairedComputers()));
  hear({ type: "window.computers", paired: true });
  hear({ type: "window.computers", paired: true });
  hear({ type: "window.computers", paired: "yes" });
  hear({ type: "window.computers", paired: false });
  await Promise.resolve();
  expect(heard).toEqual([true, false]);
  stop();
  hear({ type: "window.computers", paired: true });
  await Promise.resolve();
  expect(heard).toHaveLength(2);
});

it("«Mostra» is exactly computer.show with its pin, and a text that is no pin is never said", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, lines } = shellHost();
  host.showComputer(NUVOLA);
  host.showComputer("Mac-mini");
  expect(lines).toEqual([{ type: "computer.show", computer: NUVOLA }]);
});

/**
 * Settings › Computer's side (computers.ts), on a data folder with one Computer paired («Nuvola»),
 * its sidebar this window's real ShellHost, whose socket a test reads: what the page reads, and what
 * «Mostra» says to the shell.
 */
async function settings({ shell = true } = {}) {
  const data = await mkdtemp(join(tmpdir(), "computers-hidden-"));
  dirs.push(data);
  await mkdir(join(data, "connect"), { recursive: true, mode: 0o700 });
  await loadIdentity(identityDir(data));
  const pin = (await loadIdentity(join(data, "the-other-mac"))).fingerprint;
  await saveComputer(computersDir(data), { name: "Nuvola", pin, identity: identityDir(data), remote: { host: "127.0.0.1", port: 1 } }, { data });
  const coreBundle = join(data, "core.mjs");
  await writeFile(coreBundle, "// fixture");
  const { host, lines, hear } = shellHost();
  const events: Array<PairingEvent | { kind: "view" }> = [];
  const service = computers({
    data,
    coreBundle,
    send: (event: PairingEvent | { kind: "view" }) => void events.push(event),
    core: { onState: () => () => {}, state: () => undefined, reconcile: async () => ({ state: "off", bridge: null }) },
    powers: {
      openWindow: async () => {
        throw new Error("no window in this test");
      },
      removeFiles: async () => {},
      finishForgetting: async () => {},
    },
    ...(shell ? { sidebar: host } : {}),
  } as never);
  const tile = async () => (await service.view()).computers.map((c) => ({ id: c.id, ...(c.hidden ? { hidden: c.hidden } : {}) }));
  return { data, pin, service, lines, hear, events, tile };
}

it("a tile is hidden only once the shell said so, only for this Mac's pairings, and the page is told to read again", async () => {
  const { pin, service, hear, events, tile } = await settings();
  try {
    // Nothing said yet: nothing hidden.
    expect(await tile()).toEqual([{ id: pin }]);
    events.length = 0;
    // A pin of the shell's list that is no pairing here is nobody's tile.
    hear({ type: "computers.hidden", hidden: [pin, STUDIO] });
    expect(events).toEqual([{ kind: "view" }]);
    expect(await tile()).toEqual([{ id: pin, hidden: true }]);
    hear({ type: "computers.hidden", hidden: [STUDIO] });
    expect(await tile()).toEqual([{ id: pin }]);
  } finally {
    service.close();
  }
});

it("«Mostra» says exactly computer.show for a hidden pairing, and the tile changes only when the shell says its list", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { data, pin, service, lines, hear, tile } = await settings();
  try {
    hear({ type: "computers.hidden", hidden: [pin] });
    await service.show(pin);
    expect(lines).toEqual([{ type: "computer.show", computer: pin }]);
    // Asked, not yet answered: still hidden, as the shell last said.
    expect(await tile()).toEqual([{ id: pin, hidden: true }]);
    hear({ type: "computers.hidden", hidden: [] });
    expect(await tile()).toEqual([{ id: pin }]);
    // Not hidden: nothing to ask.
    await service.show(pin);
    expect(lines).toHaveLength(1);
    // A text that is no pin, a Computer not paired here: refused, nothing said.
    await expect(service.show("Mac-mini")).rejects.toThrow("Questo computer non è abbinato qui");
    hear({ type: "computers.hidden", hidden: [pin, STUDIO] });
    await expect(service.show(STUDIO)).rejects.toThrow("Questo computer non è più abbinato qui");
    // Its pairing gone before «Mostra» read the pairings: the command ends there.
    await rm(join(computersDir(data), `${pin}.json`));
    await expect(service.show(pin)).rejects.toThrow("Questo computer non è più abbinato qui");
    expect(lines).toHaveLength(1);
  } finally {
    service.close();
  }
});

it("without a shell nothing is hidden and nothing is shown", async () => {
  const { pin, service, tile } = await settings({ shell: false });
  try {
    expect(await tile()).toEqual([{ id: pin }]);
    await expect(service.show(pin)).rejects.toThrow("Questa finestra non ha una barra laterale");
  } finally {
    service.close();
  }
});

it("once closed, the helper no longer reads the shell's word", async () => {
  const { service, hear, events, pin } = await settings();
  service.close();
  events.length = 0;
  hear({ type: "computers.hidden", hidden: [pin] });
  expect(events).toEqual([]);
});
