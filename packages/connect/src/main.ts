import { existsSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseOf } from "../../core/src/resident";
import { WIRE_VERSION } from "../../contracts/src/wire";
import { CORE_READY_PREFIX } from "../../contracts/src/shell";
import { startClient, StartFailure, type Client } from "./client";
import type { Live } from "./session";
import { carrierFor, computerName, NAME_RULE, parseRemote, readComputer, roadsFor, shownName, type Computer } from "./computer-file";
import { Meter, publishRoad, type RoadName } from "./meter";
import { dataOfIdentity, thisMacName } from "./app-files";
import { canonicalFingerprint, loadIdentity, UnsafePermissions } from "./identity";
import { startHost } from "./host";
import { hostRecordOf, sameFolder, type CoreForHost } from "./core-file";
import { acceptPairing, HALF_COMPUTER, NOT_KEPT_COMPUTER, offerPairing, showCode } from "./pairing";
import { forgetRoom, rotateRoom, startRelayAgent } from "./relay-agent";
import { readRoom, relayOrigin, removeRoom, roomAt, seatOf, withRoom } from "./room";
import { forgetDevice, readTrust, trustDevice } from "./trust";
import {
  hostEventLine, readHostCommand, PUSH_PREFIX, PUSH_IN_FLIGHT, readPushCommand, pushCapabilitiesLine, pushResponseLine,
  type HostPushOutcome,
} from "./host-events";
import { MobilePushHost } from "./mobile-push";
import type { MachineKind } from "../../contracts/src/index";
import type { Host } from "./host";
import { openForgets } from "./forget";
import { startViewer } from "./viewer";
import { screenEventLine } from "./screen";
import { startBroker } from "./broker";
import { LINK_READY_PREFIX, startLink } from "./link";
import { BROKER_READY_PREFIX } from "./control-protocol";

