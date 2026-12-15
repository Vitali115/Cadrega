import type { MachineKind } from "@cadrega/contracts";
import { own, withNodeRuntimeEnv } from "../../shared/src/processes";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { appliedValues, connectDir, identityDir, readConnectSettings } from "../../connect/src/app-files";
import type { DesktopLink } from "../../shared/src/desktop-link";
import {
  hostCommandLine, readHostEvent, PUSH_IN_FLIGHT, PUSH_PREFIX, pushCommandLine, readPushCapabilities,
  readPushResponse, type HostPushCommand,
} from "../../connect/src/host-events";
import { DEFAULT_RELAY_URL, relayOrigin } from "../../connect/src/room";
import type { MobilePushEnvironment, MobilePushRoute } from "../../contracts/src/mobile";
import type { ScreenWatchState } from "../../contracts/src/computers";
import { randomBytes } from "node:crypto";
import { CHILD_STOP_MS } from "./shutdown";

/**
 * «Raggiungibile» (Settings › Computer, docs/connect.md «Il Computer dall'app»): this Mac's Connect
 * host as a CHILD of this core, while Cadrega is open on this Mac and not after. The core owns it
 * because it is what the host serves: it knows exactly which run of the core the host forwards
 * to, and a helper that crashes or starts again leaves both the turns and the remote windows going
 * (GPT-6.2 Astra's answer, 18 Nov).
 *
 * ONE owner of the children's lives (GPT-6.2 Astra's second reading, R2–R6, R13): the host is held
 * by this object alone, which does one step at a time. Its only doors are `reconcile` (the host
 * started or stopped as the settings say) and `close` (the core going). «Cambia stanza» is not in
 * the app (the owner's decision after her fifth reading): `connect.mjs rotate-room`, with the app
 * closed, ends every pairing at once; «Rimuovi» ends one. A close shuts the door first: nothing starts after it began; every
 * caller of close waits for the same end; a child's handle is kept until it has really exited; the
 * forced end of a child comes within CHILD_STOP_MS, before the core's own deadline (shutdown.ts).
 * A `spawn` that fails is an outcome like an exit, handled once, never an exception of the core.
 * The health timer lives only while the host is «reachable». «Spento» is said only here, where
 * the child's exit was seen.
 *
 * - The helper is the one writer of `connect/settings.json` (app-files.ts). It sends this core ONE
 *   private command over the desktop link, `connect.reconcile`, with no parameter: at its start and
 *   after each change. The core reads the settings from its own folder.
 * - The host is told the core on its stdin, as ONE record (core-file.ts `hostRecordOf`: loopback
 *   address, the REMOTE credential, pid, real folder, build, start), then the same stdin stays
 *   open: its end is the host's end (connect.mjs `host --core-from-stdin`). Neither the core's
 *   token nor the desktop link's is ever in it.
 * - What the host is doing at the relay is read from its EVENTS alone (GPT-6.2 Astra's sixth
 *   reading, S3): one line each on its stdout, `connect-event {"kind":…}` (connect/src/host-events.ts:
 *   registered, lost, unreadable, closed). Its stderr is free text (a name can carry any words): kept
 *   in host.log, read for nothing.
 * - The keys of Connect (identity, trust list, room) stay in the host's process.
 * - EVERY child lives by this core's life line (GPT-6.2 Astra's third reading, T6): a stdin pipe
 *   this core holds, and a flag that makes the child end when it ends (`--core-from-stdin` for the
 *   host). connect-host.lifeline.test.ts checks every `spawn` in this file for both.
 * - Whether the host runs is worked out from the settings at every meeting, never from what was
 *   last sent (T1): `reconcile` once by the core at its start (server.ts), then at each connection
 *   of a helper's desktop link and after each change (apps/desktop/computers.ts).
 *
 * With the switch off and nothing asked, this makes nothing: no process, timer or file.
 */
