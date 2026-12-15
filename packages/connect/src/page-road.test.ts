import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect as netConnect, createServer as netServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BROWSER_DOOR_PATH, BROWSER_STREAM_HEADER, BROWSER_UPGRADE, encodePageOpen, type BrowserPageOpen, type BrowserPageState } from "../../contracts/src/index";
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { BrowserRemoteService } from "../../core/src/browser-remote";
import { connectSettingsWriter } from "./app-files";
import { stage, until } from "./rig";

/**
 * Delivery 3, THE PICTURE'S ROAD end to end on one Mac: a window's door (the real Connect client) →
 * its own session of the channel → the real host (CONNECT `page`, trust, the peer's key) → the core
 * (the real BrowserRemoteService behind the rig's core: the switch, the page's chat, the splice) →
 * a FAKE helper (its desktop link, and its own local socket serving frames paced by the viewer's
 * acks, as browser-remote.ts says). Measured: frames and bytes per second moving and still, a
 * command's round trip with and without a heavy picture beside it, a viewer that stops acking.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

// ── The helper's framing (browser-remote.ts): [u32 length][u8 kind] kind 1 JSON, kind 2 frame [u32 header length][header][JPEG] ──
const json = (value: unknown) => {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length + 1, 0);
  head.writeUInt8(1, 4);
  return Buffer.concat([head, body]);
};
const frame = (header: object, jpeg: Buffer) => {
  const meta = Buffer.from(JSON.stringify(header));
  const head = Buffer.alloc(9);
  head.writeUInt32BE(1 + 4 + meta.length + jpeg.length, 0);
  head.writeUInt8(2, 4);
  head.writeUInt32BE(meta.length, 5);
  return Buffer.concat([head, meta, jpeg]);
};
function reader(onMessage: (m: { kind: 1; value: any } | { kind: 2; header: any; bytes: number }) => void) {
  let buffered = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 5) {
      const length = buffered.readUInt32BE(0);
      if (buffered.length < 4 + length) return;
      const kind = buffered.readUInt8(4);
      const body = buffered.subarray(5, 4 + length);
      if (kind === 1) onMessage({ kind: 1, value: JSON.parse(body.toString()) });
      else {
        const metaLength = body.readUInt32BE(0);
        onMessage({ kind: 2, header: JSON.parse(body.subarray(4, 4 + metaLength).toString()), bytes: length + 4 });
      }
      buffered = buffered.subarray(4 + length);
    }
  };
}

const PAGE: BrowserPageState = {
  pageId: "page-1", pageLife: 1, conversationId: "c1", url: "http://localhost:5173/", title: "Vite", document: 1, geometry: 1,
  viewport: { width: 1280, height: 800, scale: 2 }, controlGeneration: 0, holder: { kind: "agent" }, held: null, takenOver: false,
  agentWaiting: false, back: false, forward: false, loading: false,
};

/** The Computer's own helper, faked: its answers on the desktop link, and its picture socket. */
async function fakeHelper(dir: string, picture: { fps: number; bytes: number; still?: boolean }) {
  const listeners: Array<(m: any) => void> = [];
  const token = randomBytes(16).toString("hex");
  const path = join(dir, `pictures-${randomBytes(4).toString("hex")}.sock`);
  const opened: any[] = [];
  const asked: any[] = [];
  const downloads = new Map<string, string>();
  const say = (m: unknown) => setImmediate(() => listeners.forEach((l) => l(m)));
  const link = {
    send: async (message: any): Promise<void> => {
      if (message.type !== "browser.remote") return;
      const op = message.request;
      asked.push(op);
      if (op.op === "state") return void say({ type: "browser.remoteReply", id: message.id, result: { states: op.conversationId === PAGE.conversationId ? [PAGE] : [] } });
      if (op.op === "download" && downloads.has(op.downloadId)) {
        const file = downloads.get(op.downloadId)!;
        return void say({ type: "browser.remoteReply", id: message.id, result: { download: { name: "rapporto è.pdf", size: (await import("node:fs")).statSync(file).size, path: file, mime: "application/pdf" } } });
      }
      if (op.op === "take") return void say({ type: "browser.remoteReply", id: message.id, result: { state: { ...PAGE, holder: { kind: "remote", computer: op.computer, window: op.window }, controlGeneration: 1 } } });
      return void say({ type: "browser.remoteReply", id: message.id, refused: "gone", error: "no" });
    },
    onMessage: (listener: (m: any) => void) => void listeners.push(listener),
  };
  // One in flight per viewer, only the newest waiting (the helper's pacing, as browser-remote.ts says).
  const server: Server = netServer((socket: Socket) => {
    socket.on("error", () => {});
    let line = "";
    let open: any;
    let inFlight = false;
    let waiting: Buffer | undefined;
    let frameId = 0;
    let timer: NodeJS.Timeout | undefined;
    const send = () => {
      if (inFlight || !waiting) return;
      inFlight = true;
      socket.write(waiting);
      waiting = undefined;
    };
    const produce = () => {
      waiting = frame({ stream: open.stream, frameId: ++frameId, pageId: PAGE.pageId, pageLife: 1, document: 1, geometry: 1, css: { width: 1280, height: 800 }, image: { width: open.width, height: open.height }, cursor: null }, Buffer.alloc(picture.bytes, frameId % 251));
      send();
    };
    const read = reader((m) => {
      if (m.kind === 1 && m.value.t === "ack") {
        inFlight = false;
        send();
      }
    });
    socket.on("data", (chunk: Buffer) => {
      if (open) return read(chunk);
      line += chunk.toString("latin1");
      const at = line.indexOf("\n");
      if (at < 0) return;
      open = JSON.parse(line.slice(0, at));
      opened.push(open);
      if (open.token !== token) return void socket.destroy();
      const rest = Buffer.from(line.slice(at + 1), "latin1");
      produce();
      if (!picture.still) timer = setInterval(produce, 1000 / picture.fps);
      if (rest.length) read(rest);
    });
    socket.once("close", () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  say({ type: "browser.streams", socket: path, token });
  return { link, opened, asked, downloads };
}

async function world(picture: { fps: number; bytes: number; still?: boolean } = { fps: 30, bytes: 60_000 }) {
  const { rig, scratch } = stage(cleanup);
  let service: BrowserRemoteService | undefined;
  let remote = "";
  const built = await rig({
    core: {
      upgrade: (req, socket) => {
        if (!req.url?.startsWith("/browser-page")) return false;
        if (req.headers.authorization !== `Bearer ${remote}`) return void socket.destroy(), true;
        void service!.acceptStream(req, socket);
        return true;
      },
    },
  });
  remote = remoteCredentialOf(built.core.file.token);
  const dir = await scratch();
  const helper = await fakeHelper(dir, picture);
  service = new BrowserRemoteService({
    dataDir: built.dataDir,
    link: helper.link,
    broadcast: () => {},
    environment: async () => ({ resources: [] }),
    chatOffered: (id) => id === "c1",
    // The downloads below are written under the temporary folder.
    downloadsDir: tmpdir(),
  });
  cleanup.push(() => service!.close());
  await connectSettingsWriter(built.dataDir).patch({ browserFromOthers: true });
  await until(() => true);
  const client = await built.start();
  const door = new URL(client.origin);
  /** A viewer of this Mac's helper: the door's route, the opening, then frames (acked unless told not to). */
  const view = (open: Partial<BrowserPageOpen> & { mode: BrowserPageOpen["mode"] }, options: { ack?: boolean; token?: string } = {}) =>
    new Promise<{ status: number; head: string; socket: Socket; frames: Array<{ id: number; bytes: number; at: number }>; data: Buffer[] }>((resolve, reject) => {
      const opening = open.mode === "picture" ? { stream: randomUUID(), conversationId: "c1", pageId: "page-1", pageLife: 1, width: 1280, height: 800, ...open } : { stream: randomUUID(), conversationId: "c1", pageId: "page-1", downloadId: "d1", ...open };
      const socket = netConnect(Number(door.port), "127.0.0.1");
      socket.on("error", reject);
      const frames: Array<{ id: number; bytes: number; at: number }> = [];
      const data: Buffer[] = [];
      let head = "";
      let answered = false;
      const read = reader((m) => {
        if (m.kind === 2) {
          frames.push({ id: m.header.frameId, bytes: m.bytes, at: performance.now() });
          if (options.ack !== false) socket.write(json({ t: "ack", frameId: m.header.frameId }));
        }
      });
      socket.on("data", (chunk: Buffer) => {
        if (answered) return open.mode === "picture" ? read(chunk) : void data.push(chunk);
        head += chunk.toString("latin1");
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        answered = true;
        const rest = Buffer.from(head.slice(end + 4), "latin1");
        head = head.slice(0, end);
        resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]), head, socket, frames, data });
        if (rest.length) (open.mode === "picture" ? read(rest) : data.push(rest));
      });
      socket.write(
        `GET ${BROWSER_DOOR_PATH} HTTP/1.1\r\nHost: ${door.host}\r\nConnection: Upgrade\r\nUpgrade: ${BROWSER_UPGRADE}\r\nAuthorization: Bearer ${options.token ?? client.ready.token}\r\n${BROWSER_STREAM_HEADER}: ${encodePageOpen(opening as BrowserPageOpen)}\r\n\r\n`,
      );
      cleanup.push(() => socket.destroy());
    });
  /** A command through the same door (the commands' session): its round trip in ms. */
  const rpc = () =>
    new Promise<number>((resolve, reject) => {
      const started = performance.now();
      const req = httpRequest({ host: "127.0.0.1", port: Number(door.port), method: "POST", path: "/rpc", headers: { "content-type": "application/json", authorization: `Bearer ${client.ready.token}`, host: door.host } }, (res) => {
        res.resume();
        res.once("end", () => resolve(performance.now() - started));
      });
      req.once("error", reject);
      req.end(JSON.stringify({ method: "bootstrap" }));
    });
  return { ...built, client, helper, service: service!, view, rpc };
}
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("a picture crosses on its own session: the host names the peer, the door names the window, the core checks the switch and the page's chat, the helper's frames come paced by acks", async () => {
  const w = await world({ fps: 30, bytes: 60_000 });
  const viewer = await w.view({ mode: "picture" });
  expect(viewer.status).toBe(101);
  await pause(2000);
  viewer.socket.destroy();
  const frames = viewer.frames.length;
  const bytes = viewer.frames.reduce((sum, f) => sum + f.bytes, 0);
  console.log(`moving page (30 fps × 60 KB at the source): ${(frames / 2).toFixed(1)} frames/s, ${(bytes / 2 / 1024).toFixed(0)} KiB/s`);
  expect(frames).toBeGreaterThan(30);
  // The helper was opened by the core with who asked, as the host and the door named it.
  const open = w.helper.opened[0];
  expect(open).toMatchObject({ pageId: "page-1", pageLife: 1, width: 1280, height: 800, computer: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), window: expect.any(String) });
  const upgrade = w.core.seen.find((s) => s.method === "UPGRADE" && s.path === "/browser-page");
  expect(upgrade?.names).toEqual(expect.arrayContaining(["x-cadrega-peer", "x-cadrega-window", "x-cadrega-page"]));
  // The commands' session carries the same window.
  await w.rpc();
  expect(w.core.seen.find((s) => s.path === "/rpc")?.names).toEqual(expect.arrayContaining(["x-cadrega-peer", "x-cadrega-window"]));
});

