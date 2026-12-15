import { createServer, Socket, connect as tcpConnect, type AddressInfo, type Server } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import type { DirectAddress, DirectNet } from "./direct-address";

/**
 * For the tests of the direct road: a house's network made up on loopback. Each Mac of a test has a
 * `DirectNet` whose interfaces carry private addresses the test invents (never one of this Mac's);
 * listening on one of them listens on 127.0.0.1 and records which made-up address and port it stands
 * for; dialing a made-up address dials that loopback port. A socket's two ends are told back in the
 * made-up addresses, as the system would tell the real ones. Nothing here ever binds or dials
 * anything but 127.0.0.1.
 */
export interface FakeMac {
  net: DirectNet;
  /** Every connection this Mac dialed: where to, and from. */
  dialed: Array<{ address: string; port: number; from: string }>;
  /** Every listen asked of it. */
  listened: Array<{ address: string; port: number }>;
}

export function fakeHouse() {
  /** Real loopback ports of listeners, by what they stand for, and back. */
  const byFake = new Map<string, number>();
  const listeners = new Map<number, { address: string; port: number }>();
  /** Real local ports of dialed sockets, by the made-up address they were dialed from. */
  const clients = new Map<number, string>();
  let nextPort = 52_000;
  const servers = new Set<Server>();

  /**
   * The accepting side may see a connection before the dialing side has said which made-up address
   * it dialed from: each connection is handed to the server's own handler once that is known (or
   * after 200 ms, as nobody's), as the system would have known it from the start.
   */
  function holdUntilKnown(server: Server) {
    const emit = server.emit.bind(server);
    server.emit = ((event: string, ...rest: unknown[]) => {
      if (event !== "connection") return emit(event, ...rest);
      const socket = rest[0] as Socket;
      const began = Date.now();
      const hand = () => {
        if (clients.has(socket.remotePort ?? -1) || Date.now() - began > 200 || socket.destroyed) return void emit("connection", socket);
        setTimeout(hand, 2);
      };
      hand();
      return true;
    }) as typeof server.emit;
  }

  function iface(address: string, netmask = "255.255.255.0"): NetworkInterfaceInfo {
    const v6 = address.includes(":");
    return v6
      ? { address, netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/64`, scopeid: 0 }
      : { address, netmask, family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/24` };
  }

  function mac(options: {
    interfaces: Record<string, string[]>;
    gateways?: string[];
    /** Makes a dial take this long before it connects (a slow or silent network). */
    connectDelayMs?: number;
    /** Tells a socket's ends as another path would (a VPN's). */
    lie?: boolean;
    /** What `listen` reports as bound, if not what it was asked (a system that bound something else). */
    boundAs?: (asked: string) => string;
    /** Makes `listen` wait for this before it binds. */
    listenGate?: () => Promise<void>;
    /** The interface the system's route to any address leaves by (a VPN's tunnel, say); by default the first en<N> with an address of that family. */
    routeVia?: string;
    /** The same, address by address (before `routeVia`). */
    routes?: Record<string, string>;
  }): FakeMac {
    const dialed: FakeMac["dialed"] = [];
    const listened: FakeMac["listened"] = [];
    const interfaces = () => Object.fromEntries(Object.entries(options.interfaces).map(([name, addresses]) => [name, addresses.map((a) => iface(a))]));
    const net: DirectNet = {
      interfaces,
      async listen(server: Server, at: DirectAddress, port: number) {
        listened.push({ address: at.address, port });
        await options.listenGate?.();
        if (!Object.values(options.interfaces).flat().includes(at.address)) throw Object.assign(new Error("EADDRNOTAVAIL"), { code: "EADDRNOTAVAIL" });
        if (port && byFake.has(`${at.address}:${port}`)) throw Object.assign(new Error("EADDRINUSE"), { code: "EADDRINUSE" });
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen({ host: "127.0.0.1", port: 0 }, () => {
            server.off("error", reject);
            resolve();
          });
        });
        servers.add(server);
        holdUntilKnown(server);
        const real = (server.address() as AddressInfo).port;
        const fakePort = port || nextPort++;
        byFake.set(`${at.address}:${fakePort}`, real);
        listeners.set(real, { address: at.address, port: fakePort });
        server.once("close", () => {
          byFake.delete(`${at.address}:${fakePort}`);
          listeners.delete(real);
          servers.delete(server);
        });
        return { address: options.boundAs ? options.boundAs(at.address) : at.address, port: fakePort };
      },
      connect(to, from) {
        dialed.push({ address: to.address, port: to.port, from });
        const real = byFake.get(`${to.address}:${to.port}`);
        if (real === undefined || options.connectDelayMs) {
          const socket = new Socket();
          const timer = setTimeout(() => {
            if (real === undefined) return void socket.destroy(Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" }));
            const inner = tcpConnect({ host: "127.0.0.1", port: real });
            socket.destroy();
            inner.destroy();
          }, real === undefined ? 5 : options.connectDelayMs);
          socket.once("close", () => clearTimeout(timer));
          return socket;
        }
        const socket = tcpConnect({ host: "127.0.0.1", port: real, noDelay: true });
        socket.once("connect", () => clients.set(socket.localPort!, from));
        socket.once("close", () => setTimeout(() => clients.delete(socket.localPort!), 1000));
        return socket;
      },
      ends(socket: Socket) {
        const asHost = listeners.get(socket.localPort ?? -1);
        if (asHost) return { local: asHost.address, remote: clients.get(socket.remotePort ?? -1), remotePort: socket.remotePort };
        const there = listeners.get(socket.remotePort ?? -1);
        if (options.lie) return { local: "10.99.0.1", remote: there?.address, remotePort: there?.port };
        return { local: clients.get(socket.localPort ?? -1), remote: there?.address, remotePort: there?.port };
      },
      gateways: async () => options.gateways ?? [],
      routeTo: async (at) =>
        options.routes?.[at.address] ??
        options.routeVia ?? Object.entries(options.interfaces).find(([name, addresses]) => /^en\d+$/.test(name) && addresses.some((a) => a.includes(":") === (at.family === 6)))?.[0],
    };
    return { net, dialed, listened };
  }

  /**
   * Something else at a made-up address and port (a stranger on a hotel's network, a stale address
   * now someone else's): a loopback server whose sockets the test handles, recorded as that address.
   */
  async function stranger(address: string, port: number, onSocket: (socket: Socket) => void) {
    const held = new Set<Socket>();
    const server = createServer((socket) => {
      held.add(socket);
      socket.once("close", () => held.delete(socket));
      onSocket(socket);
    });
    await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
    const real = (server.address() as AddressInfo).port;
    byFake.set(`${address}:${port}`, real);
    listeners.set(real, { address, port });
    servers.add(server);
    return {
      close: () =>
        new Promise<void>((resolve) => {
          byFake.delete(`${address}:${port}`);
          listeners.delete(real);
          for (const socket of held) socket.destroy();
          server.close(() => resolve());
        }),
    };
  }

  /** A made-up client socket to a made-up address, from a made-up one (a neighbour on the network). */
  function neighbour(from: string, to: { address: string; port: number }) {
    const real = byFake.get(`${to.address}:${to.port}`);
    if (real === undefined) throw new Error(`nothing listens at ${to.address}:${to.port}`);
    const socket = tcpConnect({ host: "127.0.0.1", port: real });
    socket.once("connect", () => clients.set(socket.localPort!, from));
    return socket;
  }

  return {
    mac,
    stranger,
    neighbour,
    /** The made-up tuples listened on now. */
    listening: () => [...listeners.values()],
    close: async () => {
      for (const server of servers) server.close();
    },
  };
}