/**
 * Cadrega Connect from the command line (dist/connect/connect.mjs), under Node or Electron's
 * binary as Node. stdout carries only what a caller reads: the client's ready line, the
 * fingerprint, the trust list, the host's events (`connect-event {…}`, host-events.ts: what its core
 * reads of its room at the relay); everything else goes to stderr, the client's road with it
 * (`connect-road {…}`, meter.ts: one JSON object a line, the road of the session verified now and
 * its counters). On stderr because a window's shell reprints every other line of its client's
 * stdout with a print of its own (apps/shell/src/core.rs), toward a pipe it may share with Node
 * processes; the client's stderr goes to the window's log directly (window_log.rs), as its other lines.
 *
 *   identity --dir <dir> [--name <n>]
 *   trust --dir <dir> [--add <fingerprint> --name <n> | --remove <fingerprint>]
 *   host --data <coreDataDir> --identity <dir> --listen 127.0.0.1:<port> [--relay <ws(s)://…> [--move-room]] [--direct] [--until-stdin-ends | --core-from-stdin]
 *       --direct: also the direct road (docs/connect.md, «La strada diretta»): listeners on this Mac's
 *       private addresses, behind the knock, while at least one computer is let in;
 *       with a relay, also this Computer's room there, dialled out: windows reach it through it.
 *       The room's lock is taken first (room.ts, `withRoom`): a second host is refused having
 *       touched nothing, and the lock goes only when every socket of the room has closed.
 *       --move-room: a room made at another relay is forgotten there and made again at this one
 *       (every window must pair again). --core-from-stdin: the core this host serves is the one
 *       its parent names on stdin, in one line with its remote credential (core-file.ts
 *       `hostRecordOf`), never core.json; the same stdin's end stops it
 *       (packages/core/src/connect-host.ts starts it so). Without it, a resident core's core.json,
 *       whose token is only used to derive the remote credential and never handed out
 *   pair-offer --identity <dir> [--relay <url>] [--name <n>]
 *       shows a code («code XXXXX-XXXXX») once the relay took the offer, then the words
 *       («words a b c d»); a line «s» on stdin says they are the same on both screens; the other's
 *       name comes only after. It reads the room's relay (the host made the room), never makes
 *       one, and reads the room itself again at its point of no return. Once its
 *       trust is written: «paired <key> <name>» if the window kept this Computer, else
 *       «trusted <key> <name>» and, on stderr, which half-state it is (exit 3)
 *   pair-accept --identity <dir> --relay <url> --code <code> --computers <dir> [--name <n>] [--as <its name>]
 *       the other side: the words, the person's «s», and the Computer saved last, in one step, as
 *       <dir>/<its key>.json («paired <key> <name>», «file <path>»)
 *   forget-room --identity <dir>
 *       this Computer leaves its relay: the room is deleted there, its windows' tickets stop working
 *   rotate-room --identity <dir>
 *       a new room at the same relay (with the host stopped): every window must pair again. Run with
 *       Cadrega closed on this Mac: for now the one way to end every pairing at once («Cambia
 *       stanza» is not in the app; «Rimuovi» in Settings › Computer ends one: docs/connect.md)
 *   client (--computer <dir>/<key>.json [--computer-fd <inherited fd>] | --remote <host:port> --pin <fingerprint> --identity <dir>) [--until-stdin-ends | --secret-from-stdin] [--helper] [--port <n>] [--window-id <id>]
 *       --helper: started for the single window's helper of that Computer, its door lets through
 *       only the helper's table (helper-table.ts); --secret-from-stdin: its door's secret is stdin's
 *       first line (the shell keeps one per Computer for the app's life), stdin's end ends it;
 *       --port: the door's port asked first (the one before), another when taken;
 *       --window-id: the id of the shell's window this client works for (1 to 200 of A-Z a-z 0-9 _ . : -),
 *       put by its door on every request it forwards (x-cadrega-window): the shell makes one for the
 *       life of its window and gives the same to every start of a Computer's helper, so the Computer
 *       that owns a page names the same asker across a helper's restart; without it, one made at start
 *   broker --data <data folder> --socket <path> --until-stdin-ends
 *       this installation's broker (broker.ts): one session with each paired Computer, its catalog,
 *       and leases of its door for the shell's native reader, on the Unix socket the shell named
 *       (bound as it is: a name already there is a refusal). Its ready line, once, on stdout:
 *       «cadrega-broker-ready {"control":{"token":…}}»; nothing else of it is ever printed. It ends
 *       with its stdin, and by itself (code 0) when no pairing is left
 *   broker --check
 *       answers that the bundled broker runs (`cadrega-broker ok`), and does nothing else
 *   screen --computer <dir>/<key>.json [--computer-fd <inherited fd>] --until-stdin-ends
 *       one viewing of that Computer's screen (viewer.ts): a channel of its own, the screen's stream,
 *       a port on 127.0.0.1 for Apple's Screen Sharing alone (verified), its events on stdout
 *       («screen-event {…}», screen.ts); it ends when its stdin ends, and when the viewing does
 */
const [command = "", ...args] = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const required = (name: string) => {
  const value = option(name);
  if (!value) throw new Usage(`${command} needs ${name}`);
  return value;
};
class Usage extends Error {}

/**
 * A Computer's pairing as the command line names it, one way for the client and the screen's
 * viewing: by the descriptor its starter opened, checked and handed over (`--computer-fd`: the
 * window's shell for the client, the helper for the viewing, powers.ts `startScreenViewer`), the name
 * then only naming the pin and the identity's folder (computer-file.ts `readComputer`); else by its
 * file. Its name is the shown one (`shownName`), never a refusal.
 */
async function namedComputer(command: string): Promise<Computer> {
  if (!args.includes("--computer-fd")) return readComputer(required("--computer"));
  const fd = Number(required("--computer-fd"));
  if (!Number.isInteger(fd) || fd < 3 || fd > 0x7fffffff) throw new Usage(`${command} needs --computer-fd as an inherited descriptor above stderr`);
  return readComputer(required("--computer"), fd);
}

