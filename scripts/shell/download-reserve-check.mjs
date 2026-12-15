import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// A download as apps/desktop/powers.ts makes it (`startDownload`, `downloadEnded`): its name reserved
// exclusively, empty; Electron given a private staging folder beside it (never the name); on
// completion the download put at the reserved name by a primitive that fails if the name is taken
// (link), only if the reservation is still the empty file made, else at a new exclusive name. This
// runs the repository's own Electron, headless (no window, the mock Keychain, a throwaway profile and
// home), on a file served on loopback, and says what is where when the download is done.
//
//   node scripts/shell/download-reserve-check.mjs
//
// Status 0 when the download completed and is at the reserved name, with no second name made and
// nothing left beside it (the staging folder gone).
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hold, removeHeld } from "../../packages/shared/src/held.ts";

const root = resolve(new URL("../..", import.meta.url).pathname);
const electron = join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "cadrega-download-check-")));
const dirHeld = hold(dir);
const main = join(dir, "main.cjs");
writeFileSync(
  main,
  `
const { app, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createServer } = require("node:http");
const dir = process.env.DOWNLOAD_CHECK_DIR;
app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("userData", path.join(dir, "profile"));
app.dock?.hide();
const say = (what) => { console.log("result " + JSON.stringify(what)); app.quit(); };
setTimeout(() => say({ state: "timeout" }), 20000).unref();
app.whenReady().then(() => {
  const folder = path.join(dir, "Downloads");
  fs.mkdirSync(folder);
  const body = Buffer.from("the downloaded bytes, ".repeat(4000));
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Disposition", "attachment; filename=report.pdf");
    response.end(body);
  }).listen(0, "127.0.0.1", () => {
    // The reservation, as powers.ts makes it: created exclusively, empty.
    const reserved = path.join(folder, "report.pdf");
    fs.closeSync(fs.openSync(reserved, "wx", 0o600));
    const before = fs.lstatSync(reserved);
    const staging = fs.mkdtempSync(path.join(folder, ".cadrega-download-"));
    const staged = path.join(staging, "report.pdf");
    session.defaultSession.on("will-download", (_event, item) => {
      item.setSavePath(staged);
      item.once("done", (_done, state) => {
        // Published as downloadEnded does: at the reserved name if it is still the empty file
        // made there, by link (fails on a taken name); else at a new exclusive name.
        const now = (() => { try { return fs.lstatSync(reserved); } catch { return undefined; } })();
        const ours = now && now.ino === before.ino && now.dev === before.dev && now.size === 0;
        let landed = null;
        if (ours) {
          fs.unlinkSync(reserved);
          try { fs.linkSync(staged, reserved); landed = reserved; } catch {}
        }
        for (let n = 2; !landed; n++) {
          const other = path.join(folder, "report (" + n + ").pdf");
          try { fs.linkSync(staged, other); landed = other; } catch {}
        }
        fs.unlinkSync(staged);
        fs.rmdirSync(staging);
        const after = fs.lstatSync(landed);
        say({
          state,
          bytes: fs.readFileSync(landed).equals(body),
          landed: path.basename(landed),
          size: after.size,
          renamedOnto: after.ino !== before.ino,
          listing: fs.readdirSync(folder).sort(),
        });
        server.close();
      });
    });
    session.defaultSession.downloadURL("http://127.0.0.1:" + server.address().port + "/report.pdf");
  });
});
`,
);
const run = spawnSync(electron, [main], {
  env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, TMPDIR: join(dir, "/"), DOWNLOAD_CHECK_DIR: dir },
  encoding: "utf8",
  timeout: 60_000,
});
const line = run.stdout.split("\n").find((l) => l.startsWith("result "));
const result = line ? JSON.parse(line.slice("result ".length)) : { state: "no answer", stderr: run.stderr.slice(-400) };
removeHeld(dirHeld, "the folder this check made");
console.log(JSON.stringify(result));
const ok = result.state === "completed" && result.bytes && result.landed === "report.pdf" && JSON.stringify(result.listing) === JSON.stringify(["report.pdf"]);
console.log(ok ? "ok   Electron wrote into the private staging folder; the download was put at the reserved name by link, no second name, nothing beside it" : "FAIL the download did not end at the reserved name");
process.exit(ok ? 0 : 1);