it("a still page costs a frame, then nothing; a viewer that stops acknowledging gets one frame and stops only its own stream", async () => {
  const w = await world({ fps: 30, bytes: 60_000, still: true });
  const still = await w.view({ mode: "picture" });
  await pause(1500);
  const stillBytes = still.frames.reduce((sum, f) => sum + f.bytes, 0);
  console.log(`still page: ${still.frames.length} frame(s), ${(stillBytes / 1.5 / 1024).toFixed(1)} KiB/s over 1.5 s`);
  expect(still.frames.length).toBe(1);
  still.socket.destroy();
  const moving = await world({ fps: 30, bytes: 60_000 });
  const stalled = await moving.view({ mode: "picture" }, { ack: false });
  const steady = await moving.view({ mode: "picture" });
  await pause(1500);
  expect(stalled.frames.length).toBe(1);
  expect(steady.frames.length).toBeGreaterThan(20);
});

it("refusals at the window's door, said with the Computer's code: the switch off, a page of no chat here, a wrong token; the switch turned off ends a running stream", async () => {
  const w = await world();
  expect((await w.view({ mode: "picture" }, { token: "nope" })).status).toBe(401);
  const gone = await w.view({ mode: "picture", conversationId: "c2" });
  expect([gone.status, /cadrega-page: gone/.test(gone.head)]).toEqual([403, true]);
  const running = await w.view({ mode: "picture" });
  expect(running.status).toBe(101);
  await connectSettingsWriter(w.dataDir).patch({ browserFromOthers: false });
  await w.service.switchChanged();
  await until(() => running.socket.destroyed || running.socket.readableEnded, 3000);
  const off = await w.view({ mode: "picture" });
  expect([off.status, /cadrega-page: off/.test(off.head)]).toEqual([403, true]);
});

