import { createServer, type AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { startClient, StartFailure } from "./client";
import { dialTcp } from "./fake-core";
import { RelayRefused } from "./relay-socket";
import { stage } from "./rig";

/**
 * Delivery 4, the security reading's F7 on the window's Connect client: what it prints when it cannot
 * start (client.ts, printed by main.ts on stderr: the window's log, and the tile's last line in
 * Settings › Computer) and when its session is lost (main.ts `down`) says the error's CODE, never a
 * host, an address, a port or a URL. The sentence the person reads stays the same.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const PLACES = ["127.0.0.1", "::1", "studio.example.invalid", "relay.example.invalid", "10.0.0.7", "wss://"];

async function failureOf(carrier: () => Promise<never> | ReturnType<typeof dialTcp>) {
  const { rig } = stage(cleanup);
  const { clientOptions } = await rig();
  const error = await startClient({ ...clientOptions, carrier, startTimeout: 600 }).then(
    (client) => (void client.close(), undefined),
    (failure: Error) => failure,
  );
  expect(error).toBeInstanceOf(StartFailure);
  return error!.message;
}
const failing = (message: string, extra: Record<string, unknown>) => async (): Promise<never> => {
  throw Object.assign(new Error(message), extra);
};

it("a start that cannot reach the Computer says the same sentence with the error's code: a direct address, an IPv6 literal, a host name, a relay never in it", async () => {
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const port = (free.address() as AddressInfo).port;
  await new Promise<void>((resolve) => free.close(() => resolve()));
  const direct = await failureOf(() => dialTcp(port));
  expect(direct).toBe("Cadrega Connect: the other computer cannot be reached (ECONNREFUSED)");
  expect(direct).not.toContain(String(port));
  const cases: Array<[() => Promise<never>, string]> = [
    [failing("connect ECONNREFUSED ::1:7000", { code: "ECONNREFUSED" }), "ECONNREFUSED"],
    [failing("getaddrinfo ENOTFOUND studio.example.invalid", { code: "ENOTFOUND" }), "ENOTFOUND"],
    [async () => Promise.reject(new RelayRefused(0, "The relay refused the connection (ETIMEDOUT)")), "ETIMEDOUT"],
    [async () => Promise.reject(new RelayRefused(4004, "not here: wss://relay.example.invalid/v1/rooms/x")), "CLOSE_4004"],
  ];
  for (const [carrier, code] of cases) {
    const said = await failureOf(carrier);
    expect(said).toBe(`Cadrega Connect: the other computer cannot be reached (${code})`);
    for (const place of PLACES) expect(said, said).not.toContain(place);
  }
});

it("a session lost with an error naming an address: what the client says of it carries its code alone", async () => {
  const { rig } = stage(cleanup);
  const { clientOptions, carriers } = await rig();
  const client = await startClient(clientOptions);
  cleanup.push(() => client.close());
  const reasons: string[] = [];
  client.events.on("down", (reason: string) => void reasons.push(reason));
  // Its carrier fails with an error whose words name an address and a relay.
  for (const carrier of carriers) carrier.destroy(Object.assign(new Error("read ECONNRESET 10.0.0.7:443 via wss://relay.example.invalid"), { code: "ECONNRESET" }));
  const deadline = Date.now() + 3000;
  while (!reasons.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  expect(reasons.length).toBeGreaterThan(0);
  for (const reason of reasons) for (const place of PLACES) expect(reason, reason).not.toContain(place);
});

it("the product's own words stay as the person reads them (a host's refusal, another key, another version); a sentence naming a network place is said by its code", async () => {
  const { saidError } = await import("./said");
  expect(saidError(new Error("Cadrega's core is not running on the other computer"))).toBe("Cadrega's core is not running on the other computer");
  expect(saidError(new Error("This computer is no longer in the other computer's trust list"))).toBe("This computer is no longer in the other computer's trust list");
  expect(saidError(new Error("The core of core.json cannot be found"))).toBe("The core of core.json cannot be found");
  for (const words of ["dial 192.168.1.5 failed", "no answer from [::1]", "studio.local:7443 closed", "see wss://relay.example.invalid", "user@relay"]) expect(saidError(new Error(words)), words).toBe("Error");
});
