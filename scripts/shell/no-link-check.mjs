// Publication on a volume without hard links, for real (Sol's eleventh reading): a small MS-DOS disk
// image made in a temporary folder of this check's own, attached there (not shown in the Finder),
// detached and removed at the end whatever happens. On it, packages/shared/src/held.ts
// `publishExclusive` and `republish` run as they are, and apps/desktop/powers.ts `startDownload` and
// `downloadEnded` run on their own source (taken out of the file, Electron's `app` standing in for
// the Downloads folder): link answers ENOTSUP there, and the exclusive verified copy must publish.
//
//   node scripts/shell/no-link-check.mjs
//
// Status 0 when every step holds. Nothing outside the temporary folder is touched.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { hold, publishExclusive, removeHeld, republish, stillHeld } from "../../packages/shared/src/held.ts";

const root = resolve(new URL("../..", import.meta.url).pathname);
const dir = realpathSync(mkdtempSync(join(tmpdir(), "cadrega-no-link-check-")));
const dirHeld = hold(dir);
const image = join(dir, "volume.dmg");
const volume = join(dir, "volume");
let failures = 0;
const check = (ok, said) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${said}`);
  if (!ok) failures++;
};
// What a folder holds, without the AppleDouble companions macOS itself keeps beside a present file on
// a volume with no extended attributes (`._name`, the OS's own, removed with the file).
const listing = (folder) => {
  const names = readdirSync(folder);
  return names.filter((name) => !(name.startsWith("._") && names.includes(name.slice(2))));
};
const tool = (args) => spawnSync("/usr/bin/hdiutil", args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, timeout: 60_000 });

let attached = false;
try {
  const made = tool(["create", "-size", "16m", "-fs", "MS-DOS", "-volname", "CADNOLINK", "-layout", "NONE", image]);
  if (made.status !== 0) throw new Error(`hdiutil create: ${made.stderr}`);
  mkdirSync(volume);
  const attach = tool(["attach", "-nobrowse", "-noautoopen", "-mountpoint", volume, image]);
  if (attach.status !== 0) throw new Error(`hdiutil attach: ${attach.stderr}`);
  attached = true;

  // What the volume answers to a hard link.
  writeFileSync(join(volume, "probe"), "probe");
  let answer = "linked";
  try {
    linkSync(join(volume, "probe"), join(volume, "probe-link"));
  } catch (error) {
    answer = error.code;
  }
  check(answer === "ENOTSUP", `the MS-DOS volume answers a hard link with ${answer}`);

  // publishExclusive: published by the exclusive copy, the source gone, nothing else there.
  const pub = join(volume, "pub");
  mkdirSync(pub);
  writeFileSync(join(pub, "made.tmp"), "the finished file ".repeat(20000));
  const published = publishExclusive(hold(join(pub, "made.tmp")), join(pub, "report.pdf"));
  check(readFileSync(join(pub, "report.pdf"), "utf8") === "the finished file ".repeat(20000) && stillHeld(published), "publishExclusive puts the file at its name by an exclusive copy, its bytes the same");
  check(JSON.stringify(listing(pub)) === JSON.stringify(["report.pdf"]), `the source is gone once the copy is verified, nothing left beside it (${readdirSync(pub).join(", ")})`);

  // A name taken: left alone, the source kept.
  writeFileSync(join(pub, "theirs.pdf"), "someone's");
  writeFileSync(join(pub, "made2.tmp"), "another finished file");
  let code = "";
  try {
    publishExclusive(hold(join(pub, "made2.tmp")), join(pub, "theirs.pdf"));
  } catch (error) {
    code = error.code;
  }
  check(code === "EEXIST" && readFileSync(join(pub, "theirs.pdf"), "utf8") === "someone's" && existsSync(join(pub, "made2.tmp")), `a name taken is left alone (${code}), and the source stays`);

  // A still refreshed in place, on the volume.
  writeFileSync(join(pub, "one.tmp"), "one");
  const first = publishExclusive(hold(join(pub, "one.tmp")), join(pub, "still.png"));
  writeFileSync(join(pub, "two.tmp"), "two");
  let refreshed = "";
  try {
    republish(hold(join(pub, "two.tmp")), join(pub, "still.png"), first);
    refreshed = readFileSync(join(pub, "still.png"), "utf8");
  } catch (error) {
    refreshed = `refused: ${error.message}`;
  }
  check(refreshed === "two" && !listing(pub).some((name) => name.startsWith(".cadrega-aside-") || name === "two.tmp" || name === "one.tmp"), `a still refreshed in place there is the new one, nothing set aside left (${refreshed}; ${readdirSync(pub).join(", ")})`);

  // A download whose Downloads folder is the volume: powers.ts's own code.
  const downloads = join(volume, "Downloads");
  mkdirSync(downloads);
  const source = readFileSync(join(root, "apps/desktop/powers.ts"), "utf8");
  const start = source.indexOf("export function startDownload(");
  const end = source.indexOf("/** Whether a download", start);
  if (start < 0 || end < start) throw new Error("apps/desktop/powers.ts no longer has startDownload and downloadEnded where this check looks");
  const deps = { granted: () => true, app: { getPath: () => downloads }, extname, basename, dirname, join, closeSync, openSync, mkdtempSync, hold, stillHeld, statSync, removeHeld, publishExclusive };
  const { startDownload, downloadEnded } = new Function(...Object.keys(deps), stripTypeScriptTypes(source.slice(start, end).replace(/^export /gm, ""), { mode: "strip" }) + "\nreturn { startDownload, downloadEnded };")(...Object.values(deps));
  let staged = "";
  const path = startDownload({}, { setSavePath: (p) => (staged = p), cancel() {} }, "report.pdf");
  writeFileSync(staged, "the downloaded bytes ".repeat(5000), { flag: "wx" });
  const landed = downloadEnded({}, path, true);
  check(landed?.path === path && !landed.failed && readFileSync(path, "utf8") === "the downloaded bytes ".repeat(5000), `a completed download is at its reserved name (${JSON.stringify(landed)})`);
  check(JSON.stringify(listing(downloads)) === JSON.stringify(["report.pdf"]), `its private folder is gone, nothing beside it (${readdirSync(downloads).join(", ")})`);
} catch (error) {
  check(false, error.message);
} finally {
  if (attached) {
    const detach = tool(["detach", volume]);
    if (detach.status !== 0) check(tool(["detach", "-force", volume]).status === 0, `the volume detached (${detach.stderr.trim()})`);
  }
  removeHeld(dirHeld, "the folder this check made");
  check(!existsSync(dir), "the disk image and its folder are gone");
}
process.exit(failures ? 1 : 0);
