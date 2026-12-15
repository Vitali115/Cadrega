// A real, active macOS window: clicking a popover must not give it the keyboard and
// close it on the shell's blur before mouse-up chooses the row. Inactive --shot checks
// miss that regression. Uses the synthetic corpus, never the person's chats or models.
//
// node scripts/shell/transcript-menu-check.mjs [path/to/cadrega-shell]
import { launchShell } from "../check-shell.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const binary = resolve(process.argv[2] ?? join(root, "target/release/cadrega-shell"));
const out = mkdtempSync(join(tmpdir(), "cadrega-transcript-menu-"));
const corpus = join(out, "corpus");
execFileSync(process.execPath, [join(root, "scripts/shell/timeline-corpus.mjs"), corpus], { cwd: root, stdio: "pipe" });
const results = [];

async function launch(name, data, chat, steps, view) {
  const shot = join(out, `${name}.png`);
  const input = ["wait 4500", "activate", "wait 250", `say ${name}-before`, ...steps, "wait 1000", `say ${name}`].join("; ");
  const env = { ...process.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: data,
    CADREGA_NATIVE_TIMELINE: "1", CADREGA_DEMO: "1", CADREGA_FROZEN_RUNS: "1",
    CADREGA_SHELL_CHECK: "1", CADREGA_SHELL_SIZE: "1450x950" };
  delete env.CADREGA_SHELL_QUIET;
  const child = launchShell(binary, ["--chat", chat, "--input", input, "--shot", shot, "10"], { cwd: root, env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (s) => { log += s; });
  child.stderr.on("data", (s) => { log += s; });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 25_000);
  try {
    const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
    writeFileSync(join(out, `${name}.log`), log);
    assert.equal(code, 0, `${name}: shell failed; see ${out}`);
    assert.match(log, new RegExp(`say ${name}-before: window active true,`), `${name}: the check must start with an active window`);
    assert.match(log, new RegExp(`say ${name}: window active true, transcript ${view},`), `${name}: wrong live view or the menu took the keyboard; see ${out}`);
    assert.match(log, /popovers in sight: 0/, `${name}: the selection did not dismiss its menu`);
    return JSON.parse(readFileSync(join(data, "appearance.json"), "utf8"));
  } finally { clearTimeout(timeout); }
}

for (const location of ["header", "tab"]) {
  for (const [index, view] of ["compact", "reasoning", "detailed"].entries()) {
    const name = `${location}-${view}`;
    const data = join(out, name);
    execFileSync("cp", ["-cR", join(corpus, "data"), data]);
    const appearance = JSON.parse(readFileSync(join(data, "appearance.json"), "utf8"));
    appearance.transcriptView = "reasoning";
    appearance.transcriptViews = { "corpus-lavoro": view === "detailed" ? "compact" : "detailed", "corpus-codex": "compact" };
    writeFileSync(join(data, "appearance.json"), JSON.stringify(appearance));
    const tab = location === "tab";
    const open = tab ? ["key shift-cmd-f", "wait 1500", "click 470 25", "wait 350", "click 642 25"] : ["click 1335 25"];
    const x = tab ? 980 : 1100, y = 252 + 33 * index;
    const steps = [...open, "wait 400", `move ${tab ? 730 : 1250} 250`, "wait 300", `move ${x} ${y}`, "wait 300",
      // `click` deliberately targets the main window in script.rs; down/up route to the
      // topmost popover, as the person's press does, and exercise AppKit's key transition.
      `down ${x} ${y}`, "wait 70", `up ${x} ${y}`];
    const saved = await launch(name, data, "corpus-lavoro", steps, view);
    assert.equal(saved.transcriptView, "reasoning", `${name}: changed the global default`);
    assert.deepEqual(saved.transcriptViews, { ...(view === "reasoning" ? {} : { "corpus-lavoro": view }), "corpus-codex": "compact" }, `${name}: changed another chat or lost the choice`);
    results.push(name);
    console.log(`PASS ${name}: live view, focus, saved choice; default and other chat unchanged`);
    if (name === "header-detailed") {
      await launch("reopened", data, "corpus-lavoro", [], "detailed");
      await launch("other-chat", data, "corpus-prosa", [], "reasoning");
      results.push("reopened", "other-chat");
      console.log("PASS reopened and other-chat: saved override persists, another chat follows the default");
    }
  }
}
writeFileSync(join(out, "report.json"), JSON.stringify({ binary, results }, null, 2) + "\n");
console.log(`Evidence: ${out}`);
