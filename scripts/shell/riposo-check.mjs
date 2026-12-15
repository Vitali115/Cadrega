// CPU time and native frames in one audited window with a fresh profile and a demo core.
// Run through check-audit.mjs riposo <new output directory> <frontmost PID>.
// A build with --features frame-probe adds the individual callers to the same intervals.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CheckProcesses } from "../check-processes.mjs";
import { idleProbeShell } from "../check-target.mjs";
import { checkFailure, createCheckData, launchShell } from "../check-shell.mjs";
import { hold, removeHeld } from "../../packages/shared/src/held.ts";

const seconds = (t) => t.split(":").reduce((sum, part) => 60 * sum + Number(part), 0);
const round = (n) => Number(n.toFixed(2));

function ownedCommands(pids) {
  try {
    return execFileSync("/bin/ps", ["-ww", "-p", pids.join(","), "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 << 20 });
  } catch (error) {
    // Children can exit between the tree snapshot and the targeted read.
    if (error.status === 1) return error.stdout ?? "";
    throw error;
  }
}

export function processTimes(table, root, readCommands = ownedCommands) {
  const rows = table.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.+)$/.exec(line)).filter(Boolean);
  const ours = new Set([root]);
  for (let last = 0; last !== ours.size;) {
    last = ours.size;
    for (const [, pid, parent] of rows) if (ours.has(+parent)) ours.add(+pid);
  }
  const descendants = [...ours].filter((pid) => pid !== root);
  const commands = new Map();
  if (descendants.length) {
    for (const line of readCommands(descendants).split("\n")) {
      const owned = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (owned) commands.set(+owned[1], { parent: +owned[2], args: owned[3] });
    }
  }
  const processes = new Map(), parallel = new Set();
  for (const [, pid, parent, cpu, executable] of rows) {
    const server = executable === "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer";
    if (!ours.has(+pid) && !server) {
      const name = basename(executable);
      if (["cargo", "rustc", "vitest", "tsc"].includes(name)) parallel.add(name);
      continue;
    }
    let kind = "shell";
    if (server) kind = "WindowServer";
    else if (+pid !== root) {
      const child = commands.get(+pid);
      if (child?.parent !== +parent) continue;
      kind = child.args.includes("--type=gpu-process") ? "gpu" : child.args.includes("--type=renderer") ? "pages"
        : child.args.includes("core.mjs") ? "core" : "helpers";
    }
    processes.set(+pid, { kind, seconds: seconds(cpu) });
  }
  return { processes, parallel: [...parallel] };
}

function snapshot(pid) {
  const table = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,time=,comm="], { encoding: "utf8", maxBuffer: 64 << 20 });
  return { at: performance.now(), ...processTimes(table, pid) };
}

export function interval(a, b) {
  const wall = (b.at - a.at) / 1000, cpu = {}, count = {}, joined = [], left = [], members = [];
  for (const [pid, p] of b.processes) {
    count[p.kind] = (count[p.kind] ?? 0) + 1;
    const first = a.processes.get(pid);
    if (!first) { joined.push({ pid, kind: p.kind }); continue; }
    const seconds = round(p.seconds - first.seconds);
    members.push({ pid, kind: p.kind, cpuSeconds: seconds });
    cpu[p.kind] = (cpu[p.kind] ?? 0) + seconds;
  }
  for (const [pid, p] of a.processes) if (!b.processes.has(pid)) left.push({ pid, kind: p.kind });
  return { seconds: round(wall), cpuSeconds: Object.fromEntries(Object.entries(cpu).map(([k,v]) => [k,round(v)])),
    percent: Object.fromEntries(Object.entries(cpu).map(([k,v]) => [k,round(v * 100 / wall)])), members,
    count, joined, left, parallel: [...new Set([...a.parallel, ...b.parallel])] };
}

// The sidebar's paint timer writes one row per root draw: time in seconds and costs in µs.
export function framePacing(lines) {
  const rows = lines.map((line) => line.split(/\s+/).map(Number));
  const stats = (values) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a,b) => a-b);
    const at = (fraction) => round(sorted[Math.ceil(fraction * sorted.length) - 1]);
    return { p50: at(0.50), p95: at(0.95) };
  };
  return {
    draws: rows.length,
    gapMs: stats(rows.slice(1).map((r,i) => (r[0]-rows[i][0])*1000)),
    frameMs: stats(rows.map((r) => r[3]/1000)),
    sidebarBuildMs: stats(rows.map((r) => r[1]/1000)),
  };
}

