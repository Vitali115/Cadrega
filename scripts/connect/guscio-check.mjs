// «One window, every Computer», slice S1, end to end (.test-data/connect/guscio-centrale.md §15;
// docs/shell.md, «The chats of other Computers»), on the rig of guscio-rig.mjs: Portatile paired
// with Studio as a person pairs, Studio with two chats of the demo provider, always the native
// timeline. Each window of Portatile is one start of its shell that reads itself out (`--a11y`),
// pictures itself (`picture` in `--input`) and says the chat in front (`say`), then quits; Studio's
// window is started, stopped and cut off the relay around it.
//
//   a. Portatile's one window lists Studio's chats, with Studio's mark, in the one list;
//   b. a Studio chat in front (`--chat <pin>/chat/<id>`), drawn natively;
//   b-hidden. a shielded, hidden window reads before it draws a frame for the selection;
//   c. a turn started on Studio arrives live in Portatile's window;
//   d. ⌃⌘→ and ⌃⌘← cross between a Portatile chat and a Studio chat;
//   e. Studio's core restarts: Portatile's window stays and its reader catches up;
//   f. Studio cut off the relay: its rows dim and say when Studio was last seen;
//   g. Portatile restarts while Studio is down: the saved rows;
//   h. Studio on another wire integer (CADREGA_TEST_WIRE): the mark says «versione diversa», nothing opens;
//   i. «Dimentica» Studio from Portatile's page: its rows, its chat in front, its saved catalog go;
//   j. at the tap: one `connect` socket from Portatile for the directory and the reader together;
//      measured: the relay's frames a minute, idle, with Studio paired;
//   k. counted at both cores (rpc-counter.cjs): Portatile's own core is asked nothing that names a
//      chat of Studio or Studio itself; Studio is asked no write (no `conversation.read`, no
//      `sidebar.apply`), only what the reader's table allows.
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/connect/guscio-check.mjs [--from <rig folder>] [--keep] [--wire3] [--only=c,f,g,h]
//   --wire3 reruns the affected checks and carries the crossing, full relay cut and Forget over.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { drawnFooter, footerLine, materialPicture, offlineFooter } from "./guscio-footer.mjs";
import { alive, asked, computerPage, coreOf, coreUp, freePort, heard, instrument, faultTrace, framesFor, needs, observe, press, quit, remoteOf, rig, rpcAt, settled, short, start, until } from "./guscio-rig.mjs";
throw new Error("This check is disabled until it has a shielded launcher: scripts/connect/passo1-check.mjs is the audited form of the S1 scene (docs/shield-checks.md)");

needs();
const argv = process.argv.slice(2);
const from = argv.includes("--from") ? argv[argv.indexOf("--from") + 1] : undefined;
const keep = argv.includes("--keep") || !!from;
const wire3 = argv.includes("--wire3");
const only = argv.find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
const want = (step) => !only || only.includes(step);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const measures = [];
const measure = (line) => {
  measures.push(line);
  console.log(`  measured: ${line}`);
};

/** The rows of the sidebar as the AX API read them: title, value, frame. */
function rowsOf(file) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const from = lines.findIndex((l) => /AXGroup "Sidebar"/.test(l));
  const out = [];
  for (const line of lines.slice(from + 1)) {
    if (!/^ {4,}/.test(line)) break;
    const m = /^\s+(AX\w+) "([^"]*)"(?: = (.*?))? \[(-?\d+) (-?\d+) (\d+) (\d+)\]/.exec(line);
    if (m) out.push({ role: m[1], title: m[2], value: m[3] ?? "", x: +m[4], y: +m[5], w: +m[6], h: +m[7] });
  }
  return out;
}
/** The chat in front, as a start's `say <label>` line says it. */
const frontOf = (log, label) => new RegExp(`^say ${label}: .*, front (\\S+)$`, "m").exec(readFileSync(log, "utf8"))?.[1];
const recordCount = (line) => Number(/paired records (\d+)/.exec(line ?? "")?.[1] ?? 0);
/** Waits for a start of Portatile to end by itself (its `--a11y` quits it), at most `ms`. */
async function ended(pid, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) if (!alive(pid)) return true;
  return false;
}
const touch = (file) => import("node:fs").then(({ writeFileSync }) => writeFileSync(file, ""));
/** Lines of a start's log that say what happened to a Computer's reader. */
const pairedLines = (log) => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("paired: "));
/** Those lines, a line repeated in a row said once with its count. */
function said_(lines) {
  const out = [];
  for (const line of lines.map((l) => l.replace(/^paired: /, ""))) {
    const last = out.at(-1);
    if (last?.line === line) last.n++;
    else out.push({ line, n: 1 });
  }
  return out.map(({ line, n }) => (n > 1 ? `${line} ×${n}` : line)).join(" / ") || "no reader";
}