/**
 * What the core says of its host. `applied`: the revision of the settings this word answers
 * (app-files.ts `ConnectSettings.revision`; GPT-6.2 Astra's fourth reading, F1, the owner's rule 1):
 * the settings read by the step that made it true, or, for a running host's own events, the latest
 * revision that host was confirmed to satisfy. A word without it (the core closing) confirms no
 * revision. `values`, with it: the digest of the normalised values it applied (app-files.ts
 * `appliedValues`: the switch and the bridge, what the host depends on), so that a file changed by
 * hand under the same revision is not taken as confirmed (her fifth reading, V1). The helper says a
 * fact only when both are those of the settings saved now.
 */
export type HostState = { state: "off" | "connecting" | "reachable" | "no-bridge" | "error"; error?: string; bridge: string | null; applied?: string; values?: string };

/**
 * Who is looking at this Mac's screen through its host (docs/connect.md, «Lo schermo di un
 * Computer»), from the host's events alone (host-events.ts `screen`): the fingerprint of a computer
 * of the trust list and whether its viewing is opening, open or waiting; none when nobody is, and when no host
 * runs (a host gone took its sockets with it).
 */
export type ScreenWatch = { peer: string; state: ScreenWatchState } | null;
/** How long the host may take to confirm a stop before the core says it is not confirmed. */
export const SCREEN_STOP_MS = 10_000;

/** What the host is told on stdin (core-file.ts `hostRecordOf`): the core's remote credential, never its token nor the desktop link's. */
export interface HostRecord {
  url: string;
  remote: string;
  pid: number;
  dataDir: string;
  build: string;
  /** Its build as a person reads it (resident.ts `releaseOf`): said in the hello, beside `wire`. */
  release?: string;
  /** The version of the wire it speaks (packages/contracts/src/wire.ts): what a window compares. */
  wire?: number;
  startedAt: number;
}

export type MobilePushHostCode =
  | "pending" | "verified" | "accepted" | "duplicate" | "unavailable"
  | "disabled" | "throttled" | "invalid-registration" | "temporary" | "configuration";

export interface MobilePushHostResult {
  code: MobilePushHostCode;
  revision: number;
  retryAfterMs?: number;
  validUntilMs?: number;
}

export interface MobilePushHostBridge {
  pushCapabilities(): MobilePushEnvironment[];
  onPushCapabilities(listener: (envs: MobilePushEnvironment[]) => void): () => void;
  pushRegister(input: {
    peerPin: string; selfPin: string; installationId: string; link: string;
    env: MobilePushEnvironment; topic: string; tokenHex: string; key: string; expectedRevision: number;
  }): Promise<MobilePushHostResult>;
  pushConfirm(input: {
    peerPin: string; selfPin: string; link: string; expectedRevision: number; nonce: string;
  }): Promise<MobilePushHostResult>;
  pushSend(input: {
    peerPin: string; selfPin: string; installationId: string; link: string;
    eid: string; route: MobilePushRoute; ttlSec: number;
  }): Promise<MobilePushHostResult>;
  pushDrop(input: {
    peerPin: string; selfPin: string; installationId: string; link?: string; expectedRevision?: number;
  }): Promise<MobilePushHostResult>;
  pushStatus(input: {
    peerPin: string; selfPin: string; installationId?: string;
  }): Promise<MobilePushHostResult>;
}

export interface ConnectHostOptions {
  headless?: { bridge: string; name?: string; fingerprint(key: string): void };
  /** The data folder, as its real path. */
  dataDir: string;
  /** dist/connect/connect.mjs. */
  connectBundle: string;
  /** Node, or Electron's binary run as Node: what runs the host. */
  node?: string;
  /** This core, as the host is told it at each start. */
  record: () => HostRecord;
  /**
   * This Mac's kind (machine.ts), asked only when the running host says a paired computer's
   * authenticated hello wants it (`machine-wanted`, host-events.ts), and told it on its stdin;
   * never at the start (Astra's fourth reading: a core with nobody to tell runs no program for it).
   */
  machine?: () => Promise<MachineKind | undefined>;
  log?: (line: string) => void;
  /** How long a host must have stayed reachable before its failures count from zero again. */
  healthyMs?: number;
  /**
   * Whether this core lets its host open the direct road (docs/connect.md, «La strada diretta»):
   * only the app's own core says so (server.ts); then `--direct` is passed while the person has not
   * switched it off (Settings › Computer, `connect/settings.json` `direct`). Without it, never: a
   * test or another caller of this supervisor never makes a host listen on this Mac's network.
   */
  direct?: boolean;
}

