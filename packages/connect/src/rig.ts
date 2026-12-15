import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer as netServer, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startClient, type Client, type ClientOptions } from "./client";
import { dialTcp, fakeCore, remember } from "./fake-core";
import { startHost, type HostInternals, type HostOptions } from "./host";
import { loadIdentity } from "./identity";
import { trustDevice } from "./trust";

/**
 * The tests' stage: a fake core, a host beside it, a client trusted by it, and a record of the
 * carriers dialed. What a test makes goes in `cleanup`, undone in reverse after each test.
 */
export function stage(cleanup: Array<() => unknown>) {
  async function scratch() {
    const dir = await mkdtemp(join(tmpdir(), "connect-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
  }

  async function rig(
    options: { client?: Partial<ClientOptions>; host?: Partial<HostOptions>; hostInternals?: HostInternals; trusted?: boolean; core?: Parameters<typeof fakeCore>[1] } = {},
  ) {
    const dir = await scratch();
    const hostDir = join(dir, "host"), clientDir = join(dir, "client"), dataDir = join(dir, "data");
    await loadIdentity(hostDir, "Studio");
    const clientIdentity = await loadIdentity(clientDir, "Laptop");
    if (options.trusted !== false) await trustDevice(hostDir, clientIdentity.fingerprint, "Laptop");
    await mkdir(dataDir);
    const core = await fakeCore(dataDir, options.core);
    cleanup.push(() => core.close());
    const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: hostDir, ...options.host }, options.hostInternals);
    cleanup.push(() => host.close());
    const carriers: Socket[] = [];
    const clientOptions: ClientOptions = {
      carrier: () => dialTcp(host.address.port).then((socket) => (carriers.push(socket), socket)),
      hostFingerprint: host.fingerprint,
      identityDir: clientDir,
      linkPath: join(dir, "link.sock"),
      ...options.client,
    };
    const start = async () => {
      const client = remember(await startClient(clientOptions));
      cleanup.push(() => client.close());
      return client;
    };
    return { dir, hostDir, clientDir, dataDir, core, host, carriers, clientIdentity, clientOptions, start };
  }

  return { scratch, rig };
}

export const hostOf = (client: Client) => new URL(client.origin).host;

/** Waits for a condition the test cannot hear as an event. */
export async function until(condition: () => boolean, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** `promise`, or a failure after `ms`: what should happen soon fails the test soon when it does not. */
export function within<T>(promise: Promise<T>, ms = 3000, what = "it") {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms))]);
}

/** The next "down" of the client's session. */
export const down = (client: Client) => once(client.events, "down").then(([reason]) => String(reason));

/**
 * A guard for a suite: any error nobody handled (an `uncaughtException`, an `unhandledRejection`)
 * while a test runs, its cleanup included, fails THAT test by name, never only the run's last line.
 * Call it before the suite's own `afterEach`, so that it checks after the cleanup.
 */
export function failOnUnhandled() {
  const seen: unknown[] = [];
  const keep = (error: unknown) => void seen.push(error);
  beforeAll(() => {
    process.on("uncaughtException", keep);
    process.on("unhandledRejection", keep);
  });
  afterAll(() => {
    process.off("uncaughtException", keep);
    process.off("unhandledRejection", keep);
  });
  afterEach(async () => {
    // What the cleanup let loose comes on the next turns of the loop.
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!seen.length) return;
    const all = seen.splice(0);
    throw new Error(`unhandled while this test ran: ${all.map((error) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))).join("; ")}`);
  });
}

/**
 * The other Computer, by its real key, as the host of a Computer that no longer trusts this one: it
 * proves its key at the TLS handshake, then RESETS the TCP connection (RST) at once, before any
 * HTTP/2 frame (channel.ts `admit` closes such a channel; the reset is what the network makes of it
 * when this side was still writing). Deterministic, where the real host's close leaves it to a race.
 */
export async function resettingComputer(cleanup: Array<() => unknown>, dir: string) {
  const other = await loadIdentity(join(dir, "resetting"), "Studio");
  const server = netServer((raw) => {
    raw.on("error", () => {});
    const secure = new TLSSocket(raw, { isServer: true, key: other.keyPem, cert: other.certPem, ALPNProtocols: ["h2"], requestCert: true, rejectUnauthorized: false } as never);
    secure.on("error", () => {});
    secure.once("secure", () => raw.resetAndDestroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { pin: other.fingerprint, port: (server.address() as { port: number }).port };
}