/** The relay's frames so far, per socket. */
function frames(tap) {
  return tap.connections().filter((c) => c.status === "101").map((c) => ({
    url: c.url.replace(/[A-Za-z0-9_-]{16,}/g, "…"),
    up: c.up.length,
    down: c.down.length,
    upBytes: c.up.reduce((n, f) => n + f.data.length, 0),
    downBytes: c.down.reduce((n, f) => n + f.data.length, 0),
    open: !c.closed,
  }));
}
const since = (before, after) => after.map((c, i) => ({ ...c, up: c.up - (before[i]?.up ?? 0), down: c.down - (before[i]?.down ?? 0), upBytes: c.upBytes - (before[i]?.upBytes ?? 0), downBytes: c.downBytes - (before[i]?.downBytes ?? 0) }));
const said = (list) => list.filter((c) => c.open && (c.up || c.down)).map((c) => `${c.url}: in ${c.up} (${c.upBytes} B), out ${c.down} (${c.downBytes} B)`).join("; ") || "none";
/** The `connect` sockets (a window's road to a Computer's room) open now, of those the tap saw from `index` on. */
const connects = (tap, index = 0) => tap.connections().slice(index).filter((c) => c.status === "101" && /\/connect$/.test(c.url) && !c.closed);

const r = await rig({ from });
const { a, b, tap, gates, pin } = r;
instrument(r)(a);
const pictures = join(r.temp, "pictures");
mkdirSync(pictures, { recursive: true });
const pic = (name) => join(pictures, `${name}.png`);
const flag = (name) => join(r.temp, `go-${name}-${Date.now()}`);
const key = (chat) => `${pin}/chat/${chat.id}`;
/**
 * Frames drawn on purpose, `n` of them three seconds apart: a window covered on the person's screen
 * draws none by itself (shielded, it never comes in front). A window's own picture draws one.
 */
const frames_ = (n) => framesFor(a.dir, n);
/** When a start's window came in sight, if it did: a covered window says why a frame-driven step waited. */
const sight = (log) => (readFileSync(log, "utf8").includes("Shell: the window is in sight") ? "the window in sight" : "the window never in sight (covered)");
const [first, second] = r.chats.studio;
const own = r.chats.portatile[0];
// Studio's cores, start by start: what Studio's own window asks with (its token), and what comes
// through its host from Portatile (the core's remote credential: connect-proof.ts).
const studioTokens = new Set();
const studioRemotes = new Set();
async function studio(env = {}) {
  const before = existsSync(b.coreFile) ? coreOf(b.coreFile) : undefined;
  start(b, [], { env });
  const core = await coreUp(b, before);
  studioTokens.add(short(core.token));
  studioRemotes.add(short(remoteOf(core.token)));
  // Studio reachable again: its host up on the relay before Portatile looks.
  await wait(3000);
  return core;
}
// What each core is asked from here on (rpc-counter.cjs's lines, by their moment).
const sceneStart = Date.now();
let localLeaseGrants = 0;
const since_ = (lines) => lines.filter((l) => l.at >= sceneStart);
const setProjects = async (byComputer) => {
  const core = await coreUp(a);
  await rpcAt(core)({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer, groupBy: "project" } }] });
};

