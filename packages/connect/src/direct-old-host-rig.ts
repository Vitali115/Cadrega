import { createServer as createH2Server, type ServerHttp2Stream } from "node:http2";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { acceptChannel } from "./channel";
import { loadIdentity } from "./identity";
import { HELLO_PATH, SETTINGS } from "./mux";
import { trustDevice } from "./trust";

/**
 * For the tests of old and new (direct.test.ts): a host as the build before the direct road answers
 * (host.ts at c809cb2b): the same channel, a hello with no capabilities, and 404 for anything else
 * under its prefix. It records every path asked, to show the new window asked nothing more.
 */
export async function stand(dir: string) {
  const hostDir = join(dir, "old-host"), clientDir = join(dir, "client");
  const identity = await loadIdentity(hostDir, "Old");
  const client = await loadIdentity(clientDir, "Laptop");
  await trustDevice(hostDir, client.fingerprint, "Laptop");
  const asked: string[] = [];
  const h2 = createH2Server({ settings: SETTINGS });
  h2.on("session", (session) => session.on("error", () => {}));
  h2.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => {});
    const path = String(headers[":path"]);
    asked.push(path);
    if (path === HELLO_PATH) {
      stream.respond({ ":status": 200, "content-type": "application/json" });
      return void stream.end(JSON.stringify({ core: { origin: "http://127.0.0.1:9", build: "old", pid: process.pid, startedAt: 1 }, host: { name: "Old", version: 2 } }));
    }
    stream.respond({ ":status": 404, "content-type": "application/json" });
    stream.end(JSON.stringify({ error: "Not found" }));
  });
  const tcp = createServer((carrier) => {
    void acceptChannel(carrier, identity, hostDir).then((channel) => channel && h2.emit("connection", channel.socket));
  });
  await new Promise<void>((resolve) => tcp.listen({ host: "127.0.0.1", port: 0 }, resolve));
  return {
    dir,
    clientDir,
    fingerprint: identity.fingerprint,
    port: (tcp.address() as AddressInfo).port,
    asked,
    close: () => new Promise<void>((resolve) => {
      h2.close();
      tcp.close(() => resolve());
    }),
  };
}