/** A road as the window's log says it. */
const roadWords = (road: RoadName) => (road === "lan" ? "local network" : road);

/**
 * The data folder a Computer's file belongs to, when it is the app's (`<data>/connect/computers/<key>.json`):
 * where this process keeps its road state for the app's Settings (meter.ts). Otherwise none.
 */
function dataOfComputer(file: string | undefined) {
  if (!file) return undefined;
  const computers = dirname(resolve(file));
  return basename(computers) === "computers" && basename(dirname(computers)) === "connect" ? dirname(dirname(computers)) : undefined;
}

async function client() {
  // Register the shell's lifeline before attempting to reach the Computer.
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // The single window's helper of this Computer (--helper): the shell gives the secret it keeps for
  // this Computer as stdin's first line (--secret-from-stdin), never in an argument or the
  // environment, and the port of the client before (--port); stdin's end still ends it.
  let secret: string | undefined;
  if (args.includes("--secret-from-stdin")) {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.once("close", stop);
    process.stdin.once("error", stop);
    secret = await new Promise<string | undefined>((done) => {
      lines.once("line", (line) => done(/^[0-9a-f]{64}$/.test(line) ? line : undefined));
      lines.once("close", () => done(undefined));
    });
    if (!secret) throw new Usage("--secret-from-stdin: the first line of stdin is the door's secret, 64 hex characters");
  } else if (args.includes("--until-stdin-ends")) process.stdin.once("end", stop).once("error", stop).resume();
  const port = option("--port") === undefined ? undefined : Number(option("--port"));
  if (port !== undefined && !(Number.isInteger(port) && port > 1023 && port < 65536)) throw new Usage("--port: a loopback port of 1024 to 65535");
  // The shell's window this client works for (client.ts `window`): named by the shell, never by a page.
  const windowId = args.includes("--window-id") ? option("--window-id") ?? "" : undefined;
  if (windowId !== undefined && !/^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,199}$/.test(windowId)) throw new Usage("--window-id: 1 to 200 characters of A-Z a-z 0-9 _ . : - (not starting with -)");

  let computer: Computer;
  if (args.includes("--computer-fd") || option("--computer")) {
    computer = await namedComputer("client");
  } else {
    const remote = parseRemote(required("--remote"));
    if (!remote) throw new StartFailure("Cadrega Connect: --remote must be host:port");
    const pin = canonicalFingerprint(required("--pin"));
    if (!pin) throw new StartFailure("Cadrega Connect: --pin must be a fingerprint (43 base64url characters, 32 bytes)");
    computer = { name: "", remote, pin, identity: resolve(required("--identity")) };
  }
  // The window runs this Mac's own pages, beside this bundle, and speaks its own core's protocol.
  // Run from the sources (a test) there are neither: no page is served and no wire compared.
  const here = dirname(fileURLToPath(import.meta.url));
  const [pages, bundle] = [resolve(here, "../renderer"), resolve(here, "../core/core.mjs")];
  // The single window's helper's client keeps its road under its own role: Settings say it apart from a window's.
  const meter = new Meter(args.includes("--helper") ? "helper" : "chat");
  // The app's data folder, when the Computer's file is one of its own: the direct road's switch and
  // catalogue are there, and this process's road state for Settings.
  const data = dataOfComputer(option("--computer"));
  const roads = roadsFor(computer, { ...(data ? { data } : {}), meter });
  const running: Client = await startClient({
    ...(existsSync(pages) ? { pages } : {}),
    // Its wire is compared with the Computer's, never its build (packages/contracts/src/wire.ts).
    ...(existsSync(bundle) ? { wire: WIRE_VERSION, release: releaseOf(bundle) } : {}),
    // The road is said once the session on it is verified (session.ts), never at its carrier.
    dial: roads.dial,
    meter,
    hostFingerprint: computer.pin,
    identityDir: computer.identity,
    startSignal: stopping.signal,
    ...(computer.name ? { name: computer.name } : {}),
    // The shell watches the page's door by its requests in flight (helper-table.ts `counted`).
    ...(args.includes("--helper") ? { helper: true, inflight: (n: number) => void process.stdout.write(`connect-door ${JSON.stringify({ inflight: n })}\n`) } : {}),
    ...(secret ? { secret } : {}),
    ...(port ? { port } : {}),
    ...(windowId ? { window: windowId } : {}),
    log: (line) => console.error(line),
  }).catch((error) => {
    if (stopping.signal.aborted && error === stopping.signal.reason) process.exit(0);
    throw error;
  });
  const said = (road: RoadName | null) => road && console.error(`connect: ${shownName(computer.name)} by the ${roadWords(road)} road`);
  said(running.road);
  running.events.on("up", (live: Live) => said(live.road));
  running.events.on("down", (reason: string) => console.error(`connect: the session with ${shownName(computer.name)} was lost (${reason})`));
  // The road and its counters (meter.ts): a line on stderr (the window's log) from the ready line on,
  // and a file for this Mac's Settings while this process lives (a Computer's file of the app's data folder only).
  const road = publishRoad(meter, { line: (text) => void process.stderr.write(text), ...(data ? { file: { data, pin: computer.pin } } : {}) });
  // The direct road switched off on this Mac: a session on the house's network ends now (spento vuol
  // dire spento), and what was learnt of the Computer's private addresses goes from memory and disk.
  const unwatch = roads.watchSwitch(() => running.drop("lan"));
  let quitting = false;
  const quit = async (code: number, reason?: string) => {
    if (quitting) return;
    quitting = true;
    if (reason) console.error(reason);
    unwatch();
    await running.close().catch(() => {});
    await road.close();
    process.exit(code);
  };
  void running.ended.then(({ code, reason }) => quit(code, code ? reason : undefined));
  if (stopping.signal.aborted) return quit(0);
  stopping.signal.addEventListener("abort", () => void quit(0), { once: true });
  process.stdout.write(CORE_READY_PREFIX + JSON.stringify(running.ready) + "\n");
  road.now();
}

