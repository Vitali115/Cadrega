import { existsSync } from "node:fs";
import { own } from "../../shared/src/processes";
import { BlockList, connect as tcpConnect, isIPv4, isIPv6, type Server, type Socket } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/**
 * Where the direct road may go (docs/connect.md, «La strada diretta»): THE ONE RULE for an address
 * of it, for the host that listens and for the Mac that dials. A list of what is allowed, never of
 * what is not:
 *
 * - IPv4 of the private ranges of RFC 1918: 10/8, 172.16/12, 192.168/16;
 * - IPv6 unique local addresses, fc00::/7;
 * - written in their one canonical form (IPv4 dotted with no leading zero; IPv6 as the URL parser
 *   writes it, lower case and compressed, with no zone and no IPv4 inside).
 *
 * Everything else is not an address of the direct road: loopback, link-local, the wildcard,
 * multicast, broadcast, CGNAT (100.64/10, Tailscale's too), public addresses, IPv4-mapped or
 * embedded IPv6 in any spelling. The host's loopback rule (host.ts `loopbackAddress`) is another,
 * stricter rule for another listener, and this one does not widen it.
 */
const V4 = new BlockList();
V4.addSubnet("10.0.0.0", 8, "ipv4");
V4.addSubnet("172.16.0.0", 12, "ipv4");
V4.addSubnet("192.168.0.0", 16, "ipv4");
const V6 = new BlockList();
V6.addSubnet("fc00::", 7, "ipv6");

const DOTTED = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export interface DirectAddress {
  address: string;
  family: 4 | 6;
}

export function directAddress(value: unknown): DirectAddress | undefined {
  if (typeof value !== "string" || value.length > 45) return undefined;
  if (DOTTED.test(value) && isIPv4(value)) return V4.check(value, "ipv4") ? { address: value, family: 4 } : undefined;
  if (!isIPv6(value) || value.includes(".") || value.includes("%")) return undefined;
  let canonical: string;
  try {
    canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
  if (canonical !== value) return undefined;
  return V6.check(value, "ipv6") ? { address: value, family: 6 } : undefined;
}

/** A port of the direct road: a high one, never a privileged one. */
export const directPort = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535;

/** An interface of this Mac the direct road may use: Wi-Fi and Ethernet are `en<N>` on macOS (never utun, bridge, awdl, llw, lo). */
const MAC_INTERFACE = /^en\d{1,3}$/;
const LINUX_INTERFACE = /^(?:eth\d+|wlan\d+|enx[0-9a-f]{12}|wlx[0-9a-f]+|en[dX]\d+|(?:en|wl)(?:(?:P\d+)?p\d+s\d+|s\d+|o\d+)(?:f\d+)?(?:u\d+)*(?:np\d+|d\d+)?)$/;
export const physicalInterface = (name: string, platform = process.platform) =>
  MAC_INTERFACE.test(name) || (platform === "linux" && LINUX_INTERFACE.test(name));
/** At most this many addresses are listened on, and as many tuples in a catalogue; at most half of each family. */
export const MAX_ENDPOINTS = 8;
export const MAX_PER_FAMILY = 4;

/**
 * This Mac's addresses for the direct road: of its Wi-Fi and Ethernet interfaces, private, each once;
 * IPv4 first, at most MAX_PER_FAMILY of each family (so that many IPv6 prefixes, a false router's
 * announcements, never leave the IPv4 out), MAX_ENDPOINTS in all.
 */
export function ownDirectAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): Array<DirectAddress & { netmask: string; name: string }> {
  const found: Array<DirectAddress & { netmask: string; name: string }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!physicalInterface(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      const allowed = directAddress(entry.address);
      if (!allowed || allowed.family !== (entry.family === "IPv4" || (entry.family as unknown) === 4 ? 4 : 6)) continue;
      if (found.some((o) => o.address === allowed.address)) continue;
      if (found.filter((o) => o.family === allowed.family).length < MAX_PER_FAMILY) found.push({ ...allowed, netmask: entry.netmask, name });
    }
  }
  return [...found.filter((o) => o.family === 4), ...found.filter((o) => o.family === 6)].slice(0, MAX_ENDPOINTS);
}

/** Every address this Mac has, on any interface (a destination never is one of them). */
export function everyOwnAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>) {
  const out = new Set<string>();
  for (const entries of Object.values(interfaces)) for (const entry of entries ?? []) out.add(entry.address.toLowerCase());
  return out;
}

const v4Number = (address: string) => address.split(".").reduce((n, part) => n * 256 + Number(part), 0);

