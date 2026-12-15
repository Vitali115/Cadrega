// The cold start's splash on the real window (apps/shell/src/splash.rs): a release shell started
// cold on throwaway data, shielded (behind the desktop, never the focus or the pointer), with the
// splash asked for by name, the window filmed from its first frame, and its picture once the
// splash has gone. What the shell said of the start (`avvio: splash …` lines) becomes the timings.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/avvio-check.mjs [scene=nuova|chat] [out=<folder>] [hold=<s>|x<exit>]
//        [splash=1|0] [film=1|0] [still=1] [rest=<s>] [after=<s>] [riposo=1 place=<dx>,<dy>]
//
// nuova: an empty archive, the new chat's page in front (its composer is the launcher).
// chat:  forty chats, the first in front, laid out on the native timeline with its composer.
// hold:  `CADREGA_SHELL_SPLASH_AT`: a moment held for its picture (`0.35`: the mark traced;
//        `1.8`: the shimmer while it waits; `x0.5`: the iris half open on the app).
// splash=0: the same start without it, the ground to compare the rest with.
// film=0:   no film (its encoding would weigh on the rest read after it).
// rest:  seconds after the splash has gone (or after the start, without it) over which the
//        shell's CPU and threads are read at rest.
// riposo=1: the rest read as the app has it, with no picture asked (`--shot` draws a frame every
//        40 ms): the window moved into sight by `place=<dx>,<dy>` (a free area of a display, the
//        window still behind the desktop), the frames it draws counted (`CADREGA_FRAME_LOG`)
//        between two `say` lines, then ⌘Q. Its film is off.
//
// Writes <out>/<scene>-<label>/: film/ (the window, 60 samples a second for three seconds from
// the moment it showed), fine.png (the window once the splash is gone), avvio.json (timings,
// rest), shell.log.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { CheckProcesses } from "../check-processes.mjs";
import { createCheckData, launchShell } from "../check-shell.mjs";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const scene = option("scene", "nuova");
const held = option("hold", "");
// still=1: the Reduce Motion variant (`CADREGA_SHELL_SPLASH_STILL`).
const still = option("still", "0") === "1";
const splash = option("splash", "1");
const restSecs = Number(option("rest", "6"));
// The film's 180 pictures are encoded on the shell's own thread for seconds: off for a run that
// reads the rest.
const riposo = option("riposo", "0") === "1";
const film = option("film", "1") === "1" && splash === "1" && !riposo;
const place = option("place", "");
// after: the rest is read no earlier than this many seconds after the launch, so a run with the
// splash and one without read the same moment of the app's life.
const after = Number(option("after", "0"));
const label = option("label", `${still ? "fermo-" : ""}${held ? `hold-${held}` : splash === "1" ? (option("film", "1") === "1" && !riposo ? "vivo" : "riposo") : "senza"}${riposo ? "-quieto" : ""}`);
const out = resolve(option("out", ".test-data/avvio"), `${scene}-${label}`);
const bin = resolve(option("bin", "target/release/cadrega-shell"));
assert(["nuova", "chat"].includes(scene), `scene=${scene}: nuova or chat`);