const stages = ["fresh", "working", "ended", "approval", "silentfront", "silentaway", "used", "covered"];
// A long-lived workspace's catalogue, made entirely from synthetic rows before
// the checked core opens it. Ended runs, children, failed turns and Bot previews
// must all be safe to leave on screen. The turns we measure use normal core RPCs.
function seed(data) {
  const ids = Array.from({ length: 640 }, () => randomUUID());
  const db = new DatabaseSync(join(data, "cadrega.sqlite"));
  try {
    db.exec("CREATE TABLE conversations(id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL); BEGIN");
    const put = db.prepare("INSERT INTO conversations VALUES (?, ?, ?)");
    const now = Date.now() - 86400000;
    for (const [i, id] of ids.entries()) {
      // Keep the two measured sidebar rows together in either project or recent order.
      const cwd = join(data, "project-" + (i === 1 ? 0 : i % 82));
      mkdirSync(cwd, { recursive: true });
      const at = now - i * 1000, title = "Diagnostic chat " + i;
      const c = { id, cwd, title, provider: "demo", model: "", state: i % 31 === 30 ? "failed" : "completed",
        runId: null, updatedAt: at, createdAt: at, seen: 1, outcome: 1, permissions: { demo: "ask" } };
      if (i >= 440) {
        const parent = ids[i % 40];
        c.orchestra = { parent, root: parent, depth: 1, key: "work-" + i, context: "new", shown: false,
          report: { at, startedAt: at - 2000, runId: "run-" + id, turnId: "turn-" + id, status: c.state } };
      } else if (i >= 405) {
        c.bot = { name: title, label: title, description: "Diagnostic bot", shape: "bean", color: "blue" };
        c.preview = { text: "**Result** with a [local title](about:blank) and some `code`.", at };
        if (i >= 411) c.botDeletedAt = at;
      }
      put.run(id, JSON.stringify(c), at);
    }
    db.exec("COMMIT");
  } finally { db.close(); }
  writeFileSync(join(data, "appearance.json"), JSON.stringify({ transcriptView: "reasoning" }));
  return ids;
}

function script(data, ids) {
  const stage = (name, steps, settle) => [
    "await " + join(data, "go-" + name), ...steps, "wait " + settle, "say " + name, "wait 1200",
    "frame-count " + name + "-start", "beliefs " + name + "-start", "wait 10000",
    "frame-count " + name + "-end", "beliefs " + name + "-end", "say " + name + "-end",
  ];
  return [
    ...stage("fresh", [], 7000),
    ...stage("working", [], 2200),
    ...stage("ended", [], 12000),
    ...stage("approval", [], 3000),
    ...stage("silentfront", [], 2500),
    ...stage("silentaway", ["press chat:" + ids[1], "move -40 -40"], 4000),
    // Re-enter through the silent chat's actual sidebar row, also proving it was in view.
    "await " + join(data, "go-return"), "press chat:" + ids[0], "move -40 -40", "wait 1400", "say returned",
    "await " + join(data, "go-walk"),
    "say opening-start", "pano", "wait 450", "say opening-end", "wait 750",
    "say wheel-start", ...[1,2,3,4,5,0].flatMap((i) => ["p3-browse " + ids[i], "wait 350", "say visit-" + i]), "say wheel-end",
    "pano-tab", "wait 650", "pano-untab", "wait 650", "say closing-start", "pano-close", "wait 450", "say closing-end", "wait 550",
    ...stage("used", [], 12500),
    // End with only the check window ordered out. AppKit must confirm occlusion.
    ...stage("covered", ["cover-for-check"], 3500), "await " + join(data, "go-quit"), "key cmd-q",
  ].join("; ");
}