const backoff = (failures: number) => Math.min(60_000, 1000 * 2 ** Math.max(0, failures - 1));

/** A child of this core, kept from its start until it has really exited, or could not start. */
interface Kept {
  child: ChildProcess;
  /** Settles once: when it exited, or when it could not be started (`error`). */
  ended: Promise<{ code: number | null; signal: string | null; error?: Error }>;
  done: boolean;
}

/** A child taken in hand: its end seen once, whether it exited or could not start; never thrown at the core. */
function keep(start: () => ChildProcess): Kept {
  let settle!: (how: { code: number | null; signal: string | null; error?: Error }) => void;
  const ended = new Promise<{ code: number | null; signal: string | null; error?: Error }>((done) => (settle = done));
  let child: ChildProcess;
  const kept = { ended, done: false } as Kept;
  const finish = (how: { code: number | null; signal: string | null; error?: Error }) => {
    if (kept.done) return;
    kept.done = true;
    settle(how);
  };
  try {
    child = start();
  } catch (error) {
    // Refused before it was made (an argument the system will not take): an end like any.
    child = Object.assign(new EventEmitter(), { pid: undefined, stdin: null, stdout: null, stderr: null, kill: () => false }) as unknown as ChildProcess;
    kept.child = child;
    finish({ code: null, signal: null, error: error as Error });
    return kept;
  }
  kept.child = child;
  child.once("exit", (code, signal) => finish({ code, signal }));
  // A spawn that failed (no such program): the child never ran. An error of a running child
  // (a signal it could not be sent) is no end: its exit still comes.
  child.on("error", (error) => {
    if (child.pid === undefined) finish({ code: null, signal: null, error });
  });
  child.stdin?.on("error", () => {});
  return kept;
}

