// The process and pressure checks for S1 (§28). Run with the same isolated installations,
// mock Keychain and demo provider as guscio-check.mjs.
// node scripts/connect/guscio-review-scene.mjs <pictures> [--from <rig>] [--only=lifecycle,pressure,moveset]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { drawnFooter, footerLine, limitedFooter, liveFooter, materialPicture, offlineFooter, stoppedFooter, suspendedFooter } from "./guscio-footer.mjs";
import { addComputer, alive, asked, coreUp, freePort, heard, instrument, faultTrace as trace, framesFor, needs, press, quit, remoteOf, rig, rpcAt, settled, short, start, until } from "./guscio-rig.mjs";
import { page as pageWith } from "../shell/pill-cdp.mjs";
throw new Error("This check is disabled until it has a shielded launcher: scripts/connect/passo1-check.mjs is the audited form of the S1 scene (docs/shield-checks.md)");

needs();
const args = process.argv.slice(2);
const from = args.includes("--from") ? args[args.indexOf("--from") + 1] : undefined;
const out = resolve(args[0]);
const selected = args.find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
const r = await rig({ from });
const { a, b, gates, pin, temp } = r;
const own = r.chats.portatile[0];
const studioChat = r.chats.studio[0];
const remoteKey = `${pin}/chat/${studioChat.id}`;
const results = [];
let sequence = 0;
const check = (name, pass, detail) => {
  results.push(!!pass);
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const numbers = (rows) => rows.map((line) => Number(line.match(/paired records (\d+)/)?.[1] ?? 0));
const lines = (path) => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
const booted = new Map();
const reads = new Map();
const allowed = new Set(["timeline.page", "executions.list", "chapters.list", "review.summary"]);
const tokenFor = (core) => short(remoteOf(core.token));
const pageReads = (host, chat, since) => asked(host).filter((row) => row.at >= since && reads.get(host)?.has(row.by) && row.method === "timeline.page" && row.names.includes(chat));
function audit(host, since) {
  const requests = asked(host).filter((row) => row.at >= since && reads.get(host)?.has(row.by));
  return { reads: requests.length, writes: requests.filter((row) => row.kind === "rpc" && !allowed.has(row.method)).length };
}

mkdirSync(out, { recursive: true });

async function when(test, label, timeout = 25_000) {
  const more = Date.now() + timeout;
  do {
    const got = await test();
    if (got) return got;
    await wait(100);
  } while (Date.now() < more);
  throw new Error(`timed out waiting for ${label}`);
}

function signal(it, mode, extra = {}) {
  const nonce = `${Date.now()}-${++sequence}`;
  const to = join(it.faults, "command.json");
  const file = to + ".next";
  writeFileSync(file, JSON.stringify({ mode, nonce, ...extra }));
  renameSync(file, to);
  return nonce;
}
async function mode(it, change, extra) {
  const nonce = signal(it, change, extra);
  return when(() => trace(it).find((e) => e.kind === "catalog-mode" && e.nonce === nonce), `${it.label} mode ${change}`);
}
async function processBoot(it, role, since) {
  const event = await when(() => trace(it).findLast((e) => e.kind === "boot" && e.role === role && e.at >= since && alive(e.pid)), `${it.label} ${role} boot`);
  return it.processes.handle(event.pid);
}
async function host(it) {
  const since = Date.now();
  start(it);
  const core = await coreUp(it);
  if (!reads.has(it)) reads.set(it, new Set());
  reads.get(it).add(tokenFor(core));
  booted.set(it, await processBoot(it, "core", since));
  return core;
}
function flags(labels, pictures = {}) {
  const files = new Map(labels.map((name) => [name, join(temp, `review-${name}-${Date.now()}`)]));
  return {
    input: labels.map((name) => `await ${files.get(name)}; say ${name}${pictures[name] ? `; ${framesFor(a.dir, 2)}; picture ${pictures[name]}; picture-material ${materialPicture(pictures[name])}` : ""}`).join("; "),
    async rendered(s, label, expected) {
      const path = pictures[label], material = materialPicture(path);
      await when(() => lines(s.log).includes(`picture ${material}: taken`), `the ${label} material picture`);
      const on = lines(s.log).includes(`material ${material}: on`);
      const off = await drawnFooter(path, expected, a.env.HOME);
      const withGlass = await drawnFooter(material, expected, a.env.HOME);
      return { ok: on && off.ok && withGlass.ok, text: off.text, material: withGlass.text };
    },
    async say(s, label) {
      writeFileSync(files.get(label), "");
      const value = await heard(s.log, new RegExp(`^say ${label}: window`), 25_000);
      if (!value) throw new Error(`no snapshot for ${label}`);
      console.log(value.replace(/^say /, "snapshot "));
      return value;
    },
  };
}
const count = (log, pattern) => lines(log).filter((line) => pattern.test(line)).length;
const leases = (s) => count(s.log, /^paired: «Studio»: a reader's lease asked/);
const granted = (s) => count(s.log, /^paired: «Studio»: its reader granted/);
const endedLease = (s) => count(s.log, /^paired: «Studio»: its reader spent/);
const front = (line) => /, front (\S+)$/.exec(line)?.[1];
const readsHere = (line) => /paired rows [1-9]\d* live true lease true/.test(line) && footerLine(line) === liveFooter && front(line) === remoteKey;
const resumes = (line) => /paired rows [1-9]\d* live false lease false reach Reachable/.test(line) && footerLine(line) === suspendedFooter && front(line) === remoteKey;
const offline = (line) => /paired rows [1-9]\d* live false lease false reach Unreachable/.test(line) && offlineFooter.test(footerLine(line)) && front(line) === remoteKey;
const rss = (s) => Number(execFileSync("ps", ["-p", String(s.pid), "-o", "rss="], { encoding: "utf8" }).trim());

const enable = instrument(r);
enable(a);
enable(b);

async function lifecycle() {
  signal(b, "normal");
  await host(b);
  const steps = flags(["initial", "broker-down", "broker-up", "core-down", "core-up", "silent-down", "silent-up", "reset", "resumed", "offline"], {
    initial: join(out, "footer-live.png"),
    "silent-down": join(out, "footer-riprende.png"),
    reset: join(temp, "review-footer-reset.png"),
    offline: join(out, "footer-non-risponde.png"),
  });
  const started = Date.now();
  const window = start(a, ["--chat", remoteKey, "--input", steps.input]);
  const firstBroker = await processBoot(a, "broker", started);
  await when(() => pageReads(b, studioChat.id, started).length > 0, "initial reader page", 60_000);
  await wait(750);
  const initial = await steps.say(window, "initial");
  const initialDrawn = await steps.rendered(window, "initial", liveFooter);
  check("review setup. Studio is live and read", readsHere(initial) && initialDrawn.ok && numbers([initial])[0] > 0 && leases(window) === 1, `drawn: ${initialDrawn.text}; with material: ${initialDrawn.material}`);

  const crashedBrokerAt = Date.now();
  await mode(b, "silent"); // keep the new broker's baseline waiting so the suspended state can be read
  firstBroker.kill();
  const newBroker = await processBoot(a, "broker", crashedBrokerAt);
  await when(() => trace(b).find((line) => line.kind === "catalog-held" && line.type === "catalog" && line.at >= crashedBrokerAt), "the new broker's held baseline");
  const brokerDown = await steps.say(window, "broker-down");
  check("a/broker. same window with suspended reader and saved rows", firstBroker.pid !== newBroker.pid && resumes(brokerDown) && leases(window) === 1);
  await mode(b, "normal");
  await when(() => pageReads(b, studioChat.id, crashedBrokerAt).length, "read after broker crash");
  await wait(600);
  const brokerUp = await steps.say(window, "broker-up");
  check("a/broker. exactly one replacement lease and a read-only recovery", readsHere(brokerUp) && leases(window) === 2 && audit(b, crashedBrokerAt).writes === 0, `leases ${leases(window)} total, page reads ${pageReads(b, studioChat.id, crashedBrokerAt).length}`);

  const coreCrashAt = Date.now();
  const spentBeforeCoreCrash = endedLease(window);
  const oldCore = booted.get(b);
  oldCore.kill();
  await when(() => endedLease(window) > spentBeforeCoreCrash, "reader revoked after Studio's core crashed", 60_000);
  await wait(1700);
  const coreDown = await steps.say(window, "core-down");
  check("a/core. front and rows stay; the footer says suspended or unreachable", (resumes(coreDown) || offline(coreDown)) && leases(window) === 2);
  await quit(b, 3500);
  await host(b);
  await when(() => pageReads(b, studioChat.id, coreCrashAt).length, "read after Studio core restarted", 60_000);
  await wait(650);
  const coreUpLine = await steps.say(window, "core-up");
  check("a/core. a different core and one replacement lease; zero writes", booted.get(b).pid !== oldCore.pid && readsHere(coreUpLine) && leases(window) === 3 && audit(b, coreCrashAt).writes === 0, `leases ${leases(window)} total, page reads ${pageReads(b, studioChat.id, coreCrashAt).length}`);

  const lastDirectory = trace(a).findLast((e) => e.kind === "directory-request" && e.pid === newBroker.pid);
  const liveCatalog = trace(a).findLast((e) => e.kind === "control-catalog" && e.pid === newBroker.pid && e.pin === pin && e.live);
  const beforeSilence = leases(window);
  const silent = await mode(b, "silent", { heartbeat: true });
  const later = (kind) => trace(a).filter((e) => e.kind === kind && e.pid === newBroker.pid && e.at >= silent.at);
  const suspension = await when(() => later("control-catalog").find((e) => e.pin === pin && !e.live), "the silent directory to suspend", 52_000);
  const traceOrder = trace(a).filter((e) => e.pid === newBroker.pid && e.at >= silent.at);
  const ended = traceOrder.filter((e) => e.kind === "control-ended");
  const endedBeforeCatalog = traceOrder.findIndex((e) => e.kind === "control-ended") <
    traceOrder.findIndex((e) => e.kind === "control-catalog" && e.pin === pin && !e.live);
  const silentLine = await steps.say(window, "silent-down");
  const silentDrawn = await steps.rendered(window, "silent-down", suspendedFooter);
  const elapsed = suspension.at - silent.at;
  const pings = later("ping-ack");
  const suppressed = trace(b).filter((e) => e.kind === "catalog-held" && e.at >= silent.at);
  check("b/silence. TLS kept answering while the directory withheld its heartbeats",
    silent.streams.length === 1 && pings.length >= 2 && pings.every((e) => e.session === lastDirectory?.session) && suppressed.some((e) => e.type === "comment"),
    `session ${lastDirectory?.session}, ${pings.length} PING acknowledgements, ${suppressed.length} held frames/comments`);
  check("b/silence. the deadline revokes the lease before publishing a suspended generation",
    elapsed >= 43_500 && elapsed <= 50_000 && ended.length === 1 && ended[0].why === "generation" && endedBeforeCatalog &&
    suspension.generation.start === liveCatalog?.generation.start && suspension.generation.n === liveCatalog?.generation.n + 1 &&
    resumes(silentLine) && silentDrawn.ok && leases(window) === beforeSilence,
    `${ended[0]?.at - silent.at} ms to lease.ended, ${elapsed} ms to live:false, generation ${liveCatalog?.generation.n} → ${suspension.generation.n}, say: ${footerLine(silentLine)}; drawn: ${silentDrawn.text}; with material: ${silentDrawn.material}`);

  const renewed = await when(() => later("directory-request")[0], "a renewed directory request");
  await when(() => trace(b).find((e) => e.kind === "catalog-held" && e.type === "catalog" && e.at >= silent.at), "the renewed directory's held baseline");
  const released = await mode(b, "normal");
  await when(() => pageReads(b, studioChat.id, silent.at).length, "read after directory silence");
  await wait(450);
  const resumedSilence = await steps.say(window, "silent-up");
  const liveAgain = later("control-catalog").findLast((e) => e.pin === pin && e.live);
  check("b/silence. one fresh stream on the same session restores live rows and one lease; zero writes",
    later("directory-request").length === 1 && renewed.session === lastDirectory?.session &&
    liveAgain?.generation.start === suspension.generation.start && liveAgain?.generation.n === suspension.generation.n &&
    readsHere(resumedSilence) && leases(window) === beforeSilence + 1 && audit(b, silent.at).writes === 0,
    `reopen after ${renewed.at - silent.at} ms, live after ${liveAgain?.at - silent.at} ms (${liveAgain?.at - released.at} ms from release), one new lease, ${audit(b, silent.at).writes} writes`);

  const resetAt = Date.now();
  const beforeReset = endedLease(window);
  const leasesBeforeReset = leases(window);
  const reset = await mode(b, "reset");
  await when(() => endedLease(window) > beforeReset, "lease ended by catalog reset");
  const resetLine = await steps.say(window, "reset");
  const resetAcks = await when(() => trace(a).filter((e) => e.kind === "ping-ack" && e.pid === newBroker.pid && e.at >= resetAt).length, "a PING after reset", 20_000);
  const resetDrawn = await steps.rendered(window, "reset", suspendedFooter);
  check("d. reset while TLS answers revokes the reader and shows the suspended footer", reset.streams.length === 1 && resumes(resetLine) && resetDrawn.ok && resetAcks > 0 && leases(window) === leasesBeforeReset && trace(a).findLast((e) => e.kind === "ping-ack" && e.pid === newBroker.pid)?.session === pings[0]?.session, `leases ${leases(window)}, post-reset PING acknowledgements ${resetAcks}; say: ${footerLine(resetLine)}; drawn: ${resetDrawn.text}`);
  await mode(b, "normal");
  await when(() => pageReads(b, studioChat.id, resetAt).length, "read after directory reset");
  await wait(500);
  const resumed = await steps.say(window, "resumed");
  check("d. a renewed directory brings the chat back under one fresh lease", readsHere(resumed) && leases(window) === leasesBeforeReset + 1 && audit(b, resetAt).writes === 0);

  const beforeOffline = endedLease(window);
  const leasesBeforeOffline = leases(window);
  gates.b.cut();
  await when(() => endedLease(window) > beforeOffline, "Studio cut from the relay");
  await wait(1800);
  const down = await steps.say(window, "offline");
  const offlineDrawn = await steps.rendered(window, "offline", footerLine(down));
  check("a/offline. network loss has a last-seen footer and asks no lease", offline(down) && offlineDrawn.ok && leases(window) === leasesBeforeOffline, `say: ${footerLine(down)}; drawn: ${offlineDrawn.text}; with material: ${offlineDrawn.material}`);
  gates.b.open();
  await when(() => leases(window) === leasesBeforeOffline + 1 && granted(window) === leasesBeforeOffline + 1, "reader recovered before the shell crash", 60_000);

  const shellCrashAt = Date.now();
  const oldWindow = a.processes.handle(window.pid);
  oldWindow.kill();
  await when(() => !alive(newBroker.pid), "the crashed window's broker to leave", 20_000);
  const restart = flags(["shell-up"]);
  const next = start(a, ["--chat", remoteKey, "--input", restart.input]);
  await when(() => pageReads(b, studioChat.id, shellCrashAt).length > 0 && granted(next) > 0, "a read from the restarted window", 60_000);
  await wait(600);
  const reopened = await restart.say(next, "shell-up");
  check("a/shell. new window and broker, Studio core kept, one lease and zero writes", next.pid !== oldWindow.pid && alive(booted.get(b).pid) && readsHere(reopened) && leases(next) === 1 && audit(b, shellCrashAt).writes === 0, `one lease, ${numbers([reopened])[0]} records`);
  await quit(a);
  await quit(b);
}

async function directoryAndLease() {
  signal(a, "normal");
  signal(b, "normal");
  const core = await host(b);
  await mode(b, "before-baseline");
  const steps = flags(["waiting", "read", "overlap"], { waiting: join(out, "footer-senza-baseline.png") });
  const started = Date.now();
  let window = start(a, ["--chat", remoteKey, "--input", steps.input]);
  const bEvents = (kind, since = started) => trace(b).filter((event) => event.kind === kind && event.at >= since);
  const aEvents = (kind, since = started) => trace(a).filter((event) => event.kind === kind && event.at >= since);
  const third = await when(() => bEvents("baseline-trial").find((event) => event.attempt === 3), "third directory attempt");
  const dirs = aEvents("directory-request");
  check("directory. two consecutive pre-baseline resets increase backoff on the same TLS session",
    dirs.length === 3 && dirs.every((event) => event.session === dirs[0].session) &&
    dirs[1].at - dirs[0].at >= 950 && dirs[2].at - dirs[1].at >= 1950,
    `first wait ${dirs[1]?.at - dirs[0]?.at} ms, second wait ${dirs[2]?.at - dirs[1]?.at} ms`);
  await steps.say(window, "waiting");
  const draws = await steps.rendered(window, "waiting", suspendedFooter);
  const expired = await when(() => bEvents("catalog-end").find((event) => event.stream === third.stream), "the pre-baseline deadline", 52_000);
  const baselineWait = expired.at - dirs[2].at;
  check("directory. real heartbeats do not extend the initial 45 s baseline deadline",
    baselineWait >= 43_500 && baselineWait <= 49_000 && bEvents("baseline-heartbeat").length >= 3 && draws.ok,
    `${baselineWait} ms, ${bEvents("baseline-heartbeat").length} beats; drawn: ${draws.text}; with material: ${draws.material}`);
  await when(() => pageReads(b, studioChat.id, expired.at).length, "read after the next baseline", 30_000);
  const live = await steps.say(window, "read");
  check("directory. recovery resumes reading with one lease", readsHere(live) && leases(window) === 1);

  const unicodeAt = Date.now();
  const title = "Scena Unicode A\uD800B";
  await rpcAt(core)({ method: "conversation.rename", conversationId: r.chats.studio[1].id, title });
  const normalized = await when(() => aEvents("wire-title", unicodeAt)[0], "the normalized Unicode catalog row");
  check("catalog. an unpaired unit is replaced without losing the other row", normalized.title === "Scena Unicode A�B" && normalized.total === 2,
    JSON.stringify(normalized));
  await rpcAt(core)({ method: "conversation.rename", conversationId: r.chats.studio[1].id, title: r.chats.studio[1].title });

  const conflictedAt = Date.now();
  await mode(b, "overlap");
  await when(() => bEvents("overlap-sent", conflictedAt)[0], "the overlapping upstream delta");
  const refused = await when(() => aEvents("control-catalog", conflictedAt).find((event) => !event.live), "the catalog suspension");
  const fresh = await when(() => aEvents("control-catalog", conflictedAt).find((event) => event.live), "fresh catalog");
  const after = await steps.say(window, "overlap");
  check("catalog. overlapping delta is refused before any row changes and the fresh baseline restores the reader",
    !aEvents("invalid-delta-forwarded", conflictedAt).length && refused.rows === 2 && fresh.rows === 2 &&
    fresh.generation.n === refused.generation.n && readsHere(after) && leases(window) === 2,
    `rows ${refused.rows} / ${fresh.rows}, generation ${fresh.generation.n}, leases ${leases(window)}`);

  const rpcStart = Date.now();
  await mode(b, "hold-rpc", { remote: tokenFor(core) });
  const four = signal(a, "rpc-four", { pin, chat: studioChat.id });
  try {
    await when(() => bEvents("rpc-held", rpcStart).find((event) => event.count === 4), "the first four concurrent RPCs");
    const fifth = signal(a, "rpc-fifth", { pin, chat: studioChat.id });
    const status = await when(() => aEvents("rpc-status", rpcStart).find((event) => event.nonce === fifth), "the fifth RPC result");
    check("lease. fifth simultaneous RPC gets 429 without entering Studio", status.statuses[0] === 429 && bEvents("rpc-held", rpcStart).length === 4,
      `fifth status ${status.statuses[0]}, forwarded ${bEvents("rpc-held", rpcStart).length}`);
  } finally {
    await mode(b, "normal");
  }
  const replied = await when(() => aEvents("rpc-status", rpcStart).find((event) => event.nonce === four), "the original four RPC results");
  check("lease. all four earlier RPCs complete successfully", replied.statuses.length === 4 && replied.statuses.every((status) => status === 200));

  await quit(a);
  signal(a, "refuse-lease");
  const refuseAt = Date.now();
  const refusals = flags(["limited", "stopped", "reopened"], {
    limited: join(out, "footer-limite.png"),
    stopped: join(out, "footer-sospesa.png"),
  });
  window = start(a, ["--chat", remoteKey, "--input", refusals.input]);
  await when(() => aEvents("fixture-lease-refused", refuseAt)[0], "injected limit refusal");
  await refusals.say(window, "limited");
  const limit = await refusals.rendered(window, "limited", limitedFooter);
  check("footer. limit while live stays refused without asking again in this generation",
    limit.ok && aEvents("fixture-lease-refused", refuseAt).length === 1 && leases(window) === 1,
    `drawn: ${limit.text}; with material: ${limit.material}; leases ${leases(window)}`);

  const stoppedAt = Date.now();
  signal(a, "shell-overlap", { pin });
  await when(() => aEvents("shell-overlap-sent", stoppedAt)[0], "the shell's own overlap guard");
  await wait(500);
  await refusals.say(window, "stopped");
  const stopped = await refusals.rendered(window, "stopped", stoppedFooter);
  check("footer. rejected shell catalog suspends the reader without retrying the same identity", stopped.ok && leases(window) === 1,
    `drawn: ${stopped.text}; with material: ${stopped.material}; leases ${leases(window)}`);
  signal(a, "normal");
  const recoveryAt = Date.now();
  await mode(b, "reset");
  await when(() => bEvents("catalog-held", recoveryAt).find((event) => event.type === "catalog"), "new catalog generation after the explicit reset");
  await mode(b, "normal");
  await when(() => pageReads(b, studioChat.id, recoveryAt).length, "the first read under the new generation");
  const recovering = await refusals.say(window, "reopened");
  check("footer. a fresh generation asks once and reads again", readsHere(recovering) && leases(window) === 2);
}

async function nativeReader() {
  signal(a, "normal");
  signal(b, "normal");
  const core = await host(b);
  const B = r.chats.studio[1];
  const secondKey = `${pin}/chat/${B.id}`;
  const git = (...args) => execFileSync("git", args, {
    cwd: b.workspace,
    env: { HOME: b.env.HOME, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  const story = join(b.workspace, "summary-only.txt");
  git("init", "-q");
  if (!existsSync(story)) {
    writeFileSync(story, "fixture baseline\n");
    git("add", "summary-only.txt");
    git("-c", "user.name=Scene", "-c", "user.email=scene@example.test", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-qm", "Fixture baseline");
  }
  writeFileSync(story, "fixture baseline\n");
  const remoteRpc = rpcAt(core);
  const run = await remoteRpc({ method: "run.start", conversationId: studioChat.id, text: "stress 1" });
  await wait(350);
  writeFileSync(story, "fixture baseline\nsummary of Studio\n");
  check("native summary. the demo turn finishes with a fixture change", await settled(remoteRpc, studioChat.id) === "completed");
  const requests = (since) => asked(b).filter((entry) => entry.at >= since && entry.by === tokenFor(core) &&
    entry.method === "review.summary" && entry.names.includes(studioChat.id));
  const began = Date.now();
  await mode(b, "hold-first-summary", { remote: tokenFor(core), chat: studioChat.id });
  const [goB, goA, doCycles, afterCycles] = ["b", "a", "cycles", "after"].map((name) => join(temp, `native-${name}-${began}`));
  const s = start(a, ["--chat", remoteKey, "--input", [
    framesFor(a.dir, 3),
    `await ${goB}; press chat:${secondKey}; ${framesFor(a.dir, 1)}; say native-b`,
    `await ${goA}; press chat:${remoteKey}; ${framesFor(a.dir, 1)}; say native-a`,
    `await ${doCycles}; hold-ui 5000; await ${afterCycles}; ${framesFor(a.dir, 1)}; say native-recovered`,
  ].join("; ")]);
  try {
    await when(() => trace(b).find((e) => e.kind === "summary-held" && e.at >= began), "a held reply for A");
    const local = await coreUp(a);
    await rpcAt(local)({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: false, groupBy: "project" } }] });
    writeFileSync(goB, "");
    const onB = await heard(s.log, /^say native-b:/, 30_000);
    await mode(b, "normal", { remote: tokenFor(core) });
    await wait(500);
    const returnAt = Date.now();
    writeFileSync(goA, "");
    const onA = await heard(s.log, /^say native-a:/, 30_000);
    await when(() => requests(returnAt).length > 0, "the summary asked again for A", 20_000);
    const answered = await when(() => trace(b).find((e) => e.kind === "summary-result" && e.chat === studioChat.id && e.at >= returnAt), "the replacement summary result");
    check("native summary. A → B → A asks again after a reply arrived off selection",
      front(onB ?? "") === secondKey && front(onA ?? "") === remoteKey && requests(began).length >= 2 && leases(s) === 1 && answered.ok,
      `A RPCs ${requests(began).length}, lease asks ${leases(s)}, files ${answered.files}, run ${run?.runId ?? "demo"}`);

    writeFileSync(doCycles, "");
    await heard(s.log, /^script: HoldUi\(5000\)/, 12_000);
    const cycleAt = Date.now();
    const cycles = signal(a, "reader-cycles", { pin, chat: studioChat.id });
    const events = (kind) => trace(a).filter((e) => e.kind === kind && e.nonce === cycles);
    await when(() => events("reader-cycle-lost").length === 8 && events("reader-cycle-open").length >= 8, "eight openings and losses on the real native reader");
    await when(() => pageReads(b, studioChat.id, cycleAt).length > 0, "the native reader's page refresh after the cycle burst");
    writeFileSync(afterCycles, "");
    const again = await heard(s.log, /^say native-recovered:/, 30_000);
    check("native inbox. a stalled window recovers after eight open/loss cycles under one lease",
      readsHere(again ?? "") && leases(s) === 1 && audit(b, cycleAt).writes === 0,
      `${events("reader-cycle-open").length} opens, ${events("reader-cycle-lost").length} losses, ${pageReads(b, studioChat.id, cycleAt).length} refresh pages`);
  } finally {
    await mode(b, "normal");
  }
}

async function pressure() {
  signal(b, "normal");
  // Pressure is measured with two actual remotes. The replay that forces overflow is separate
  // from the natural load and from the local-switch measurements.
  const third = await addComputer(r, "laboratorio", "Laboratorio", "officina");
  const c = third.computer;
  enable(c);
  signal(c, "normal");
  const [studioCore, labCore] = await Promise.all([host(b), host(c)]);
  const remoteHosts = [[b, studioCore], [c, labCore]];
  const create = (it, core, title) => rpcAt(core)({ method: "conversation.create", cwd: it.workspace, provider: "demo", title });
  const seed = await Promise.all(remoteHosts.map(async ([it, core]) => {
    const chats = [];
    for (let batch = 0; batch < 8; batch++) {
      chats.push(...await Promise.all(Array.from({ length: 16 }, (_, i) => create(it, core, `Carico ${it.label} ${batch * 16 + i}`))));
    }
    return chats;
  }));
  start(a);
  const pCore = await coreUp(a);
  const secondPath = join(a.env.HOME, "pagina");
  mkdirSync(secondPath, { recursive: true });
  const localSecond = await rpcAt(pCore)({ method: "conversation.create", cwd: secondPath, provider: "demo", title: "Seconda chat locale" });
  await rpcAt(pCore)({ method: "sidebar.apply", ops: [own.id, localSecond.id].map((id) => ({ type: "chat.pin", id, pinned: true })) });
  await quit(a);

  const localFrames = join(temp, "review-pressure.frames");
  const warm = flags(["warm"]);
  const after = flags(["after-pressure"]);
  const phase = (name) => join(temp, `review-pressure-${name}-${Date.now()}`);
  const [enterLocal, idleSwitch, loadSwitch, overflow] = ["enter", "idle", "load", "overflow"].map(phase);
  const pic = join(temp, "review-pressure-layout.png");
  const pressureAt = Date.now();
  const input = [
    `${framesFor(a.dir, 3)}; picture ${pic}; ${warm.input}`,
    `await ${enterLocal}; press chat:${own.id}; picture ${pic}; wait 1200; say entered-local`,
    `await ${idleSwitch}; press chat:${localSecond.id}; picture ${pic}; wait 1200; say idle-local`,
    `await ${loadSwitch}; press chat:${own.id}; picture ${pic}; wait 1200; say loaded-local`,
    `await ${overflow}; hold-ui 5000; ${after.input}`,
  ].join("; ");
  const p = start(a, ["--chat", remoteKey, "--input", input], { env: { CADREGA_FRAME_LOG: localFrames } });
  await when(() => pageReads(b, studioChat.id, pressureAt).length, "warm Studio reader before pressure");
  await warm.say(p, "warm");
  writeFileSync(enterLocal, "");
  const entered = await heard(p.log, /^say entered-local: window/, 12_000);
  if (!entered || front(entered) !== own.id) throw new Error("could not bring the first local chat in front");
  const measureDeltas = async () => {
    const nonce = signal(a, "measure");
    return (await when(() => trace(a).find((e) => e.kind === "deltas" && e.nonce === nonce), "broker's delta counts")).counts;
  };
  const beforeRss = rss(p);
  writeFileSync(idleSwitch, "");
  const idleLine = await heard(p.log, /^say idle-local: window/, 12_000);
  const beforeLoad = Date.now();
  const beforeDeltas = await measureDeltas();
  const startFrames = count(localFrames, /^frame /);
  const turns = [studioChat, seed[1][0]];
  await Promise.all(remoteHosts.map(([_, core], index) => rpcAt(core)({ method: "run.start", conversationId: turns[index].id, text: "stress 8" })));
  const long = Promise.all(remoteHosts.map(([_, core], index) => settled(rpcAt(core), turns[index].id, 90_000)));
  const load = Promise.all(remoteHosts.map(async ([_, core], index) => {
    for (let pass = 0; pass < 3; pass++) {
      for (let offset = 0; offset < seed[index].length; offset += 16) {
        await Promise.all(seed[index].slice(offset, offset + 16).map((chat) => rpcAt(core)({ method: "conversation.rename", conversationId: chat.id, title: `${chat.title} — passaggio ${pass}` })));
      }
    }
  }));
  await wait(300);
  const duringRss = rss(p);
  writeFileSync(loadSwitch, "");
  const loadLine = await heard(p.log, /^say loaded-local: window/, 12_000);
  const [completed] = await Promise.all([long, load]);
  const afterRss = rss(p), loadedFrames = count(localFrames, /^frame /) - startFrames;
  const afterDeltas = await measureDeltas();
  const deltaCounts = [pin, third.pin].map((key) => (afterDeltas[key]?.frames ?? 0) - (beforeDeltas[key]?.frames ?? 0));
  const switchMs = (id) => {
    const at = (line) => Number(line.split(" ").at(-1));
    const input = lines(p.log).findLast((line) => line.startsWith(`script: Press("chat:${id}") at `));
    if (!input) return undefined;
    const model = lines(localFrames).find((line) => line.startsWith(`model front ${id} at `) && at(line) >= at(input));
    return model ? at(model) - at(input) : undefined;
  };
  const idleMs = switchMs(localSecond.id), loadedMs = switchMs(own.id);
  check("c. two paired Computers send ordinary catalog changes and finish long demo turns", third.pin !== pin && completed.every((state) => state === "completed") && seed.every((rows) => rows.length === 128) && deltaCounts.every((count) => count > 0), `${seed.length * 128 * 3} renames, catalog delta frames ${deltaCounts.join("/")}, turns ${completed.join(", ")}`);
  console.log(`measure: pressure RSS ${beforeRss}/${duringRss}/${afterRss} KiB (before/during/after); ${loadedFrames} frames in ${Date.now() - beforeLoad} ms; switch idle ${idleMs} ms, under load ${loadedMs} ms`);
  check("c. the local switch stays responsive during remote traffic", !!idleLine && !!loadLine && front(idleLine) === localSecond.id && front(loadLine) === own.id && idleMs >= 0 && loadedMs >= 0 && loadedMs < 2500 && loadedFrames > 0, `idle ${idleMs} ms, under load ${loadedMs} ms, ${loadedFrames} frames`);

  writeFileSync(overflow, "");
  await heard(p.log, /script: HoldUi\(5000\)/, 10_000);
  const replayAt = Date.now();
  const readerNonce = signal(b, "reader-burst", { chat: studioChat.id });
  const nonce = signal(a, "burst", { pin });
  const readerReplay = await when(() => trace(b).find((e) => e.nonce === readerNonce && e.kind.startsWith("burst")), "reader replay", 15_000);
  const replay = await when(() => trace(a).find((e) => e.nonce === nonce && e.kind.startsWith("burst")), "mailbox replay", 15_000);
  const afterward = await after.say(p, "after-pressure");
  await when(() => count(localFrames, /^mailbox resync /) > 0, "one mailbox resync");
  await wait(1000);
  const over = lines(localFrames).filter((line) => /^mailbox overflow /.test(line));
  const resync = count(localFrames, /^mailbox resync /);
  const bounded = over.every((line) => {
    const hit = /held (\d+) frames (\d+) bytes/.exec(line);
    return hit && +hit[1] <= 1024 && +hit[2] <= 4 * 1024 * 1024;
  });
  check("c. overflow remains within the per-Computer bound and coalesces one resync", replay.kind === "burst" && over.length === 1 && bounded && resync === 1 && front(afterward) === own.id, `${replay.frames} replay frames, ${replay.bytes} bytes, ${over.join("; ")}, ${resync} resyncs, RSS ${rss(p)} KiB`);
  await mode(b, "normal");
  const readerResets = count(localFrames, /^reader inbox reset /);
  check("c. reader stream overflow yields one Reset and a page refresh under the same lease", readerReplay.kind === "burst" && readerReplay.frames === 2400 && readerResets === 1 && leases(p) === 1 && pageReads(b, studioChat.id, replayAt).length === 1, `${readerReplay.frames} pushes, ${readerResets} resets, ${pageReads(b, studioChat.id, replayAt).length} page reads, ${leases(p)} lease`);
  const audits = remoteHosts.map(([it]) => audit(it, pressureAt));
  check("c. zero writes by Portatile on either Computer under pressure", audits.every((it) => it.writes === 0), JSON.stringify(audits));
  await quit(a, 5000);
}

// Settings is composed in the shielded window itself, including the actual helper surface.
async function moveset() {
  const port = await freePort();
  const settingsFile = join(out, "settings-moveset.png");
  const settings = start(a, ["--open", "settings:moveset", "--shot", settingsFile, "35", "--input", framesFor(a.dir, 9)], { port });
  const row = '[data-setting="moveset-walk"]';
  const page = await pageWith(port, row, 23_000);
  try {
    await press(page, "Attive su questo Mac", row);
    const label = await until(page, `document.querySelector(${JSON.stringify(row + ' [role="radio"][aria-checked="true"]')})?.textContent.trim() === "Attive su questo Mac"`, 5000, "the local-only Moveset choice");
    const shot = await heard(settings.log, /^shot .*settings-moveset\.png: true/, 40_000);
    check("pictures. Moveset's actual Settings page uses «Attive su questo Mac»", !!label && !!shot && existsSync(settingsFile) && statSync(settingsFile).size > 30_000);
  } finally {
    page.close();
  }
}

try {
  for (const [name, run] of Object.entries({ lifecycle, directoryAndLease, nativeReader, pressure, moveset })) {
    if (selected && !selected.includes(name)) continue;
    try {
      await run();
    } catch (error) {
      check(`${name} reached its end`, false, error.stack ?? error.message);
    } finally {
      for (const it of r.installations) await quit(it, 7000);
    }
  }
} finally {
  await r.close();
  // One more observation after teardown; the pid checks name this isolated rig alone.
  const left = r.remaining();
  check("cleanup. no processes owned by the review rig remain", left.length === 0, `${left.length} remaining`);
  const failures = results.filter((ok) => !ok).length;
  console.log(`review: ${results.length - failures}/${results.length} passed; logs ${temp}; pictures ${out}`);
  process.exitCode = failures ? 1 : 0;
}
