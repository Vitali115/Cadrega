/**
 * Security reading of delivery 4 (t4-sicurezza.md): what the link writes to the core's log, and where
 * its socket goes when the data path is long. Synthetic folders and loopback only.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, connect as netConnect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { computersDir } from "./app-files";
import { saveComputer } from "./computer-file";
import { loadIdentity } from "./identity";
import { startLink } from "./link";
import { linkSocketPlace } from "../../core/src/peer-link";
import { failOnUnhandled, stage, until } from "./rig";

const cleanup: Array<() => unknown> = [];
// Any error nobody handled fails the test it happened in, by name (registered first: it checks after the cleanup).
failOnUnhandled();
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A loopback port nobody listens on (opened, then closed). */
async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

it("L1: the link's log line for a Computer it cannot reach carries no address (said.ts: name, pin cut short, stage, kind, code)", async () => {
  const { scratch } = stage(cleanup);
  const dir = await scratch();
  const data = join(dir, "data");
  const mine = await loadIdentity(join(dir, "me"), "Laptop");
  const other = await loadIdentity(join(dir, "other"), "Studio");
  void mine;
  await mkdir(computersDir(data), { recursive: true });
  const port = await closedPort();
  await saveComputer(computersDir(data), { name: "Studio", pin: other.fingerprint, identity: join(dir, "me"), remote: { host: "127.0.0.1", port } });
  const lines: string[] = [];
  const link = await startLink({ data, socket: join(dir, "l.sock"), log: (line) => void lines.push(line), dialMs: 2000, callMs: 2000, backoff: () => 60_000 });
  cleanup.push(() => link.close());
  const socket = netConnect(join(dir, "l.sock"));
  cleanup.push(() => socket.destroy());
  await new Promise((resolve) => socket.once("connect", resolve));
  const heard: any[] = [];
  createInterface({ input: socket }).on("line", (line) => heard.push(JSON.parse(line)));
  socket.write(`${JSON.stringify({ type: "hello", token: link.token })}\n`);
  socket.write(`${JSON.stringify({ type: "call", id: "c1", pin: other.fingerprint, verb: "peer.catalog", body: {} })}\n`);
  await until(() => heard.some((m) => m.type === "answer" && m.id === "c1"), 8000);
  // The answer to the core says nothing of the address…
  expect(JSON.stringify(heard)).not.toContain(`127.0.0.1:${port}`);
  // …nor the line the core's log receives (peer-link.ts: only the lines said.ts made): the decided rule, F7.
  expect(lines.some((line) => line.includes(`127.0.0.1:${port}`))).toBe(false);
  expect(lines.some((line) => /not reached .*at its carrier, code ECONNREFUSED/.test(line))).toBe(true);
  if (process.env.SHOW_LINES) (await import("node:fs")).writeFileSync(process.env.SHOW_LINES, lines.join("\n"));
});

it("L2: the socket's folder is made for each start with an unpredictable name: a folder made first at the old computable name stops nothing (F8)", async () => {
  const { scratch } = stage(cleanup);
  const root = await scratch();
  const short = join(root, "tmp");
  await mkdir(short);
  // A data folder as deep as the app's: the fallback is the folder actually used.
  const data = join(root, "Library", "Application Support", "Cadrega Nativa (prova)");
  const run = join(data, "run", "core", "0123456789abcdef");
  const uid = process.getuid!();
  // What another user of this Mac can compute without reading anything of ours.
  const predicted = join(short, `cadrega-link-${uid}-${createHash("sha256").update(data).digest("hex").slice(0, 12)}`);
  // Made first by someone else (here: the same folder, open to others, as a squatter would leave it).
  await mkdir(predicted, { mode: 0o755 });
  const { chmod } = await import("node:fs/promises");
  await chmod(predicted, 0o755);
  // The decided rule: every start finds its place, never the computable one, a new one each time.
  const places = Array.from({ length: 3 }, () => linkSocketPlace(run, data, uid, short));
  for (const place of places) expect(place.startsWith(predicted)).toBe(false);
  expect(new Set(places).size).toBe(3);
});