/**
 * The broker (broker.ts), on its parent's life line: stdin's end ends it, as does a reading that finds
 * no pairing left. Its token goes out once, on the ready line; its words on stderr carry none.
 */
async function broker() {
  if (args.includes("--check")) {
    process.stdout.write("cadrega-broker ok\n");
    return;
  }
  if (!args.includes("--until-stdin-ends")) throw new Usage("broker needs --until-stdin-ends: it lives as long as the shell that started it");
  const here = dirname(fileURLToPath(import.meta.url));
  const bundle = resolve(here, "../core/core.mjs");
  const running = await startBroker({
    data: resolve(required("--data")),
    socket: required("--socket"),
    // Its wire is compared with each Computer's, never its build (packages/contracts/src/wire.ts).
    wire: WIRE_VERSION,
    ...(existsSync(bundle) ? { release: releaseOf(bundle) } : {}),
    log: (line) => console.error(line),
  });
  let quitting = false;
  const quit = async (code: number) => {
    if (quitting) return;
    quitting = true;
    await running.close().catch(() => {});
    process.exit(code);
  };
  void running.ended.then((code) => quit(code));
  process.on("SIGTERM", () => void quit(0));
  process.on("SIGINT", () => void quit(0));
  process.stdin.once("end", () => void quit(0)).once("error", () => void quit(0));
  process.stdin.resume();
  process.stdout.write(BROKER_READY_PREFIX + JSON.stringify({ control: { token: running.token } }) + "\n");
}

/**
 * Delivery 4, THE LINK (link.ts): the core's asking side of the road between two cores, on the core's
 * life line (stdin's end ends it). Its ready line on stdout, `connect-link {"token": …}`, is for the
 * core alone (a pipe only it reads).
 */
