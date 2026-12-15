import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * For the tests: a stand-in for the relay on loopback, whose sockets the test drives frame by
 * frame. The carrier under test is the real one (relay-socket.ts) over a real TCP connection.
 */
export async function standIn(onSocket: (ws: WebSocket, path: string) => void) {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate: false, maxPayload: 64 << 20 });
  await once(wss, "listening");
  wss.on("connection", (ws, req) => {
    ws.on("error", () => {});
    onSocket(ws, req.url ?? "");
  });
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    clients: wss.clients,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      }),
  };
}
