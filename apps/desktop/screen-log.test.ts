import { t } from "@cadrega/i18n";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, expect, it } from "vitest";
import { actor, granted, localOnly, need, needNow } from "./computer";

/**
 * This Mac's end of the screen's log (docs/connect.md, «La prova a mano»): the viewing process's own
 * words (who it verified or refused, how it ended) go to `connect/screen.log`, beside the host's
 * `host.log`, appended by the process itself through its stderr; bounded at this file and the one
 * before it. powers.ts's real operation, extracted as connect-powers.test.ts does, with a stand-in
 * for the viewing (a script of the test's that says one line on stderr) and the real file system.
 */
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function power(name: string, bindings: Record<string, unknown>) {
  const s = ts.createSourceFile("powers.ts", readFileSync("apps/desktop/powers.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = s.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  if (!declaration) throw Error(name);
  const text = declaration.getText(s).replace(/^export\s+/, "");
  const all = { t, need, needNow, granted, localOnly, actor, isShielded: () => false, ...bindings };
  return new Function(...Object.keys(all), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(all));
}

const KEY = "A".repeat(43);
/** A data folder with one pairing (0600), and the viewing's stand-in: it says its arguments and the bytes of descriptor 3 on stderr. */
function scene() {
  const data = mkdtempSync(join(tmpdir(), "screen-log-"));
  scratch.push(data);
  mkdirSync(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, "connect", "computers", `${KEY}.json`), '{"pairing":1}', { mode: 0o600 });
  const bundle = join(data, "viewing.mjs");
  writeFileSync(bundle, 'import { readFileSync } from "node:fs";\nconsole.error("2026-11-19T00:00:00.000Z connect: " + process.argv.slice(2, 6).join(" ") + " " + readFileSync(3, "utf8"));\n');
  // The viewing's door (processes.ts `screenViewing`) starts this installation's Connect module,
  // which a test's process does not have: a stand-in door starts the stand-in the same way (the
  // pairing's file named, its descriptor as 3, the words to the given descriptor). What the real door
  // starts is checked from the built bundle (scripts/shell/bundle-check.mjs, «Schermo»).
  const screenViewing = (pairing: string, descriptor: number, words: number | "ignore") =>
    spawn(process.execPath, [bundle, "screen", "--computer", pairing, "--computer-fd", "3", "--until-stdin-ends"], { stdio: ["pipe", "pipe", words, descriptor] });
  const start = power("startScreenViewer", {
    screenViewing,
    join,
    mkdirSync,
    existsSync,
    statSync,
    lstatSync,
    renameSync,
    openSync,
    closeSync,
    fsConstants,
    SCREEN_LOG_MAX: 256,
    connectEnvironment: (extra: Record<string, string>) => ({ PATH: "/usr/bin:/bin", ...extra }),
  });
  return { data, bundle, start };
}
const SAID = `2026-11-19T00:00:00.000Z connect: screen --computer PAIRING --computer-fd {"pairing":1}\n`;

it("«Schermo»'s viewing gets its pairing by descriptor (3), as the client does, and writes its words to connect/screen.log (0600), the file moving to screen.log.1 past its bound", async () => {
  const { data, start } = scene();
  const key = KEY;
  const said = SAID.replace("PAIRING", join(data, "connect", "computers", `${KEY}.json`));
  const log = join(data, "connect", "screen.log");
  const run = async () => {
    const child = await start(actor(), data, key);
    child.stdin.end();
    await once(child, "exit");
  };
  await run();
  expect(readFileSync(log, "utf8")).toBe(said);
  expect(statSync(log).mode & 0o777).toBe(0o600);
  await run();
  expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toHaveLength(2);
  // Past the bound, the next viewing starts a new file; the one before is kept, once.
  writeFileSync(log, "x".repeat(300));
  await run();
  expect(readFileSync(`${log}.1`, "utf8")).toBe("x".repeat(300));
  expect(readFileSync(log, "utf8")).toBe(said);
});

it("a pairing reached through a link, at any level, is refused before anything starts", async () => {
  for (const where of ["file", "computers", "connect"] as const) {
    const { data, start } = scene();
    const elsewhere = mkdtempSync(join(tmpdir(), "screen-elsewhere-"));
    scratch.push(elsewhere);
    const real = where === "file" ? join(data, "connect", "computers", `${KEY}.json`) : where === "computers" ? join(data, "connect", "computers") : join(data, "connect");
    renameSync(real, join(elsewhere, "moved"));
    symlinkSync(join(elsewhere, "moved"), real);
    await expect(start(actor(), data, KEY), where).rejects.toThrow("Questo computer non è abbinato qui");
    // Nothing was written through the link either (the log comes after the pairing).
    if (where === "connect") expect(existsSync(join(elsewhere, "moved", "screen.log"))).toBe(false);
  }
});

it("refuses Screen Sharing in a check before opening the pairing or starting the client", async () => {
  const start = power("startScreenViewer", {
    isShielded: () => true,
    failShield: (why: string) => { throw new Error(why); },
  });
  // There are no bindings for opening the file or for spawning the viewer.
  await expect(start(actor(), "/unused", KEY)).rejects.toThrow("start Screen Sharing client");
});

it("the viewing process dates its own words (main.ts `screen`)", () => {
  const main = readFileSync("packages/connect/src/main.ts", "utf8");
  const screen = main.slice(main.indexOf("async function screen()"), main.indexOf("async function host()"));
  expect(screen).toContain("const said = (line: string) => console.error(`${new Date().toISOString()} ${line}`);");
  expect(screen).toMatch(/log: said,/);
});