async function link() {
  if (!args.includes("--until-stdin-ends")) throw new Usage("link needs --until-stdin-ends: it lives as long as the core that started it");
  const here = dirname(fileURLToPath(import.meta.url));
  const bundle = resolve(here, "../core/core.mjs");
  // A shielded check's link (check-core.cjs admits it under its bootstrap): loopback Computers alone,
  // any other road a violation, 79, which the check core that started it makes its own.
  const check = process.env.CADREGA_CHECK_CORE === "1";
  const running = await startLink({
    data: resolve(required("--data")),
    socket: required("--socket"),
    wire: WIRE_VERSION,
    ...(existsSync(bundle) ? { release: releaseOf(bundle) } : {}),
    log: (line) => console.error(line),
    ...(check
      ? {
          loopbackOnly: true,
          violation: (message: string) => {
            try {
              writeSync(2, `shield violation link pid ${process.pid}: ${message}\n`);
            } catch {
              // Losing stderr does not let the link go on.
            }
            process.exit(79);
          },
        }
      : {}),
  });
  let quitting = false;
  const quit = async (code: number) => {
    if (quitting) return;
    quitting = true;
    await running.close().catch(() => {});
    process.exit(code);
  };
  process.on("SIGTERM", () => void quit(0));
  process.on("SIGINT", () => void quit(0));
  process.stdin.once("end", () => void quit(0)).once("error", () => void quit(0));
  process.stdin.resume();
  process.stdout.write(LINK_READY_PREFIX + JSON.stringify({ token: running.token }) + "\n");
}

/** One viewing of a Computer's screen (viewer.ts), on its parent's life line: stdin's end ends it. */
async function screen() {
  const computer = await namedComputer("screen");
  // Its free words, dated: the helper keeps them in connect/screen.log (powers.ts `screenLog`).
  const said = (line: string) => console.error(`${new Date().toISOString()} ${line}`);
  if (!args.includes("--until-stdin-ends")) throw new Usage("screen runs on its parent's life line: --until-stdin-ends");
  const meter = new Meter("screen");
  let road: "direct" | "relay" = "relay";
  const data = dataOfComputer(option("--computer"));
  const published = publishRoad(meter, data ? { file: { data, pin: computer.pin } } : {});
  const viewer = startViewer({
    carrier: carrierFor(computer, (r) => (road = r)),
    // Said once its channel is verified, never at its carrier.
    verified: () => {
      said(`connect: the screen of ${computer.name} by the ${road} road`);
      return road;
    },
    meter,
    hostFingerprint: computer.pin,
    identityDir: computer.identity,
    log: said,
    // Its events, the one thing on stdout (screen.ts).
    event: (event) => void process.stdout.write(screenEventLine(event)),
  });
  const close = () => void viewer.close();
  process.stdin.once("end", close).once("error", close).resume();
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  const why = await viewer.ended;
  await published.close();
  // Everything of it has closed: a refusal or a failure says so in its exit code too.
  process.exit(why === "closed" || why === "ended" || why === "not-reconnected" || why === "stopped" ? 0 : 6);
}

