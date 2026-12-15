import { afterEach, expect, it } from "vitest";
import { createServer, request as httpRequest } from "node:http";
import { SessionMcp } from "./session-mcp";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup() {
  const received: { token?: string; body: string }[] = [];
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ token: req.headers.authorization, body });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, body }));
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const address = upstream.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const bridge = new SessionMcp();
  await bridge.start();
  cleanup.push(
    () => bridge.close(),
    async () => {
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    },
  );
  return { bridge, url, received };
}
it("keeps native child credentials stable while routing only to the current core turn", async () => {
  const { bridge, url, received } = await setup();
  const first = bridge.attach(
    { canvas: { url, token: "first-core-token" } },
    new AbortController().signal,
  ).canvas!;
  const call = () =>
    fetch(first.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${first.token}` },
      body: '{"method":"tools/list"}',
    });
  expect((await call()).status).toBe(200);
  bridge.pause();
  expect(received).toHaveLength(1);
  bridge.onActivity = () => {
    expect(received).toHaveLength(1); // no request uses the expired upstream token
    expect(bridge.pending()).toBe(true);
    const second = bridge.attach(
      { canvas: { url, token: "second-core-token" } },
      new AbortController().signal,
    ).canvas!;
    expect(second).toEqual(first);
  };
  expect(await (await call()).json()).toEqual({
    ok: true,
    body: '{"method":"tools/list"}',
  });
  expect(received.map((r) => r.token)).toEqual([
    "Bearer first-core-token",
    "Bearer second-core-token",
  ]);
  expect(first.token).not.toContain("core-token");
});
it("rejects foreign origins, hosts, credentials, paths and non-loopback destinations", async () => {
  const { bridge, url, received } = await setup();
  const access = bridge.attach(
    { canvas: { url, token: "core" } },
    new AbortController().signal,
  ).canvas!;
  for (const extra of [
    { Origin: "https://foreign.example" },
    { Authorization: "Bearer wrong" },
  ] as Record<string, string>[]) {
    expect(
      (
        await fetch(access.url, {
          method: "POST",
          headers: { Authorization: `Bearer ${access.token}`, ...extra },
          body: "{}",
        })
      ).status,
    ).toBe(403);
  }
  expect(
    (
      await fetch(access.url.replace("/canvas", "/elsewhere"), {
        method: "POST",
        headers: { Authorization: `Bearer ${access.token}` },
        body: "{}",
      })
    ).status,
  ).toBe(404);
  const foreignHost = await new Promise<number | undefined>(
    (resolve, reject) => {
      const req = httpRequest(
        access.url,
        {
          method: "POST",
          headers: {
            Host: "foreign.example",
            Authorization: `Bearer ${access.token}`,
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.end("{}");
    },
  );
  expect(foreignHost).toBe(403);
  expect(received).toHaveLength(0);
  expect(() =>
    bridge.attach(
      { canvas: { url: "https://remote.example", token: "secret" } },
      new AbortController().signal,
    ),
  ).toThrow("loopback");
});
it("cannot forward a request after the active run is aborted", async () => {
  const { bridge, url, received } = await setup();
  const controller = new AbortController();
  const access = bridge.attach(
    { browser: { url, token: "core" } },
    controller.signal,
  ).browser!;
  controller.abort();
  expect(
    (
      await fetch(access.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${access.token}` },
        body: "{}",
      })
    ).status,
  ).toBe(502);
  expect(received).toHaveLength(0);
});
it("wakes and terminates pending requests on close without upstream traffic", async () => {
  const { bridge, url, received } = await setup();
  const access = bridge.attach(
    { canvas: { url, token: "core" } },
    new AbortController().signal,
  ).canvas!;
  bridge.pause();
  let wake!: () => void;
  const activity = new Promise<void>((r) => {
    wake = r;
  });
  bridge.onActivity = wake;
  const request = fetch(access.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${access.token}` },
    body: "{}",
  }).catch(() => null);
  await activity;
  await bridge.close();
  await request;
  expect(received).toHaveLength(0);
  expect(bridge.pending()).toBe(false);
});
