import { readdir } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { Transform } from "node:stream";
import { readPrivate, removePrivate, writePrivate } from "./private-file";

/**
 * What a window's Connect process can say of the road it is on, with numbers (docs/connect.md,
 * «La strada diretta», step A): which road the session that serves now came by, said only once that
 * session is verified (the Computer's key, its hello, its protocol); and local counters, by road and
 * by class of traffic, kept in this process only. Nothing here opens anything or changes what goes
 * on the wire: it counts what the client, the probe and the screen's viewing already do.
 *
 * - `road`: `direct`, an address set by hand in the Computer's file (`remote`); `relay`, the bridge;
 *   `lan`, a private address of this house learnt from the Computer itself (direct-road.ts).
 * - classes: `control` (the hello, the catalogue), `rpc` (requests and answers of the core's data
 *   routes: their bodies), `events` (the /events tunnel: the bytes of the page's socket, its upgrade
 *   head included), `screen` (the screen's streams: the bytes of Screen Sharing's local socket).
 *   The channel's own framing (TLS, HTTP/2, the PINGs) is not counted. Nothing here listens to a
 *   stream: bodies are counted by a step of their pipe (`tap`), sockets by their own counters, read
 *   when the state is taken.
 * - `coldReadyMs`: the first session of this process, from the dial to its verified hello;
 *   `warmReadyMs`: the latest one after it (a redial).
 */
export type RoadName = "direct" | "relay" | "lan";
export const ROAD_NAMES: readonly RoadName[] = ["direct", "relay", "lan"];
/** Who keeps a road state: a window's client, a screen's viewing, the single window's helper's client (client --helper). */
export type RoadRole = "chat" | "screen" | "helper";
export const ROAD_ROLES: readonly RoadRole[] = ["chat", "screen", "helper"];
export type TrafficClass = "control" | "rpc" | "events" | "screen";
export const TRAFFIC_CLASSES: readonly TrafficClass[] = ["control", "rpc", "events", "screen"];
export interface ClassCount {
  in: number;
  out: number;
  streams: number;
}
export interface RoadCount {
  sessions: number;
  coldReadyMs?: number;
  warmReadyMs?: number;
  classes: Record<TrafficClass, ClassCount>;
}
/** Why the private road is not the one in use, when that is known (direct-road.ts fills it). */
export interface LanNote {
  state: "off" | "no-catalogue" | "no-candidate" | "other-route" | "clock" | "not-answered" | "lost-race" | "used";
  at: number;
}
export interface RoadState {
  v: 1;
  /** Which process: the window's client (`chat`) or a viewing of the screen (`screen`). */
  role: RoadRole;
  /** The road of the session verified and ready now; null when there is none. */
  road: RoadName | null;
  /** When that session became ready, ms since 1970. */
  since?: number;
  roads: Partial<Record<RoadName, RoadCount>>;
  lan?: LanNote;
  /** When this state was taken. */
  at: number;
}

const zero = (): Record<TrafficClass, ClassCount> => ({ control: { in: 0, out: 0, streams: 0 }, rpc: { in: 0, out: 0, streams: 0 }, events: { in: 0, out: 0, streams: 0 }, screen: { in: 0, out: 0, streams: 0 } });

/** One stream's counter, bound to the road its session came by when it opened. */
export interface StreamCount {
  in(bytes: number): void;
  out(bytes: number): void;
}

export class Meter {
  private road: RoadName | null = null;
  private since?: number;
  private readonly roads = new Map<RoadName, RoadCount>();
  private lan?: LanNote;
  private cold = true;
  private readonly listeners = new Set<(kind: "road" | "count") => void>();
  /** Sockets counted by their own counters while they are open (`socket`), each gone at its close. */
  private readonly live = new Map<Socket, { road: RoadName; cls: TrafficClass }>();

  constructor(readonly role: RoadRole) {}

  private of(road: RoadName) {
    let count = this.roads.get(road);
    if (!count) this.roads.set(road, (count = { sessions: 0, classes: zero() }));
    return count;
  }