async function host() {
  const identityDir = resolve(required("--identity"));
  const dataDir = resolve(required("--data"));
  const relay = option("--relay");
  // Its end, registered before anything waits: a signal; with --until-stdin-ends or
  // --core-from-stdin, the end of stdin or an error on it (its parent went, or let it go).
  let stop!: () => void;
  const stopped = new Promise<void>((done) => (stop = done));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  let given: Promise<CoreForHost> | undefined;
  // The host once it serves: what the core's commands act on (none before: nothing to stop then).
  let serving: Host | undefined;
  let push: MobilePushHost | undefined;
  let active = 0;
  const writePush = (line?: string) => {
    if (line && process.stdout.writable) process.stdout.write(line);
  };
  const privateCommand = async (line: string) => {
    const command = readPushCommand(line);
    if (!command || process.stdout.writableNeedDrain) return;
    const answer = (outcome: HostPushOutcome) => writePush(pushResponseLine({ id: command.id, ...outcome }));
    if (!push) return answer({ code: "unavailable", revision: 0 });
    if (active >= PUSH_IN_FLIGHT) return answer({ code: "throttled", revision: 0 });
    active++;
    try {
      answer(await push.handle(command));
    } finally {
      active--;
    }
  };
  // This Mac's kind, asked of the core once, at the first authenticated hello that says it
  // (host.ts): `machine-wanted` on stdout, answered with `machine` on stdin (host-events.ts).
  let known: MachineKind | undefined;
  let answer: ((kind: MachineKind | undefined) => void) | undefined;
  let asked: Promise<MachineKind | undefined> | undefined;
  const machine = () =>
    known
      ? Promise.resolve(known)
      : (asked ??= new Promise<MachineKind | undefined>((done) => {
          answer = done;
          process.stdout.write(hostEventLine({ kind: "machine-wanted" }));
        }));
  if (args.includes("--core-from-stdin")) {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    given = new Promise<CoreForHost>((done, fail) => {
      let first = true;
      lines.on("line", (line) => {
        if (first) {
          first = false;
          try {
            done(hostRecordOf(JSON.parse(line.slice(0, 8192))));
          } catch {
            fail(new Usage("The core is named on stdin in a way the host does not take"));
          }
          return;
        }
        if (line.startsWith(PUSH_PREFIX)) return void privateCommand(line).catch(() => {});
        const command = readHostCommand(line);
        if (command?.t === "screen.stop")
          void (serving?.screen.stop(command.peer) ?? Promise.resolve()).then(() => void process.stdout.write(hostEventLine({ kind: "screen-stopped", id: command.id })));
        else if (command?.t === "machine") answer?.((known = command.kind ?? undefined));
      });
      lines.once("close", () => fail(new Usage("No core was named on stdin")));
    });
    given.catch(() => {});
    lines.once("close", stop);
    process.stdin.once("error", stop);
  } else if (args.includes("--until-stdin-ends")) process.stdin.once("end", stop).once("error", stop).resume();
  // The core named on stdin is checked for this folder before anything is served: never core.json.
  const core = given ? await sameFolder(await given, dataDir) : undefined;
  const serve = () =>
    startHost({
      dataDir,
      identityDir,
      listen: required("--listen"),
      ...(option("--name") ? { name: computerName(option("--name")) ?? undefined } : {}),
      // A branch of its own beside --listen (whose loopback rule it does not change): the direct road.
      ...(args.includes("--direct") ? { direct: true } : {}),
      ...(core ? { core, machine, onTrustCheck: () => void push?.reconcile() } : {}),
      log: (line) => console.error(line),
    }).then((running) => {
      const { host, port } = running.address;
      console.error(`connect: host ${running.name} on ${host.includes(":") ? `[${host}]` : host}:${port}, key ${running.fingerprint}`);
      if (args.includes("--announce-identity")) process.stdout.write(hostEventLine({ kind: "identity", key: running.fingerprint }));
      serving = running;
      // Who is looking at this Mac's screen, for the core, on stdout (host-events.ts).
      running.screen.onChange((state) =>
        void process.stdout.write(hostEventLine(state ? { kind: "screen", state: state.state, peer: state.peer } : { kind: "screen", state: "none" })),
      );
      return running;
    });
  if (!relay) {
    const running = await serve();
    await stopped;
    await running.close();
    process.exit(0);
  }
  // With a relay: the room's lock first, before the room is read or made; let go last.
  await withRoom(identityDir, async (token) => {
    const was = await readRoom(identityDir);
    if (args.includes("--move-room") && was && was.relay !== relayOrigin(relay)) {
      // Another bridge was set: the room there is forgotten (if it answers) and goes here.
      await forgetRoom(token, 5000).catch(() => {});
      await removeRoom(token);
      console.error("connect: the room moved to the new relay: every window must pair again");
    }
    await roomAt(token, relay);
    const running = await serve();
    const agent = startRelayAgent(token, {
      accept: running.accept,
      onPushCapabilities: envs => {
        if (!push) return;
        writePush(pushCapabilitiesLine({ envs }));
        push.flushDrops();
      },
      // A seat is admitted while its key is in the trust list, read at the moment it comes.
      admits: async (seat, room) => (await readTrust(identityDir)).some((device) => seatOf(room, device.fingerprint) === seat),
      log: (line) => console.error(line),
      // The room's state at the relay, for the core: on stdout, which carries nothing else (host-events.ts).
      event: (event) => void process.stdout.write(hostEventLine(event)),
    });
    if (core) {
      // A damaged or inaccessible push store must not affect ordinary Connect.
      push = await MobilePushHost.open(token, running.fingerprint, agent).catch(() => undefined);
      if (push && agent.pushCapabilities().length) {
        writePush(pushCapabilitiesLine({ envs: agent.pushCapabilities() }));
        push.flushDrops();
      }
    }
    await stopped;
    await push?.close();
    push = undefined;
    // Tell any screen viewer why it is closing while the relay still carries the session.
    // Every socket of the room is closed before the lock goes.
    try {
      await running.close();
    } finally {
      await agent.close();
    }
  });
  process.exit(0);
}

