import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { acceptChannel, keyingMaterial, openChannel, PinMismatch } from "./channel";
import { dialTcp } from "./fake-core";
import { loadIdentity, type Identity } from "./identity";
import { forgetDevice, trustDevice } from "./trust";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "connect-ch-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A host's channel end on a TCP port; `admitted` hears each socket let in. */
async function hostOn(identity: Identity, trustDir: string) {
  const admitted: Array<{ socket: TLSSocket; name: string }> = [];
  const waiters: Array<() => void> = [];
  const refusals: string[] = [];
  const carriers = new Set<Socket>();
  const server: Server = createServer((carrier) => {
    carriers.add(carrier);
    void acceptChannel(carrier, identity, trustDir, (_kind, line) => void refusals.push(line)).then((channel) => {
      if (!channel) return;
      admitted.push({ socket: channel.socket, name: channel.device.name });
      for (const wake of waiters.splice(0)) wake();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    for (const carrier of carriers) carrier.destroy();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    port: (server.address() as AddressInfo).port,
    admitted,
    refusals,
    nextAdmitted: () => new Promise<void>((resolve) => waiters.push(resolve)),
  };
}

describe("secure channel", () => {
  it("opens with both pins right, and both ends derive the same keying material", async () => {
    const host = await loadIdentity(join(await scratch(), "h"), "Host");
    const client = await loadIdentity(join(await scratch(), "c"), "Client");
    const trustDir = await scratch();
    await trustDevice(trustDir, client.fingerprint, "Client");
    const end = await hostOn(host, trustDir);
    const admitted = end.nextAdmitted();
    const socket = await openChannel(await dialTcp(end.port), client, host.fingerprint);
    cleanup.push(() => socket.destroy());
    await admitted;
    expect(end.admitted[0]!.name).toBe("Client");
    const hostSide = end.admitted[0]!.socket;
    expect(socket.getProtocol()).toBe("TLSv1.3");
    expect(socket.alpnProtocol).toBe("h2");
    // Chain validation fails, as it must for a self-signed certificate: the pin decides.
    expect(socket.authorized).toBe(false);
    expect(keyingMaterial(socket, "cadrega-connect test")).toEqual(keyingMaterial(hostSide, "cadrega-connect test"));
    expect(keyingMaterial(socket, "cadrega-connect test")).not.toEqual(keyingMaterial(socket, "another label"));
  });

  it("refuses a host with another key: a man in the middle", async () => {
    const real = await loadIdentity(join(await scratch(), "h"), "Host");
    const impostor = await loadIdentity(join(await scratch(), "m"), "Host");
    const client = await loadIdentity(join(await scratch(), "c"), "Client");
    const trustDir = await scratch();
    await trustDevice(trustDir, client.fingerprint, "Client");
    const end = await hostOn(impostor, trustDir);
    await expect(openChannel(await dialTcp(end.port), client, real.fingerprint)).rejects.toBeInstanceOf(PinMismatch);
  });

  it("lets in no client outside the trust list, and none without a certificate", async () => {
    const host = await loadIdentity(join(await scratch(), "h"), "Host");
    const stranger = await loadIdentity(join(await scratch(), "s"), "Stranger");
    const end = await hostOn(host, await scratch());
    // TLS 1.3: the client finishes first, then the host checks it and closes.
    const socket = await openChannel(await dialTcp(end.port), stranger, host.fingerprint);
    await once(socket, "close");
    const anonymous = tlsConnect({
      socket: await dialTcp(end.port),
      minVersion: "TLSv1.3",
      sigalgs: "ed25519",
      ALPNProtocols: ["h2"],
      rejectUnauthorized: false,
    });
    anonymous.on("error", () => {});
    await once(anonymous, "close");
    expect(end.admitted).toEqual([]);
    expect(end.refusals.filter((line) => line.includes("not in the trust list"))).toHaveLength(2);
  });

  it("refuses a computer removed from the trust list on its next connection", async () => {
    const host = await loadIdentity(join(await scratch(), "h"), "Host");
    const client = await loadIdentity(join(await scratch(), "c"), "Client");
    const trustDir = await scratch();
    await trustDevice(trustDir, client.fingerprint, "Client");
    const end = await hostOn(host, trustDir);
    const admitted = end.nextAdmitted();
    const first = await openChannel(await dialTcp(end.port), client, host.fingerprint);
    cleanup.push(() => first.destroy());
    await admitted;
    await forgetDevice(trustDir, client.fingerprint);
    const second = await openChannel(await dialTcp(end.port), client, host.fingerprint);
    await once(second, "close");
    expect(end.admitted).toHaveLength(1);
  });

  it("gives up on a handshake that never comes", async () => {
    const host = await loadIdentity(join(await scratch(), "h"), "Host");
    const client = await loadIdentity(join(await scratch(), "c"), "Client");
    // A listener that accepts and says nothing.
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => {
      silent.close();
    });
    const carrier = await dialTcp((silent.address() as AddressInfo).port);
    await expect(openChannel(carrier, client, host.fingerprint, 200)).rejects.toThrow(/took too long/);
    expect(carrier.destroyed).toBe(true);
  });
});