  private changed(kind: "road" | "count") {
    for (const listener of this.listeners) listener(kind);
  }

  /** A session verified and ready on `road`, `readyMs` after its dial began. */
  ready(road: RoadName, readyMs: number) {
    const count = this.of(road);
    count.sessions++;
    if (this.cold) count.coldReadyMs = Math.round(readyMs);
    else count.warmReadyMs = Math.round(readyMs);
    this.cold = false;
    this.road = road;
    this.since = Date.now();
    this.changed("road");
  }

  /** The session that served is gone. */
  down() {
    if (this.road === null) return;
    this.road = null;
    this.since = undefined;
    this.changed("road");
  }

  /** What is known of the private road (direct-road.ts). */
  note(state: LanNote["state"]) {
    if (this.lan?.state === state) return;
    this.lan = { state, at: Date.now() };
    this.changed("road");
  }

  get current() {
    return this.road;
  }

  /** A stream of `cls` opened now, counted on the road of the session serving now (none: not counted). */
  stream(cls: TrafficClass, road: RoadName | null = this.road): StreamCount {
    if (!road) return { in() {}, out() {} };
    const count = this.of(road).classes[cls];
    count.streams++;
    this.changed("count");
    return {
      in: (bytes) => {
        if (bytes > 0) {
          count.in += bytes;
          this.changed("count");
        }
      },
      out: (bytes) => {
        if (bytes > 0) {
          count.out += bytes;
          this.changed("count");
        }
      },
    };
  }

  /**
   * A socket of `cls` opened now on this side (the page's events socket, Screen Sharing's local
   * socket), counted on the road serving now by its own counters: what it read went out to the
   * Computer, what it wrote came in. Read live when the state is taken, kept at its close.
   */
  socket(cls: TrafficClass, socket: Socket, road: RoadName | null = this.road) {
    if (!road) return;
    const count = this.of(road).classes[cls];
    count.streams++;
    this.live.set(socket, { road, cls });
    socket.once("close", () => {
      this.live.delete(socket);
      count.out += socket.bytesRead;
      count.in += socket.bytesWritten;
      this.changed("count");
    });
    this.changed("count");
  }

  state(): RoadState {
    const roads: Partial<Record<RoadName, RoadCount>> = {};
    for (const [name, count] of this.roads) roads[name] = { ...count, classes: JSON.parse(JSON.stringify(count.classes)) };
    // The sockets still open, as they stand now.
    for (const [socket, { road, cls }] of this.live) {
      const count = roads[road]!.classes[cls];
      count.out += socket.bytesRead;
      count.in += socket.bytesWritten;
    }
    return { v: 1, role: this.role, road: this.road, ...(this.since !== undefined ? { since: this.since } : {}), roads, ...(this.lan ? { lan: { ...this.lan } } : {}), at: Date.now() };
  }

  onChange(listener: (kind: "road" | "count") => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}

/** A step of a pipe that counts what passes through it, read only as fast as its reader takes. */
export function tap(count: (bytes: number) => void) {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      count(chunk.length);
      done(null, chunk);
    },
  });
}

/** The prefix of a road state on a Connect client's stderr (main.ts): one JSON object a line. */
export const ROAD_LINE_PREFIX = "connect-road ";
export const roadLine = (state: RoadState) => ROAD_LINE_PREFIX + JSON.stringify(state) + "\n";

const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);
const LAN_STATES = new Set<LanNote["state"]>(["off", "no-catalogue", "no-candidate", "other-route", "clock", "not-answered", "lost-race", "used"]);

/**
 * A road state as a reader takes it (the shell's reader of the client's stdout, the helper's reader
 * of the state file): every field checked, anything else is nothing. Read from a line or a file's
 * text; never trusted for more than words and numbers to show.
 */