try {
  check("the rig: Portatile paired with Studio from its page, Studio with two chats of its own, Portatile one", !!pin && existsSync(join(a.data, "connect", "computers", `${pin}.json`)) && r.chats.studio.length === 2, `pin ${pin.slice(0, 8)}…`);
  let coreB = await studio();

  // ---- a. The one list. Measured meanwhile: a minute idle with Studio paired, the sidebar alone.
  if (want("a")) {
    const out = join(r.temp, "a.txt");
    const tapFrom = tap.connections().length;
    const s = start(a, ["--a11y", out, "100", "--input", `${frames_(6)}; wait 70000; picture ${pic("a-una-lista")}; say a`]);
    // The broker's directory up: its `connect` socket open, then a moment for the catalog.
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    const openWhileListing = connects(tap, tapFrom).length;
    const idleFrom = frames(tap);
    await wait(60_000);
    measure(`idle a minute, Studio paired, the sidebar alone: ${said(since(idleFrom, frames(tap)))}`);
    await ended(s.pid, 90_000);
    const rows = rowsOf(out);
    const remote = rows.filter((row) => row.value.includes("Su «Studio»"));
    const titles = remote.map((row) => row.title);
    check(
      "a. Portatile's one window lists Studio's two chats and its folder, each with Studio's mark («Su «Studio»»), in the one list beside its own chat",
      r.chats.studio.every((c) => titles.includes(c.title)) && titles.includes("orto") && rows.some((row) => row.title === own.title && !row.value.includes("Su «")),
      rows.map((row) => `${row.title}${row.value ? ` = ${row.value}` : ""}`).join(" | "),
    );
    check("a. a live Computer's mark says its name alone", remote.every((row) => /Su «Studio»$/.test(row.value)), remote.map((row) => row.value).join(" | "));
    check("a. one list: no group or header of its own for Studio (the «Per computer» view is off)", !rows.some((row) => row.title === "Studio"));
    const asks = pairedLines(s.log).filter((line) => /lease asked/.test(line)).length;
    check("a. while Portatile lists Studio, one `connect` socket and no reader", openWhileListing === 1 && asks === 0 && frontOf(s.log, "a") === "new", `${openWhileListing} open while listing, ${asks} leases, front ${frontOf(s.log, "a")}`);
  }

  // ---- b-hidden. Do not let the catalog arrive until the window is hidden. Count actual
  // render calls through the window's frame log, with no screenshot or forced frame here.
  if (want("b-hidden")) {
    const frameLog = join(r.temp, "b-hidden.frames");
    const done = flag("b-hidden");
    const renderCount = () => existsSync(frameLog) ? readFileSync(frameLog, "utf8").split("\n").filter((l) => /^frame /.test(l)).length : 0;
    gates.a.cut();
    const s = start(a, ["--chat", key(second), "--input", `hide; wait 2500; say covered; await ${done}; say covered-read`], { env: { CADREGA_FRAME_LOG: frameLog } });
    const covered = await heard(s.log, /^say covered: /, 20_000);
    const before = renderCount();
    const started = Date.now();
    gates.a.open();
    const granted = await heard(s.log, /paired: «Studio»: its reader granted/, 75_000);
    const end = Date.now() + 25_000;
    const readPage = () => asked(b).some((l) => l.at >= started && studioRemotes.has(l.by) && l.method === "timeline.page" && l.names.includes(second.id));
    while (!readPage() && Date.now() < end) await wait(250);
    await wait(1000);
    await touch(done);
    const read = await heard(s.log, /^say covered-read: /, 10_000);
    const frames = renderCount() - before;
    const records = recordCount(read);
    const asks = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length;
    check(
      "b-hidden. the shielded window gets one lease and reads the selected Studio chat while hidden, without drawing a frame",
      !!covered && /in sight false/.test(covered) && /in sight false/.test(read ?? "") && !!granted && frames === 0 && asks === 1 && readPage() && records > 0 && frontOf(s.log, "covered-read") === key(second),
      `new frames ${frames}, leases ${asks}, loaded records ${records}, the core received a page request ${readPage()}, front ${frontOf(s.log, "covered-read")}`,
    );
    await quit(a);
  }

  // ---- b, c, j. A Studio chat in front, drawn natively; a turn on Studio arrives live; one socket.
  if (want("c")) {
    const out = join(r.temp, "b.txt");
    const [fb, fc] = [flag("b"), flag("c")];
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", key(first), ...(!wire3 && !only ? ["--a11y", out, "170"] : []), "--input", `${frames_(8)}; await ${fb}; picture ${pic("b-davanti")}; say b; await ${fc}; ${frames_(2)}; picture ${pic("c-dal-vivo")}; say c`]);
    const granted = await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(4000);
    await touch(fb);
    const beforeTurn = recordCount(await heard(s.log, /^say b: /, 30_000));
    check("b. a Studio chat comes in front from the command line, read under a lease of its own", !!granted && frontOf(s.log, "b") === key(first), `front ${frontOf(s.log, "b")}; ${sight(s.log)}`);
    const drawn = existsSync(pic("b-davanti")) ? statSync(pic("b-davanti")).size : 0;
    check("b. drawn natively: the window's own picture of it", drawn > 50_000, `${pic("b-davanti")}, ${drawn} B`);
    // j. The directory and the reader on one road.
    const open = connects(tap, tapFrom);
    check("j. one `connect` socket from Portatile for the directory and the reader together", open.length === 1, `${open.length} open; ${tap.connections().slice(tapFrom).filter((c) => /\/connect$/.test(c.url)).length} made in this window's life`);
    // Positive control: Studio's own ordinary window stream explicitly requests the grant.
    // Watch it with the same event type that is counted at the paired reader's door below.
    const observer = observe(coreB, first.id, { leases: true });
    try {
      await Promise.race([observer.open, wait(4000)]);
      const end = Date.now() + 4000;
      while (!observer.heard.some((push) => JSON.parse(push).type === "workspace.lease") && Date.now() < end) await wait(100);
      localLeaseGrants = observer.heard.filter((push) => JSON.parse(push).type === "workspace.lease").length;
    } finally {
      observer.close();
    }
    const idleFrom = frames(tap);
    await wait(60_000);
    measure(`idle a minute, Studio paired, a Studio chat in front: ${said(since(idleFrom, frames(tap)))}`);
    // c. A turn started on Studio, by Studio's own core.
    const words = `Un turno da Studio, dal vivo ${Date.now().toString(36)}`;
    // What Portatile asks of Studio (through Studio's host, never with Studio's own token).
    const fromPortatile = () => since_(asked(b)).filter((l) => studioRemotes.has(l.by));
    const watchesBefore = fromPortatile().filter((l) => l.kind === "events" && l.query?.conversationId === first.id).length;
    const turnFrom = frames(tap);
    const startedAt = Date.now();
    await rpcAt(coreB)({ method: "run.start", conversationId: first.id, text: words });
    const state = await settled(rpcAt(coreB), first.id);
    measure(`one turn of the demo provider on Studio, read live by Portatile's window: ${said(since(turnFrom, frames(tap)))}; done in ${Date.now() - startedAt} ms`);
    await wait(1000);
    await touch(fc);
    const afterTurn = recordCount(await heard(s.log, /^say c: /, 30_000));
    const newWatches = fromPortatile().filter((l) => l.kind === "events" && l.query?.conversationId === first.id).length - watchesBefore;
    const pages = fromPortatile().filter((l) => l.at >= startedAt && l.method === "timeline.page" && l.names.includes(first.id)).length;
    const differs = existsSync(pic("c-dal-vivo")) && readFileSync(pic("c-dal-vivo")).compare(readFileSync(pic("b-davanti"))) !== 0;
    check(
      "c. a turn started on Studio arrives live: the chat stays in front, its reader's one watch carries it (no new watch, no reader asked again), the window's picture changes",
      state === "completed" && frontOf(s.log, "c") === key(first) && newWatches === 0 && pairedLines(s.log).filter((l) => /granted/.test(l)).length === 1 && afterTurn > beforeTurn && differs,
      `turn ${state}; front ${frontOf(s.log, "c")}; the window's records ${beforeTurn} → ${afterTurn}; Portatile's new watches ${newWatches}, pages it read after the turn began ${pages}, what it asked meanwhile: ${fromPortatile().filter((l) => l.at >= startedAt).map((l) => l.method ?? "events").join(", ") || "nothing"}; ${said_(pairedLines(s.log))}`,
    );
    if (wire3 || only) await quit(a);
    else await ended(s.pid, 120_000);
  }

  // ---- d. Crossing between a Studio chat and Portatile's chat, by keys (⌃⌘→, ⌃⌘←). In Projects the
  // walk goes from project to project, to the chat last in front in each (docs/shell.md, «The
  // moveset's order»): from Studio's project to Portatile's and back, in the folders' order as the
  // window showed it last (b.txt, read after the turn of c).
  if (!wire3 && want("d")) {
    const folders = rowsOf(join(r.temp, "b.txt")).filter((row) => /^expanded|^folded/.test(row.value)).map((row) => row.title);
    const studioFirst = folders.indexOf("orto") < folders.indexOf("bottega");
    const [toward, back] = studioFirst ? ["right", "left"] : ["left", "right"];
    const arrow = (k) => (k === "left" ? "←" : "→");
    const s = start(a, ["--chat", key(first), "--input", `${frames_(7)}; say d0; key ctrl-cmd-${toward}; wait 90; picture ${pic("d-attraversa-1")}; wait 4000; say d1; picture ${pic("d-qui")}; key ctrl-cmd-${back}; wait 90; picture ${pic("d-attraversa-2")}; wait 4000; say d2; picture ${pic("d-la")}; wait 1000; key cmd-q`]);
    await heard(s.log, /^say d2: /, 90_000);
    const [d0, d1, d2] = ["d0", "d1", "d2"].map((l) => frontOf(s.log, l));
    check(
      `d. a swipe by keys crosses from a Studio chat to Portatile's chat (⌃⌘${arrow(toward)}) and back (⌃⌘${arrow(back)})`,
      d0 === key(first) && d1 === own.id && d2 === key(first),
      `folders ${folders.join(" → ")}; fronts ${d0} → ${d1} → ${d2}`,
    );
    check("d. the Studio reader is asked for once and kept across the crossing", pairedLines(s.log).filter((l) => /lease asked/.test(l)).length === 1, said_(pairedLines(s.log)));
    await ended(s.pid, 30_000);
    await quit(a);
  }

  // ---- e. Studio's core restarts: the window stays and the reader catches up.
  if (want("e")) {
    const [f1, f2] = [flag("e1"), flag("e2")];
    const s = start(a, ["--chat", key(first), "--input", `await ${f1}; say e1; picture ${pic("e-studio-giu")}; await ${f2}; wait 2000; say e2; picture ${pic("e-studio-di-nuovo")}`]);
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(3000);
    const shellA = s.pid;
    await quit(b);
    await wait(4000);
    await touch(f1);
    await heard(s.log, /^say e1: /, 30_000);
    // Studio down: how many leases were asked meanwhile (none: its rows are not live).
    const asksBefore = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length;
    await wait(20_000);
    const asksWhileDown = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length - asksBefore;
    coreB = await studio();
    const again = await heard(s.log, /paired: «Studio»: its reader granted again: the same timeline reads again/, 150_000);
    const words = `Di nuovo su Studio ${Date.now().toString(36)}`;
    if (again) {
      await rpcAt(coreB)({ method: "run.start", conversationId: first.id, text: words });
      await settled(rpcAt(coreB), first.id);
    }
    await wait(1000);
    await touch(f2);
    // Keep the long wait for this same window's own report after Studio comes back.
    await heard(s.log, /^say e2: /, 300_000);
    await heard(s.log, /^picture .*e-studio-di-nuovo\.png: taken/, 15_000);
    check("e. Studio's core restarts: Portatile's window stays", alive(shellA) && frontOf(s.log, "e2") === key(first), `shell ${shellA}`);
    const asks = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length;
    check(
      "e. while Studio is down its chat stays in front (its reader spent) and no lease is asked; back, ONE lease and the same timeline reads again",
      frontOf(s.log, "e1") === key(first) && asksWhileDown === 0 && !!again && asks === 2 && frontOf(s.log, "e2") === key(first),
      `front while down ${frontOf(s.log, "e1") === key(first) ? "the Studio chat" : frontOf(s.log, "e1")}, after ${frontOf(s.log, "e2") === key(first) ? "the Studio chat" : frontOf(s.log, "e2")}; leases asked while down (20 s) ${asksWhileDown}, in all ${asks}; ${said_(pairedLines(s.log))}; ${sight(s.log)}`,
    );
    await quit(a);
  }

  // ---- f. Studio cut off the relay: its rows dim and say when it was last seen.
  if (want("f") && (!wire3 || only)) {
    const out = join(r.temp, "f.txt");
    const ff = flag("f");
    const capture = pic("f-tagliato");
    const s = start(a, ["--chat", key(first), "--a11y", out, "50", "--input", `${frames_(2)}; await ${ff}; ${frames_(3)}; picture ${capture}; say f`]);
    await setProjects(false);
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(3000);
    const asksBefore = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length;
    gates.b.cut();
    await wait(5000);
    await touch(ff);
    await ended(s.pid, 180_000);
    const f = await heard(s.log, /^say f: window/, 1000);
    const expected = footerLine(f);
    const rendered = await drawnFooter(capture, expected, a.env.HOME);
    const asksAfter = pairedLines(s.log).filter((l) => /lease asked/.test(l)).length - asksBefore;
    const rows = rowsOf(out).filter((row) => r.chats.studio.some((c) => c.title === row.title));
    check(
      "f. Studio cut off the relay: its rows stay, saying when Studio was last seen («visto …»)",
      rows.length === 2 && rows.every((row) => /Su «Studio» · .*visto (oggi|ieri) alle \d+:\d\d/.test(row.value)),
      rows.map((row) => `${row.title} = ${row.value}`).join(" | ") || "no rows",
    );
    check(
      "f. the Studio chat remains in front without a lease and its footer gives the last-seen time",
      frontOf(s.log, "f") === key(first) && asksAfter === 0 && pairedLines(s.log).some((l) => /spent/.test(l)) &&
        /live false lease false reach Unreachable/.test(f ?? "") && offlineFooter.test(expected) && rendered.ok,
      `leases asked after the cut ${asksAfter}; say: ${expected}; drawn: ${rendered.text}; ${capture}`,
    );
  }

  // ---- g. Portatile restarts while Studio is down: the saved rows.
  if (want("g")) {
    gates.b.cut();
    await quit(b);
    const out = join(r.temp, "g.txt");
    const saved = join(a.data, "connect", "catalogs", `${pin}.json`);
    const s = start(a, ["--a11y", out, "40", "--input", `${frames_(8)}; picture ${pic("g-salvate")}; say g`]);
    await setProjects(false);
    await ended(s.pid, 90_000);
    const rows = rowsOf(out).filter((row) => r.chats.studio.some((c) => c.title === row.title));
    check(
      "g. Portatile restarts while Studio is down: Studio's saved rows show, saying when it was last seen",
      existsSync(saved) && rows.length === 2 && rows.every((row) => /visto/.test(row.value)),
      rows.map((row) => `${row.title} = ${row.value}`).join(" | ") || "no rows",
    );
  }

  // ---- h. This build (wire 3) paired separately with Studio on wires 1 and 2.
  gates.b.open();
  if (want("h")) await quit(b);
  for (const wire of want("h") ? ["1", "2"] : []) {
    coreB = await studio({ CADREGA_TEST_WIRE: wire });
    const words = "versione diversa: aggiorna «Studio»";
    const scope = `h-wire-${wire}`;
    const caption = `Portatile · wire 3     |     Studio · wire ${wire}`;
    const label = (path, material) => execFileSync("python3", [
      fileURLToPath(new URL("./guscio-caption.py", import.meta.url)), path, `${caption}     |     vetro ${material ? "presente" : "nascosto"}`,
    ]);
    const captured = (window, path) => readFileSync(window.log, "utf8").split("\n").includes(`picture ${path}: taken`);
    const show = async (grouped) => {
      const part = grouped ? "group" : "rows";
      const file = join(r.temp, `${scope}-${part}.txt`);
      const ready = flag(`${scope}-${part}`);
      const path = pic(`${scope}-${part}`);
      const real = materialPicture(path);
      const window = start(a, ["--chat", key(first), "--a11y", file, "25", "--input",
        `await ${ready}; ${frames_(5)}; picture ${path}; picture-material ${real}; say h`]);
      await setProjects(grouped);
      await touch(ready);
      await ended(window.pid, 45_000);
      const material = readFileSync(window.log, "utf8").split("\n").includes(`material ${real}: on`);
      const fresh = captured(window, path) && captured(window, real) && material;
      if (fresh) {
        label(path, false);
        label(real, true);
      }
      return { window, file, rows: rowsOf(file), captured: fresh };
    };
    const shown = await show(false);
    const marked = shown.rows.filter((row) => row.value.includes("versione diversa"));
    const chatMarks = marked.filter((row) => r.chats.studio.some((c) => c.title === row.title));
    const folder = marked.find((row) => row.title === "orto" && row.role === "AXButton");
    check(`h/${wire}. both chat indicators and Studio's folder say «${words}»`,
      shown.captured && chatMarks.length === 2 && !!folder && marked.every((row) => row.value.includes(words)),
      marked.map((row) => `${row.title} = ${row.value}`).join(" | "));

    const origin = existsSync(shown.file) && /^AXWindow.*?\[(-?\d+) (-?\d+) \d+ \d+\]/m.exec(readFileSync(shown.file, "utf8"));
    const x = folder && origin ? folder.x + folder.w - 20 - Number(origin[1]) : 358;
    const y = folder && origin ? Math.round(folder.y + folder.h / 2 - Number(origin[2])) : 160;
    const tip = pic(`${scope}-suggerimento`);
    // --shot keeps the covered window drawing and ends this start. Save the tooltip next to the
    // observation so the later timed shot cannot replace it with a frame after the tooltip closes.
    const hover = start(a, ["--chat", key(first), "--shot", join(a.dir, "hover-window.png"), "20", "--input",
      `${frames_(3)}; move ${x} ${y}; wait 300; move ${x + 1} ${y}; wait 1000; beliefs wire; picture ${tip}; say h`]);
    await ended(hover.pid, 45_000);
    const saidTip = readFileSync(hover.log, "utf8").split("\n").find((line) => line.startsWith("tip wire: computer:"));
    check(`h/${wire}. the actual tooltip says «${words}»`, !!saidTip?.includes(words) && captured(hover, tip), saidTip ?? "no Computer tooltip");

    const grouped = await show(true);
    // The heading's line starts with a capital, as its other states do; a chat's indicator does not.
    const heading = words[0].toUpperCase() + words.slice(1);
    const marks = grouped.rows.filter((row) => /versione diversa/i.test(row.value));
    check(`h/${wire}. Per computer says «${heading}»`, grouped.captured && marks.some((row) => row.title === "Studio" && row.value.includes(heading)) && marks.every((row) => row.value.includes(row.title === "Studio" ? heading : words)), marks.map((row) => row.value).join(" | "));
    const tested = [shown.window, hover, grouped.window];
    check(`h/${wire}. no Studio chat opens and zero reader leases are asked`, tested.every((s) => frontOf(s.log, "h") === "new" && !pairedLines(s.log).some((line) => /lease asked/.test(line))), tested.map((s) => `${frontOf(s.log, "h")}: ${said_(pairedLines(s.log))}`).join(" | "));
    await quit(b);
  }

  // ---- i. «Dimentica» Studio, from Portatile's page, with its chat in front.
  if (!wire3 && want("i")) {
    coreB = await studio();
    const out = join(r.temp, "i.txt");
    const fi = flag("i");
    const port = await freePort();
    const saved = join(a.data, "connect", "catalogs", `${pin}.json`);
    const s = start(a, ["--chat", key(first), "--a11y", out, "110", "--input", `${frames_(2)}; await ${fi}; ${frames_(2)}; say i; picture ${pic("i-dimenticato")}`], { port });
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(3000);
    const savedBefore = existsSync(saved);
    const page = await computerPage(port);
    await press(page, "Studio", ".cp-tiles").catch(() => {});
    await until(page, `!!document.querySelector('[aria-label="Altro per Studio"]')`, 10_000, "Studio's detail");
    await press(page, "Altro per Studio");
    const item = await until(page, `(() => { const e = [...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent.trim() === "Dimentica Studio"); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, 5000, "«Dimentica Studio»");
    await page.click(item.x, item.y);
    await until(page, `!!document.querySelector("form.st-dialog")`, 5000, "the confirmation");
    await wait(600);
    await press(page, "Dimentica", "form.st-dialog");
    await until(page, `window.cadregaDesktop.computers.view().then((v) => v.computers.length === 0)`, 15_000, "Studio forgotten");
    await page.evaluate(`(() => { void window.cadregaDesktop.shell.request({ action: "settings.close" }).catch(() => {}); return true; })()`);
    page.close();
    // Read the sidebar in the same window, with Settings out of the way.
    await wait(2000);
    await touch(fi);
    await ended(s.pid, 270_000);
    const sidebar = rowsOf(out);
    const rows = sidebar.filter((row) => /Su «Studio»/.test(row.value) || r.chats.studio.some((c) => c.title === row.title));
    check(
      "i. «Dimentica» Studio: its rows, its chat in front and its saved catalog are gone",
      savedBefore && !existsSync(saved) && !existsSync(join(a.data, "connect", "computers", `${pin}.json`)) && sidebar.some((row) => row.title === own.title) && rows.length === 0 && frontOf(s.log, "i") === own.id,
      `catalog before ${savedBefore}, after ${existsSync(saved)}; rows ${rows.length}; front ${frontOf(s.log, "i")}; ${said_(pairedLines(s.log))}`,
    );
  }

  // ---- k. What each core was asked.
  if (want("k")) {
    const studioLines = since_(asked(b));
    const fromPortatile = studioLines.filter((l) => studioRemotes.has(l.by));
    const unknown = studioLines.filter((l) => !studioRemotes.has(l.by) && !studioTokens.has(l.by));
    const allowed = new Set(["timeline.page", "executions.list", "chapters.list", "review.summary"]);
    const methods = {};
    for (const l of fromPortatile) {
      const name = l.kind === "rpc" ? l.method : l.query?.catalog ? "GET /events (catalog=1)" : "GET /events (a chat)";
      methods[name] = (methods[name] ?? 0) + 1;
    }
    const presented = new Set();
    for (const name of readdirSync(a.dir).filter(name => /^shell-.*\.log$/.test(name))) {
      for (const line of readFileSync(join(a.dir,name),"utf8").split("\n")) {
        const front = /^c3\.present (\S+)$/.exec(line)?.[1];
        if (front?.startsWith(pin + "/chat/")) presented.add(front.slice(pin.length + 6));
      }
    }
    const writes = fromPortatile.filter(l => l.kind === "rpc" && !allowed.has(l.method)
      && !(l.method === "conversation.read" && l.names.length === 1 && presented.has(l.names[0])));
    check(
      "k. Studio receives only reader calls and reads of presented chats",
      fromPortatile.length > 0 && unknown.length === 0 && writes.length === 0,
      `from Portatile, through Studio's host: ${Object.entries(methods).map(([m, n]) => `${m} ×${n}`).join(", ")}; with a credential neither Studio's own nor its host's: ${unknown.length}`,
    );
    const grantRequests = fromPortatile.filter((row) => row.kind === "events" && row.query?.leases === "1");
    const delivered = faultTrace(a).filter((row) => row.at >= sceneStart && row.kind === "reader-push");
    const readerGrants = delivered.filter((row) => row.type === "workspace.lease").length;
    check("k. the paired reader never asks for a folder grant or receives one on its actual stream",
      localLeaseGrants === 1 && delivered.length > 0 && grantRequests.length === 0 && readerGrants === 0,
      `${localLeaseGrants} local control grant, ${delivered.length} reader pushes, ${grantRequests.length} remote leases=1 requests, ${readerGrants} workspace.lease reader pushes`);
    const portatileLines = since_(asked(a));
    const studioIds = r.chats.studio.map((c) => c.id);
    const naming = portatileLines.filter((l) => (l.names ?? []).some((n) => studioIds.some((id) => n.includes(id)) || n.includes(pin)) || Object.values(l.query ?? {}).some((v) => studioIds.includes(v)));
    check(
      "k. Portatile's own core is asked nothing that names a chat of Studio, or Studio",
      portatileLines.length > 0 && naming.length === 0,
      `${portatileLines.length} requests to Portatile's core, ${naming.length} naming Studio${naming.length ? `: ${naming.slice(0, 5).map((l) => l.method ?? "events").join(", ")}` : ""}`,
    );
  }
} catch (error) {
  check("the scene ran to its end", false, error.stack ?? error.message);
} finally {
  if (!keep) await r.close();
  else {
    for (const it of [a, b]) await quit(it, 10_000);
    await r.close();
  }
  console.log(`pictures in ${pictures}; logs in ${r.temp}${keep ? " (kept: --from it again)" : ""}`);
  for (const line of measures) console.log(`measure: ${line}`);
  const failed = results.filter((x) => !x.ok);
  console.log(failed.length ? `${failed.length} of ${results.length} failed` : `all ${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
