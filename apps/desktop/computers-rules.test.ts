import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { CORE_ROUTES } from "../../packages/shared/src/core-routes";
import { POWERS, actor, need, setComputer } from "./computer";

/**
 * Who may call what Settings › Computer adds (docs/connect.md, «Il Computer dall'app»): nothing a
 * paired machine could not call before becomes callable. The calls are the helper's private IPC
 * (`computers.*`), each behind one gate, and none is a route of the core, which a paired machine
 * reaches through the host.
 */
const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
const preload = readFileSync(new URL("./preload.ts", import.meta.url), "utf8");

it("every computers.* call is registered in one loop, behind the gate, and the gate is the app's main frame and computer.admin", () => {
  // The only registrations of computers.* are the loop's.
  expect(main.match(/ipcMain\.(handle|on|once|handleOnce)\(\s*[`"']computers\./g)).toEqual(["ipcMain.handle(`computers."]);
  const loop = /for \(const \[name, handle\] of Object\.entries\(handlers\)\)\s*ipcMain\.handle\(`computers\.\$\{name\}`, async \(event, \.\.\.args: unknown\[\]\) => \{\s*const done = helperWork\.begin\("computers request"\);\s*try \{\s*await allowed\(event\);\s*return await handle\(\.\.\.args\);\s*\} finally \{\s*done\(\);\s*\}\s*\}\);/;
  expect(main).toMatch(loop);
  const gate = /const allowed = async \(event: Electron\.IpcMainInvokeEvent\) => \{\s*if \(!isApp\(event\.sender\) \|\| event\.senderFrame !== event\.sender\.mainFrame\) throw [^;]+;\s*await need\("computer\.admin", actor\(\)\);\s*\};/;
  expect(main).toMatch(gate);
  // A window on another Computer is refused, whoever asks.
  expect(POWERS["computer.admin"].rule).toBe("refused");
});

it("the preload offers computers only in this Mac's own window", () => {
  expect(preload).toMatch(/computers: COMPUTER \? undefined : \{/);
});

it("none of it is a route of the core: the registry the Connect host forwards from has nothing of Settings › Computer", () => {
  const paths = CORE_ROUTES.map((r) => JSON.stringify(r)).join("\n");
  for (const word of ["computers", "supervis", "reachable", "pairing", "bridge", "connect/settings", "trust"]) expect(paths, word).not.toContain(word);
});

/** Every product source of the repository (no test, no build). */
function sources(dir: string, root: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) return [];
    if (statSync(path).isDirectory()) return sources(path, root);
    return /\.(m|c)?tsx?$/.test(name) && !/\.test\.|\.d\.ts$/.test(name) ? [relative(root, path)] : [];
  });
}

it("the host's switch is private to the desktop link: connect.reconcile only in the core's module and the helper's adapter, never a route; no connect.rotate any more", () => {
  const root = join(__dirname, "../..");
  const naming = ["apps", "packages", "services"].flatMap((top) => sources(join(root, top), root)).filter((file) => /connect\.(reconcile|rotate)/.test(readFileSync(join(root, file), "utf8")));
  expect(naming.sort()).toEqual(["apps/desktop/main.ts", "packages/core/src/connect-host.ts"]);
  // «Cambia stanza» is not in the app (the owner's decision after GPT-6.2 Astra's fifth reading).
  for (const file of naming) expect(readFileSync(join(root, file), "utf8")).not.toMatch(/connect\.rotate/);
  // The core serves them on the desktop link alone (connect-host.ts serveConnectOnLink), never in /rpc.
  expect(readFileSync(join(root, "packages/core/src/server.ts"), "utf8")).toMatch(/serveConnectOnLink\(desktop, connect[,)]/);
  const engine = readFileSync(join(root, "packages/core/src/engine.ts"), "utf8");
  expect(engine).not.toMatch(/connect\.(reconcile|rotate)|connectHost/);
});

it("the places' private word (delivery 2: the «Cadrega projects» folder; the owner's change of the folders for the other Computers) is the desktop link's alone: connect.places only in the core's module and the helper's adapter, never a route", () => {
  const root = join(__dirname, "../..");
  const naming = ["apps", "packages", "services"].flatMap((top) => sources(join(root, top), root)).filter((file) => /connect\.places/.test(readFileSync(join(root, file), "utf8")));
  expect(naming.sort()).toEqual(["apps/desktop/main.ts", "packages/core/src/connect-host.ts"]);
  // Adding and removing a folder are calls of Settings › Computer, behind the same gate (computer.admin), and this Mac's own window only (localOnly).
  const main = readFileSync(join(root, "apps/desktop/main.ts"), "utf8");
  for (const name of ["addFolderRoot", "removeFolderRoot"]) {
    expect(main).toMatch(new RegExp(`\\b${name}: \\(path\\) => ownFolders\\(`));
    expect(preload).toMatch(new RegExp(`${name}: \\(.*ipcRenderer\\.invoke\\("computers\\.${name}"`));
  }
});

it("the screen's private commands (who looks, the stop) are the desktop link's alone, like the switch: connect.screen.* only in the core's module and the helper's adapter, never a route", () => {
  const root = join(__dirname, "../..");
  const naming = ["apps", "packages", "services"].flatMap((top) => sources(join(root, top), root)).filter((file) => /connect\.screen/.test(readFileSync(join(root, file), "utf8")));
  expect(naming.sort()).toEqual(["apps/desktop/main.ts", "packages/core/src/connect-host.ts"]);
  // The screen's switch, its stop and «Schermo» are calls of Settings › Computer, behind the same gate (computer.admin).
  const main = readFileSync(join(root, "apps/desktop/main.ts"), "utf8");
  for (const name of ["setScreen", "stopScreen", "openScreen", "closeScreen"]) {
    expect(main).toMatch(new RegExp(`\\b${name}: \\(`));
    expect(preload).toMatch(new RegExp(`${name}: \\(.*ipcRenderer\\.invoke\\("computers\\.${name}"`));
  }
  // The viewing process and Screen Sharing are started by powers.ts's operations only, each asking the table first.
  const powers = readFileSync(join(root, "apps/desktop/powers.ts"), "utf8");
  for (const op of ["startScreenViewer", "showScreenViewer"]) expect(powers).toMatch(new RegExp(`export async function ${op}\\(who: Actor[^)]*\\)[^{]*\\{\\s*await need\\("computer\\.admin", who\\);`));
});

it("«Mostra» on a Computer hidden from the sidebar is a computers.* call like the others: the loop's, behind the same gate, offered only in this Mac's own window", () => {
  expect(main).toMatch(/\bshow: \(id\) => service\.show\(text\(id\)\),/);
  expect(preload).toMatch(/show: \(id: string\) => ipcRenderer\.invoke\("computers\.show", id\)/);
  // What it says to the shell is the helper's own message, never anything the page wrote but the pin.
  expect(main).toMatch(/sidebar: helper,/);
});

// Last: once a window knows it is on another Computer, it stays so for the rest of the file.
it("a window on another Computer is refused computer.admin, so «Mostra» too", async () => {
  await expect(need("computer.admin", actor())).resolves.toBeUndefined();
  setComputer("Mac mini");
  await expect(need("computer.admin", actor())).rejects.toThrow("Una finestra su «Mac mini» non può rendere raggiungibile questo Mac");
});