export function readRoadState(value: unknown): RoadState | undefined {
  const v = value as Partial<RoadState> | null;
  if (!v || typeof v !== "object" || v.v !== 1 || !ROAD_ROLES.includes(v.role as RoadRole)) return undefined;
  if (v.road !== null && !ROAD_NAMES.includes(v.road as RoadName)) return undefined;
  if (count(v.at) === undefined) return undefined;
  const roads: Partial<Record<RoadName, RoadCount>> = {};
  const given = v.roads && typeof v.roads === "object" ? (v.roads as Record<string, unknown>) : {};
  for (const name of ROAD_NAMES) {
    const r = given[name] as Partial<RoadCount> | undefined;
    if (!r || typeof r !== "object" || count(r.sessions) === undefined) continue;
    const classes = zero();
    for (const cls of TRAFFIC_CLASSES) {
      const c = (r.classes as Record<string, Partial<ClassCount>> | undefined)?.[cls];
      if (c) classes[cls] = { in: count(c.in) ?? 0, out: count(c.out) ?? 0, streams: count(c.streams) ?? 0 };
    }
    roads[name] = { sessions: r.sessions!, ...(count(r.coldReadyMs) !== undefined ? { coldReadyMs: r.coldReadyMs } : {}), ...(count(r.warmReadyMs) !== undefined ? { warmReadyMs: r.warmReadyMs } : {}), classes };
  }
  const lan = v.lan && LAN_STATES.has(v.lan.state) && count(v.lan.at) !== undefined ? { state: v.lan.state, at: v.lan.at } : undefined;
  return { v: 1, role: v.role as RoadRole, road: v.road as RoadName | null, ...(v.road !== null && count(v.since) !== undefined ? { since: v.since } : {}), roads, ...(lan ? { lan } : {}), at: v.at! };
}

export function readRoadLine(line: string): RoadState | undefined {
  if (!line.startsWith(ROAD_LINE_PREFIX)) return undefined;
  try {
    return readRoadState(JSON.parse(line.slice(ROAD_LINE_PREFIX.length)));
  } catch {
    return undefined;
  }
}

/**
 * Where a window's road state is kept for this Mac's Settings, while that window's process lives:
 * `<data>/connect/roads/<pin>.<role>.<pid>.json` (0600, folder 0700), one per process: a Computer may
 * have two chat clients at once (a window's, and the single window's helper's), and one that ends
 * takes away its own file only, never the other's. Written by that process alone, removed when it
 * ends and by «Dimentica» (forget.ts).
 */
export const roadsDir = (data: string) => join(data, "connect", "roads");
export const roadFileName = (pin: string, role: RoadRole, pid = process.pid) => `${pin}.${role}.${pid}.json`;
/** A road state file's name read back: of `pin`, its role and the process it names; else nothing. */
export function roadFileOf(name: string, pin: string): { role: RoadRole; pid: number } | undefined {
  const found = name.startsWith(`${pin}.`) ? /^(chat|screen|helper)\.([1-9]\d{0,9})\.json$/.exec(name.slice(pin.length + 1)) : null;
  return found ? { role: found[1] as RoadRole, pid: Number(found[2]) } : undefined;
}
/** The state file also says which process wrote it, so that a reader can tell one left by a process that died. */
export interface RoadFile extends RoadState {
  pid: number;
}
const ROAD_FILE_MAX = 16 * 1024;

/** The state file process `pid` keeps for `pin` (this process's by default): only one that names that same process. */
export async function readRoadFile(data: string, pin: string, role: RoadRole, pid = process.pid): Promise<RoadFile | undefined> {
  const bytes = await readPrivate(join(roadsDir(data), roadFileName(pin, role, pid)), ROAD_FILE_MAX).catch(() => undefined);
  if (!bytes) return undefined;
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    const state = readRoadState(value);
    return state && count(value?.pid) === pid ? { ...state, pid } : undefined;
  } catch {
    return undefined;
  }
}

/** A state file older than this is a process that stopped saying it: not shown. Three beats. */
export const ROAD_FILE_STALE_MS = 90_000;
/** A state file dated later than this is not believed: its writer and its reader read the same clock. */
export const ROAD_FILE_AHEAD_MS = 5_000;

