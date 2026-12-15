import { createServer, Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { SCREEN_DAEMON } from "./code-identity";
import { openVerified } from "./screen-service";

it("a service opening cancelled before the greeting settles after its own socket closes", async () => {
  const server = createServer();
  const peer = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const abort = new AbortController();
  let other: Socket | undefined;
  try {
    const port = (server.address() as { port: number }).port;
    let closed = false;
    const created = vi.fn((socket: Socket) => {
      expect(socket.connecting).toBe(false);
      expect(socket.localPort).toBeUndefined();
      socket.once("close", () => (closed = true));
    });
    const opening = openVerified("127.0.0.1", port, SCREEN_DAEMON, abort.signal, created);
    expect(created).toHaveBeenCalledTimes(1);
    other = await peer;
    other.on("error", () => {});
    abort.abort();
    expect(await opening).toMatchObject({ ok: false, reason: "unverified" });
    expect(closed).toBe(true);
  } finally {
    abort.abort();
    other?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("a signal already aborted on entry refuses without creating a socket", async () => {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const observe = vi.spyOn(Socket.prototype, "connect");
  try {
    const port = (server.address() as { port: number }).port;
    const result = await openVerified("127.0.0.1", port, SCREEN_DAEMON, AbortSignal.abort());
    expect(result).toMatchObject({ ok: false, reason: "unverified" });
    expect(observe).not.toHaveBeenCalled();
  } finally {
    observe.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
