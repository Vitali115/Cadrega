// The Panoramica closing must never show the chat without its timeline. There the timeline
// is a picture; at home the list is drawn live. When the picture was a Core Animation layer and
// the list Metal's drawable, the two reached the screen apart: the window showed an empty
// timeline for a frame or more, and holding the picture over the list doubled its lines. The
// picture is now drawn by Metal in the frame (docs/shell.md, back from the Panoramica), so the
// swap is one drawable. A picture at the end cannot see either: the window is filmed through the
// close (`--input`'s `film`), and every sample must have the timeline's text in it. Synthetic
// corpus only.
//
// node scripts/shell/pano-flash-check.mjs [path/to/cadrega-shell]
import { launchShell } from "../check-shell.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const root = fileURLToPath(new URL("../..", import.meta.url));
const binary = resolve(process.argv[2] ?? join(root, "target/release/cadrega-shell"));
const out = mkdtempSync(join(tmpdir(), "cadrega-pano-flash-"));
const corpus = join(out, "corpus");
execFileSync(process.execPath, [join(root, "scripts/shell/timeline-corpus.mjs"), corpus], { cwd: root, stdio: "pipe" });

// The chat alone, the chat as the full view's tab, the chat beside the browser.
const setups = {
  alone: [],
  tab: ["key shift-cmd-f", "wait 900", "click 470 25", "wait 400"],
  browser: ["key shift-cmd-b", "wait 1000"],
};

// The light pixels (text) in the timeline's part of a filmed window: an 8-bit RGB(A) PNG.
function ink(file) {
  const png = readFileSync(file);
  let at = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      assert.ok(body[8] === 8 && channels && body[12] === 0, `${file}: not an 8-bit RGB(A) PNG`);
    }
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const [x0, x1, y0, y1] = [Math.floor(width * 0.3), Math.floor(width * 0.58), Math.floor(height * 0.1), Math.floor(height * 0.8)];
  let previous = Buffer.alloc(stride);
  let light = 0;
  for (let y = 0; y < y1; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const corner = i >= channels ? previous[i - channels] : 0;
      const p = left + up - corner;
      const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const add = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter];
      row[i] = (row[i] + add) & 255;
    }
    if (y >= y0) {
      for (let x = x0; x < x1; x++) {
        const o = x * channels;
        if (0.299 * row[o] + 0.587 * row[o + 1] + 0.114 * row[o + 2] > 80) light++;
      }
    }
    previous = row;
  }
  return light;
}

const failures = [];
for (const [name, setup] of Object.entries(setups)) {
  const data = join(out, name);
  execFileSync("cp", ["-cR", join(corpus, "data"), data]);
  const frames = join(out, `${name}-frames`);
  const input = ["wait 4500", ...setup, `film ${frames} 3000`, "wait 200", "key ctrl-cmd-up", "wait 1000", "key ctrl-cmd-down"].join("; ");
  const env = { ...process.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: data, CADREGA_NATIVE_TIMELINE: "1", CADREGA_DEMO: "1",
    CADREGA_FROZEN_RUNS: "1", CADREGA_SHELL_QUIET: "0.02", CADREGA_PICTURE_LOG: "1", CADREGA_SHELL_SIZE: "1450x950" };
  // The frames are written once filmed: the window stays up long enough for them.
  const child = launchShell(binary, ["--chat", "corpus-lavoro", "--input", input, "--shot", join(out, `${name}.png`), "16"], { cwd: root, env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (s) => { log += s; });
  child.stderr.on("data", (s) => { log += s; });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 40_000);
  const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
  clearTimeout(timeout);
  writeFileSync(join(out, `${name}.log`), log);
  assert.equal(code, 0, `${name}: the shell failed; see ${out}`);
  assert.match(log, /corpus-lavoro: shown at /, `${name}: the Panoramica never showed the chat's picture; see ${out}`);
  assert.match(log, /corpus-lavoro: live at /, `${name}: the chat never came back live; see ${out}`);
  const samples = readdirSync(frames).filter((f) => f.endsWith(".png")).sort().map((f) => ({ at: Number.parseFloat(f), light: ink(join(frames, f)) }));
  assert.ok(samples.length > 100, `${name}: only ${samples.length} samples filmed; see ${out}`);
  const median = [...samples].sort((a, b) => a.light - b.light)[samples.length >> 1].light;
  assert.ok(median > 5000, `${name}: no timeline in the filmed window; see ${frames}`);
  const empty = samples.filter((s) => s.light < median * 0.05);
  console.log(`${name}: ${samples.length} samples, ${empty.length} without the timeline${empty.length ? ` at ${empty.map((s) => `${s.at} ms`).join(", ")}` : ""}`);
  if (empty.length) failures.push(`${name}: ${empty.map((s) => join(frames, `${s.at.toFixed(2).padStart(8, "0")}.png`)).join(", ")}`);
}
assert.deepEqual(failures, [], `the timeline went empty while the Panoramica closed:\n${failures.join("\n")}`);
console.log(`pano flash check: ok (${out})`);