export function connectHost(options: ConnectHostOptions) {
  const log = options.log ?? (() => {});
  const healthyMs = options.healthyMs ?? 30_000;
  let state: HostState = { state: "off", bridge: null };
  const listeners = new Set<(state: HostState) => void>();
  /** The host, the bridge it was started on, and the latest revision of the settings it was confirmed to satisfy (its events name it). */
  let host: (Kept & { bridge: string; direct: boolean; applied: string; values: string; stopping: boolean; healthy?: ReturnType<typeof setTimeout> }) | undefined;
  /** The door: shut for good once the core goes. */
  let shut = false;
  /** The one end every caller of `close` waits for. */
  let closing: Promise<void> | undefined;
  let failures = 0;
  /** Not started again before this instant (a host that failed lately: 1 s, doubling to 60 s). */
  let retryAt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Who is looking at the screen, as the running host last said (`ScreenWatch`). */
  let screen: ScreenWatch = null;
  const screenListeners = new Set<(watch: ScreenWatch) => void>();
  /** The stops asked of the running host, by id, waiting for its `screen-stopped`. */
  const stops = new Map<string, { host: Kept; finish: (ok: boolean) => void }>();
  let environments: MobilePushEnvironment[] = [];
  const pushListeners = new Set<(envs: MobilePushEnvironment[]) => void>();
  const pending = new Map<string, { host: Kept; finish(result: MobilePushHostResult): void }>();
  const unavailable = (): MobilePushHostResult => ({ code: "unavailable", revision: 0 });
  function capabilities(next: MobilePushEnvironment[]) {
    if (next.join() === environments.join()) return;
    environments = next;
    for (const listener of pushListeners) {
      try { listener([...next]); } catch {}
    }
  }
  function retirePush(child: Kept) {
    for (const request of pending.values()) if (request.host === child) request.finish(unavailable());
    if (host === child) capabilities([]);
  }
  function askPush(command: HostPushCommand): Promise<MobilePushHostResult> {
    const running = host;
    const input = running?.child.stdin;
    if (shut || !running || running.stopping || running.done || !input?.writable || input.destroyed)
      return Promise.resolve(unavailable());
    // Local revocation and status still work while the relay is offline.
    if (command.t !== "drop" && command.t !== "status" &&
        (!environments.length || (command.t === "register" && !environments.includes(command.input.env))))
      return Promise.resolve(unavailable());
    if (pending.size >= PUSH_IN_FLIGHT || input.writableNeedDrain)
      return Promise.resolve({ code: "throttled", revision: 0 });
    const line = pushCommandLine(command);
    if (!line) return Promise.resolve({ code: "invalid-registration", revision: 0 });
    const { id } = command;
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(unavailable()), 10_000);
      timer.unref?.();
      const finish = (result: MobilePushHostResult) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        resolve(result);
      };
      pending.set(id, { host: running, finish });
      try {
        input.write(line, error => { if (error) finish(unavailable()); });
      } catch {
        finish(unavailable());
      }
    });
  }
  const pushId = () => randomBytes(16).toString("base64url");
  const push: MobilePushHostBridge = {
    pushCapabilities: () => [...environments],
    onPushCapabilities(listener) {
      pushListeners.add(listener);
      return () => void pushListeners.delete(listener);
    },
    pushRegister: input => askPush({ id: pushId(), t: "register", input }),
    pushConfirm: input => askPush({ id: pushId(), t: "confirm", input }),
    pushSend: input => askPush({ id: pushId(), t: "send", input }),
    pushDrop: input => askPush({ id: pushId(), t: "drop", input }),
    pushStatus: input => askPush({ id: pushId(), t: "status", input }),
  };

  const setScreen = (next: ScreenWatch) => {
    if (next?.peer === screen?.peer && next?.state === screen?.state) return;
    screen = next;
    for (const listener of screenListeners) listener(screen);
  };

  const set = (next: HostState) => {
    if (next.state === state.state && next.error === state.error && next.bridge === state.bridge && next.applied === state.applied && next.values === state.values) return;
    state = next;
    for (const listener of listeners) listener(state);
  };

  /** A child told to end (its stdin closed), awaited; past CHILD_STOP_MS ended through its handle. */
  async function end(kept: Kept) {
    if (kept.done) return;
    kept.child.stdin?.end();
    const timer = setTimeout(() => {
      if (!kept.done) kept.child.kill("SIGKILL");
    }, CHILD_STOP_MS);
    await kept.ended;
    clearTimeout(timer);
  }

  // One step at a time: the step running and at most one reconcile waiting, which every call made meanwhile shares.
  let turn: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work, work);
    turn = next.then(
      () => {},
      () => {},
    );
    return next;
  };
  let queued: Promise<HostState> | undefined;

  function reconcile(): Promise<HostState> {
    if (shut) return closing!.then(() => state);
    if (!queued)
      queued = serial(async () => {
        queued = undefined;
        await step();
        return state;
      });
    return queued;
  }

  async function step() {
    clearTimeout(retry);
    retry = undefined;
    if (shut) return;
    const saved = await readConnectSettings(options.dataDir);
    const settings = options.headless ? { ...saved, reachable: true, bridge: options.headless.bridge } : saved;
    if (shut) return;
    // Every word this step says names the revision it read: what it made true is true for it.
    const applied = settings.revision;
    const values = appliedValues(settings);
    if (!settings.reachable || !settings.bridge) {
      await stopHost();
      // The close says the end itself, once every child has gone.
      if (shut) return;
      return set(settings.reachable ? { state: "no-bridge", bridge: null, applied, values } : { state: "off", bridge: settings.bridge, applied, values });
    }
    // The direct road as these settings ask it: only if this core allows it at all.
    const direct = options.direct === true && settings.direct;
    if (host && (host.bridge !== settings.bridge || host.direct !== direct)) {
      await stopHost();
      if (shut) return;
    }
    if (host) {
      // Only what the host does not depend on changed (the name): the running host satisfies these
      // settings, and says so for this revision, as it is (connecting, or reachable only if the
      // relay knows its room). Its events name this revision from now on.
      host.applied = applied;
      host.values = values;
      return set({ ...state, applied, values });
    }
    const wait = retryAt - Date.now();
    if (wait > 0) {
      // Failed lately: asked again once the pause is over. Said for this revision as it is.
      retry = setTimeout(() => void reconcile(), wait);
      retry.unref?.();
      return set({ state: "error", error: state.state === "error" && state.error ? state.error : "il collegamento al ponte riparte tra poco", bridge: settings.bridge, applied, values });
    }
    startHost(settings.bridge, direct, applied, values);
  }

  function startHost(bridge: string, direct: boolean, applied: string, values: string) {
    const roomOptions = options.headless
      ? ["--announce-identity", ...(options.headless.name ? ["--name", options.headless.name] : [])]
      : ["--move-room"];
    const kept = keep(() =>
      own("connect host").spawn(options.node ?? process.execPath, [options.connectBundle, "host", "--data", options.dataDir, "--identity", identityDir(options.dataDir), "--listen", "127.0.0.1:0", "--relay", bridge, ...roomOptions, "--core-from-stdin", ...(direct ? ["--direct"] : [])], {
        // stdout: its events, the one thing read for its state (host-events.ts); stderr: its log.
        stdio: ["pipe", "pipe", "pipe"],
        env: childEnvironment(),
      }),
    );
    const mine = Object.assign(kept, { bridge, direct, applied, values, stopping: false }) as NonNullable<typeof host>;
    host = mine;
    // Always write the record first, even if a state listener immediately asks for status.
    if (mine.child.stdin && !mine.child.stdin.destroyed) mine.child.stdin.write(JSON.stringify(options.record()) + "\n");
    set({ state: "connecting", bridge, applied, values });
    let out: number | undefined;
    try {
      mkdirSync(connectDir(options.dataDir), { recursive: true, mode: 0o700 });
      out = openSync(`${connectDir(options.dataDir)}/host.log`, "a", 0o600);
    } catch {}
    const unhealthy = () => {
      clearTimeout(mine.healthy);
      mine.healthy = undefined;
    };
    const logged = (line: string) => {
      if (out !== undefined)
        try {
          writeSync(out, `${new Date().toISOString()} ${line}\n`);
        } catch {}
    };
    // Its free text, kept in host.log and read for nothing (a name can carry any words: S3).
    if (mine.child.stderr) createInterface({ input: mine.child.stderr }).on("line", line => {
      if (!line.trimStart().startsWith(PUSH_PREFIX)) logged(line);
    });
    // Its state at the relay, from its events alone: a fixed prefix and one JSON object a line.
    if (mine.child.stdout)
      createInterface({ input: mine.child.stdout }).on("line", (line) => {
        if (line.startsWith(PUSH_PREFIX)) {
          if (host !== mine || mine.done || mine.stopping || shut) return;
          const cap = readPushCapabilities(line);
          if (cap) {
            try {
              if (state.state === "reachable" && relayOrigin(bridge) === DEFAULT_RELAY_URL) capabilities(cap.envs);
            } catch {}
            return;
          }
          const response = readPushResponse(line);
          if (response) {
            const { id, ...result } = response;
            const request = pending.get(id);
            if (request?.host === mine) request.finish(result);
          }
          return;
        }
        const event = readHostEvent(line);
        if (!event) return;
        logged(line);
        if (event.kind === "identity") {
          if (host === mine && !mine.stopping) options.headless?.fingerprint(event.key);
          return;
        }
        // The screen's events are this child's whatever it is doing: its sockets are its own.
        if (event.kind === "screen") return void (host === mine && setScreen(event.state === "none" ? null : { peer: event.peer, state: event.state }));
        // This Mac's kind, for a hello: asked now, told to this host if it still runs.
        if (event.kind === "machine-wanted") {
          const told = mine.child.stdin;
          void Promise.resolve(options.machine?.())
            .catch(() => undefined)
            .then((kind) => {
              if (told && !told.destroyed && host === mine && !mine.stopping) told.write(hostCommandLine({ t: "machine", kind: kind ?? null }));
            });
          return;
        }
        if (event.kind === "screen-stopped") {
          const stop = stops.get(event.id);
          if (stop?.host === mine) stop.finish(true);
          return;
        }
        // An old child's events stay its own: said only while it is the host, with its revision.
        if (host !== mine || mine.stopping) return;
        capabilities([]);
        if (event.kind === "registered") {
          set({ state: "reachable", bridge, applied: mine.applied, values: mine.values });
          // Its failures count from zero only once it has STAYED reachable a while.
          unhealthy();
          mine.healthy = setTimeout(() => {
            if (host === mine && state.state === "reachable") failures = 0;
          }, healthyMs);
          mine.healthy.unref?.();
        } else if (event.kind === "lost" || event.kind === "unreadable") {
          unhealthy();
          set({ state: "connecting", bridge, applied: mine.applied, values: mine.values });
        } else if (event.kind === "closed") {
          unhealthy();
          set({ state: "error", error: "il ponte ha chiuso la stanza di questo Mac", bridge, applied: mine.applied, values: mine.values });
        }
      });
    void mine.ended.then((how) => {
      retirePush(mine);
      unhealthy();
      // A host gone took every socket of its viewing with it: nobody is looking, every stop is done.
      setScreen(null);
      for (const stop of stops.values()) if (stop.host === mine) stop.finish(true);
      if (out !== undefined)
        try {
          closeSync(out);
        } catch {}
      if (host === mine) host = undefined;
      if (mine.stopping || shut) return;
      failures++;
      retryAt = Date.now() + backoff(failures);
      log(`connect: the host ${how.error ? `could not start (${how.error.message})` : `ended (${how.code ?? how.signal})`}; started again in ${backoff(failures) / 1000} s`);
      set({ state: "error", error: how.error ? "il collegamento al ponte non parte" : "il collegamento al ponte si è fermato: riparte", bridge, applied: mine.applied, values: mine.values });
      void reconcile();
    });
  }

  /** The host told to end and awaited (its handle kept until it has exited). */
  async function stopHost() {
    const running = host;
    if (!running) return;
    if (running.stopping) {
      await running.ended;
      return;
    }
    running.stopping = true;
    retirePush(running);
    clearTimeout(running.healthy);
    await end(running);
  }

  /** The core goes: the door shut, every child ended (the host first by its stdin), then «off», for every caller the same end. */
  function close(): Promise<void> {
    return (closing ??= (async () => {
      shut = true;
      clearTimeout(retry);
      if (host) await stopHost();
      // A step under way sees the door shut and stops; any child it was ending has ended. This
      // «off» answers no revision of the settings: the core goes, whatever they say.
      await turn;
      set({ state: "off", bridge: state.bridge });
    })());
  }

  /**
   * The page's stop of `peer`'s viewing (Settings › Computer's «Interrompi», or its switch turned off,
   * after the consent was taken away): asked of the running host on its stdin (`screen.stop`), and
   * true only once the host says every socket of it has closed, or the host has gone. No host: there
   * is nothing open, true. No word within SCREEN_STOP_MS: false, never assumed.
   */
  function stopScreen(peer: string): Promise<boolean> {
    const running = host;
    if (!running || running.done) return Promise.resolve(true);
    const id = randomBytes(12).toString("base64url");
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(false), SCREEN_STOP_MS);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        stops.delete(id);
        resolve(ok);
      };
      stops.set(id, { host: running, finish });
      const input = running.child.stdin;
      // A closed pipe is not a child's exit. The pending stop can still be confirmed by exit.
      if (input?.writable && !input.destroyed) {
        try {
          input.write(hostCommandLine({ t: "screen.stop", id, peer }));
        } catch {
          // Keep waiting for this child's exit or the stop deadline.
        }
      }
    });
  }

  return {
    ...push,
    reconcile,
    close,
    stopScreen,
    get screen() {
      return screen;
    },
    onScreen(listener: (watch: ScreenWatch) => void) {
      screenListeners.add(listener);
      return () => void screenListeners.delete(listener);
    },
    get state() {
      return state;
    },
    onState(listener: (state: HostState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type ConnectHost = ReturnType<typeof connectHost>;

/** This core's environment for a Connect child: Node, and nothing of the desktop link's. */
function childEnvironment() {
  const env: Record<string, string | undefined> = withNodeRuntimeEnv({ ...process.env });
  delete env.CADREGA_DESKTOP_LINK;
  delete env.CADREGA_CORE_RESIDENT;
  return env;
}

/**
 * The private command of the desktop link, `connect.reconcile`, answered on the same link with
 * `connect.state` and the asker's `id`; every change of state is
 * also said, without an id. Only an id (a short string) is read from a message: nothing in it
 * names a program, a path, a pid or a place.
 */
/**
 * Delivery 2: what this Mac's own page («Cartelle per gli altri computer») asks the core of the places
 * a paired Computer may use: the «Cadrega projects» folder as the core decides it (from the
 * installation's layout, which only the core is given), and the word that the owner changed them.
 */
export interface PlacesOnLink {
  /** The «Cadrega projects» folder and whether it exists yet; null when the layout gives none. */
  cadrega(): Promise<{ path: string; made: boolean } | null>;
  /** The owner added or removed a folder: what the core keeps of them is read again now. */
  changed(): Promise<void>;
}

export function serveConnectOnLink(link: DesktopLink, host: ReturnType<typeof connectHost>, places?: PlacesOnLink) {
  const idOf = (message: { id?: unknown }) => (typeof message.id === "string" && message.id.length <= 64 ? message.id : undefined);
  host.onState((state) => link.post({ type: "connect.state", ...state }));
  host.onScreen((watch) => link.post({ type: "connect.screen", watch }));
  link.onMessage((message: { type?: unknown; id?: unknown; peer?: unknown }) => {
    // Who is looking at the screen now, and the stop of one viewing (a fingerprint, nothing else).
    if (message?.type === "connect.screen.get") return void link.post({ type: "connect.screen", id: idOf(message), watch: host.screen });
    if (message?.type === "connect.screen.stop") {
      const id = idOf(message);
      const peer = typeof message.peer === "string" && /^[A-Za-z0-9_-]{43}$/.test(message.peer) ? message.peer : undefined;
      if (!peer) return void link.post({ type: "connect.screen.stopped", id, ok: false });
      void host.stopScreen(peer).then((ok) => link.post({ type: "connect.screen.stopped", id, ok }));
      return;
    }
    // Delivery 2: the «Cadrega projects» folder for this Mac's own page (`connect.places.get`); and
    // the owner's change of the folders the other Computers may use (`connect.places`: what the core
    // keeps of them read again now), answered with the same word once done.
    if (message?.type === "connect.places.get" || message?.type === "connect.places") {
      const id = idOf(message);
      const changed = message.type === "connect.places";
      void (async () => {
        if (!places) return null;
        if (changed) await places.changed().catch(() => {});
        return places.cadrega();
      })().then(
        (cadrega) => link.post({ type: "connect.places", id, cadrega }),
        () => link.post({ type: "connect.places", id, cadrega: null }),
      );
      return;
    }
    if (message?.type === "connect.reconcile") {
      const id = idOf(message);
      void host.reconcile().then(
        (state) => link.post({ type: "connect.state", id, ...state }),
        (error: Error) => link.post({ type: "connect.state", id, state: "error", error: error.message, bridge: host.state.bridge }),
      );
    }
  });
}
