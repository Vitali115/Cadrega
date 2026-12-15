import { connect, createServer, Socket } from "node:net";
import { expect, it } from "vitest";
import "./socket-guard";

const hasSetTypeOfService = typeof (Socket.prototype as unknown as { setTypeOfService?: unknown }).setTypeOfService === "function";

it.runIf(hasSetTypeOfService)("a socket the server just reset does not throw outside any promise, and anything else still does", async () => {
  const server = createServer((peer) => peer.on("error", () => {}));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const socket = connect((server.address() as { port: number }).port, "127.0.0.1");
  await new Promise((done) => socket.once("connect", done));
  const raw = socket as unknown as { _handle: { setTypeOfService(tos: number): number }; setTypeOfService(tos: number): unknown };
  // What the kernel answers on macOS after the reset, whenever that race is won.
  raw._handle.setTypeOfService = () => -22;
  expect(raw.setTypeOfService(32)).toBe(socket);
  expect(() => raw.setTypeOfService(999)).toThrow(RangeError);
  socket.destroy();
  server.close();
});