it("a download crosses on its own stream: its name and length, then exactly its bytes", async () => {
  const w = await world();
  const file = join(await mkdtemp(join(tmpdir(), "page-dl-")), "rapporto.pdf");
  cleanup.push(() => rm(join(file, ".."), { recursive: true, force: true }));
  const bytes = randomBytes(300_000);
  await writeFile(file, bytes);
  w.helper.downloads.set("d1", file);
  const got = await w.view({ mode: "download" });
  expect(got.status).toBe(101);
  expect(got.head).toMatch(/x-cadrega-download-name: rapporto%20%C3%A8\.pdf/);
  expect(got.head).toMatch(/content-length: 300000/);
  await until(() => Buffer.concat(got.data).length >= bytes.length, 5000);
  expect(Buffer.concat(got.data).equals(bytes)).toBe(true);
});

it("a command's round trip while a heavy picture streams beside it, against none (the picture is on its own session)", async () => {
  const w = await world({ fps: 30, bytes: 400_000 });
  for (let i = 0; i < 5; i++) await w.rpc();
  const quiet: number[] = [];
  for (let i = 0; i < 30; i++) quiet.push(await w.rpc());
  const viewer = await w.view({ mode: "picture" });
  await pause(300);
  const busy: number[] = [];
  for (let i = 0; i < 30; i++) busy.push(await w.rpc());
  const seconds = (viewer.frames.at(-1)!.at - viewer.frames[0]!.at) / 1000;
  const rate = viewer.frames.reduce((sum, f) => sum + f.bytes, 0) / Math.max(seconds, 0.001);
  viewer.socket.destroy();
  console.log(`command round trip: median ${median(quiet).toFixed(1)} ms quiet, ${median(busy).toFixed(1)} ms beside a picture of ${(rate / 1024 / 1024).toFixed(1)} MiB/s (${viewer.frames.length} frames of 400 KB)`);
  expect(median(busy)).toBeLessThan(median(quiet) + 25);
});

it("the window's live events carry the same window and the host's peer: the Computer knows when that window's command session is there", async () => {
  const w = await world();
  const door = new URL(w.client.origin);
  const socket = netConnect(Number(door.port), "127.0.0.1");
  cleanup.push(() => socket.destroy());
  socket.write(`GET /events?token=${w.client.ready.token} HTTP/1.1\r\nHost: ${door.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
  await until(() => w.core.seen.some((s) => s.method === "UPGRADE" && s.path.startsWith("/events")), 5000);
  const events = w.core.seen.find((s) => s.method === "UPGRADE" && s.path.startsWith("/events"))!;
  expect(events.names).toEqual(expect.arrayContaining(["x-cadrega-peer", "x-cadrega-window"]));
  const page = w.core.seen.filter((s) => s.path === "/rpc");
  await w.rpc();
  expect(w.core.seen.filter((s) => s.path === "/rpc").length).toBe(page.length + 1);
});
