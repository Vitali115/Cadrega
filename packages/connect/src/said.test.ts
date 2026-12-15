import { createServer } from "node:net";
import { afterEach, expect, it } from "vitest";
import { openRelaySocket } from "./relay-socket";
import { errorCode, roadLine } from "./said";

/**
 * Delivery 4, the security reading's F7: what a line about the road may carry. Errors whose words
 * name hosts, IPv4 and IPv6 literals, ports and URLs: none of it in what is said.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const PLACES = ["10.0.0.7", "192.168.1.5:7000", "127.0.0.1:61225", "::1", "[::1]:443", "fe80::1%en0", "relay.example.invalid", "studio.local:7443", "wss://relay.example.invalid/v1/rooms/abc", "ws://user:pw@127.0.0.1:9", "8443"];
const leaked = (text: string) => PLACES.filter((place) => text.includes(place));
const coded = (message: string, code?: string | number, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), code === undefined ? {} : { code }, extra);

it("errorCode says an error by its code alone, whatever its words name", () => {
  const cases: Array<[Error, string]> = [
    [coded("connect ECONNREFUSED 127.0.0.1:61225", "ECONNREFUSED"), "ECONNREFUSED"],
    [coded("getaddrinfo ENOTFOUND relay.example.invalid", "ENOTFOUND"), "ENOTFOUND"],
    [coded("connect ETIMEDOUT 192.168.1.5:7000", "ETIMEDOUT"), "ETIMEDOUT"],
    [coded("connect ECONNREFUSED [::1]:443", "ECONNREFUSED"), "ECONNREFUSED"],
    [coded("Unexpected server response: 403 from wss://relay.example.invalid/v1/rooms/abc"), "HTTP_403"],
    [coded("closed by ws://user:pw@127.0.0.1:9", 4003), "CLOSE_4003"],
    [coded("refused at studio.local:7443", undefined, { status: 503 }), "HTTP_503"],
    [coded("fe80::1%en0 said no", "not-a-code: fe80::1%en0"), "Error"],
    [new TypeError("Invalid URL wss://relay.example.invalid"), "TypeError"],
  ];
  for (const [error, code] of cases) {
    expect(errorCode(error)).toBe(code);
    expect(leaked(errorCode(error))).toEqual([]);
  }
  expect(errorCode("connect to 10.0.0.7")).toBe("string");
});

it("roadLine says only the allowed shapes: a name that looks like a network place, a stage, kind or code of any other shape is left out", () => {
  const pin = `${"W".repeat(42)}A`;
  expect(roadLine("unreached", { computer: "Studio", pin, kind: "unreachable", stage: "carrier", code: "ECONNREFUSED" })).toBe("not reached («Studio» WWWWWWWW…): unreachable, at its carrier, code ECONNREFUSED");
  for (const place of PLACES) {
    const line = roadLine("unreached", { computer: place, pin: place, kind: place, stage: place, code: place, rule: place });
    expect(leaked(line), line).toEqual([]);
  }
  expect(roadLine("hello-refused", { computer: "Mac mini", pin, status: 0, rule: "untrusted" })).toBe("refused this Mac at its hello («Mac mini» WWWWWWWW…): closed before any word, rule untrusted");
  expect(roadLine("answered", { pin, status: 503, rule: "core" })).toBe("answered a call with a refusal (WWWWWWWW…): status 503, rule core");
});

it("the relay socket's refusal (what a dial's state says through session.ts) carries its code, never the relay's host and port", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const url of [`ws://127.0.0.1:${port}/v1/rooms/abc/connect`, `ws://[::1]:${port}/v1/rooms/abc/connect`]) {
    const failure = await openRelaySocket(url, { waitOpen: true }).then(
      (socket) => (socket.destroy(), undefined),
      (error: Error) => error,
    );
    expect(failure, url).toBeInstanceOf(Error);
    expect(failure!.message, failure!.message).toMatch(/^The relay refused the connection \(E[A-Z]+\) \(0\)$/);
    expect(failure!.message).not.toContain(String(port));
    expect(failure!.message).not.toContain("127.0.0.1");
  }
});

it("the relay's refused upgrade keeps its HTTP status as the refusal's FIELD (whoever decides reads it), its words a code alone", async () => {
  const { createServer: httpServer } = await import("node:http");
  const { RelayRefused } = await import("./relay-socket");
  for (const status of [404, 409, 503]) {
    const server = httpServer((_req, res) => void res.writeHead(404).end());
    server.on("upgrade", (_req, socket) => socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as { port: number }).port;
    const failure = await openRelaySocket(`ws://127.0.0.1:${port}/v1/rooms/abc/pair`, { waitOpen: true }).then(
      (socket) => (socket.destroy(), undefined),
      (error: Error) => error,
    );
    expect(failure).toBeInstanceOf(RelayRefused);
    expect((failure as InstanceType<typeof RelayRefused>).status).toBe(status);
    expect(failure!.message).toBe(`The relay refused the connection (HTTP_${status}) (0)`);
    expect(failure!.message).not.toContain(String(port));
  }
});