/**
 * The person's answer, read from stdin as one line: «s», «si», «sì», «y» or «yes» is yes. Once it
 * is read, stdin is let go: the command ends when its pairing has, not when its input does (a pipe
 * left open by whoever started it: GPT-6.2 Astra's seventh reading). pair-offer and pair-accept
 * both ask here.
 */
function askStdin(words: string[]) {
  process.stdout.write(`words ${words.join(" ")}\n`);
  return new Promise<boolean>((done) => {
    const lines = createInterface({ input: process.stdin });
    lines.once("line", (line) => {
      // Answered before the close, whose own handler says no.
      done(/^\s*(s|si|sì|y|yes)\s*$/i.test(line));
      lines.close();
      process.stdin.destroy();
    });
    lines.once("close", () => done(false));
  });
}

/**
 * This Mac's name for the other side of a pairing: `--name`, an explicit override for that pairing
 * alone (never saved, as `--as` names the other side); else the name its app shows, from the one
 * place (app-files.ts `thisMacName`: the settings of the data folder an identity in
 * `<data>/connect/identity` belongs to), else its host name. Never the identity's.
 */
async function proposedName(identityDir: string) {
  const given = option("--name");
  if (given === undefined) return thisMacName(dataOfIdentity(identityDir));
  const name = computerName(given);
  if (!name) throw new Usage(`The name this Mac proposes (--name) needs to be ${NAME_RULE}: nothing was paired`);
  return name;
}

async function pairOffer() {
  const identityDir = resolve(required("--identity"));
  // Only the room's relay is read here, to open the pairing (never made, no lock: the host may be
  // running). The room a ticket is made from is read again at the point of no return (pairing.ts).
  const at = (await readRoom(identityDir))?.relay;
  if (!at) throw new Usage("This Computer has no room yet: start its host once with --relay");
  const relay = option("--relay");
  if (relay && relayOrigin(relay) !== at) throw new Usage(`This Computer's room is at ${at}, not ${relayOrigin(relay)}`);
  const paired = await offerPairing({
    room: { relay: at },
    identityDir,
    propose: await proposedName(identityDir),
    confirm: askStdin,
    onCode: (code) => process.stdout.write(`code ${showCode(code)}\n`),
  });
  if (paired.kept) return void process.stdout.write(`paired ${paired.fingerprint} ${paired.name}\n`);
  // Trusted, and the other side did not say it kept this Computer: said, never as a failure.
  process.stdout.write(`trusted ${paired.fingerprint} ${paired.name}\n`);
  console.error(paired.kept === false ? NOT_KEPT_COMPUTER : HALF_COMPUTER);
  process.exitCode = 3;
}