/** Whether two IPv4 addresses are on the same subnet of `netmask`. */
export function sameSubnet(a: string, b: string, netmask: string) {
  if (!DOTTED.test(a) || !DOTTED.test(b) || !DOTTED.test(netmask)) return false;
  const mask = v4Number(netmask);
  return (v4Number(a) & mask) >>> 0 === (v4Number(b) & mask) >>> 0;
}

/** The network's own address and its broadcast, for an IPv4 address and mask: never a destination. */
function networkEnds(address: string, netmask: string) {
  if (!DOTTED.test(address) || !DOTTED.test(netmask)) return [];
  const mask = v4Number(netmask) >>> 0;
  if (mask === 0xffffffff || mask === 0xfffffffe) return [];
  const network = (v4Number(address) & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  return [dotted(network), dotted(broadcast)];
}

/** One tuple of a catalogue, as the host offers it and the caller takes it. */
export interface Endpoint {
  address: string;
  port: number;
  kind: "lan";
}

/**
 * What a caller dials of what its Computer suggested (the catalogue), checked here and only here:
 * a peer may suggest, it may not make this Mac dial a gateway, itself, loopback, a privileged port or
 * the internet. Kept: tuples of the rule (`directAddress`, `directPort`, kind `lan`), never an
 * address of this Mac's own nor a default gateway it knows, nor the network or broadcast address of
 * one of its own subnets; and only those it has an address of its own of the same family to dial
 * from (`from`), the one on the same subnet first. At most `max`.
 */
export function candidatesOf(
  offered: readonly unknown[],
  own: { interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>; gateways: readonly string[] },
  max = 2,
): Array<Endpoint & { from: string; via: string; family: 4 | 6; near: boolean }> {
  const mine = ownDirectAddresses(own.interfaces);
  const every = everyOwnAddress(own.interfaces);
  const gateways = new Set(own.gateways.map((g) => g.toLowerCase()));
  const ends = new Set(mine.flatMap((m) => (m.family === 4 ? networkEnds(m.address, m.netmask) : [])));
  const out: Array<Endpoint & { from: string; via: string; family: 4 | 6; near: boolean }> = [];
  for (const value of offered.slice(0, MAX_ENDPOINTS)) {
    const tuple = value as Partial<Endpoint> | null;
    if (!tuple || typeof tuple !== "object" || tuple.kind !== "lan" || !directPort(tuple.port)) continue;
    const allowed = directAddress(tuple.address);
    if (!allowed || every.has(allowed.address) || gateways.has(allowed.address) || ends.has(allowed.address)) continue;
    const sameFamily = mine.filter((m) => m.family === allowed.family);
    const near = allowed.family === 4 ? sameFamily.find((m) => sameSubnet(m.address, allowed.address, m.netmask)) : undefined;
    const from = near ?? sameFamily[0];
    if (!from) continue;
    if (out.some((o) => o.address === allowed.address && o.port === tuple.port)) continue;
    out.push({ address: allowed.address, port: tuple.port, kind: "lan", family: allowed.family, from: from.address, via: from.name, near: !!near });
  }
  // The nearest first (the same subnet), IPv4 before IPv6, in the order offered otherwise.
  return out.sort((a, b) => Number(b.near) - Number(a.near) || a.family - b.family).slice(0, max);
}

/**
 * The network as the direct road touches it: the system's, or a stand-in the tests give (which maps
 * the private addresses they invent to loopback, so that no test ever opens an address of this Mac's
 * network). Only code in this process can give one (host.ts `HostInternals`, client options from a
 * test): never the command line.
 */
export interface DirectNet {
  interfaces(): NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** `server` listening on exactly `address` (IPv6 only for an IPv6 one), at `port` (0: any); what it is bound to. */
  listen(server: Server, at: DirectAddress, port: number): Promise<{ address: string; port: number }>;
  /** A TCP connection to `to`, from exactly `from`. */
  connect(to: { address: string; port: number; family: 4 | 6 }, from: string): Socket;
  /** A socket's two ends, as this net names them. */
  ends(socket: Socket): { local?: string; remote?: string; remotePort?: number };
  /** The default gateways this Mac knows now; none when it cannot tell. */
  gateways(): Promise<string[]>;
  /** The interface the system's route to `address` leaves by now; nothing when it cannot tell. */
  routeTo(address: DirectAddress): Promise<string | undefined>;
}

/**
 * Where a candidate is dialed from, as this Mac's system routes it now: the route to it is read
 * FIRST, and the candidate is dialed from an address of the interface that route names, which must
 * be a Wi-Fi or Ethernet interface (`en<N>`) with a private address of the rule of the same family
 * (the one on the same subnet first). A route by a VPN's tunnel (a subnet route of Tailscale's, a
 * full tunnel), by an interface with no such address, or one the system will not tell: nothing, the
 * candidate is not dialed, and the bridge serves. A Mac with Wi-Fi and Ethernet on one network (a
 * laptop at its dock) dials from the one the system routes by. What it cannot see: a route that
 * changes between this look and the connection.
 */
export async function routeOf(net: DirectNet, candidate: { address: string; family: 4 | 6 }): Promise<{ via: string; from: string } | undefined> {
  const via = await net.routeTo({ address: candidate.address, family: candidate.family }).catch(() => undefined);
  if (!via || !physicalInterface(via)) return undefined;
  const mine = ownDirectAddresses(net.interfaces()).filter((own) => own.name === via && own.family === candidate.family);
  const near = candidate.family === 4 ? mine.find((own) => sameSubnet(own.address, candidate.address, own.netmask)) : undefined;
  const from = near ?? mine[0];
  return from ? { via, from: from.address } : undefined;
}

async function linuxRoutes(family: 4 | 6, address?: string): Promise<Array<{ gateway?: string; dev?: string }>> {
  const args = ["-j", "-" + family, "route", ...(address ? ["get", address] : ["show", "default"])];
  return new Promise((resolve) => own("system route").execFile("/sbin/ip", args, { timeout: 1000 }, (error, stdout) => {
    try {
      const rows: unknown = JSON.parse(String(stdout));
      resolve(!error && Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object") : []);
    } catch { resolve([]); }
  }));
}

let gatewaysKnown: { at: number; list: Promise<string[]> } | undefined;
/** `route -n get default` for each family, read for its gateway; at most once a minute; nothing when it cannot tell. */
function systemGateways(): Promise<string[]> {
  if (gatewaysKnown && Date.now() - gatewaysKnown.at < 60_000) return gatewaysKnown.list;
  const one = (args: string[]) =>
    new Promise<string | undefined>((resolve) =>
      own("system route").execFile("/sbin/route", args, { timeout: 1000 }, (error, stdout) => resolve(error ? undefined : /^\s*gateway:\s*(\S+)\s*$/m.exec(String(stdout))?.[1]?.toLowerCase())),
    );
  const list = process.platform === "linux"
    ? Promise.all([linuxRoutes(4), linuxRoutes(6)]).then((tables) => tables.flat().flatMap((row) => typeof row.gateway === "string" ? [row.gateway.toLowerCase()] : []))
    : Promise.all([one(["-n", "get", "default"]), one(["-n", "get", "-inet6", "default"])]).then((found) => found.filter((g): g is string => !!g));
  gatewaysKnown = { at: Date.now(), list };
  return list;
}

/** `route -n get [-inet6] <address>`, read for the interface it leaves by; nothing when it cannot tell. */
function systemRoute(at: DirectAddress): Promise<string | undefined> {
  if (!directAddress(at.address)) return Promise.resolve(undefined);
  if (process.platform === "linux") return linuxRoutes(at.family, at.address).then(([route]) => typeof route?.dev === "string" ? route.dev : undefined);
  const args = at.family === 6 ? ["-n", "get", "-inet6", at.address] : ["-n", "get", at.address];
  return new Promise((resolve) =>
    own("system route").execFile("/sbin/route", args, { timeout: 1000 }, (error, stdout) => resolve(error ? undefined : /^\s*interface:\s*(\S+)\s*$/m.exec(String(stdout))?.[1])),
  );
}

export const systemNet: DirectNet = {
  interfaces: () => {
    const interfaces = networkInterfaces();
    // Inside a container even a veth can be called eth0. Retain its addresses
    // for self-dial rejection, but never offer them as physical endpoints.
    if (process.platform === "linux") for (const [name, entries] of Object.entries(interfaces)) {
      if (physicalInterface(name) && !existsSync(`/sys/class/net/${name}/device`))
        interfaces[name] = entries?.map((entry) => ({ ...entry, internal: true }));
    }
    return interfaces;
  },
  listen: (server, at, port) =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: at.address, port, ipv6Only: at.family === 6, exclusive: true, backlog: 16 }, () => {
        server.off("error", reject);
        const bound = server.address();
        if (!bound || typeof bound === "string") return reject(new Error("not bound"));
        resolve({ address: bound.address, port: bound.port });
      });
    }),
  connect: (to, from) => tcpConnect({ host: to.address, port: to.port, family: to.family, localAddress: from, noDelay: true }),
  ends: (socket) => ({ local: socket.localAddress, remote: socket.remoteAddress, remotePort: socket.remotePort }),
  gateways: systemGateways,
  routeTo: systemRoute,
};