function readOptional(path) {
  try { return readFileSync(path, "utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; return ""; }
}

export function readCounters(line, trace) {
  if (!line.includes("frame.count ")) return;
  try {
    const r = JSON.parse(line.slice(line.indexOf("frame.count ") + 12));
    assert.equal(r.v, 1);
    assert.match(r.label, /^[a-z]+-(?:start|end)$/);
    assert(Array.isArray(r.sites) && r.sites.every((row) => Array.isArray(row) && row.length === 3 &&
      typeof row[0] === "string" && typeof row[1] === "string" && Number.isSafeInteger(row[2]) && row[2] > 0));
    assert(!Object.hasOwn(trace.records, r.label));
    trace.records[r.label] = r.sites;
  } catch { trace.broken++; }
}

async function run() {
  const out = process.env.CADREGA_CHECK_AUDIT_DIR;
  assert(out, "Run through scripts/check-audit.mjs riposo");
  const data = createCheckData(), held = hold(data), coreFile = join(data, "core"), times = join(data, "frames");
  const groups = new CheckProcesses(), local = new AbortController();
  const signal = AbortSignal.any([checkFailure, local.signal]);
  const interrupt = () => local.abort(new Error("Scene interrupted"));
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, interrupt);
  const marks = new Map(), seen = new Map(), frames = () => readOptional(times).trim().split("\n").filter(Boolean);
  const trace = { records: {}, broken: 0 }, report = { states: {}, visits: [], gestures: {}, trace };
  const gestureStarts = new Map();
  const go = (name) => writeFileSync(join(data, "go-" + name), "");
  const wait = async (read, what, ms = 55000, poll = 100) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      signal.throwIfAborted();
      const v = await read();
      if (v) return v;
      await delay(poll, undefined, { signal });
    }
    throw new Error("Timed out waiting for " + what);
  };
  try {
    const ids = seed(data), first = ids[0];
    const child = launchShell(idleProbeShell, ["--chat", first, "--input", script(data, ids), "--", "--use-mock-keychain"], {
      stdio: ["ignore", "ignore", "pipe"], env: {
        CADREGA_SHELL_SHIELD: "1", CADREGA_SHELL_CHECK: "1", CADREGA_NATIVE_TIMELINE: "1",
        CADREGA_DATA_DIR: data, CADREGA_WORKSPACE: data, CADREGA_BOTS_DIR: join(data, "bots"), CADREGA_CHATS_DIR: join(data, "chats"),
        CADREGA_SHELL_CORE_FILE: coreFile, CADREGA_SIDEBAR_TIMES: times, CADREGA_CHECK_FRAME_COUNTS: "1",
        CADREGA_CHECK_AUDIT_DIR: out, CADREGA_SHELL_SIZE: "1450x950", TMPDIR: process.env.TMPDIR,
      },
    });
    groups.record(child);
    const gone = new Promise((done) => child.once("exit", (code, sig) => {
      done({ code, sig }); local.abort(new Error("Shell exited (" + code + ", " + sig + ")"));
    }));
    createInterface({ input: child.stderr }).on("line", (line) => {
      readCounters(line, trace);
      const say = /^say ([\w-]+): window active false, in sight (true|false), .*?, front (\S+)$/.exec(line);
      if (say) {
        seen.set(say[1], { visible: say[2] === "true", front: say[3] });
        if (say[1].startsWith("visit-")) report.visits.push(say[3]);
        const gesture = /^(opening|wheel|closing)-(start|end)$/.exec(say[1]);
        if (gesture) {
          const rows = frames();
          if (gesture[2] === "start") gestureStarts.set(gesture[1], rows.length);
          else if (gestureStarts.has(gesture[1])) report.gestures[gesture[1]] = framePacing(rows.slice(gestureStarts.get(gesture[1])));
        }
      }
      const m = /^beliefs ([a-z]+-(?:start|end)):/.exec(line);
      if (m) {
        try { marks.set(m[1], { ...snapshot(child.pid), drawn: frames().length }); }
        catch (error) { local.abort(error); }
      }
    });
    const [url, token] = await wait(() => {
      const lines = readOptional(coreFile).trim().split("\n");
      return lines.length >= 2 && lines;
    }, "the checked core endpoint");
    const endpoint = new URL("/rpc", url);
    assert(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1");
    const call = async (command) => {
      const response = await fetch(endpoint, { method: "POST", redirect: "error",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(command), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
      const body = await response.json();
      assert(response.ok && !body.error, command.method + ": " + JSON.stringify(body.error ?? response.status));
      return body.result;
    };

    const work = (id, text) => call({ method: "run.start", conversationId: id, text, selection: { provider: "demo", model: "" } });
    const chats = async () => (await call({ method: "bootstrap" })).conversations;
    const rested = () => wait(async () => !(await chats()).some((c) => c.runId), "all turns to finish", 75000);
    const state = async (name) => {
      go(name);
      const b = await wait(() => marks.get(name + "-end"), name, name === "used" ? 115000 : 55000);
      const a = marks.get(name + "-start"), sensed = seen.get(name);
      const end = await wait(() => seen.get(name + "-end"), "final visibility of " + name);
      assert.equal(end.visible, sensed?.visible, "occlusion changed during " + name);
      assert(a && sensed, "missing state boundaries for " + name);
      const usage = interval(a,b), paints = b.drawn - a.drawn;
      report.states[name] = { ...sensed, ...usage, paints, paintsPerSecond: round(paints / usage.seconds),
        beforeIntervalPaints: a.drawn, pacing: framePacing(frames().slice(a.drawn, b.drawn)), counters: trace.records[name + "-end"] };
      console.log(name, JSON.stringify({ ...report.states[name], counters: undefined, members: undefined }));
      writeFileSync(join(out, "riposo.json"), JSON.stringify(report, null, 2));
      assert.equal(sensed.visible, name !== "covered", "AppKit reported an unexpected occlusion in " + name);
      // A baseline shell without the diagnostic feature can still report paints and process CPU.
      // A partial trace, including a missing end marker, must never count as a zero.
      if (process.env.CADREGA_REST_PLAIN !== "1") {
        for (const edge of ["start", "end"]) assert(Object.hasOwn(trace.records, name + "-" + edge), "missing frame counter " + name + "-" + edge);
        if (name !== "covered") assert(report.states[name].counters.some(([event]) => event === "tick"), "no display ticks in visible " + name);
      }
    };
    await state("fresh");
    assert.equal((await chats()).length, ids.length, "the synthetic catalogue must have loaded");
    await work(first, "agents 18");
    await state("working");
    assert.equal(seen.get("working").front, first, "a demo chat must be in front while it works");
    assert((await chats()).some((c) => c.id === first && c.runId), "the measured turn ended early");
    await rested();
    await state("ended");
    await work(first, "approval");
    const ask = await wait(async () => (await call({ method: "bootstrap" })).approvals.find((a) => a.conversationId === first), "the approval request");
    await state("approval");
    await call({ method: "approval.resolve", id: ask.id, conversationId: first, runId: ask.runId, allow: false });
    await rested();
    await work(first, "silenzio 90 10");
    await delay(30000, undefined, { signal });
    const row = async () => (await chats()).find((chat) => chat.id === first);
    const quietRun = await wait(async () => {
      const chat = await row();
      return chat?.silent === true && chat.runId;
    }, "the demo run's silent catalogue row", 55000, 1000);
    for (const name of ["silentfront", "silentaway"]) {
      await state(name);
      const chat = await row();
      assert.equal(chat.runId, quietRun, "the same open run is measured twice");
      assert.equal(chat.silent, true, "the run must stay silent throughout " + name);
      report.states[name].silentRunId = chat.runId;
      assert.equal(seen.get(name).front, name === "silentfront" ? first : ids[1]);
      assert.equal(seen.get(name + "-end").front, seen.get(name).front);
    }
    go("return");
    assert.equal((await wait(() => seen.get("returned"), "the silent chat's drawn sidebar row")).front, first);
    await wait(async () => {
      const chat = await row();
      return chat?.runId === quietRun && !chat.silent;
    }, "the demo command to resume in the same run", 55000, 1000);
    await rested();
    await work(first, "widget");
    await rested();
    const side = ids[1];
    await call({ method: "workspace.apply", ops: [
      { type: "tool.open", owner: first, tool: "agents", id: randomUUID() },
      { type: "chat.open", owner: first, conversationId: side, title: "Side chat", id: randomUUID() },
    ] });
    go("walk");
    await state("used");
    await state("covered");
    go("quit");
    const exit = await Promise.race([gone, delay(12000, null, { signal }).catch(() => gone)]);
    assert.deepEqual(exit, { code: 0, sig: null }, "the checked shell did not quit cleanly");
    assert.equal(trace.broken, 0, "broken frame counter records");
    assert(stages.every((s) => report.states[s].visible === (s !== "covered")), "occlusion differs from the measured states");
    assert(report.states.working.paints >= 5 && new Set(report.visits).size >= 3,
      "the checked window must draw and visit different conversations");
  } finally {
    try {
      assert(await groups.stop(), "a supervised process remains");
      writeFileSync(join(out, "native-frames.tsv"), readOptional(times));
      removeHeld(held, "the idle-scene profile");
    } finally {
      writeFileSync(join(out, "riposo.json"), JSON.stringify(report, null, 2));
      for (const n of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(n, interrupt);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