async function pairAccept() {
  const identityDir = resolve(required("--identity"));
  const computers = resolve(required("--computers"));
  // A bare folder of Computers: this command does not know which data folder, so which window's
  // folder, an open «Dimentica» there would remove. It pairs nothing over one (forget.ts); the save
  // refuses again under the Computer's lock (computer-file.ts) for one that opens meanwhile.
  const open = await openForgets(computers);
  if (open.length)
    throw new Error(`a «Dimentica» was interrupted in ${computers} (${open.map((pin) => `forget-${pin}.json`).join(", ")}): open Cadrega on this Mac, which finishes it, then pair again; nothing was paired`);
  const paired = await acceptPairing({
    relay: required("--relay"),
    code: required("--code"),
    identityDir,
    propose: await proposedName(identityDir),
    confirm: askStdin,
    // Saved last, as <dir>/<its key>.json (computer-file.ts, `saveComputer`). The name is the
    // person's (--as), else the one the Computer proposed once the words were confirmed.
    computers,
    // Given, even empty, is given: the one rule for a name decides (an empty one is refused).
    ...(args.includes("--as") ? { as: option("--as") ?? "" } : {}),
  });
  process.stdout.write(`paired ${paired.fingerprint} ${paired.name}\nfile ${paired.file}\n`);
}

async function main() {
  switch (command) {
    case "identity": {
      const given = option("--name");
      if (given !== undefined && !computerName(given)) throw new Usage(`--name needs to be ${NAME_RULE}`);
      const identity = await loadIdentity(resolve(required("--dir")), computerName(given) ?? shownName(hostname().replace(/\.local$/, "")));
      console.log(identity.fingerprint);
      return;
    }
    case "trust": {
      const dir = resolve(required("--dir"));
      const add = option("--add"), remove = option("--remove");
      if (add) {
        const fingerprint = canonicalFingerprint(add);
        if (!fingerprint) throw new Usage("--add needs a fingerprint (43 base64url characters, 32 bytes)");
        const name = computerName(required("--name"));
        if (!name) throw new Usage(`--name needs to be ${NAME_RULE}: the trust list is as it was`);
        await trustDevice(dir, fingerprint, name);
      } else if (remove) {
        const fingerprint = canonicalFingerprint(remove);
        if (!fingerprint) throw new Usage("--remove needs a fingerprint (43 base64url characters, 32 bytes)");
        if (!(await forgetDevice(dir, fingerprint))) throw new Usage("That fingerprint is not in the trust list");
      }
      console.log(JSON.stringify(await readTrust(dir), null, 2));
      return;
    }
    case "host":
      return host();
    case "pair-offer":
      return pairOffer();
    case "pair-accept":
      return pairAccept();
    case "rotate-room": {
      const { forgotten } = await withRoom(resolve(required("--identity")), (token) => rotateRoom(token));
      console.log(forgotten ? "rotated: the old room is forgotten at the relay; every window must pair again" : "rotated: the relay could not be reached to forget the old room (it goes in 90 days); every window must pair again");
      return;
    }
    case "forget-room": {
      // Not under a running host (it holds the room's lock).
      await withRoom(resolve(required("--identity")), async (token) => {
        await forgetRoom(token);
        await removeRoom(token);
      });
      console.log("forgotten");
      return;
    }
    case "client":
      return client();
    case "screen":
      return screen();
    case "broker":
      return broker();
    case "link":
      return link();
    default:
      throw new Usage("Usage: connect.mjs identity | trust | host | pair-offer | pair-accept | forget-room | rotate-room | client | broker | link | screen (see packages/connect/src/main.ts)");
  }
}

try {
  await main();
} catch (error) {
  const said = error instanceof StartFailure || error instanceof Usage || error instanceof UnsafePermissions;
  console.error(said ? (error as Error).message : `Cadrega Connect: ${(error as Error).message ?? error}`);
  // 2: not started (the host not reached, a file not as it should be); 4: the Computer's key is not the one paired.
  process.exit(error instanceof StartFailure ? error.code : error instanceof UnsafePermissions ? 2 : 1);
}