/** Forty chats in four projects, the newest first (the archive's own table, as the core reads it). */
function seed(data) {
  const ids = Array.from({ length: 40 }, () => randomUUID());
  const db = new DatabaseSync(join(data, "cadrega.sqlite"));
  try {
    db.exec("CREATE TABLE conversations(id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL); BEGIN");
    const put = db.prepare("INSERT INTO conversations VALUES (?, ?, ?)");
    const now = Date.now() - 3600000;
    for (const [i, id] of ids.entries()) {
      const cwd = join(data, "progetto-" + (i % 4));
      mkdirSync(cwd, { recursive: true });
      const at = now - i * 60000;
      const c = { id, cwd, title: `Chat di prova ${i + 1}`, provider: "demo", model: "", state: "completed",
        runId: null, updatedAt: at, createdAt: at, seen: 1, outcome: 1, permissions: { demo: "ask" } };
      put.run(id, JSON.stringify(c), at);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return ids;
}

/** The process's CPU seconds and thread count, read by ps. */
function usage(pid) {
  const time = execFileSync("/bin/ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim();
  const cpu = time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  const threads = execFileSync("/bin/ps", ["-M", "-p", String(pid)], { encoding: "utf8" }).trim().split("\n").length - 1;
  return { cpu, threads };
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const data = createCheckData();
const ids = scene === "chat" ? seed(data) : [];
const groups = new CheckProcesses();
const lines = [];
const timings = {};
let goneAt;
let filmed = false;
const started = performance.now();
// The picture that ends the run comes after everything else here (its own clock, from the start);
// a quiet rest instead waits for this script's word and ends with ⌘Q.
const go = (name) => join(data, "go-" + name);
const steps = [
  ...(place ? [`place ${place.split(",").join(" ")}`] : []),
  `await ${go("rest")}`, "say rest-start", `wait ${restSecs * 1000}`, "say rest-end", `await ${go("quit")}`, "key cmd-q",
];
const frames = join(data, "frames.log");
const args = riposo
  ? [...(ids.length ? ["--chat", ids[0]] : []), "--input", steps.join("; "), "--", "--use-mock-keychain"]
  : [...(ids.length ? ["--chat", ids[0]] : []), "--shot", join(out, "fine.png"), String(30 + restSecs), "--", "--use-mock-keychain"];
const shell = launchShell(bin, args, {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_CHECK: "1",
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_DATA_DIR: data,
    CADREGA_WORKSPACE: data,
    CADREGA_BOTS_DIR: join(data, "bots"),
    CADREGA_CHATS_DIR: join(data, "chats"),
    CADREGA_SHELL_SIZE: "1450x950",
    CADREGA_USAGE: "0",
    CADREGA_SHELL_SPLASH: splash,
    ...(film ? { CADREGA_SHELL_SPLASH_FILM: join(out, "film") } : {}),
    ...(held ? { CADREGA_SHELL_SPLASH_AT: held } : {}),
    ...(still ? { CADREGA_SHELL_SPLASH_STILL: "1" } : {}),
    ...(riposo ? { CADREGA_FRAME_LOG: frames } : {}),
    TMPDIR: process.env.TMPDIR,
  },
});
groups.record(shell);
const gone = new Promise((done) => shell.once("exit", (code, signal) => done({ code, signal })));
const said = new Map();
const countFrames = () => {
  try {
    return readFileSync(frames, "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};
createInterface({ input: shell.stderr }).on("line", (line) => {
  lines.push(line);
  const say = /^say (rest-start|rest-end): window active (true|false), in sight (true|false)/.exec(line);
  if (say) said.set(say[1], { at: performance.now(), frames: countFrames(), sight: say[3] === "true", ...usage(shell.pid) });
  // The film's pictures are encoded after its three seconds: the rest is read once they are written.
  if (/^film .*: \d+ samples in \d+ ms$/.test(line)) filmed = true;
  const m = /^avvio: splash (.+?) at (\d+) ms \(story ([\d.]+) s\)$/.exec(line);
  if (m) {
    timings[m[1]] = { ms: Number(m[2]), story: Number(m[3]) };
    if (m[1] === "gone" || m[1] === "taken away") goneAt = performance.now();
  }
});
const result = { scene, label, held: held || null, splash: splash === "1", timings };
try {
  // At rest: once the splash has gone (or, without it, a moment after the start), the shell read
  // over `rest` seconds.
  const until = performance.now() + 20000;
  while (splash === "1" && !held && goneAt === undefined && performance.now() < until) await delay(50);
  if (splash === "1" && !held) assert(goneAt !== undefined, "the splash never went");
  while (film && !filmed && performance.now() < until + 25000) await delay(50);
  await delay(held ? 3000 : riposo ? 2000 : 1500);
  while (performance.now() < started + after * 1000) await delay(50);
  if (riposo) {
    // The rest between the script's two lines, read when each is said.
    writeFileSync(go("rest"), "");
    while (!said.has("rest-end") && performance.now() < until + 40000 + restSecs * 1000) await delay(50);
    const [a, b] = [said.get("rest-start"), said.get("rest-end")];
    assert(a && b, "the script never said its rest");
    const seconds = (b.at - a.at) / 1000;
    result.rest = {
      seconds: Number(seconds.toFixed(2)),
      inSight: [a.sight, b.sight],
      framesPerSecond: Number(((b.frames - a.frames) / seconds).toFixed(2)),
      frames: b.frames - a.frames,
      cpuPercent: Number(((b.cpu - a.cpu) / seconds * 100).toFixed(2)),
      threads: [a.threads, b.threads],
    };
    writeFileSync(go("quit"), "");
  } else {
    const before = usage(shell.pid);
    await delay(restSecs * 1000);
    const after = usage(shell.pid);
    result.rest = { seconds: restSecs, cpuPercent: Number(((after.cpu - before.cpu) / restSecs * 100).toFixed(2)), threads: [before.threads, after.threads] };
  }
  const exit = await Promise.race([gone, delay(60000).then(() => ({ timeout: true }))]);
  assert.deepEqual(exit, { code: 0, signal: null }, "the checked shell did not quit cleanly");
} finally {
  assert(await groups.stop(), "a supervised process remains");
  result.wall = Math.round(performance.now() - started);
  try {
    result.film = readdirSync(join(out, "film")).filter((name) => name.endsWith(".png")).length;
  } catch {
    result.film = 0;
  }
  writeFileSync(join(out, "shell.log"), lines.join("\n") + "\n");
  writeFileSync(join(out, "avvio.json"), JSON.stringify(result, null, 2) + "\n");
  rmSync(data, { recursive: true, force: true });
}
console.log(JSON.stringify(result, null, 2));