/**
 * The road a window on `pin` (or, with `role`, its screen's viewing or the single window's helper) is
 * on now, from its processes' state files: only a file rewritten within ROAD_FILE_STALE_MS, dated no
 * later than ROAD_FILE_AHEAD_MS from now, by a process that is still alive; of two, the one written
 * last, as one file said what its last writer wrote. A file left by a process that died and not
 * rewritten for ROAD_FILE_STALE_MS (one killed, or that fell) is taken away here.
 */
export async function liveRoad(data: string, pin: string, role: RoadRole = "chat", now = Date.now()): Promise<RoadState | undefined> {
  let latest: RoadState | undefined;
  for (const name of await readdir(roadsDir(data)).catch(() => [] as string[])) {
    const named = roadFileOf(name, pin);
    if (!named || named.role !== role) continue;
    const kept = await readRoadFile(data, pin, role, named.pid);
    if (!kept) continue;
    let alive = true;
    try {
      process.kill(kept.pid, 0);
    } catch {
      alive = false;
    }
    if (!alive && now - kept.at > ROAD_FILE_STALE_MS) await removePrivate(join(roadsDir(data), name)).catch(() => {});
    if (!alive || now - kept.at > ROAD_FILE_STALE_MS || kept.at - now > ROAD_FILE_AHEAD_MS) continue;
    const { pid: _, ...state } = kept;
    if (!latest || state.at > latest.at) latest = state;
  }
  return latest;
}

/**
 * A meter said: a line on `line` at every change of road and at most every `every` ms while the
 * counters move; the state file (`file`) rewritten at most every `fileEvery` ms, removed by `close`.
 * Writes never throw at their caller: a state that cannot be written is only not shown.
 */
export function publishRoad(meter: Meter, options: { line?: (text: string) => void; file?: { data: string; pin: string }; every?: number; fileEvery?: number }) {
  const every = options.every ?? 30_000;
  const fileEvery = options.fileEvery ?? 2_000;
  let closed = false;
  let writing: Promise<void> = Promise.resolve();
  let fileTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the file was last written: rewritten at every beat at least, so that a reader can tell a live one (`liveRoad`). */
  let fileAt = 0;
  /** What was said last, without its time: a beat says nothing new when nothing moved. */
  let last = "";
  const shown = (state: RoadState) => JSON.stringify({ ...state, at: 0 });
  const say = () => {
    const state = meter.state();
    last = shown(state);
    options.line?.(roadLine(state));
  };
  const write = () => {
    fileTimer = undefined;
    if (!options.file || closed) return;
    const { data, pin } = options.file;
    const bytes = Buffer.from(JSON.stringify({ ...meter.state(), pid: process.pid }));
    fileAt = Date.now();
    writing = writing.then(() => (closed ? undefined : writePrivate(roadsDir(data), roadFileName(pin, meter.role), bytes))).catch(() => {});
  };
  const soon = () => {
    if (options.file && !fileTimer && !closed) {
      fileTimer = setTimeout(write, fileEvery);
      fileTimer.unref?.();
    }
  };
  const stop = meter.onChange((kind) => {
    if (closed) return;
    if (kind === "road") {
      say();
      clearTimeout(fileTimer);
      write();
    } else soon();
  });
  const beat = setInterval(() => {
    if (closed) return;
    if (shown(meter.state()) !== last) say();
    if (Date.now() - fileAt >= every) write();
  }, every);
  beat.unref?.();
  return {
    /** The state now, said once (the first line after the client's ready line). */
    now() {
      if (closed) return;
      say();
      write();
    },
    async close() {
      if (closed) return;
      say();
      closed = true;
      stop();
      clearInterval(beat);
      clearTimeout(fileTimer);
      await writing;
      if (options.file) await removePrivate(join(roadsDir(options.file.data), roadFileName(options.file.pin, meter.role))).catch(() => {});
    },
  };
}
