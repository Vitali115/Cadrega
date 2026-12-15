import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { idleProbeShell } from "../check-target.mjs";
import { processTimes, interval, framePacing, readCounters } from "./riposo-check.mjs";

test("the idle scene launches the diagnostic target and the bundle uses the ordinary release", () => {
  assert.equal(idleProbeShell, fileURLToPath(new URL("../../target/riposo/cadrega-shell", import.meta.url)));
  const source = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
  assert.match(source("./riposo-check.mjs"), /launchShell\(idleProbeShell,/);
  assert.match(source("./bundle.mjs"), /copyFileSync\(from\.shell \?\? "target\/release\/cadrega-shell"/);
});

test("the process sampler requests arguments only for descendants of this shell", () => {
  const table = (cpu) => [
    "12 1 " + cpu + " /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer",
    "31 30 " + cpu + " /example/Cadrega Helper", "32 30 " + cpu + " /example/Cadrega Helper",
    "21 1 300:00.00 /another/Cadrega Helper", "30 17 " + cpu + " /example/Main",
    "17 1 " + cpu + " /example/cadrega-shell", "40 17 " + cpu + " /example/node",
    "45 1 100:00.00 /some/bin/cargo", "46 21 0:00.05 /another/node",
  ].join("\n");
  const commands = [
    "30 17 /example/Main", "31 30 Helper --type=gpu-process", "32 30 Helper --type=renderer",
    "40 17 node /example/core.mjs", "41 17 Helper --type=renderer",
  ];
  const read = (expected) => (pids) => {
    assert.deepEqual(new Set(pids), new Set(expected));
    return commands.filter((line) => pids.includes(Number(line.split(" ")[0]))).join("\n");
  };
  const first = [30, 31, 32, 40];
  const a = { at: 1000, ...processTimes(table("1:05.00"), 17, read(first)) };
  const b = { at: 11000, ...processTimes(table("1:05.50") + "\n41 17 0:00.01 /example/Cadrega Helper", 17, read([...first, 41])) };
  const u = interval(a, b);
  assert.deepEqual(u.percent, { WindowServer: 5, gpu: 5, pages: 5, helpers: 5, shell: 5, core: 5 });
  assert.equal(u.cpuSeconds.gpu, 0.5);
  assert.equal(u.members.find((m) => m.pid === 31).cpuSeconds, 0.5);
  assert.deepEqual(u.joined, [{ pid: 41, kind: "pages" }]);
  assert.deepEqual(u.parallel, ["cargo"]);
});

test("a shell without children reads no arguments and a reparented PID leaves the sample", () => {
  const root = "17 1 0:00.24 /example/cadrega-shell";
  assert.deepEqual([...processTimes(root, 17, () => assert.fail("empty ps -p")).processes.keys()], [17]);
  const table = root + "\n18 17 0:00.01 /example/Helper\n19 17 0:00.02 /example/Helper";
  const times = processTimes(table, 17, () => "18 1 Helper --type=renderer");
  assert.deepEqual([...times.processes.keys()], [17]);
});

test("counter readings keep empty intervals and count truncated or duplicate records", () => {
  const trace = { records: {}, broken: 0 };
  for (const line of [
    "irrelevant stderr", 'frame.count {"v":1,"label":"fresh-end","sites":[]}',
    'frame.count {"v":1,"label":"fresh-end","sites":[]}', 'frame.count {"v":1,',
    'frame.count {"v":1,"label":"working-end","sites":[["tick","window.rs:42",12]]}',
    'frame.count {"v":1,"label":"used-end","sites":[["draw","x",null]]}',
  ]) readCounters(line,trace);
  assert.equal(trace.broken, 3);
  assert.deepEqual(trace.records, { "fresh-end": [], "working-end": [["tick","window.rs:42",12]] });
});


test("native frame pacing reports real gaps and paint cost separately", () => {
  assert.deepEqual(framePacing([]), { draws: 0, gapMs: null, frameMs: null, sidebarBuildMs: null });
  assert.deepEqual(framePacing(["1.0000 300 1200 7400 9", "1.0083 150 1500 6500 9", "1.0250 200 800 6000 9"]),
    { draws: 3, gapMs: {p50: 8.3, p95: 16.7}, frameMs: {p50: 6.5, p95: 7.4}, sidebarBuildMs: {p50: 0.2, p95: 0.3} });
});
